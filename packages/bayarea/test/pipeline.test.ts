/** Runs the whole build offline on a MADE-UP Bay Area of plausible size. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { zip } from "@train-time/data/test-zips";
import { build, parseArguments, readUpTo, SOURCES } from "../scripts/build.ts";
import type { BayAreaSystem, TimetableIndex } from "../src/timetable.ts";
import { pacific } from "./helpers.ts";
import { csv } from "./made-up-muni.ts";

const NOW = pacific("2027-02-01T08:00:00"); // after the Caltrain holiday that the build corrects
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00`;

interface Place { id: string; stop: string; name: string; parent: boolean }
interface Line { route: string; name: string; way: 0 | 1; direction: string; places: Place[]; trips: number; weekdaysOnly?: boolean;
  /** Before the names of its services, if they are its own. */ own?: string }
/** `lost` names trips to leave out: "Red-N e" is that route at weekends, "Red-N w 20270209" on one weekday. */
interface Feed { places: Place[]; lines: Line[]; type: number; firstTrip: number; dates: [string, string]; color?: string; lost?: string; exceptions?: string[] }

/** Every trip calls at all places of its line in order, two minutes apart. They run from 05:00 to 20:00, on weekdays (w) and weekends (e). */
function feed({ places, lines, type, firstTrip, dates, color = "000000", lost, exceptions = [] }: Feed): Uint8Array {
  const [lostName, lostKind, lostDay] = lost?.split(" ") ?? [];
  const trips = lines.flatMap((line) => ["w", "e", ...(lostDay ? ["without"] : [])].flatMap((service) => (lost === `${line.name} ${service}` || (line.weekdaysOnly && service === "e") || (service === "without" && lostName === line.name) ? [] : range(line.trips).map((t) => ({ line, service, at: 300 + Math.floor((t * 900) / line.trips) })))))
    .map((t, i) => ({ ...t, id: firstTrip + i }));
  const routes = [...new Map(lines.map((l) => [l.route, l.name]))];
  const at = (i: number) => {
    // Where the build expects the shared stations. The others are in a row far from them.
    const [lat, lon] = [[37.7928, -122.397], [37.7892, -122.4016], [37.7846, -122.4073], [37.7794, -122.4138], [37.7217, -122.4475], [37.6002, -122.3868]][i] ?? [37 + i / 500, -122];
    return `${lat},${lon}`;
  };
  const files = {
    "routes.txt": csv("route_id,route_short_name,route_type,route_color,route_text_color", routes.map(([id, name]) => `${id},${name},${type},${color},FFFFFF`)),
    "directions.txt": csv("route_id,direction_id,direction", lines.map((l) => `${l.route},${l.way},${l.direction}`)),
    "stops.txt": csv("stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,parent_station,platform_code", places.flatMap((p, i) => [
      ...(p.parent ? [`${p.id},,${p.name},${at(i)},1,,`] : []),
      `${p.stop},${type === 0 ? Number(p.stop) + 10_000 : ""},${p.name},${at(i)},0,${p.parent ? p.id : ""},1`,
    ])),
    "trips.txt": csv("route_id,service_id,trip_id,trip_headsign,direction_id", trips.map((t) => `${t.line.route},${t.line.own ?? ""}${t.service},${t.id},,${t.line.way}`)),
    "stop_times.txt": csv("trip_id,departure_time,stop_id,stop_sequence", trips.flatMap((t) => t.line.places.map((p, i) => `${t.id},${clock(t.at + i * 2)},${p.stop},${i}`))),
    "calendar.txt": csv("service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date", ["", ...new Set(lines.flatMap((l) => l.own ?? []))].flatMap((own) => [`${own}w,1,1,1,1,1,0,0,${dates.join(",")}`, `${own}e,0,0,0,0,0,1,1,${dates.join(",")}`])),
    "calendar_dates.txt": csv("service_id,date,exception_type,holiday_name", lostDay ? [`${lostKind},${lostDay},2,`, `without,${lostDay},1,`] : exceptions),
  };
  return zip(Object.entries(files).map(([name, content]) => ({ name, content })));
}

