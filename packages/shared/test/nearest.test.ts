import assert from "node:assert/strict";
import { test } from "node:test";
import { distanceMeters, nearestStations, type Station } from "../src/index.ts";

const s = (id: string, lat: number, lon: number): Station => ({ id: `subway:${id}`, system: "subway", name: id, lat, lon, routes: [] });

test("one degree of latitude is about 111 km", () => {
  assert.ok(Math.abs(distanceMeters(40, -74, 41, -74) - 111_195) < 10);
});

test("returns closest first and respects the limit", () => {
  const all = [s("far", 40.9, -73.9), s("near", 40.7501, -73.99), s("mid", 40.76, -73.99)];
  assert.deepEqual(nearestStations(40.75, -73.99, all, 2).map((n) => n.station.name), ["near", "mid"]);
});

test("handles an empty list", () => assert.deepEqual(nearestStations(40, -74, []), []));

test("a degree of longitude shrinks with latitude", () => {
  assert.ok(Math.abs(distanceMeters(60, 10, 60, 11) - 55_597) < 10);
});

test("rejects invalid coordinates", () => {
  for (const [lat, lon] of [[NaN, NaN], [40, NaN], [91, 0], [0, -181], [Infinity, 0]]) {
    assert.throws(() => nearestStations(lat, lon, [s("x", 40, -74)]), RangeError);
  }
});
