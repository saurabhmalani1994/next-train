import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { checkData } from "../check-data.ts";
import { checkBayArea, folderOf } from "../check-bayarea.ts";
import { appFiles, NEWEST, WHOLE } from "../../packages/web/scripts/whole.ts";
import { checkDist, sourcesOf, wanted } from "../check-dist.ts";
import { put, tempDir } from "./repo.ts";

const real = fileURLToPath(new URL("../../packages/data/dist-data", import.meta.url));
const edit = (file: string, change: (text: string) => string) => writeFileSync(file, change(readFileSync(file, "utf8")));

const START = Date.parse("2026-03-02T17:00:00Z"); // a Monday
const key = (n: number) => new Date(START + n * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
const after = (n: number) => new Date(START + n * 86_400_000);

interface Shape { days?: number; stations?: number; trains?: (station: number, weekend: boolean) => number; missing?: number[]; built?: number; routes?: number }
/** Small data in the real layout: station 0 is New York Penn, and the first day is START. */
function data(t: TestContext, shape: Shape = {}): string {
  const { days = 60, stations = 20, trains = (s) => (s === 0 ? 100 : 20), missing = [], built = 0, routes = 2 } = shape;
  const dir = tempDir(t);
  const generatedAt = after(built).toISOString();
  const dates = Object.fromEntries(Array.from({ length: days }, (_, d) => d).filter((d) => !missing.includes(d)).map((d) => [key(d), [d % 7 > 4 ? "end" : "week"]]));
  const ids = Array.from({ length: stations }, (_, i) => i);
  put(dir, "stations.json", JSON.stringify({
    generatedAt,
    stations: ids.flatMap((i) => [
      { id: `njt:${i}`, system: "njt", name: i ? `Stop ${i}` : "New York Penn Station", routes: [] },
      { id: `subway:${i}`, system: "subway", name: `Subway ${i}`, routes: Array.from({ length: routes }, (_, r) => ({ id: `${r}` })) },
    ]),
  }));
  put(dir, "njt/index.json", JSON.stringify({ build: "b1", generatedAt, lastDate: key(days - 1), routes: [{ name: "A" }], dates }));
  for (const i of ids) {
    const list = (weekend: boolean) => Array.from({ length: trains(i, weekend) }, (_, n) => [n]);
    put(dir, `njt/stations/${i}.json`, JSON.stringify({ build: "b1", stationId: `njt:${i}`, services: { week: list(false), end: list(true) } }));
  }
  return dir;
}
const compare = (previous: string, dir: string, now = after(1)) => checkData(dir, { built: true, previous, now });
/** The same data as it is committed: without NJ Transit. */
function committed(t: TestContext, shape: Shape = {}): string {
  const dir = data(t, shape);
  rmSync(join(dir, "njt"), { recursive: true });
  edit(join(dir, "stations.json"), (s) => { const f = JSON.parse(s); return JSON.stringify({ ...f, stations: f.stations.filter((x: { system: string }) => x.system !== "njt") }); });
  put(dir, "stats.json", "{}");
  return dir;
}

test("the committed data passes its own check on the day it was built", () => {
  const { generatedAt } = JSON.parse(readFileSync(join(real, "stations.json"), "utf8"));
  assert.deepEqual(checkData(real, { now: new Date(generatedAt), previous: real }).problems, []);
});

test("counts the days of timetable left, and fails below the minimum", (t) => {
  const dir = data(t, { days: 41 });
  const report = checkData(dir, { built: true, now: after(0), minDays: 30 });
  assert.deepEqual([report.problems, report.days], [[], 40]);
  assert.match(checkData(dir, { built: true, now: after(20), minDays: 30 }).problems.join(), /good for 20 more days/);
  assert.match(checkData(dir, { built: true, now: after(41), minDays: 7 }).problems.join(), /good for 0 more days/);
  assert.deepEqual(checkData(data(t, { days: 9 }), { built: true, now: after(0), minDays: 7 }).problems, []); // short but enough
});

test("a gap or a nearly empty day ends the usable timetable", (t) => {
  assert.equal(checkData(data(t, { missing: [10] }), { built: true, now: after(0) }).days, 9);
  assert.equal(checkData(data(t, { trains: (_, weekend) => (weekend ? 3 : 100) }), { built: true, now: after(0) }).days, 4);
});

test("mixed builds and missing or stray timetables are problems", (t) => {
  const dir = data(t);
  edit(join(dir, "njt/stations/1.json"), (s) => s.replace('"build":"b1"', '"build":"other"'));
  edit(join(dir, "njt/stations/3.json"), (s) => s.replace("njt:3", "njt:4"));
  rmSync(join(dir, "njt/stations/2.json"));
  put(dir, "njt/stations/999999.json", "{}");
  put(dir, "njt/run.sh", "x");
  put(dir, "njt-stats.json", "{}");
  const text = checkData(dir, { built: true, now: after(0) }).problems.join("\n");
  assert.match(text, /1\.json is from another build/);
  assert.match(text, /3\.json is for njt:4/);
  assert.match(text, /njt:2 has no timetable/);
  assert.match(text, /without a station: 999999/);
  assert.match(text, /unexpected files: njt\/run\.sh$/m);
});

test("says whether anything but the build time changed", (t) => {
  const old = committed(t);
  const changed = (shape: Shape, now: Date) => checkData(committed(t, shape), { previous: old, now }).changed;
  assert.equal(changed({ built: 3 }, after(3)), false);
  assert.equal(changed({ built: 31 }, after(31)), true); // old enough to commit again
  assert.equal(changed({ stations: 21 }, after(1)), true);
});

test("nothing of NJ Transit may be in the committed data, nor any other file", (t) => {
  assert.deepEqual(checkData(committed(t)).problems, []);
  const dir = committed(t);
  put(dir, "njt/index.json", "{}");
  put(dir, "stations.json", readFileSync(join(data(t), "stations.json"), "utf8"));
  assert.deepEqual(checkData(dir).problems.map((p) => p.replace(/: .*/, "")), ["unexpected files", "20 NJ Transit stations are in the committed data"]);
  assert.match(checkData(committed(t, { stations: 12 }), { previous: committed(t) }).problems.join(), /8 of 20 subway stations vanished/);
});

test("a sharp fall from the previous data is a problem, a small or seasonal one is not", (t) => {
  const old = data(t, { stations: 40 });
  const problems = (shape: Shape) => compare(old, data(t, { stations: 40, ...shape })).problems.join("\n");
  assert.equal(problems({}), "");
  assert.equal(problems({ stations: 39 }), "");
  assert.match(problems({ stations: 36 }), /4 of 40 njt stations vanished[^]*4 of 40 subway stations vanished/);
  assert.match(problems({ routes: 1 }), /subway lines at stations fell from 80 to 40/);
  // Every station and Penn's minimum are still there, but most trains are gone, as with 606 of 3,385 trips.
  assert.match(problems({ trains: (s) => (s ? 4 : 41) }), /trains on a weekday fell[^]*halved at 40 stations[^]*trains on a weekend day fell/);
  assert.match(problems({ trains: (s) => (s === 0 ? 100 : s === 7 ? 9 : 20) }), /^trains on a weekday more than halved at 1 stations: njt:7 20 to 9\n/);
  assert.match(problems({ trains: (s, weekend) => (s === 0 ? (weekend ? 45 : 100) : weekend ? 5 : 20) }), /^trains on a weekend day fell/);
  assert.equal(problems({ trains: (s) => (s ? 19 : 95) }), "");
  assert.equal(problems({ days: 20, missing: [3, 4] }), ""); // a shorter timetable, and holidays
});

test("the data check's command: exit code, outputs and options", (t) => {
  const script = fileURLToPath(new URL("../check-data.ts", import.meta.url));
  const run = (...args: string[]) => {
    const output = join(tempDir(t), "output");
    writeFileSync(output, "");
    const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_ACTIONS: "true" } });
    return { status: r.status, out: r.stdout, output: readFileSync(output, "utf8") };
  };
  const good = run("--previous", real);
  assert.equal(good.status, 0, good.out);
  assert.match(good.output, /^days=0\nchanged=(true|false)\n$/);
  const fallen = run("--previous", committed(t, { stations: 3000 }));
  assert.equal(fallen.status, 1);
  assert.match(fallen.out, /::error::\d+ of 3000 subway stations vanished/);
  for (const args of [["--min-days", "x"], ["--built", "--min-days"], ["--previous"], ["--accept", "x"], ["--min-days", "7"]]) assert.equal(run(...args).status, 1, args[0]);
});

