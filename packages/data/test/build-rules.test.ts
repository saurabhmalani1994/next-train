import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { njtData, usualRoutes as usualNjt } from "../src/njt.ts";
import { FEED_GROUPS, subwayData, usualRoutes } from "../src/subway.ts";
import { checkDates, checkPathAgainstNjt, checkTimetable } from "../src/validate.ts";
import { at, fixture } from "./helpers.ts";

const csv = (...lines: string[]) => lines.join("\n") + "\n";

/** One trip, rows deliberately out of stop_sequence order, arrival one minute before departure. */
const njt = (extra: Record<string, string> = {}) => ({
  "routes.txt": csv("route_id,route_short_name,route_long_name,route_type,route_color", "1,A,Line A,2,000000"),
  "trips.txt": csv("route_id,service_id,trip_id,trip_headsign,block_id", "1,s,t,,9"),
  "stops.txt": csv("stop_id,stop_name,stop_lat,stop_lon", "1,ONE,40.1,-74.1", "2,TWO,40.2,-74.2", "3,THREE,40.3,-74.3", "4,FOUR,40.4,-74.4"),
  "stop_times.txt": csv(
    "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type",
    "t,11:00:00,11:01:00,3,3,0",
    "t,09:00:00,09:01:00,1,1,0",
    "t,12:00:00,12:01:00,4,4,0",
    "t,10:00:00,10:01:00,2,2,1",
  ),
  "calendar_dates.txt": csv("service_id,date,exception_type", "s,20270104,1"),
  ...extra,
});
const rows = (b: ReturnType<typeof njtData>, stop: string) => Object.values(b.timetables.get(stop)!.services).flat().map((r) => r[0]);

test("stop times are ordered by stop_sequence; departures use departure_time", () => {
  const b = njtData(njt(), "");
  assert.deepEqual(rows(b, "1"), [9 * 3600 + 60]);
  assert.deepEqual(rows(b, "3"), [11 * 3600 + 60]);
  assert.deepEqual(rows(b, "4"), []); // last stop
  assert.equal(b.index.destinations[b.timetables.get("1")!.services["0"][0][2]], "Four");
});

test("the destination is the trip's headsign, not its last stop", () => {
  const b = njtData(njt({ "trips.txt": csv("route_id,service_id,trip_id,trip_headsign,block_id", "1,s,t,ELSEWHERE,9") }), "");
  assert.equal(b.index.destinations[b.timetables.get("1")!.services["0"]![0]![2]], "Elsewhere");
});

test("a stop with no pickup has no departure but still lists the route", () => {
  const b = njtData(njt(), "");
  assert.deepEqual(rows(b, "2"), []);
  assert.deepEqual(b.stations.find((s) => s.id === "njt:2")!.routes, ["A"]);
});

test("coordinates are taken unchanged from the feed", () => {
  const two = njtData(njt(), "").stations.find((s) => s.id === "njt:2")!;
  assert.deepEqual([two.lat, two.lon], [40.2, -74.2]);
  const penn = njtData(fixture("njt"), "").stations.find((s) => s.id === "njt:501")!;
  assert.deepEqual([penn.lat, penn.lon], [40.75, -73.99]);
  const timesSquare = subwayData(fixture("sub")).stations.find((s) => s.id === "subway:127")!;
  assert.deepEqual([timesSquare.lat, timesSquare.lon], [40.751, -73.981]);
});

test("trips without service dates are counted; trips without stop times fail", () => {
  const trips = csv("route_id,service_id,trip_id,trip_headsign,block_id", "1,s,t,,9", "1,gone,u,,8");
  const times = njt()["stop_times.txt"] + "u,09:00:00,09:00:00,1,1,0\n";
  const b = njtData(njt({ "trips.txt": trips, "stop_times.txt": times }), "");
  assert.deepEqual([b.undatedTrips, b.railTrips], [1, 2]);
  assert.throws(() => njtData(njt({ "trips.txt": trips }), ""), /1 NJ Transit rail trips have no stop times/);
});

