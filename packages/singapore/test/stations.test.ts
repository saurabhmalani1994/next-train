import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { StationsFile } from "@train-time/shared";
import { stationName } from "../src/index.ts";
import { RAIL_STATIONS } from "../src/rail-network.ts";
import { buildBus, buildRail, busStopNames, LIMITS, unzipEntry, validate } from "../scripts/build.ts";
import { fixtureBytes, fixtureText } from "./helpers.ts";

const committed = JSON.parse(readFileSync(new URL("../data/stations-sg.json", import.meta.url), "utf8")) as StationsFile;
const exits = fixtureText("mrt-exits.geojson");
const names = busStopNames(unzipEntry(fixtureBytes("bus-stops.zip"), ".dbf"));
const file = (): StationsFile =>
  ({ version: 1, generatedAt: "2026-12-27T00:00:00Z", stations: [...buildRail(exits), ...buildBus(fixtureText("bus-stops.geojson"), names)] });
const SMALL = { ...LIMITS, minBus: 10, maxBus: 20, minServices: 3 };

test("the committed file is valid", () => {
  validate(committed);
  const at = (id: string) => committed.stations.find((s) => s.id === id)!;
  assert.equal(at("sgbus:83139").name, "Aft Joo Chiat Pl");
  // Checked against the BusStops sample in LTA's documentation.
  assert.ok(Math.abs(at("sgbus:01012").lat - 1.29685) < 0.001 && Math.abs(at("sgbus:01012").lon - 103.85254) < 0.001);
});

const metres = (a: { lat: number; lon: number }, lat: number, lon: number) => Math.hypot(a.lat - lat, a.lon - lon) * 111_320;

test("the committed file agrees with LTA's files on every station's name, place and lines", () => {
  const rail = committed.stations.filter((s) => s.system === "sgrail");
  assert.deepEqual(rail.map((s) => [s.id, s.name, s.routes]), RAIL_STATIONS.map((s) => [`sgrail:${s.id}`, s.name, [...s.lines]]));
  // One exit of each station; the station is the average of all of them.
  for (const s of buildRail(exits)) assert.ok(metres(rail.find((r) => r.id === s.id)!, s.lat, s.lon) < 400, s.name);
  for (const s of buildBus(fixtureText("bus-stops.geojson"), names)) assert.deepEqual({ ...committed.stations.find((c) => c.id === s.id)!, routes: [] }, s);
});

/** LTA's code list from January 2025, and what changed since. */
const LTA_LINES: Record<string, [string, string]> = {
  "North-South Line": ["NSL", "NSL"], "East-West Line": ["EWL", "EWL"], "Changi Airport Branch Line": ["EWL", "CGL"],
  "North East Line": ["NEL", "NEL"], "Circle Line": ["CCL", "CCL"], "Circle Line Extension": ["CCL", "CEL"], "Downtown Line": ["DTL", "DTL"],
  "Thomson-East Coast Line": ["TEL", "TEL"], "Bukit Panjang LRT": ["BPL", "BPL"], "Sengkang LRT": ["SLRT", "SLRT"], "Punggol LRT": ["PLRT", "PLRT"],
};
const SINCE = [
  "CC30,Keppel,Circle Line", "CC31,Cantonment,Circle Line", "CC32,Prince Edward Road,Circle Line", "CC33,Marina Bay,Circle Line", "CC34,Bayfront,Circle Line",
  "DT36,Xilin,Downtown Line", "DT37,Sungei Bedok,Downtown Line", "TE30,Bedok South,Thomson-East Coast Line", "TE31,Sungei Bedok,Thomson-East Coast Line",
];

test("every code has LTA's station name, line and crowding line", () => {
  const expected = [...fixtureText("lta-station-codes.csv").trim().split("\n").slice(1), ...SINCE].map((row) => {
    const [code, name, line] = row.split(",") as [string, string, string];
    return [code, name, ...LTA_LINES[line]!].join(" ");
  });
  const actual = RAIL_STATIONS.flatMap((s) => s.feedCodes.map((c) => [c.code, s.name, c.line, c.crowdLine].join(" ")));
  assert.deepEqual(actual.sort(), expected.sort());
});

