import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { appFiles } from "../../packages/web/scripts/whole.ts";
import { keepMuni } from "../keep-muni.ts";
import { put, tempDir } from "./repo.ts";

const NOW = new Date("2027-01-02T20:00:00Z");
const SITE = "https://rider.example/Train-time-app/";

/** Every day of the two months until `lastDate`, or from the day given on. */
function daysTo(lastDate: string, firstDate?: string): Record<string, number[]> {
  const last = Date.parse(lastDate.replace(/(....)(..)(..)/, "$1-$2-$3"));
  const days = Array.from({ length: 60 }, (_, i) => new Date(last - i * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "")).reverse();
  return Object.fromEntries(days.filter((day) => !firstDate || day >= firstDate).map((day) => [day, [0]]));
}
interface Made { version?: number; published?: boolean; stations?: number; firstDate?: string }
/** A timetable that the app can read: one line, and a stop with two trains a day at each station. */
function muni(t: TestContext, lastDate: string, build: string, { version = 1, published = false, stations = 20, firstDate }: Made = {}): string {
  const dir = tempDir(t);
  const ids = Array.from({ length: stations }, (_, i) => `muni:${i}`);
  const dates = daysTo(lastDate, firstDate);
  put(dir, "index.json", JSON.stringify({
    version, system: "muni", build, generatedAt: "2026-12-20T09:00:00.000Z", firstDate: Object.keys(dates)[0], lastDate, maxMinutes: 700, dates,
    routes: [{ name: "N", color: "005B95", textColor: "FFFFFF" }], destinations: ["Ocean Beach"], directions: ["Outbound"], origins: ["1"], terminals: ["1"], stations: ids.map((id) => id.slice(5)), names: {}, ends: {},
  }));
  put(dir, "stations.json", JSON.stringify({ stations: ids.map((id, n) => ({ id, system: "muni", name: `Stop ${n}`, lat: 37.76, lon: -122.42, routes: ["N"] })) }));
  ids.forEach((id, n) => put(dir, `stations/${n}.json`, JSON.stringify({ build, version: 1, stationId: id, stops: [[String(n), ""]], groups: [[0, 0, 0, 0, 0, 0]], services: { 0: [[0, [600, 60]]] } })));
  put(dir, published ? "LICENSE" : "NOTICE.md", `notice of ${build}`);
  if (!published) put(dir, "stats.json", "{}");
  return dir;
}
/** What a web build makes for the Android app from the files in `dir`. */
function forApp(dir: string): Record<string, string> {
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  return appFiles("muni", read, read("stations.json").stations);
}
/** The published site. `fail` can answer in place of a file. */
function online(dir: string | undefined, fail: (name: string, n: number) => Response | undefined = () => undefined) {
  const asked: string[] = [];
  const get = (async (url: URL) => {
    const name = url.href.replace(`${SITE}bayarea/muni/`, "");
    asked.push(name);
    const other = fail(name, asked.filter((a) => a === name).length);
    if (other) return other;
    return dir && existsSync(join(dir, name)) ? new Response(readFileSync(join(dir, name))) : new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  return { asked, options: { fetch: get, now: NOW, pause: 0 } };
}
const buildOf = (dir: string) => (JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as { build: string }).build;

test("Muni: the new timetable stays if none is online, or if it ends no earlier", async (t) => {
  for (const [last, before] of [["20270115", undefined], ["20270115", "20270115"], ["20270220", "20270115"]] as const) {
    const dir = muni(t, last, "new");
    const { asked, options } = online(before && muni(t, before, "old", { published: true }));
    assert.deepEqual(await keepMuni(SITE.slice(0, -1), dir, options), { note: "", kind: "" });
    assert.deepEqual([buildOf(dir), asked], ["new", ["index.json"]]);
  }
});

test("Muni: a new timetable that ends earlier is replaced by all of the one online, and somebody is told", async (t) => {
  const dir = muni(t, "20270103", "new");
  const old = muni(t, "20270115", "old", { published: true });
  // One answer fails at first.
  const { options } = online(old, (name, n) => (name === "stations/3.json" && n < 3 ? new Response("", { status: 503 }) : undefined));
  const { note, kind } = await keepMuni(SITE, dir, options);
  assert.equal(kind, "kept");
  assert.match(note, /^SFMTA's new file ends on 20270103.*stays until 20270115\. If[^\n]*MUNI on\.$/);
  assert.deepEqual([buildOf(dir), readFileSync(join(dir, "NOTICE.md"), "utf8")], ["old", "notice of old"]);
  assert.deepEqual(readdirSync(dir).sort(), ["NOTICE.md", "index.json", "stations", "stations.json"]);
  for (const name of readdirSync(join(old, "stations"))) assert.deepEqual(readFileSync(join(dir, "stations", name)), readFileSync(join(old, "stations", name)));
});

test("Muni: a build with the timetable that was kept has the same files for the Android app as the site had", async (t) => {
  const dir = muni(t, "20270103", "new");
  const old = muni(t, "20270115", "old", { published: true });
  const published = forApp(old);
  assert.notDeepEqual(forApp(dir), published);
  // They are made again, so damage in the published ones does not last.
  for (const name of Object.keys(published)) put(old, name, "{");
  const { asked, options } = online(old);
  assert.equal((await keepMuni(SITE, dir, options)).kind, "kept");
  assert.deepEqual([Object.keys(published).sort(), forApp(dir)], [["newest.json", "whole.json"], published]);
  assert.ok(!asked.some((name) => name in published));
});

test("Muni: less than a week left, or none, is told, whichever timetable it is", async (t) => {
  const note = async (last: string, before?: string) => keepMuni(SITE, muni(t, last, "new"), online(before && muni(t, before, "old", { published: true })).options);
  const is = (told: { note: string; kind: string }, kind: string, text: RegExp) => (assert.equal(told.kind, kind), assert.match(told.note, text));
  is(await note("20270109"), "", /^$/);
  is(await note("20270108"), "ending", /^Muni's timetable ends in 6 days\. .*MUNI to off\.$/);
  is(await note("20270101"), "ended", /^Muni's timetable has ended\./);
  is(await note("20270103", "20270105"), "kept, ending", /stays until 20270105\..* Muni's timetable ends in 3 days\./);
});

test("Muni: a damaged timetable online is replaced by a new one that lasts a week, and else publishing stops", async (t) => {
  const status = (code: number, which: string) => (name: string) => (name === which ? new Response("", { status: code }) : undefined);
  const says = (which: string, content: string) => (name: string) => (name === which ? new Response(content) : undefined);
  const old = muni(t, "20270115", "old", { published: true });
  const mixed = tempDir(t);
  cpSync(old, mixed, { recursive: true });
  cpSync(join(muni(t, "20270115", "other"), "stations/4.json"), join(mixed, "stations/4.json"));
  for (const [site, problem] of [
    ...["{", "{}", "null", "[]", "<html>"].map((content) => [() => online(old, says("index.json", content)), "index\\.json is damaged"] as const),
    ...["{", "{}", "null", '{"stations":[]}', '{"stations":[null]}', '{"stations":[{"id":"muni:../../x"}]}'].map((content) => [() => online(old, says("stations.json", content)), "stations\\.json is damaged"] as const),
    [() => online(old, status(404, "stations/7.json")), "stations/7\\.json is missing"],
    [() => online(old, status(404, "LICENSE")), "LICENSE is missing"],
    [() => online(mixed), "muni/stations/4\\.json is from another build"],
    [() => online(muni(t, "20270115", "old", { published: true, version: 0 })), "index\\.json has format 0"],
  ] as const) {
    // It ends earlier than the one online, but lasts a week.
    const good = muni(t, "20270109", "new");
    const { note, kind } = await keepMuni(SITE, good, site().options);
    assert.match(note, new RegExp(`^Muni's timetable online is damaged: ${problem}.*20270109, replaces it\\.$`));
    assert.deepEqual([kind, buildOf(good)], ["damaged", "new"]);
    const short = muni(t, "20270108", "new");
    await assert.rejects(keepMuni(SITE, short, site().options), new RegExp(`damaged: ${problem}.*nothing was published\\. .*MUNI off, and a quarter of an hour later with MUNI on$`));
    assert.deepEqual([buildOf(short), readdirSync(join(short, "stations")).length], ["new", 20]);
  }
  // The note is one line, or GitHub would read the rest as further outputs. This name comes from the published files.
  const lines = JSON.stringify({ stations: Array.from({ length: 20 }, (_, i) => ({ id: `muni:${i}`, system: i ? "muni" : "a\nkind=none" })) });
  assert.match((await keepMuni(SITE, muni(t, "20270109", "new"), online(old, says("stations.json", lines)).options)).note, /^Muni's[^\n]*of a kind=none[^\n]*$/);
  // A site that does not answer says nothing about its files.
  for (const name of ["index.json", "stations/7.json"]) await assert.rejects(keepMuni(SITE, muni(t, "20270109", "new"), online(old, status(500, name)).options), /cannot be read: HTTP 500\. Publish again later$/);
  const dir = muni(t, "20270103", "new");
  rmSync(join(dir, "stations/1.json"));
  await assert.rejects(keepMuni(SITE, dir, online(undefined).options), /stations\/1\.json is missing/);
});

test("Muni: a published timetable that the app would refuse is damaged, and is never kept", async (t) => {
  const change = (name: string, edit: (value: any) => void, made: Made = {}) => {
    const dir = muni(t, "20270115", "old", { published: true, ...made });
    const value = JSON.parse(readFileSync(join(dir, name), "utf8"));
    edit(value);
    put(dir, name, JSON.stringify(value));
    return dir;
  };
  const ends = (lastDate: string) => change("index.json", (index) => Object.assign(index, { lastDate, dates: { ...index.dates, [lastDate]: [0] } }));
  const all = (edit: (station: any) => void) => change("stations.json", ({ stations }) => stations.forEach(edit));
  for (const [published, problem] of [
    [ends("20991231"), "impossible dates"],
    [ends("20279999"), "impossible dates"],
    [muni(t, "20270115", "old", { published: true, firstDate: "20270115" }), "does not cover today"],
    [change("index.json", (index) => delete index.dates["20270110"]), "nothing about 20270110"],
    [all((s) => Object.assign(s, { lat: 0, lon: 0 })), "a station is not as it should be"],
    [all((s) => (s.name = "x".repeat(500))), "a text is too long"],
    [change("stations/3.json", (file) => (file.services = { 0: ["x"] })), "not one timetable for each station"],
    [change("stations/3.json", (file) => (file.services = { 0: [[0, ["x"]]] })), "the app would refuse it"],
    [muni(t, "20270115", "old", { published: true, stations: 15 }), "stations.json has 15 stations"],
    [change("index.json", (index) => (index.more = "x".repeat(6_000_000))), "index.json makes it too large"],
    [change("stations/3.json", (file) => (file.more = "x".repeat(6_000_000))), "stations/3.json makes it too large"],
  ] as const) {
    const good = muni(t, "20270109", "new");
    const { note, kind } = await keepMuni(SITE, good, online(published).options);
    assert.deepEqual([kind, buildOf(good)], ["damaged", "new"], problem);
    assert.ok(note.includes(problem), `${note} says: ${problem}`);
    await assert.rejects(keepMuni(SITE, muni(t, "20270105", "new"), online(published).options), /nothing was published/);
  }
  // Not damaged: a few stations fewer.
  const dir = muni(t, "20270109", "new");
  assert.equal((await keepMuni(SITE, dir, online(muni(t, "20270115", "old", { published: true, stations: 16 })).options)).kind, "kept");
  // Both have ended: nothing to keep, and no reason to hold back everything else.
  const { asked, options } = online(muni(t, "20270101", "old", { published: true }));
  assert.equal((await keepMuni(SITE, muni(t, "20261230", "new"), options)).kind, "ended");
  assert.deepEqual(asked, ["index.json"]);
});

test("Muni: the command's exit code and outputs", async (t) => {
  const root = tempDir(t);
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  for (const name of ["keep-muni.ts", "check-bayarea.ts", "check-data.ts"]) cpSync(join(repo, "scripts", name), join(root, "scripts", name));
  put(root, "packages/x", "");
  for (const name of ["data", "web"]) symlinkSync(join(repo, "packages", name), join(root, "packages", name));
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  let site: string | undefined;
  const server = createServer((request, response) => {
    const file = site && join(site, request.url!.replace("/app/bayarea/muni/", ""));
    if (file && existsSync(file)) response.end(readFileSync(file));
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const run = async (built: string, published?: string, args = [`http://127.0.0.1:${(server.address() as AddressInfo).port}/app/`]) => {
    site = published;
    const dir = join(root, "packages/bayarea/dist-data/muni");
    rmSync(dir, { recursive: true, force: true });
    cpSync(built, dir, { recursive: true });
    put(root, "output", "");
    const child = spawn(process.execPath, [join(root, "scripts/keep-muni.ts"), ...args], { env: { PATH: process.env.PATH, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: join(root, "output") } });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (part: string) => (out += part));
    const code = await new Promise((resolve) => child.on("close", resolve));
    return { code, out, output: readFileSync(join(root, "output"), "utf8"), build: buildOf(dir) };
  };
  const old = muni(t, day(20), "old", { published: true });
  assert.deepEqual(await run(muni(t, day(30), "new"), old), { code: 0, out: "Muni's timetable is new enough.\n", output: "note=\nkind=\n", build: "new" });
  const kept = await run(muni(t, day(10), "new"), old);
  assert.deepEqual([kept.code, kept.build], [0, "old"]);
  assert.match(kept.output, /^note=SFMTA's new file ends .*MUNI on\.\nkind=kept\n$/);
  assert.match(kept.out, /^::warning::SFMTA's new file ends/);
  put(old, "stations.json", "{");
  assert.match((await run(muni(t, day(10), "new"), old)).output, /^note=.*damaged.*\nkind=damaged\n$/);
  const stopped = await run(muni(t, day(3), "new"), old);
  assert.deepEqual([stopped.code, stopped.output, stopped.build], [1, "", "new"]);
  assert.match(stopped.out, /^::error::Muni's timetable online is damaged: stations\.json is damaged/);
  assert.equal((await run(muni(t, day(30), "new"), undefined, [])).code, 1);
});