const SHARED = ["Embarcadero", "Montgomery", "Powell", "Civic Center", "Balboa Park"];
const CODES = ["EMBR", "MONT", "POWL", "CIVC", "BALB", "MLBR"];
const named = (list: string[], n: number, make: (i: number) => Omit<Place, "name">) => range(n).map((i) => ({ ...make(i), name: list[i] ?? `Stop ${i}` }));

function bart(firstTrip: number, dates: [string, string], { lost, badId, trips = 40, letter = "", exceptions }: { exceptions?: string[]; letter?: string; lost?: string; badId?: boolean; trips?: number } = {}) {
  const id = (i: number) => CODES[i] ?? (badId && i === 9 ? "../../x" : `B${i}`);
  const places = named([...SHARED, "Millbrae"], 51, (i) => ({ id: id(i), stop: `${CODES[i] ?? `B${i}`}-1`, parent: true }));
  const lines = ["Yellow", "Orange", "Green", "Red", "Blue", "Grey"].flatMap((color) => (["N", "S"] as const).map((way): Line => (
    { route: `${color}-${way}`, name: `${letter}${color}-${way}`, way: 0, direction: way === "N" ? "North" : "South", places, trips, ...(exceptions && color === "Grey" && { own: "air-" }) })));
  return feed({ places, lines, type: 1, firstTrip, dates, lost, exceptions });
}
function caltrain(lost?: string, last = "20270601") {
  // Place 5 is at Millbrae. The big station that the build counts at is another one.
  const places = named(["C0", "C1", "C2", "San Jose Diridon Station", "C4", "Millbrae Station"], 30, (i) => ({ id: `c${i}`, stop: `${70_000 + i}`, parent: true }));
  const lines = ["Local Weekday", "Limited", "Express", "South County"].flatMap((name) => ([0, 1] as const).map((way): Line => (
    // Only the South County trains serve the last ten stations, on weekdays.
    { route: name, name, way, direction: ["North", "South"][way]!, places: name === "South County" ? places : places.slice(0, 20), trips: 20, weekdaysOnly: name === "South County" })));
  return feed({ places, lines, type: 2, firstTrip: 1, dates: ["20270101", last], lost });
}
function muni({ stops = 200, last = "20270401", trips = 45, color, lost, thin }: { thin?: boolean; stops?: number; last?: string; trips?: number; color?: string; lost?: string } = {}) {
  const places = named(SHARED.map((n) => `Metro ${n} Station`), stops, (i) => ({ id: `${i}`, stop: `${1000 + i}`, parent: false }));
  // Each line has the shared stations, and some stops of its own.
  const lines = ["F", "J", "K", "L", "M", "N", "CA", "PH", "PM", "T"].flatMap((name, l) => ([0, 1] as const).map((way): Line => (
    { route: name, name, way, direction: (name === "T" ? ["NORTH", "SOUTH"] : ["Outbound", "Inbound"])[way]!, places: places.filter((_, i) => (i < 5 && !(thin && i === 0 && l)) || i % 10 === l), trips })));
  return feed({ places, lines, type: 0, firstTrip: 1, dates: ["20270101", last], color, lost });
}

const PAGE_FILE = "/sites/default/files/google_transit_now.zip";
const FEEDS: Record<string, Uint8Array> = {
  [SOURCES.bartPage]: Buffer.from(`<a href="${PAGE_FILE}">`), [`https://www.bart.gov${PAGE_FILE}`]: bart(1, ["20270101", "20270310"]),
  [SOURCES.bartNewest]: bart(5001, ["20270301", "20270801"]), [SOURCES.caltrain]: caltrain(), [SOURCES.muni]: muni(),
};

const out = mkdtempSync(join(tmpdir(), "bayarea-"));
after(() => rmSync(out, { recursive: true }));
const logs: string[] = [];
const run = (changes: Record<string, Uint8Array> = {}, { accept = [], now = NOW, systems = ["bart", "caltrain", "muni"] }: { accept?: string[]; now?: number; systems?: BayAreaSystem[] } = {}) => build({
  systems, folder: (system) => join(out, system), accept: new Set(accept), now, log: (m) => logs.push(m),
  download: async (url) => ({ ...FEEDS, ...changes })[url] ?? Promise.reject(new Error(`Nothing at ${url}`)),
});
const read = (path: string) => readFileSync(join(out, path), "utf8");
const all = () => (["bart", "caltrain", "muni"].flatMap((s) => ["index.json", "stations.json", "stats.json"].map((f) => read(`${s}/${f}`))));