test("interchange IDs never change, because phones store them", () => {
  assert.equal(RAIL_STATIONS.filter((s) => s.codes.length > 1).map((s) => s.id).join(" "),
    "NS1 NS4 NS9 NS17 NS21 NS22 NS24 NS25 NS26 NS27 EW2 EW4 EW8 EW12 EW16 EW21 CG1 NE1 NE4 NE7 NE12 NE16 NE17 CC4 CC10 CC17 CC19 CC34 DT1 DT10 DT37");
});

test("a blank name in LTA's table is filled in, and LTA's own name wins", () => {
  const stop = '{"features":[{"geometry":{"coordinates":[103.86,1.346]},"properties":{"BUS_STOP_NUM":"66019"}}]}';
  assert.equal(buildBus(stop, new Map([["66019", ""]]))[0]!.name, "Bef Braddell Rd");
  assert.equal(buildBus(stop, new Map([["66019", "New name"]]))[0]!.name, "New name");
  assert.ok(!committed.stations.some((s) => /^Stop \d/.test(s.name)));
});

test("the compact name table agrees with the stations file", () => {
  for (const s of committed.stations) assert.equal(stationName(s.id), s.name);
  for (const id of ["sgbus:00000", "sgbus:99999", "sgbus:12", "sgrail:XX1", "path:1"]) assert.equal(stationName(id), undefined);
});

test("station codes are unique and interchanges are one station", () => {
  const codes = RAIL_STATIONS.flatMap((s) => s.feedCodes.map((c) => c.code));
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(new Set(RAIL_STATIONS.map((s) => s.name)).size, RAIL_STATIONS.length);
  const by = (name: string) => RAIL_STATIONS.find((s) => s.name === name)!;
  assert.deepEqual([by("Dhoby Ghaut").id, by("Dhoby Ghaut").lines], ["NS24", ["NSL", "NEL", "CCL"]]);
  assert.deepEqual([by("Punggol").id, by("Punggol").lines], ["NE17", ["NEL", "PLRT"]]);
  assert.deepEqual([by("Expo").id, by("Expo").lines], ["CG1", ["EWL", "DTL"]]);
});

test("stations are built from exits named by station or by code", () => {
  const rail = buildRail(exits);
  assert.equal(rail.length, RAIL_STATIONS.length);
  assert.ok(rail.some((s) => s.name === "Keppel") && rail.some((s) => s.name === "Sungei Bedok"));
  assert.ok(!rail.some((s) => s.name === "Marina South"));
});

test("new or vanished stations stop the build", () => {
  const add = (label: string) => exits.replace('"features":[', `"features":[{"geometry":{"coordinates":[103.8,1.3]},"properties":{"STATION_NA":"${label}"}},`);
  assert.throws(() => buildRail(add("MOUNT PLEASANT MRT STATION")), /not in src\/rail-network.*MOUNT PLEASANT/);
  assert.throws(() => buildRail(exits.replaceAll("KHATIB MRT STATION", "MARINA SOUTH MRT STATION")), /No exits found for: Khatib/);
  assert.throws(() => buildRail(add("PASIR RIS MRT STATION")), /too far apart/);
  assert.throws(() => buildRail('{"features":[]}'), /no features/);
});

test("bus stops join names and routes", () => {
  const stops = buildBus(fixtureText("bus-stops.geojson"), names, new Map([["83139", new Set(["155", "15", "2A"])]]));
  assert.deepEqual(stops.find((s) => s.id === "sgbus:83139")!.routes, ["2A", "15", "155"]);
  assert.equal(stops.find((s) => s.id === "sgbus:77009")!.name, "Pasir Ris Int");
  assert.throws(() => buildBus(fixtureText("bus-stops.geojson"), new Map()), /have no name/);
});

