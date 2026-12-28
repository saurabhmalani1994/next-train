/** Grouping against the real station lists that ship. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { groupPlaces, nearbyPlaces, searchPlaces } from "../src/places.ts";
import { parseStations } from "../src/stations.ts";
import { STATION_FILES } from "../vite.config.ts";

const load = (name: string) => parseStations(JSON.parse(readFileSync(STATION_FILES[name]!, "utf8")));
const stations = load("stations.json");
const places = groupPlaces(stations);

test("every station is in exactly one place", () => {
  assert.deepEqual(places.flatMap((p) => p.stations.map((s) => s.id)).sort(), stations.map((s) => s.id).sort());
});

test("Times Sq, including Port Authority, and Grand Central are each one place", () => {
  const [timesSq] = searchPlaces(places, "port authority");
  assert.equal(timesSq!.name, "Times Sq-42 St");
  assert.equal(timesSq!.stations.length, 5);
  const grandCentral = places.filter((p) => p.name === "Grand Central-42 St");
  assert.equal(grandCentral.length, 1);
  assert.equal(grandCentral[0]!.stations.length, 3);
});

test("Singapore stops are separate places, and Orchard shows both bus and MRT", () => {
  const sg = load("stations-sg.json");
  const places = groupPlaces(sg);
  assert.equal(places.filter((p) => p.system === "sgbus").length, sg.filter((s) => s.system === "sgbus").length);
  const near = nearbyPlaces(1.3044, 103.8326, places);
  assert.ok(near.some((n) => n.place.system === "sgrail"));
  assert.ok(near.some((n) => n.place.system === "sgbus"));
});