test("a web build must have the real data, relative paths and no sample data", (t) => {
  // Stand-ins for the committed files, so that this runs whatever packages are here.
  const sources = tempDir(t);
  for (const name of ["stations.json", "stations-sg.json", "njt/index.json", "njt/stations/1.json"]) put(sources, name, `{"name":"${name}"}`);
  const data = Object.fromEntries(["stations.json", "stations-sg.json", "njt"].map((name) => [name, join(sources, name)]));
  const make = (changes: Record<string, string | undefined> = {}, from: Record<string, string> = data) => {
    const dir = tempDir(t);
    cpSync(sources, dir, { recursive: true });
    const files = { "index.html": '<script src="./assets/a.js"></script>', "sw.js": "1", "manifest.webmanifest": '{"icons":[{"src":"./i.png"}]}', "i.png": "x", "assets/a.js": "run()", ...changes };
    for (const [name, content] of Object.entries(files)) {
      if (content === undefined) rmSync(join(dir, name), { recursive: true, force: true });
      else put(dir, name, content);
    }
    return checkDist(dir, from).join("\n");
  };
  assert.equal(make(), "");
  for (const text of ["https://api-endpoint.mta.info/x", "https://api.mta.info", "mtagtfsfeeds/", "https://gtfsrt.prod.obanyc.com"]) {
    assert.match(make({ "sw.js": text }), /^sw\.js has an address of the MTA's servers/);
  }
  assert.equal(make({ "sw.js": "https://new.mta.info/map" }), ""); // a page for people
  for (const name of ["index.html", "sw.js", "manifest.webmanifest", "stations.json", "stations-sg.json", "njt"]) assert.equal(make({ [name]: undefined }), `${name} is missing`);
  for (const name of ["stations.json", "stations-sg.json", "njt/index.json", "njt/stations/2.json"]) assert.equal(make({ [name]: "{}" }), `${name} is not a copy of ${join(sources, name)}`);
  const { njt: _, ...withoutNjt } = data;
  assert.match(make({}, withoutNjt), /NJ Transit timetable, which was not asked for/);
  assert.equal(make({ njt: undefined }, withoutNjt), "");
  for (const station of [{ id: "njt:1" }, { id: "x", system: "njt" }]) assert.match(make({ njt: undefined, "stations.json": JSON.stringify({ stations: [station] }, null, 1) }, withoutNjt), /NJ Transit stations, which were not asked for/);
  // Demanded, forbidden, or as it comes.
  assert.deepEqual(["on", "off", ""].flatMap((setting) => [false, true].map((isBuilt) => wanted(setting, () => isBuilt))), [true, true, false, false, false, true]);
  assert.equal(make({ "njt/stations/1.json": undefined }), "njt/stations/1.json is missing");
  assert.match(make({ "index.html": '<script src="/assets/a.js"></script>' }), /server root/);
  assert.match(make({ "index.html": '<script src="./assets/b.js"></script>' }), /missing file/);
  assert.match(make({ "index.html": '<link href="https://cdn.example/a.css">' }), /another site/);
  assert.match(make({ "index.html": "<p>" }), /loads nothing/);
  assert.equal(make({ "i.png": undefined }), "the manifest points to a missing file: ./i.png");
  assert.equal(make({ "manifest.webmanifest": "{}" }), "the manifest names no icons");
  assert.match(make({ "manifest.webmanifest": '{"icons":[{"src":"/i.png"},{"src":"https://x.example/i.png"}]}' }), /outside the app: \/i\.png\n.*outside the app: https/);
  for (const name of ["assets/a.js", "assets/x.json", "sw.js"]) assert.match(make({ [name]: '"Northern terminal"' }), /sample data/, name);
  for (const name of ["assets/a.js.map", "assets/a.ts", "x.pb", ".env", "fixture.json"]) assert.match(make({ [name]: "{}" }), /should not be published/, name);
});

test("the build script checks a timetable that is switched on, and refuses a misspelt switch before it does anything", (t) => {
  const root = tempDir(t);
  cpSync(fileURLToPath(new URL("../build-web.sh", import.meta.url)), join(root, "scripts/build-web.sh"));
  put(root, "packages/web/package.json", "{}");
  for (const name of ["node", "npm"]) {
    put(root, `bin/${name}`, `#!/bin/sh\necho "${name} $*" | cut -d" " -f1-4 >> "$LOG"\ncase "$*" in *"$FAILS"*) exit 1 ;; esac\n`);
    chmodSync(join(root, "bin", name), 0o755);
  }
  const run = (switches: Record<string, string>, fails = "nothing") => {
    put(root, "log", "");
    const { status, stderr } = spawnSync("sh", [join(root, "scripts/build-web.sh"), tempDir(t)], { encoding: "utf8", env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, LOG: join(root, "log"), FAILS: fails, ...switches } });
    return { status, stderr, ran: readFileSync(join(root, "log"), "utf8").trim().split("\n").map((line) => line.replace(/ \/.*/, "")) };
  };
  const build = ["npm run build -w", "node scripts/check-dist.ts"];
  const checks = { NJ_TRANSIT: "node scripts/check-data.ts --built", MUNI: "node scripts/check-bayarea.ts muni" };
  assert.deepEqual([run({}).status, run({}).ran], [0, build]);
  for (const [name, check] of Object.entries(checks)) {
    assert.deepEqual([run({ [name]: "on" }).status, run({ [name]: "on" }).ran], [0, [check, ...build]]);
    const failed = run({ [name]: "on" }, check.split(" ")[1]);
    assert.deepEqual([failed.status, failed.ran], [1, [check]]);
    assert.match(failed.stderr, new RegExp(`${name}=on needs`));
    assert.deepEqual(run({ [name]: "off" }).ran, build);
    for (const wrong of ["On", "yes", "on "]) {
      const refused = run({ [name]: wrong });
      assert.deepEqual([refused.status, refused.ran], [2, [""]], wrong);
      assert.match(refused.stderr, new RegExp(`${name} must be on or off`));
    }
  }
  assert.equal(run({}, "check-dist").status, 1);
});