test("a gap in the dates fails the build", () => {
  const gap = njt({ "calendar_dates.txt": csv("service_id,date,exception_type", "s,20270104,1", "s,20270106,1") });
  assert.throws(() => checkDates(njtData(gap, "").index), /2 of 3 dates/);
  assert.doesNotThrow(() => checkDates(njtData(njt(), "").index));
});

test("checkTimetable wants a busy New York Penn", () => {
  const penn = (departures: number) => {
    const trips = Array.from({ length: departures }, (_, i) => `t${i}`);
    return njtData({
      ...njt(),
      "stops.txt": csv("stop_id,stop_name,stop_lat,stop_lon", "1,NEW YORK PENN STATION,40.75,-73.99", "2,TWO,40.2,-74.2"),
      "trips.txt": csv("route_id,service_id,trip_id,trip_headsign,block_id", ...trips.map((t) => `1,s,${t},,9`)),
      "stop_times.txt": csv("trip_id,arrival_time,departure_time,stop_id,stop_sequence",
        ...trips.flatMap((t, i) => [`${t},12:${String(i).padStart(2, "0")}:00,12:${String(i).padStart(2, "0")}:00,1,1`, `${t},13:00:00,13:00:00,2,2`])),
    }, "");
  };
  const now = at("2027-01-04T08:00:00-05:00");
  assert.doesNotThrow(() => checkTimetable(penn(50), now));
  assert.throws(() => checkTimetable(penn(49), now), /Only 49 departures/);
  assert.throws(() => checkTimetable(njtData(njt(), ""), now), /Penn Station is missing/);
});

test("rare subway routes are dropped, unless they are the only one from their feed", () => {
  const trips = (o: Record<string, number>) => usualRoutes(new Map(Object.entries(o)));
  assert.deepEqual(trips({ D: 200, R: 1, N: 40 }), ["D", "N"]);
  assert.deepEqual(trips({ D: 200, R: 1, W: 2 }), ["D", "W"]); // W stands in for the N/Q/R/W feed
  assert.deepEqual(trips({ F: 200, E: 2 }), ["E", "F"]);
  assert.deepEqual(trips({ F: 200, FX: 4 }), ["F", "FX"]); // rush-hour express
  assert.deepEqual(trips({ F: 200, FX: 3 }), ["F"]);
});

test("rare NJ Transit routes are dropped, but no station is left empty", () => {
  const days = (n: number) => new Set(Array.from({ length: n }, (_, i) => String(i)));
  assert.deepEqual(usualNjt(new Map([["NEC", days(100)], ["WEEKEND", days(28)], ["EDGE", days(10)], ["RARE", days(9)]]), 100), ["EDGE", "NEC", "WEEKEND"]);
  assert.deepEqual(usualNjt(new Map([["MRL", days(3)], ["X", days(2)]]), 100), ["MRL"]);
});

