/** Runs the whole build offline on a made-up world of plausible size. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { build, buildNjt, SOURCES } from "../src/pipeline.ts";
import { publish, recover } from "../src/publish.ts";
import { parseAccept } from "../src/stats.ts";
import { checkNjtLines, NJT_CODES } from "../src/validate.ts";
import { at, pathGtfs, pathSource } from "./helpers.ts";
import { zip } from "./zips.ts";

const NOW = at("2027-01-04T08:00:00-05:00");
const csv = (header: string, rows: string[]) => [header, ...rows, ""].join("\n");
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const pad = (n: number) => String(n).padStart(2, "0");

interface World {
  /** Subway stations missing from the MTA dataset. */
  unlisted: number;
  /** Rail trips whose service has no dates, among all of them. */
  undated: number;
  subwayRoutes: string[];
  southLabel: string;
  /** Whether the feed has any Meadowlands event trains. */
  events: boolean;
  railTrips: number;
  /** The app's line codes that have trains, apart from the event line. */
  lines: string[];
  /** Codes whose trains run on other dates than the rest: January's, from the 4th to the 31st. */
  dates?: { codes: string[]; days: number[] };
}
const NORMAL: World = { unlisted: 0, undated: 0, subwayRoutes: ["1", "2"], southLabel: "Downtown", events: true, railTrips: 7000, lines: NJT_CODES.filter((c) => c !== "MRL") };

function sources(w: World): Record<string, Uint8Array> {
  // One station has a direction override (M18); its labels are copied from F15.
  const subway = range(496).map((i) => (i === 100 ? "M18" : `s${i}`));
  const lat = (i: number) => (40.6 + i / 5000).toFixed(4);
  const zipped = (files: Record<string, string>) => zip(Object.entries(files).map(([name, content]) => ({ name, content })));
  const subwayZip = zipped({
    "routes.txt": csv("route_id,route_short_name", w.subwayRoutes.map((r) => `${r},${r}`)),
    "trips.txt": csv("route_id,trip_id,service_id", w.subwayRoutes.flatMap((r) => range(5).map((i) => `${r},${r}-${i},W`))),
    "stops.txt": csv("stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station",
      subway.flatMap((s, i) => [`${s},${s},${lat(i)},-74,1,`, `${s}S,${s},${lat(i)},-74,,${s}`])),
    "stop_times.txt": csv("trip_id,stop_id,stop_sequence",
      w.subwayRoutes.flatMap((r) => range(5).flatMap((i) => subway.map((s, n) => `${r}-${i},${s}S,${n}`)))),
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nW,1,1,1,1,1,1,1,20270101,20270131\n",
  });
  // 165 stops: New York Penn, the two PATH cross-checks, and the rest. Every twentieth trip leaves Penn.
  const stops = [["NEW YORK PENN STATION", 40.75, -73.99], ["NEWARK PENN STATION", 40.7345, -74.164], ["HOBOKEN", 40.736, -74.029],
    ...range(162).map((i) => [`STOP ${i}`, 40.8 + i / 1000, -74.2])];
  const trips = range(w.railTrips);
  const route = (t: number) => (w.events && t === w.railTrips - 1 ? "MRL" : w.lines[t % w.lines.length]!);
  const njtZip = zipped({
    "routes.txt": csv("route_id,route_short_name,route_long_name,route_type,route_color", [...w.lines, "MRL"].map((r) => `${r},${r},Line,2,000000`)),
    "stops.txt": csv("stop_id,stop_name,stop_lat,stop_lon", stops.map((s, i) => `${i},${s.join(",")}`)),
    "trips.txt": csv("route_id,service_id,trip_id,trip_headsign,block_id", trips.map((t) => `${route(t)},${t < w.undated ? "none" : w.dates?.codes.includes(route(t)) ? "x" : "d"},${t},,1`)),
    "stop_times.txt": csv("trip_id,arrival_time,departure_time,stop_id,stop_sequence", trips.flatMap((t) => {
      // The trips from Penn are spread over the day, five minutes apart.
      const minutes = 9 * 60 + (t % 20 === 0 ? ((t / 20) % 100) * 5 : t % 720);
      const time = `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00`;
      const from = t % 20 === 0 ? 0 : 1 + (t % 164);
      return [`${t},${time},${time},${from},1`, `${t},23:00:00,23:00:00,${from === 0 ? 1 : 0},2`];
    })),
    "calendar_dates.txt": csv("service_id,date,exception_type", [
      ...range(28).map((i) => `d,202701${pad(i + 4)},1`),
      ...(w.dates?.days ?? []).map((d) => `x,202701${pad(d)},1`),
    ]),
  });
  const mta = subway.slice(w.unlisted).map((id, i) => ({
    gtfs_stop_id: id, complex_id: i < 60 ? `c${i >> 1}` : id, borough: "M", north_direction_label: "Uptown", south_direction_label: w.southLabel,
  }));
  mta.push({ gtfs_stop_id: "F15", complex_id: "F15", borough: "M", north_direction_label: "Uptown", south_direction_label: "Brooklyn" });
  const json = (v: unknown) => Buffer.from(JSON.stringify(v));
  return { [SOURCES.subway]: subwayZip, [SOURCES.njt]: njtZip, [SOURCES.pathGtfs]: zipped(pathGtfs()), [SOURCES.mtaStations]: json(mta) };
}