test("the build check's command fails on a bad build", (t) => {
  const script = fileURLToPath(new URL("../check-dist.ts", import.meta.url));
  const { status, stderr } = spawnSync(process.execPath, [script, tempDir(t)], { encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /FAIL index.html is missing/);
});

test("a build is compared with the committed or built files of every data set", () => {
  const paths = (wants: { njt?: boolean; muni?: boolean }) => Object.entries(sourcesOf(wants)).map(([name, path]) => `${name} < ${path.replaceAll("\\", "/").split("/packages/")[1]}`);
  const always = ["stations-sg.json < singapore/data/stations-sg.json", "bayarea/bart < bayarea/data/bart", "bayarea/caltrain < bayarea/data/caltrain"];
  assert.deepEqual(paths({}), ["stations.json < data/dist-data/stations.json", ...always]);
  assert.deepEqual(paths({ muni: true }), ["stations.json < data/dist-data/stations.json", ...always, "bayarea/muni < bayarea/dist-data/muni"]);
  assert.deepEqual(paths({ njt: true }), ["stations.json < data/dist-built/stations.json", always[0], "njt < data/dist-built/njt", ...always.slice(1)]);
});

/** A small timetable of a Bay Area system, as its build leaves it. The first day is START. */
function bayArea(t: TestContext, system: string, { days = 60, stations = 20, built = 0, build = "b1", rows = 1 } = {}): string {
  const dir = tempDir(t);
  const generatedAt = after(built).toISOString();
  const list = Array.from({ length: stations }, (_, i) => ({ id: `${system}:S_${i}`, system, name: `Stop ${i}`, routes: ["A"] }));
  put(dir, "stations.json", JSON.stringify({ generatedAt, stations: list }));
  const dates = Object.fromEntries(Array.from({ length: days - built }, (_, d) => [key(d + built), [0]]));
  put(dir, "index.json", JSON.stringify({ system, build, generatedAt, firstDate: key(built), lastDate: key(days - 1), routes: [{ name: "A" }], dates }));
  for (const s of list) put(dir, `stations/${s.id.split(":")[1]}.json`, JSON.stringify({ build, stationId: s.id, services: { 0: Array.from({ length: rows }, () => [0]) } }));
  put(dir, "stats.json", "{}");
  put(dir, "NOTICE.md", "Whose data this is");
  return dir;
}

test("BART, Caltrain and Muni: only a whole timetable passes, and it says how long it lasts", (t) => {
  for (const system of ["bart", "caltrain"] as const) assert.deepEqual(checkBayArea(folderOf(system), system, { now: new Date(0) }).problems, [], system);
  const now = after(0);
  assert.deepEqual(checkBayArea(bayArea(t, "bart"), "bart", { now, minDays: 59 }), { problems: [], days: 59, changed: false });
  assert.match(checkBayArea(bayArea(t, "bart"), "bart", { now, minDays: 60 }).problems.join(), /bart lasts 59 more days\. It needs 60/);
  // One that has ended fails only where a number of days is asked for.
  assert.deepEqual(checkBayArea(bayArea(t, "bart"), "bart", { now: after(60) }), { problems: [], days: -1, changed: false });
  assert.match(checkBayArea(bayArea(t, "bart"), "bart", { now: after(60), minDays: 0 }).problems.join(), /bart has ended/);
  // Late on the last evening in California, when it is already the next day in London.
  assert.equal(checkBayArea(bayArea(t, "bart", { days: 1 }), "bart", { now: new Date(START + 13 * 3_600_000) }).days, 0);

  const damaged = (change: (dir: string) => void) => {
    const dir = bayArea(t, "bart");
    change(dir);
    return checkBayArea(dir, "bart", { now }).problems.join("\n");
  };
  for (const name of ["index.json", "stations.json", "stations/S_3.json"]) {
    assert.equal(damaged((dir) => rmSync(join(dir, name))), `bart/${name} is missing`);
    for (const text of ["<html>", "null", "1"]) assert.equal(damaged((dir) => put(dir, name, text)), `bart/${name} is damaged`);
  }
  assert.match(damaged((dir) => edit(join(dir, "stations/S_3.json"), (s) => s.replace("b1", "b2"))), /S_3\.json is from another build/);
  assert.match(damaged((dir) => edit(join(dir, "stations/S_3.json"), (s) => s.replace("S_3", "S_4"))), /S_3\.json is not a timetable of bart:S_3/);
  assert.match(damaged((dir) => edit(join(dir, "stations/S_3.json"), (s) => s.replace("[[0]]", "[]"))), /not a timetable/);
  assert.match(damaged((dir) => put(dir, "stations/S_99.json", "{}")), /without a station: stations\/S_99/);
  assert.match(damaged((dir) => put(dir, "run.sh", "x")), /unexpected files: run\.sh/);
  assert.match(damaged((dir) => edit(join(dir, "index.json"), (s) => s.replace('"bart"', '"muni"'))), /index\.json is incomplete/);
  assert.match(damaged((dir) => edit(join(dir, "stations.json"), (s) => s.replace(/\[.*\]/, "[]"))), /has no stations/);
  assert.match(checkBayArea(join(tempDir(t), "none"), "muni").problems.join(), /muni has not been built/);
});

test("BART and Caltrain: a new time or a day gone is no change, and a sharp fall is refused", (t) => {
  const previous = bayArea(t, "bart");
  const next = (shape: Parameters<typeof bayArea>[2], now = after(1)) => checkBayArea(bayArea(t, "bart", shape), "bart", { now, previous });
  assert.deepEqual(next({ built: 1, build: "b2" }), { problems: [], days: 58, changed: false });
  assert.equal(next({ built: 31, build: "b2" }, after(31)).changed, true); // old enough to commit again
  assert.equal(next({ days: 61 }).changed, true);
  assert.equal(next({ rows: 2 }).changed, true);
  assert.match(next({ stations: 12 }).problems.join(), /8 of 20 bart stations vanished/);
  assert.equal(checkBayArea(previous, "bart", { now: after(1), previous: join(tempDir(t), "none") }).changed, true);
});

test("the Bay Area check's command: damaged data stops a run, a timetable that ends or has ended is shown", (t) => {
  const root = tempDir(t);
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  for (const name of ["check-bayarea.ts", "check-data.ts"]) cpSync(join(repo, "scripts", name), join(root, "scripts", name));
  symlinkSync(join(repo, "packages/data"), (put(root, "packages/x", ""), join(root, "packages/data")));
  const lay = (folder: string, system: string, shape: Parameters<typeof bayArea>[2]) => {
    rmSync(join(root, folder, system), { recursive: true, force: true });
    cpSync(bayArea(t, system, shape), join(root, folder, system), { recursive: true });
  };
  const run = (day: number, ...args: string[]) => {
    for (const name of ["output", "summary"]) put(root, name, "");
    const clock = `const Real = Date, skip = ${after(day).getTime()} - Real.now(); globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [Real.now() + skip])); } };`;
    const { status, stdout } = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(clock)}`, join(root, "scripts/check-bayarea.ts"), ...args], {
      encoding: "utf8", env: { PATH: process.env.PATH!, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: join(root, "output"), GITHUB_STEP_SUMMARY: join(root, "summary") },
    });
    return { status, stdout, output: readFileSync(join(root, "output"), "utf8"), summary: readFileSync(join(root, "summary"), "utf8") };
  };
  const both = ["bart", "caltrain"];
  const data = "packages/bayarea/data";
  // Caltrain ends after day 23, BART after day 59. BART's new data has one more day than the old.
  for (const [folder, days] of [[data, 61], ["previous", 60]] as const) { lay(folder, "bart", { days }); lay(folder, "caltrain", { days: 24 }); }
  const previous = ["--previous", join(root, "previous")];

  assert.deepEqual(run(0, ...both), { status: 0, output: "changed=false\n", summary: "", stdout: "The timetable of bart lasts 60 more days.\nThe timetable of caltrain lasts 23 more days.\n" });
  // Five days left: publishing goes on and says so in both places. A refresh and an Android build ask for a week.
  const soon = run(18, ...both);
  assert.deepEqual([soon.status, soon.summary], [0, ":warning: The timetable of caltrain lasts 5 more days.\n\n"]);
  assert.match(soon.stdout, /^::warning::The timetable of caltrain lasts 5 more days\.$/m);
  const limited = run(18, ...both, "--min-days", "7");
  assert.equal(limited.status, 1);
  assert.match(limited.stdout, /^::error::The timetable of caltrain lasts 5 more days\. It needs 7$/m);
  // Ended: the other system's new data still counts as a change, whichever of the two it is.
  const ended = run(24, ...both, ...previous);
  assert.deepEqual([ended.status, ended.output, ended.summary], [0, "changed=true\n", ":warning: The timetable of caltrain has ended. Changed: false.\n\n"]);
  assert.equal(run(24, ...both, "--min-days", "7").status, 1);
  for (const folder of [data, "previous"]) lay(folder, "bart", { days: 20 });
  lay(data, "caltrain", { days: 31 });
  assert.deepEqual([run(25, ...both, ...previous)].map((r) => [r.status, r.output, /bart has ended/.test(r.summary)]), [[0, "changed=true\n", true]]);

  // Muni can be left out, which the warning says in its last week.
  lay("packages/bayarea/dist-data", "muni", { days: 24 });
  assert.equal(run(10, "muni").summary, ":warning: The timetable of muni lasts 13 more days.\n\n");
  assert.equal(run(24, "muni").summary, ":warning: The timetable of muni has ended. To publish without it, set MUNI to off.\n\n");

  // Damaged, incomplete or missing data stops the run, however long the other timetable lasts.
  for (const damage of [
    () => put(root, `${data}/caltrain/index.json`, "{"),
    () => put(root, `${data}/caltrain/index.json`, "null"),
    () => put(root, `${data}/caltrain/stations.json`, "<html>"),
    () => rmSync(join(root, data, "caltrain/stations/S_3.json")),
    () => rmSync(join(root, data, "caltrain"), { recursive: true }),
  ]) {
    lay(data, "bart", { days: 61 });
    lay(data, "caltrain", { days: 30 });
    damage();
    const { status, stdout, output } = run(0, ...both);
    assert.deepEqual([status, output], [1, "changed=false\n"]);
    assert.match(stdout, /^::error::caltrain.*(?:damaged|missing|not been built)$/m);
    assert.equal(run(0, ...both, ...previous).status, 1);
  }
  assert.equal(run(0).status, 1);
  assert.equal(run(0, "bart", "--min-days", "x").status, 1);
});

test("a web build has BART and Caltrain whole, under their public names, and Muni only if asked for", (t) => {
  const [bart, muni, base] = [bayArea(t, "bart"), bayArea(t, "muni"), tempDir(t)];
  put(base, "stations.json", "{}");
  const make = (change: (dir: string) => void = () => {}, from: Record<string, string> = { "bayarea/bart": bart }) => {
    const dir = tempDir(t);
    for (const [name, content] of Object.entries({ "index.html": '<script src="./a.js"></script>', "a.js": "", "sw.js": "", "stations.json": "{}", "manifest.webmanifest": '{"icons":[{"src":"a.js"}]}' })) put(dir, name, content);
    for (const [name, source] of Object.entries(from)) {
      cpSync(source, join(dir, name), { recursive: true });
      cpSync(join(source, "NOTICE.md"), join(dir, name, "LICENSE"));
      for (const own of ["NOTICE.md", "stats.json"]) rmSync(join(dir, name, own));
      if (existsSync(join(source, "index.json"))) {
        const read = (file: string) => JSON.parse(readFileSync(join(source, file), "utf8"));
        for (const [file, text] of Object.entries(appFiles(name.split("/")[1]!, read, read("stations.json").stations))) put(join(dir, name), file, text);
      }
    }
    change(dir);
    return (sources = from) => checkDist(dir, { "stations.json": join(base, "stations.json"), ...sources }).join("\n");
  };
  assert.equal(make()(), "");
  for (const name of ["index.json", "stations.json", "stations/S_3.json", "LICENSE"]) assert.match(make((dir) => rmSync(join(dir, "bayarea/bart", name)))(), new RegExp(`bart/${name} is missing`));
  // The files for the Android app, which no other check compares.
  for (const file of [WHOLE, NEWEST]) {
    assert.equal(make((dir) => rmSync(join(dir, "bayarea/bart", file)))(), `bayarea/bart/${file} is missing`);
    assert.equal(make((dir) => put(dir, `bayarea/bart/${file}`, "{}"))(), `bayarea/bart/${file} differs from the other files`);
  }
  assert.match(make((dir) => put(dir, "bayarea/bart/stats.json", "{}"))(), /bart\/stats\.json is not a copy/);
  const both = { "bayarea/bart": bart, "bayarea/muni": muni };
  assert.equal(make(undefined, both)(), "");
  assert.match(make(undefined, both)({ "bayarea/bart": bart }), /bayarea\/muni, which was not asked for/);
  assert.equal(make()(both), "bayarea/muni is missing");

  // Missing from the source too, so that the build is a true copy of it.
  const broken = bayArea(t, "bart");
  rmSync(join(broken, "index.json"));
  assert.equal(make(undefined, { "bayarea/bart": broken })(), "bart/index.json is missing");
});
