import assert from "node:assert/strict";
import { test } from "node:test";
import type { Station } from "@train-time/shared";
import { addRouteDirections, checkDirections } from "../src/directions.ts";
import { mtaRows, type MtaStationRow } from "../src/mta-stations.ts";
import { subwayData } from "../src/subway.ts";
import { read } from "./helpers.ts";

const rows = mtaRows(JSON.parse(read("./fixtures/mta-stations.json")));
const station = (id: string, directions?: Station["directions"]): Station =>
  ({ id: `subway:${id}`, system: "subway", name: id, lat: 40.7, lon: -74, routes: [], ...(directions && { directions }) });

test("overrides copy labels from the MTA rows", () => {
  const stations = ["M16", "A42", "B08", "127", "M18"].map((id) => station(id));
  addRouteDirections(stations, rows);
  assert.deepEqual(stations[0].routeDirections, { M: { N: "Romeo", S: "Papa" } });
  assert.deepEqual(stations[1].routeDirections, { C: { N: "Charlie", S: "Foxtrot" }, G: { N: "Golf", S: "Hotel" } });
  assert.deepEqual(Object.keys(stations[2].routeDirections!), ["N", "Q", "R"]);
  assert.equal(stations[3].routeDirections, undefined);
  assert.deepEqual(stations[4].routeDirections, { M: { N: "Sierra", S: "Tango" } });
});

test("an override whose source label is gone fails", () => {
  const broken = rows.filter((r) => r.gtfs_stop_id !== "M04");
  assert.throws(() => addRouteDirections([station("M16")], broken), /needs a S label at M04/);
});

const bk = (id: string, borough: string): MtaStationRow => ({ gtfs_stop_id: id, complex_id: id, borough });
const world = [bk("x", "M"), bk("q", "Q"), bk("k", "Bk")];
const patterns = (o: Record<string, string[]>) => new Map(Object.entries(o).map(([k, v]) => [k, new Set(v)]));

test("a borough label no trip reaches fails, however rare the route", () => {
  const stations = [station("x", { S: "Queens" })];
  assert.throws(() => checkDirections(stations, world, patterns({ "x|S|G|k": ["k"] })), /G S is labelled "Queens"/);
  // A short turn on a path that other trips follow all the way is not a contradiction.
  assert.doesNotThrow(() => checkDirections(stations, world, patterns({ "x|S|A|k": ["k", "q"] })));
  // A second path that never gets there is.
  assert.throws(() => checkDirections(stations, world, patterns({ "x|S|A|q": ["q"], "x|S|A|k": ["k"] })), /never goes there/);
});

test("routes running opposite ways along one track must not share a label", () => {
  const stations = [station("x", { N: "Outbound", S: "Inbound" })];
  const reversed = patterns({ "x|N|M|k": ["k"], "x|S|J|k": ["k"] });
  assert.throws(() => checkDirections(stations, world, reversed), /J and M run opposite ways/);
  stations[0].routeDirections = { M: { N: "Canarsie", S: "Middle Village" } };
  assert.doesNotThrow(() => checkDirections(stations, world, reversed));
});

test("paths are collected from each platform with everything ahead", () => {
  const stop = (id: string) => [`${id},${id},40.7,-74,1,`, `${id}N,${id},40.7,-74,,${id}`];
  const { patterns: found } = subwayData({
    "routes.txt": "route_id,route_short_name\nM,M\n",
    "trips.txt": "route_id,trip_id,service_id\nM,t,Weekday\n",
    "stops.txt": ["stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station", ...["a", "b", "c"].flatMap(stop)].join("\n"),
    "stop_times.txt": "trip_id,stop_id,stop_sequence\nt,cN,3\nt,aN,1\nt,bN,2\n",
  });
  assert.deepEqual([...found].map(([k, v]) => [k, [...v].sort()]).sort(), [["a|N|M|b", ["b", "c"]], ["b|N|M|c", ["c"]]]);
});