test("the first build of files that are kept needs somebody's word that nothing is there to compare with", async () => {
  await assert.rejects(run(), /bart\.no-baseline[^]*caltrain\.no-baseline/);
  assert.ok(!existsSync(join(out, "bart")) && existsSync(join(out, "muni"))); // Muni's are never kept
  await run({}, { accept: ["bart.no-baseline", "caltrain.no-baseline"] });
  const count = (system: string) => JSON.parse(read(`${system}/stations.json`)).stations.length;
  assert.ok(["bart", "caltrain", "muni"].every((system) => !read(`${system}/stats.json`).includes("holiday"))); // each holiday is different
  assert.deepEqual(["bart", "caltrain", "muni"].map(count), [50, 29, 190]); // nothing leaves from the last ones
  for (const [system, words] of [["bart", "Bay Area Rapid Transit"], ["caltrain", "Peninsula Corridor"], ["muni", "Reproduced with permission granted by the City and County of San Francisco"]]) {
    assert.ok(read(`${system}/NOTICE.md`).includes(words!));
  }
});

test("the current BART timetable and the next one are joined at the day the next begins", () => {
  const index = JSON.parse(read("bart/index.json"));
  assert.deepEqual([index.firstDate, index.lastDate], ["20270125", "20270801"]);
  assert.notDeepEqual(index.dates["20270226"], index.dates["20270301"]);
  assert.deepEqual(index.dates["20270310"], index.dates["20270401"]);
});

test("a BART timetable that has ended is not even read", async () => {
  await run({ [`https://www.bart.gov${PAGE_FILE}`]: bart(1, ["20260801", "20270124"], { letter: "OLD " }), [SOURCES.bartNewest]: bart(5001, ["20270125", "20270801"]) }, { systems: ["bart"] });
});

test("BART's line to Oakland Airport follows the others on holidays, and other days on which only some lines change are named", async () => {
  // Presidents' Day is 15 February.
  const weekendOn = (own: string, date: string) => [`${own}w,${date},2,`, `${own}e,${date},1,`];
  const exceptions = [...weekendOn("", "20270215"), ...weekendOn("", "20270210"), ...weekendOn("air-", "20270217"), ...weekendOn("", "20270201"), ...weekendOn("", "20270129")];
  // On Memorial Day the airport line has the weekend's trains, but the usual ones too.
  const next = bart(5001, ["20270301", "20270801"], { exceptions: [...weekendOn("", "20270531"), "air-e,20270531,1,", ...weekendOn("air-", "20270705")] });
  logs.length = 0;
  await run({ [`https://www.bart.gov${PAGE_FILE}`]: bart(1, ["20270101", "20270310"], { exceptions }), [SOURCES.bartNewest]: next }, { systems: ["bart"] });
  const { dates } = JSON.parse(read("bart/index.json"));
  assert.deepEqual(dates["20270215"], dates["20270214"]);
  assert.notDeepEqual(dates["20270216"], dates["20270214"]);
  assert.deepEqual(logs.filter((m) => m.includes("Warning: on")).map((m) => m.slice(2)), [
    "Warning: on 20270201, Blue, Green, Orange, Red, Yellow have a weekend's timetable, but OAK a usual weekday's. Compare with the agency's holiday page",
    "Warning: on 20270210, Blue, Green, Orange, Red, Yellow have a weekend's timetable, but OAK a usual weekday's. Compare with the agency's holiday page",
    "Warning: on 20270217, OAK have a weekend's timetable, but Blue, Green, Orange, Red, Yellow a usual weekday's. Compare with the agency's holiday page",
    // One warning for each day.
    "Warning: on 20270705, OAK have a weekend's timetable, but Blue, Green, Orange, Red, Yellow a usual weekday's. Compare with the agency's holiday page",
    "Warning: on the holiday 20270531, OAK have trains of a usual weekday, but Blue, Green, Orange, Red, Yellow none. Compare with the agency's holiday page",
  ]);
  // Not for a holiday that is over.
  logs.length = 0;
  const past = bart(1, ["20270101", "20270310"], { exceptions: [...weekendOn("", "20270215"), "air-e,20270215,1,"] });
  for (const now of [NOW + 14 * 86_400, NOW + 15 * 86_400]) await run({ [`https://www.bart.gov${PAGE_FILE}`]: past }, { systems: ["bart"], now });
  assert.equal(logs.filter((m) => m.includes("on the holiday 20270215")).length, 1);
  await run();
});

