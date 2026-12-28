import assert from "node:assert/strict";
import { test } from "node:test";
import { njtData } from "../src/njt.ts";
import { checkPathNames, pathStations } from "../src/path.ts";
import { subwayData } from "../src/subway.ts";
import { checkCounts, checkPathAgainstNjt, checkStations } from "../src/validate.ts";
import { fixture, pathGtfs, pathSource } from "./helpers.ts";

const all = () => [
  ...subwayData(fixture("sub")).stations,
  ...pathStations(pathSource()),
  ...njtData(fixture("njt"), "2026-12-27T00:00:00Z").stations,
];

test("subway routes come from the trips that stop there; unused stations are dropped", () => {
  const byId = new Map(subwayData(fixture("sub")).stations.map((s) => [s.id, s]));
  // Both calls are rare in this small sample, so one route stands for their shared feed.
  assert.deepEqual(byId.get("subway:127")!.routes, ["1"]);
  assert.deepEqual(byId.get("subway:S31")!.routes, ["SIR"]);
  assert.equal(byId.has("subway:R16"), false);
});

test("IDs are unique, coordinates are inside the region", () => {
  assert.doesNotThrow(() => checkStations(all()));
});

test("bad stations are rejected", () => {
  const [a] = all();
  assert.throws(() => checkStations([a, a]), /Duplicate/);
  assert.throws(() => checkStations([{ ...a, lat: 0 }]), /outside the region/);
  assert.throws(() => checkStations([{ ...a, routes: [] }]), /no routes/);
  assert.throws(() => checkCounts(all(), ["subway"]), /Implausible subway station count/);
});

test("PATH has 13 stations, checked against the names in its stops.txt", () => {
  const stations = pathStations(pathSource());
  assert.equal(stations.length, 13);
  assert.ok(stations.some((s) => s.id === "path:NWK"));
  const good = pathGtfs()["stops.txt"]!;
  const check = (stops: string) => () => checkPathNames(pathSource(), { "stops.txt": stops });
  assert.doesNotThrow(check(good));
  // Platforms and entrances carry the same names and are not stations.
  assert.doesNotThrow(check(`${good}90,Newark,0,0,2,0\n`));
  assert.throws(check(good.replace(",Harrison,", ",Harrison North,")), /HAR "Harrison" is not a station.*missing from path-stations\.json: "Harrison North"/);
  assert.throws(check(`${good}91,New Station,40.7,-74,1,\n`), /missing from path-stations\.json: "New Station"/);
  assert.throws(check(good.replace(/,Harrison,[\d.]+,/, ",Harrison,40.75,")), /HAR is over 300 m/);
  const twice = pathSource();
  twice.stations[1]!.code = "NWK";
  assert.throws(() => checkPathNames(twice, pathGtfs()), /used twice/);
});

test("hand-kept PATH coordinates are checked against NJ Transit", () => {
  const stations = [
    ...pathStations(pathSource()),
    { id: "njt:107" as const, system: "njt" as const, name: "Newark Penn Station", lat: 40.7345, lon: -74.164, routes: ["MAIN"] },
    { id: "njt:63" as const, system: "njt" as const, name: "Hoboken", lat: 40.9, lon: -74.029, routes: ["BAY"] },
  ];
  assert.throws(() => checkPathAgainstNjt(stations), /path:HOB is \d+ m/);
});

test("NJ Transit keeps rail only", () => {
  const { stations, index } = njtData(fixture("njt"), "2026-12-27T00:00:00Z");
  assert.deepEqual(index.routes.map((r) => r.shortName), ["BAY", "MAIN"]);
  assert.equal(stations.some((s) => s.name.includes("Light Rail")), false);
  assert.deepEqual(stations.find((s) => s.id === "njt:501")!.routes, ["MAIN"]);
});

/** A mistake in path-stations.json would otherwise go unnoticed. */
test("PATH names and positions", () => {
  assert.deepEqual(pathStations(pathSource()).map((s) => [s.id.slice(5), s.name, s.lat, s.lon]), [
    ["NWK", "Newark", 40.7344, -74.1635],
    ["HAR", "Harrison", 40.7395, -74.1559],
    ["JSQ", "Journal Square", 40.7322, -74.0629],
    ["GRV", "Grove Street", 40.7195, -74.0425],
    ["NEW", "Newport", 40.727, -74.0338],
    ["EXP", "Exchange Place", 40.7165, -74.0334],
    ["HOB", "Hoboken", 40.7356, -74.0288],
    ["WTC", "World Trade Center", 40.7118, -74.0112],
    ["CHR", "Christopher Street", 40.733, -74.0071],
    ["09S", "9th Street", 40.7341, -73.9987],
    ["14S", "14th Street", 40.7373, -73.9972],
    ["23S", "23rd Street", 40.7428, -73.9927],
    ["33S", "33rd Street", 40.7487, -73.9886],
  ]);
});
