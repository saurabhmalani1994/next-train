import assert from "node:assert/strict";
import { test } from "node:test";
import { groupPlaces, nearbyPlaces, searchPlaces } from "../src/places.ts";
import { stations, TIMES_SQ } from "./helpers.ts";

const places = groupPlaces(stations);
const named = (name: string, system = "subway") => places.filter((p) => p.name === name && p.system === system);

test("the parts of a complex become one place with all their routes", () => {
  const [timesSq, ...rest] = named("Times Sq-42 St");
  assert.equal(rest.length, 0);
  assert.deepEqual(timesSq!.stations.map((s) => s.id), ["subway:127", "subway:725", "subway:902", "subway:R16"]);
  assert.deepEqual(timesSq!.routes, ["1", "2", "3", "7", "GS", "N", "Q", "R", "W"]);
  assert.equal(timesSq!.id, "subway:127");
});

test("a marked complex is one place whatever its parts are called", () => {
  const marked = stations.map((s) => (["subway:127", "subway:A27"].includes(s.id) ? { ...s, complex: "mta:611" } : s));
  const complex = groupPlaces(marked).find((p) => p.stations.some((s) => s.id === "subway:A27"))!;
  assert.deepEqual(complex.stations.map((s) => s.id), ["subway:127", "subway:A27"]);
  assert.equal(complex.name, "Times Sq-42 St / 42 St-Port Authority Bus Terminal");
});

test("same name far apart stays separate; other systems are never merged", () => {
  assert.equal(named("23 St").length, 2);
  assert.equal(named("Hoboken Terminal", "njt").length, 1);
  assert.equal(named("Hoboken", "path").length, 1);
});

test("a chain of close entries joins into one group", () => {
  const s = (id: string, lat: number) => ({ id: `path:${id}` as const, system: "path" as const, name: "Long St", lat, lon: -74, routes: [] });
  assert.equal(groupPlaces([s("a", 40.7), s("c", 40.7036), s("b", 40.7018)]).length, 1);
});

test("nearby list is closest first and includes other systems", () => {
  const near = nearbyPlaces(TIMES_SQ.lat, TIMES_SQ.lon, places);
  assert.equal(near[0]!.place.name, "Times Sq-42 St");
  assert.deepEqual([...near].sort((a, b) => a.meters - b.meters), near);
  assert.deepEqual(new Set(near.map((n) => n.place.system)), new Set(["subway", "njt", "path"]));
});

test("search tolerates ordinals and word order", () => {
  assert.equal(searchPlaces(places, "42nd street times")[0]!.name, "Times Sq-42 St");
  assert.ok(searchPlaces(places, "penn").length >= 3);
  assert.deepEqual(searchPlaces(places, "  "), []);
  assert.deepEqual(searchPlaces(places, "zzzz"), []);
});

test("subway stations are never joined by name, only by complex", () => {
  const s = (id: string, lat: number, routes: string[]) => ({ id: `subway:${id}` as const, system: "subway" as const, name: "50 St", lat, lon: -73.984, routes });
  assert.equal(groupPlaces([s("126", 40.7617, ["1"]), s("A25", 40.7625, ["C", "E"])]).length, 2);
});

test("search understands the words people say for the signs' short forms", () => {
  const s = (id: string, name: string) => ({ id: `subway:${id}` as const, system: "subway" as const, name, lat: 40.7, lon: -74, routes: [] });
  const list = groupPlaces([s("1", "9 St"), s("2", "1 Av"), s("3", "E 180 St"), s("4", "St George"), s("5", "14 St")]);
  for (const [query, name] of [["ninth", "9 St"], ["first av", "1 Av"], ["east 180", "E 180 St"], ["saint george", "St George"]] as const) {
    assert.deepEqual(searchPlaces(list, query).map((p) => p.name), [name], query);
  }
});