test("a later build passes against the last one, and warns when a timetable is about to end", async () => {
  await run();
  assert.ok(!logs.at(-1)!.includes("ends in"));
  // This made-up BART never changes its timetable on holidays.
  assert.ok(logs.some((m) => m.startsWith("  Warning: 20270531 is a holiday, but has a usual weekday's timetable")));
  await run({}, { now: NOW + 40 * 86_400 });
  assert.match(logs.at(-1)!, /Warning: this timetable ends in 19 days/);
  await run();
  for (const [last, words] of [["20270203", "in 2 days"], ["20270202", "tomorrow"], ["20270201", "today"]]) {
    await run({ [SOURCES.muni]: muni({ last }) }, { systems: ["muni"], accept: ["muni.short", "muni.lastDate"] });
    assert.equal(logs.at(-1), `  Warning: this timetable ends ${words}`);
  }
  await run();
});

test("a build with far less is refused, and leaves the files as they were", async () => {
  const before = all();
  const refused = async (changes: Record<string, Uint8Array>, message: RegExp, systems: BayAreaSystem[]) => {
    await assert.rejects(run(changes, { systems }), message);
    assert.deepEqual(all(), before);
  };
  await refused({ [SOURCES.muni]: muni({ stops: 195 }) }, /--only=muni --accept=muni\.stations/, ["muni"]);
  await refused({ [SOURCES.muni]: muni({ stops: 90 }) }, /stations, expected/, ["muni"]);
  await refused({ [SOURCES.muni]: muni({ color: "" }) }, /no colour/, ["muni"]);
  await refused({ [SOURCES.muni]: muni({ last: "20270131" }) }, /covers/, ["muni"]);
  await refused({ [SOURCES.muni]: muni({ thin: true }) }, /only 90 departures from Embarcadero/, ["muni"]);
  await refused({ [SOURCES.muni]: Buffer.from("<html>") }, /zip/, ["muni"]);
  // Half of the trains of every line.
  await refused({ [SOURCES.bartNewest]: bart(5001, ["20270301", "20270801"], { trips: 19 }) }, /expected 30 or more/, ["bart"]);
  assert.ok(!existsSync(join(out, "muni.tmp")) && !existsSync(join(out, "muni.lock")));
});

test("one line lost in one direction, on one kind of day, in one of BART's files, is refused also without an earlier build", async () => {
  const kept = join(out, "kept");
  mkdirSync(kept);
  for (const system of ["bart", "caltrain", "muni"]) renameSync(join(out, system), join(kept, system));
  const accept = ["bart.no-baseline", "caltrain.no-baseline"];
  const lost = async (url: string, bytes: Uint8Array, system: BayAreaSystem, message: RegExp) => assert.rejects(run({ [url]: bytes }, { systems: [system], accept }), message);
  await lost(SOURCES.bartNewest, bart(5001, ["20270301", "20270801"], { lost: "Red-N e" }), "bart", /feed 2 has 0 trips for Red North on 20270306 \(saturday\)/);
  await lost(`https://www.bart.gov${PAGE_FILE}`, bart(1, ["20270101", "20270310"], { lost: "Grey-S w" }), "bart", /feed 1 has 0 trips for OAK South on 20270125 \(weekday\)/);
  await lost(SOURCES.caltrain, caltrain("Express w"), "caltrain", /0 trips for Express Northbound on 20270125 \(weekday\)/);
  await lost(SOURCES.muni, muni({ lost: "T e" }), "muni", /0 trips for T Northbound on 20270130 \(saturday\)/);
  // On a single day.
  await lost(SOURCES.caltrain, caltrain("Express w 20270209"), "caltrain", /0 trips for Express Northbound on 20270209 \(weekday\)/);
  await lost(SOURCES.muni, muni({ lost: "T w 20270209" }), "muni", /0 trips for T Northbound on 20270209 \(weekday\)/);
  // Presidents' Day: Caltrain may run other trains then, Muni no fewer lines.
  await run({ [SOURCES.caltrain]: caltrain("Express w 20270215") }, { systems: ["caltrain"], accept });
  await lost(SOURCES.muni, muni({ lost: "T w 20270215" }), "muni", /0 trips for T Northbound on 20270215 \(holiday\)/);
  rmSync(join(out, "caltrain"), { recursive: true });
  for (const system of ["bart", "caltrain", "muni"]) renameSync(join(kept, system), join(out, system));
});