const dir = mkdtempSync(join(tmpdir(), "train-data-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const out = join(dir, "dist-data");
const built = join(dir, "dist-built");
const warnings: string[] = [];
const options = (world: Partial<World>, accept: string[], only: string[]) => {
  const files = sources({ ...NORMAL, ...world });
  return {
    now: NOW,
    accept: parseAccept(accept.length ? [`--accept=${accept.join(",")}`] : []),
    log: () => {},
    warn: (m: string) => warnings.push(m),
    download: async (url: string) => {
      assert.ok(only.includes(url), `this build may not download ${url}`);
      return files[url]!;
    },
  };
};
const run = (world: Partial<World> = {}, accept: string[] = []) =>
  build({ out, ...options(world, accept, [SOURCES.subway, SOURCES.pathGtfs, SOURCES.mtaStations]) });
const runNjt = (world: Partial<World> = {}, accept: string[] = []) =>
  buildNjt({ out: built, committed: out, ...options(world, accept, [SOURCES.njt]) });
const stationsJson = () => readFileSync(join(out, "stations.json"), "utf8");
const rows = (folder: string) => readFileSync(join(folder, "stations.json"), "utf8").split("\n").slice(1, -2).map((r) => r.replace(/,$/, ""));

test("a first build needs no-baseline to be accepted", async () => {
  assert.equal(pathSource().stations.length, 13);
  await assert.rejects(run(), /--accept=no-baseline/);
  assert.equal(existsSync(out), false);
  await assert.rejects(run({}, ["subway.route.2=0"]), /no-baseline/);
  await run({}, ["no-baseline"]);
  await run();
  const m18 = (JSON.parse(stationsJson()).stations as { id: string; routeDirections?: unknown }[]).find((s) => s.id === "subway:M18")!;
  assert.deepEqual(m18.routeDirections, { M: { N: "Uptown", S: "Brooklyn" } });
});

test("a lost route fails, keeps the old files, and only its own name accepts it", async () => {
  const before = stationsJson();
  const lost = { subwayRoutes: ["1"] };
  await assert.rejects(run(lost), /subway\.route\.2: .*gone/);
  // Accepting the route alone leaves the other falls; the command offered then covers all of them.
  let command = "";
  await assert.rejects(run(lost, ["subway.route.2=0"]), (e: Error) => {
    command = /--accept=(\S+)/.exec(e.message)![1];
    return /subway\.stopTimes/.test(e.message) && !/  subway\.route\.2:/.test(e.message);
  });
  assert.match(command, /subway\.route\.2=0/);
  assert.equal(stationsJson(), before);
});

test("the baseline survives a build stopped between the two renames", async () => {
  renameSync(out, `${out}.old`);
  await assert.rejects(run({ subwayRoutes: ["1"] }), /subway\.route\.2/);
  assert.equal(existsSync(join(out, "stats.json")), true);
});

test("the NJ Transit build joins the committed stations, in its own folder", async () => {
  const before = stationsJson();
  warnings.length = 0;
  await runNjt();
  assert.ok(warnings.some((w) => /no earlier NJ Transit build/.test(w)));
  assert.equal(stationsJson(), before);
  assert.equal(before.includes("njt:"), false);
  assert.equal(existsSync(join(out, "njt")), false);
  // The committed rows come first and are unchanged; NJ Transit's follow.
  const all = rows(built);
  assert.deepEqual(all.slice(0, rows(out).length), rows(out));
  assert.equal(all.length - rows(out).length, 165);
  assert.ok(existsSync(join(built, "njt/index.json")) && existsSync(join(built, "njt/stations/0.json")));
});

test("over 1% of rail trips without dates fails, less warns", async () => {
  await assert.rejects(runNjt({ undated: 71 }), /71 of 7000 NJ Transit rail trips/);
  await runNjt({ undated: 70 });
  assert.ok(warnings.some((w) => /70 of 7000/.test(w)));
});

test("a fall in NJ Transit is refused, keeps the old files, and can be accepted", async () => {
  await runNjt();
  const before = readFileSync(join(built, "njt/index.json"), "utf8");
  const fewer = { railTrips: 6100 };
  await assert.rejects(runNjt(fewer), /npm run build:njt .*--accept=\S*njt\.weekdayDepartures/s);
  assert.equal(readFileSync(join(built, "njt/index.json"), "utf8"), before);
  await runNjt(fewer, ["njt.weekdayDepartures=6000", "njt.weekendDepartures=6000"]);
});

/** With nothing to compare with, only this stands between a lost line and the riders. */
test("every route code of the app's table must have its trains", async () => {
  rmSync(built, { recursive: true, force: true });
  const without = (...codes: string[]) => ({ lines: NORMAL.lines.filter((c) => !codes.includes(c)) });
  // Also each half of a line that two codes share.
  for (const code of ["NEC", "NJCL", "NJCLL", "BNTN", "BNTNM"]) {
    await assert.rejects(runNjt(without(code)), new RegExp(`under 5 trains a weekday on: [^,]+ \\(${code}, 0\\)$`));
  }
  await assert.rejects(runNjt(without("PASC", "PRIN")), /Pascack Valley Line \(PASC, 0\), Princeton Shuttle \(PRIN, 0\)/);
  assert.equal(existsSync(built), false);
  await runNjt({ events: false });
  assert.ok(warnings.some((w) => /Meadowlands Rail Line \(runs for events only\)/.test(w)), warnings.join("\n"));
});

test("a code needs five trains a weekday", () => {
  const all = (weekday: number) => Object.fromEntries(NJT_CODES.map((c) => [c, { weekday: c === "NEC" ? weekday : 20 }]));
  assert.equal(checkNjtLines(all(5)), undefined);
  assert.throws(() => checkNjtLines(all(1)), /Northeast Corridor \(NEC, 1\)/);
  assert.throws(() => checkNjtLines(all(4.9)), /NEC/);
});

/** NOW is Monday 4 January: the next 7 days end on Sunday the 10th. */
test("a line missing only for the next days is caught, whatever its average", async () => {
  const from = (first: number) => range(32 - first).map((i) => first + i);
  await assert.rejects(runNjt({ dates: { codes: ["NEC"], days: from(11) } }), /no trains in the next 7 days on: Northeast Corridor \(NEC\)$/);
  warnings.length = 0;
  await runNjt({ dates: { codes: ["BNTN"], days: from(9) } });
  assert.ok(warnings.some((w) => /no trains on any weekday of the next 7 days on: Montclair-Boonton Line \(BNTN\)/.test(w)), warnings.join("\n"));
  // Missing on one weekday, as on a holiday, is normal.
  warnings.length = 0;
  await runNjt({ dates: { codes: ["BNTN"], days: from(5) } });
  assert.equal(warnings.some((w) => /next 7 days/.test(w)), false, warnings.join("\n"));
});

/** How a fresh publishing machine gets its baseline: the folder, holding the last build's figures and nothing else. */
test("a folder with only njt-stats.json is compared with and filled", async () => {
  await runNjt();
  const stats = readFileSync(join(built, "njt-stats.json"), "utf8");
  rmSync(built, { recursive: true });
  mkdirSync(built);
  writeFileSync(join(built, "njt-stats.json"), stats);
  await assert.rejects(runNjt({ railTrips: 6100 }), /njt\.weekdayDepartures/);
  assert.equal(existsSync(join(built, "stations.json")), false);
  warnings.length = 0;
  await runNjt();
  assert.equal(warnings.some((w) => /no earlier NJ Transit build/.test(w)), false);
  assert.ok(existsSync(join(built, "stations.json")) && existsSync(join(built, "njt/index.json")));
});

test("a timetable too small to be real fails even with nothing to compare with", async () => {
  rmSync(built, { recursive: true });
  await assert.rejects(runNjt({ railTrips: 2000 }), /weekdayDepartures 2000, expected at least 6000/);
  await assert.rejects(runNjt({ lines: NJT_CODES.slice(0, 8) }), /routes \d+, expected at least 10/);
  assert.equal(existsSync(built), false);
});

/** Nothing may ask PATH's live feed before the owner has decided. */
test("no build asks for PATH's live data", () => {
  assert.deepEqual(Object.values(SOURCES).filter((url) => /panynj|ridepath/i.test(url)), []);
});

test("an unreachable PATH file only warns; a station missing from the table fails", async () => {
  const stops = pathGtfs()["stops.txt"]!;
  const files = sources(NORMAL);
  const only = [SOURCES.subway, SOURCES.pathGtfs, SOURCES.mtaStations];
  const withPath = (bytes: () => Uint8Array) =>
    build({ out, ...options({}, [], only), download: async (url) => (url === SOURCES.pathGtfs ? bytes() : files[url]!) });
  warnings.length = 0;
  await withPath(() => {
    throw new Error("HTTP 503");
  });
  assert.ok(warnings.some((w) => /PATH station names not checked: HTTP 503/.test(w)), warnings.join("\n"));
  const grown = zip([{ name: "stops.txt", content: `${stops}91,New Station,40.7,-74,1,\n` }]);
  await assert.rejects(withPath(() => grown), /missing from path-stations\.json: "New Station"/);
});

test("the MTA checks are part of the build", async () => {
  await assert.rejects(run({ unlisted: 6 }), /6 subway stations are not in the MTA/);
  await assert.rejects(run({ southLabel: "Queens" }), /labelled "Queens" but never goes there/);
});

test("a second build cannot write while one is writing", async () => {
  mkdirSync(`${out}.lock`);
  await assert.rejects(run(), /Another build is writing/);
  assert.equal(existsSync(`${out}.lock`), true);
  rmSync(`${out}.lock`, { recursive: true });
  await run();
  assert.equal(existsSync(`${out}.lock`), false);
  await assert.rejects(run({ subwayRoutes: ["1"] }), /subway\.route\.2/);
  assert.equal(existsSync(`${out}.lock`), false);
});

test("the old build is moved aside, not deleted, until the new one is in place", async () => {
  const [here, next] = [join(dir, "p"), join(dir, "p.tmp")];
  for (const [d, content] of [[here, "old"], [next, "new"]]) {
    mkdirSync(d);
    writeFileSync(join(d, "f"), content);
  }
  const stopped = (async (from: string, to: string) => {
    if (from === next) throw new Error("stopped here");
    await rename(from, to);
  }) as typeof rename;
  await assert.rejects(publish(next, here, stopped), /stopped here/);
  assert.equal(readFileSync(join(`${here}.old`, "f"), "utf8"), "old");
  await recover(here);
  assert.equal(readFileSync(join(here, "f"), "utf8"), "old");
});

test("a feed with no event trains builds, with a warning", async () => {
  await runNjt();
  warnings.length = 0;
  await runNjt({ events: false });
  assert.ok(warnings.some((w) => /njt\.route\.MRL: gone \(runs for events only\)/.test(w)), warnings.join("\n"));
});