test("feeds are grouped as the departures provider groups them", () => {
  const provider = ["1 2 3 4 5 6 6X 7 7X GS", "A C E H", "B D F FX M FS", "G", "J Z", "N Q R W", "L", "SI SS SIR"];
  assert.deepEqual([...FEED_GROUPS].sort(), [...provider].sort());
  // Once the provider is in the same tree, read its table directly.
  const source = new URL("../../providers/src/subway.ts", import.meta.url);
  if (existsSync(source)) {
    const table = /FEED_ROUTES[^{]*\{([^}]*)\}/.exec(readFileSync(source, "utf8"))![1];
    assert.deepEqual([...table.matchAll(/:\s*"([^"]*)"/g)].map((m) => m[1]).sort(), [...provider].sort());
  }
});

test("the app knows the line of every subway station", () => {
  // Fails after a refresh that brings a new one: it needs its feed, badge and colour. Codes only in the live feeds: packages/providers/scripts/check-routes.ts
  const known = new Set(["S", ...FEED_GROUPS.flatMap((routes) => routes.split(" "))]);
  const { stations } = JSON.parse(readFileSync(new URL("../dist-data/stations.json", import.meta.url), "utf8")) as { stations: { system: string; routes: string[] }[] };
  const found = new Set(stations.filter((s) => s.system === "subway").flatMap((s) => s.routes));
  assert.ok(found.size > 20);
  assert.deepEqual([...found].filter((route) => !known.has(route)), []);
});

test("the minimum is per service day, not the sum over days", () => {
  const trips = ["a", "b", "c", "d"].map((t, i) => `E,${t},${i < 2 ? "Weekday" : "Saturday"}`);
  const { stations } = subwayData({
    "routes.txt": "route_id,route_short_name\nA,A\nE,E\n",
    "trips.txt": csv("route_id,trip_id,service_id", ...trips, ...[1, 2, 3, 4].map((n) => `A,a${n},Weekday`)),
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\nx,x,40.7,-74,1,\n",
    "stop_times.txt": csv("trip_id,stop_id,stop_sequence", ...["a", "b", "c", "d", "a1", "a2", "a3", "a4"].map((t) => `${t},x,1`)),
  });
  // E has two trips a day; A shares its feed, so it may be dropped.
  assert.deepEqual(stations[0].routes, ["A"]);
});

test("PATH may be up to 400 m from the NJ Transit stop", () => {
  const north = (meters: number) => 40.734 + meters / 111_195;
  const at400 = (meters: number) => [
    { id: "path:NWK", name: "Newark", lat: 40.734 }, { id: "path:HOB", name: "Hoboken", lat: 40.734 },
    { id: "njt:1", name: "Newark Penn Station", lat: north(meters) }, { id: "njt:2", name: "Hoboken", lat: 40.734 },
  ].map((s) => ({ ...s, system: s.id.split(":")[0] as "path", id: s.id as `path:${string}`, lon: -74, routes: ["x"] }));
  assert.doesNotThrow(() => checkPathAgainstNjt(at400(390)));
  assert.throws(() => checkPathAgainstNjt(at400(410)), /path:NWK is 410 m/);
});

test("Secaucus' two levels are one place, and only while they are at one point", () => {
  const levels = (lowerLat: number) => njtData(njt({
    "stops.txt": csv("stop_id,stop_name,stop_lat,stop_lon", `38174,SECAUCUS LOWER LEVEL,${lowerLat},-74.076`,
      "38187,SECAUCUS UPPER LEVEL,40.76,-74.076", "3,THREE,40.3,-74.3"),
    "stop_times.txt": csv("trip_id,arrival_time,departure_time,stop_id,stop_sequence",
      "t,09:00:00,09:00:00,38174,1", "t,09:05:00,09:05:00,38187,2", "t,10:00:00,10:00:00,3,3"),
  }), "").stations.map((s) => [s.id, s.complex]);
  assert.deepEqual(levels(40.76), [["njt:3", undefined], ["njt:38174", "njt:secaucus"], ["njt:38187", "njt:secaucus"]]);
  assert.throws(() => levels(40.77), /no longer in one place/);
});

test("the busiest service day decides, wherever it comes in the feed", () => {
  const trips = (service: string, n: number) => Array.from({ length: n }, (_, i) => `${service}${i}`);
  const all = [...trips("Saturday", 1), ...trips("Weekday", 5), ...trips("Sunday", 1)];
  const { stations } = subwayData({
    "routes.txt": "route_id,route_short_name\nA,A\nE,E\n",
    "trips.txt": csv("route_id,trip_id,service_id", ...all.map((t) => `E,${t},${t.slice(0, -1)}`), ...[1, 2, 3, 4].map((n) => `A,a${n},Weekday`)),
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\nx,x,40.7,-74,1,\n",
    "stop_times.txt": csv("trip_id,stop_id,stop_sequence", ...[...all, "a1", "a2", "a3", "a4"].map((t) => `${t},x,1`)),
  });
  assert.deepEqual(stations[0].routes, ["A", "E"]);
});