test("with acceptEnding a Muni file that ends within days, or has ended, is built all the same, with a loud warning", async () => {
  const kept = join(out, "muni-kept");
  renameSync(join(out, "muni"), kept);
  const buildAt = (last: string, now = NOW, more = {}) => build({
    systems: ["muni"], folder: (system) => join(out, system), accept: new Set(), acceptEnding: true, now, log: (m) => logs.push(m),
    download: async () => muni({ last, ...more }),
  });
  for (const [last, words] of [["20270203", "IS ABOUT TO END"], ["20270201", "IS ABOUT TO END"], ["20270131", "HAS ENDED"], ["20270115", "HAS ENDED"]] as const) {
    logs.length = 0;
    await buildAt(last);
    assert.equal(logs.filter((m) => m.includes("WARNING")).length, 1);
    assert.ok(logs.at(-1)!.startsWith(`  WARNING: MUNI'S TIMETABLE ${words}: its last day is ${last}. Built all the same because of --accept-ending.`), logs.at(-1));
    const index = JSON.parse(read("muni/index.json")) as TimetableIndex;
    // The app says that a timetable has ended if its index does.
    assert.deepEqual([index.lastDate, index.stations.length], [last, 190]);
    rmSync(join(out, "muni"), { recursive: true });
  }
  // With months left it changes nothing, and neither does it for what else is wrong.
  logs.length = 0;
  await buildAt("20270401");
  assert.ok(!logs.join().includes("WARNING"));
  assert.equal(JSON.parse(read("muni/index.json")).firstDate, "20270125");
  rmSync(join(out, "muni"), { recursive: true });
  await assert.rejects(buildAt("20270115", NOW, { lost: "T e" }), /0 trips for T Northbound/);
  await assert.rejects(buildAt("20270115", NOW, { stops: 90 }), /stations, expected/);
  await assert.rejects(run({ [SOURCES.caltrain]: caltrain(undefined, "20270120") }, { systems: ["caltrain"] }), /caltrain: the timetable has no trains in the last week or later: it has ended/);
  await assert.rejects(run({ [`https://www.bart.gov${PAGE_FILE}`]: bart(1, ["20260801", "20270110"]), [SOURCES.bartNewest]: bart(5001, ["20270111", "20270120"]) }, { systems: ["bart"] }), /it has ended/);
  // The others are refused as before.
  await assert.rejects(build({ systems: ["caltrain"], folder: (system) => join(out, system), accept: new Set(), acceptEnding: true, now: NOW, log: () => {}, download: async () => caltrain(undefined, "20270131") }), /covers/);
  renameSync(kept, join(out, "muni"));
});

test("a Muni file that ends within days is refused when there is nothing to compare with", async () => {
  const kept = join(out, "muni-kept");
  renameSync(join(out, "muni"), kept);
  await assert.rejects(run({ [SOURCES.muni]: muni({ last: "20270203" }) }, { systems: ["muni"] }), /muni\.short: it ends on 20270203.*or publish without Muni[^]*--accept=muni\.short/);
  await run({ [SOURCES.muni]: muni({ last: "20270204" }) }, { systems: ["muni"] });
  rmSync(join(out, "muni"), { recursive: true });
  renameSync(kept, join(out, "muni"));
});

test("a timetable can be built until its last day, also a Sunday, when stations with weekday trains only have none", async () => {
  const last = pacific("2027-05-30T12:00:00", -7);
  await run({ [SOURCES.caltrain]: caltrain(undefined, "20270530") }, { systems: ["caltrain"], now: last, accept: ["caltrain.lastDate"] });
  assert.equal(JSON.parse(read("caltrain/stations.json")).stations.length, 29);
  await assert.rejects(run({ [SOURCES.caltrain]: caltrain(undefined, "20270530") }, { systems: ["caltrain"], now: last + 86_400 }), /covers/);
  await run({}, { systems: ["caltrain"] });
});

