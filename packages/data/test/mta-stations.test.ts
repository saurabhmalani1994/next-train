import assert from "node:assert/strict";
import { test } from "node:test";
import type { Station } from "@train-time/shared";
import { addMtaDetails, directionLabels, mtaRows } from "../src/mta-stations.ts";
import { subwayData } from "../src/subway.ts";
import { checkMtaDetails } from "../src/validate.ts";
import { fixture, read } from "./helpers.ts";

const rows = mtaRows(JSON.parse(read("./fixtures/mta-stations.json")));
const row = (id: string) => rows.find((r) => r.gtfs_stop_id === id)!;
const station = (id: string): Station => ({ id: `subway:${id}` as const, system: "subway" as const, name: id, lat: 40.7, lon: -74, routes: ["1"] });

test("stations sharing an MTA complex get the same value; a lone station gets none", () => {
  const stations = [station("127"), station("R16"), station("S31")];
  assert.deepEqual(addMtaDetails(stations, rows, new Map()), []);
  assert.equal(stations[0].complex, "mta:900");
  assert.equal(stations[1].complex, "mta:900");
  assert.equal("complex" in stations[2], false);
  assert.deepEqual(stations[0].directions, { N: "Alpha", S: "Bravo" });
});

test("unmatched stations are listed and keep neither field", () => {
  const stations = [station("127"), station("ZZZ")];
  assert.deepEqual(addMtaDetails(stations, rows, new Map()), ["subway:ZZZ"]);
  assert.equal("directions" in stations[1], false);
});

test('"Last Stop" is left out', () => {
  assert.deepEqual(directionLabels(row("101"), new Set(["S"])), { S: "Kilo" });
  assert.deepEqual(directionLabels(row("S31"), new Set(["S"])), { S: "Lima" });
  assert.equal(directionLabels({ gtfs_stop_id: "x", complex_id: "1", borough: "M", north_direction_label: "Last Stop" }, new Set()), undefined);
});

test("a swapped pair is corrected when the schedule only departs from the Last Stop side", () => {
  assert.deepEqual(directionLabels(row("726"), new Set(["N"])), { N: "Far Side" });
});

test("labels are swapped only when the Last Stop side alone is departed from", () => {
  assert.deepEqual(directionLabels(row("726"), new Set(["N", "S"])), { S: "Far Side" });
  assert.deepEqual(directionLabels(row("726"), new Set()), { S: "Far Side" });
  assert.deepEqual(directionLabels(row("726"), new Set(["S"])), { S: "Far Side" });
});

test("terminating calls do not count as departures", () => {
  const files = {
    "routes.txt": "route_id,route_short_name\n7,7\n",
    "trips.txt": "route_id,trip_id,service_id\n7,out,Weekday\n7,in,Weekday\n",
    "stops.txt": [
      "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station",
      "726,Hudson Yards,40.755,-74,1,", "726N,x,40.755,-74,,726", "726S,x,40.755,-74,,726",
      "725,Times Sq,40.755,-73.98,1,", "725N,x,40.755,-73.98,,725", "725S,x,40.755,-73.98,,725",
    ].join("\n"),
    "stop_times.txt": "trip_id,stop_id,stop_sequence\nout,726N,1\nout,725N,2\nin,725S,1\nin,726S,2\n",
  };
  const { departing } = subwayData(files);
  assert.deepEqual([...departing.get("subway:726")!], ["N"]);
  assert.deepEqual([...departing.get("subway:725")!], ["S"]);
});

test("a broken dataset fails the build", () => {
  assert.throws(() => mtaRows([]), /empty/);
  assert.throws(() => mtaRows({ error: true }), /empty/);
  assert.throws(() => mtaRows([{ gtfs_stop_id: "127" }]), /complex_id/);
  assert.throws(() => mtaRows([{ gtfs_stop_id: "127", complex_id: "611" }]), /borough/);
  assert.throws(() => checkMtaDetails([], Array(6).fill("subway:x")), /6 subway stations/);
  assert.throws(() => checkMtaDetails(subwayData(fixture("sub")).stations, []), /direction labels/);
});