test("implausible files are refused", () => {
  const good = file();
  validate(good, undefined, SMALL);
  const change = (edit: (f: StationsFile) => void) => { const f = structuredClone(good); edit(f); return f; };
  const refuses = (edit: (f: StationsFile) => void, why: RegExp) => assert.throws(() => validate(change(edit), good, SMALL), why);
  assert.throws(() => validate(good), /implausible number of bus stops/);
  refuses((f) => { f.stations = []; }, /implausible number.*\n.*expected/);
  refuses((f) => { f.stations.push(f.stations.at(-1)!); }, /duplicate ID/);
  refuses((f) => { const s = f.stations.at(-1)!; [s.lat, s.lon] = [s.lon, s.lat]; }, /outside Singapore/);
  refuses((f) => { f.stations.at(-1)!.name = " "; }, /no name/);
  refuses((f) => { f.stations.at(-1)!.lat += 0.0036; }, /moved 40\d m/);
  validate(change((f) => { f.stations.at(-1)!.lat += 0.0018; }), good, SMALL);
  refuses((f) => { f.stations.splice(0, 10); }, /10 stations of the current file would disappear/);

  const serve = (f: StationsFile, routes: (i: number) => string[]) => f.stations.filter((s) => s.system === "sgbus").forEach((s, i) => { s.routes = routes(i); });
  const full = change((f) => serve(f, () => ["2", "15", "155A"]));
  validate(full, good, SMALL);
  // Cut off, yet every stop still has services and there are enough different ones.
  const many = change((f) => serve(f, () => ["2", "15", "155A", "7"]));
  const cut = (routes: (i: number) => string[]) => () => validate(change((f) => serve(f, routes)), many, SMALL);
  assert.throws(cut(() => ["2", "15", "155A"]), /only 3 bus services, the current file has 4/);
  assert.throws(cut((i) => (i < 3 ? ["2"] : ["2", "15", "155A", "7"])), /files:\n- only 39 services at bus stops, the current file has 48$/);
  cut((i) => (i < 2 ? ["2", "15", "155A"] : ["2", "15", "155A", "7"]))();
  assert.throws(() => validate(good, full, SMALL), /12 bus stops would lose their services/);
  refuses((f) => serve(f, (i) => (i < 7 ? ["2", "15", "155A"] : [])), /only 7 of 12 bus stops have services/);
  refuses((f) => serve(f, () => ["2"]), /only 1 different bus services/);
  refuses((f) => serve(f, () => ["2", "15", "155A", null as unknown as string]), /1 unexpected bus service numbers/);
  refuses((f) => serve(f, () => ["2", "15", "<b>"]), /unexpected bus service numbers/);
});

test("damaged downloads are refused", () => {
  const zip = fixtureBytes("bus-stops.zip");
  assert.throws(() => unzipEntry(new Uint8Array(100), ".dbf"), /not a zip/);
  assert.throws(() => unzipEntry(zip, ".csv"), /no \.csv/);
  assert.throws(() => busStopNames(unzipEntry(zip, ".dbf").slice(0, -400)), /cut short/);
});

test("bus stops with a bad code, place or name are refused", () => {
  const stop = (code: unknown, coordinates: unknown, name = "Blk 1") => () =>
    buildBus(JSON.stringify({ features: [{ geometry: { coordinates }, properties: { BUS_STOP_NUM: code } }] }), new Map([[String(code), name]]));
  assert.equal(stop("01012", [103.8, 1.3], "Opp Crematorium & St. John's")().length, 1);
  for (const code of ["1012", "010123", "0101x", null]) assert.throws(stop(code, [103.8, 1.3]), /not five digits/);
  for (const at of [[], ["103.8", "1.3"], [103.8, null], null]) assert.throws(stop("01012", at), /bad coordinates/);
  for (const name of ["<b>Blk</b>", "a\u0000b", "a\u2028b", "${x}`", "x".repeat(81)]) assert.throws(stop("01012", [103.8, 1.3], name), /unexpected name/);
});

test("the real limits: a first fill with 359 services is refused", () => {
  const cut = structuredClone(committed);
  cut.stations.filter((s) => s.system === "sgbus").forEach((s, i) => { s.routes = [String((i % 359) + 1)]; });
  assert.throws(() => validate(cut, committed), /only 359 different bus services/);
});

test("the real limits: a station that moves 320 m is refused", () => {
  assert.deepEqual(LIMITS, { minBus: 4800, maxBus: 6500, maxDrop: 0.05, maxMoveM: 300, minServed: 0.9, minServices: 500 });
  const moved = structuredClone(committed);
  moved.stations[0]!.lat += 320 / 111_320;
  assert.throws(() => validate(moved, committed), /moved 3[12]\d m/);
});