test("a problem with one agency does not hold up the others, and is still reported", async () => {
  const build = (system: string) => JSON.parse(read(`${system}/index.json`)).generatedAt;
  await run();
  const old = build("bart");
  await assert.rejects(run({ [SOURCES.bartPage]: Buffer.from("<html>") }, { now: NOW + 86_400 }), /^Error: bart: .*layout[^\n]*$/);
  assert.equal(build("bart"), old);
  assert.ok(build("caltrain") > old && build("muni") > old);
});

test("a station ID that could leave the folder stops the build", async () => {
  await assert.rejects(run({ [SOURCES.bartNewest]: bart(5001, ["20270301", "20270801"], { badId: true }) }, { systems: ["bart"] }), /Bad station ID/);
});

test("an incomplete or damaged stats.json is not taken as something to compare with", async () => {
  const good = JSON.parse(read("bart/stats.json"));
  const { lines: _, ...noLines } = good;
  for (const bad of ["{}", "", "[]", JSON.stringify(noLines), JSON.stringify({ ...good, lines: {} }), JSON.stringify({ ...good, stations: null }), JSON.stringify({ ...good, departures: { weekday: "1" } })]) {
    writeFileSync(join(out, "bart/stats.json"), bad);
    await assert.rejects(run({}, { systems: ["bart"] }), /no-baseline/, bad);
  }
  writeFileSync(join(out, "bart/stats.json"), JSON.stringify(good));
  await run({}, { systems: ["bart"] });
});

test("two builds do not mix, and one that was cut off is recovered from", async () => {
  mkdirSync(join(out, "bart.lock"));
  await assert.rejects(run({}, { systems: ["bart"] }), /Another build/);
  rmSync(join(out, "bart.lock"), { recursive: true });
  renameSync(join(out, "bart"), join(out, "bart.old")); // stopped between the two renames
  await run({}, { systems: ["bart"] }); // the old figures are found
  assert.ok(existsSync(join(out, "bart/index.json")) && !existsSync(join(out, "bart.old")));
});

test("unknown options are refused", () => {
  assert.deepEqual(parseArguments([]), { only: ["bart", "caltrain", "muni"], accept: new Set() });
  assert.deepEqual(parseArguments(["--only=muni", "--out=x/y", "--accept=a,b"]), { only: ["muni"], accept: new Set(["a", "b"]), out: "x/y" });
  assert.deepEqual(parseArguments(["--accept-ending", "--only=muni"]), { only: ["muni"], accept: new Set(), acceptEnding: true });
  for (const bad of ["--accept-ending=x", "--only=bus", "--only", "--accept", "--acept=x", "muni", "-h"]) assert.throws(() => parseArguments([bad]), /Unknown/, bad);
});

test("the command itself builds a Muni file that is about to end only with --accept-ending (made up)", () => {
  const folder = join(out, "command");
  mkdirSync(folder);
  writeFileSync(join(folder, "muni.zip"), muni({ last: "20270202" }));
  // Its own clock and downloads are replaced, so nothing is sent.
  const setup = `import { readFileSync } from "node:fs";
    Date.now = () => ${NOW * 1000};
    globalThis.fetch = async (url) => {
      if (String(url) !== ${JSON.stringify(SOURCES.muni)}) throw new Error("Not made up: " + url);
      return new Response(readFileSync(${JSON.stringify(join(folder, "muni.zip"))}));
    };`;
  const command = (...options: string[]) => spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(setup)}`, fileURLToPath(new URL("../scripts/refresh.ts", import.meta.url)), "--only=muni", `--out=${folder}`, ...options,
  ], { encoding: "utf8", timeout: 60_000 });

  const refused = command();
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /muni\.short: it ends on 20270202/);
  assert.ok(!existsSync(join(folder, "muni")));

  const built = command("--accept-ending");
  assert.equal(built.status, 0, built.stderr);
  assert.match(built.stdout, /WARNING: MUNI'S TIMETABLE IS ABOUT TO END: its last day is 20270202/);
  assert.equal(JSON.parse(readFileSync(join(folder, "muni/index.json"), "utf8")).lastDate, "20270202");
});

test("a download that is too large is cut off", async () => {
  assert.equal((await readUpTo(new Response("12345"), 5)).length, 5);
  await assert.rejects(readUpTo(new Response("123456"), 5), /more than 5/);
});
