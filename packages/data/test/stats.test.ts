import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptArgument, departuresPerDate, drops, isAccepted, isNjtStats, isStats, njtDrops, parseAccept, tripFigures, type NjtStats, type Stats } from "../src/stats.ts";
import { fixture } from "./helpers.ts";

const all = (n: number) => ({ weekday: n, saturday: n, sunday: n });

// Made-up round figures.
const stats: Stats = {
  subway: { stations: 500, stationRoutes: 1000, stopTimes: 500_000, weekdayTrips: 8000, saturdayTrips: 6000, sundayTrips: 5000, routes: { B: all(150), Z: all(8) } },
  path: { stations: 13 },
  stationsHash: "x",
};
const rail: NjtStats = {
  njt: { stations: 160, weekdayDepartures: 9000, weekendDepartures: 5000, lastDate: "20270501", routes: { MAIN: all(70), BAY: all(34) } },
};
const changed = (f: (s: Stats) => void) => {
  const next = structuredClone(stats);
  f(next);
  return drops(stats, next).map((d) => d.key);
};
const changedRail = (f: (s: NjtStats) => void) => {
  const next = structuredClone(rail);
  f(next);
  return njtDrops(rail, next).map((d) => d.key);
};

test("small changes and growth pass", () => {
  assert.deepEqual(changed(() => {}), []);
  assert.deepEqual(changed((s) => { s.subway.stations = 492; s.subway.stopTimes = 480_000; s.subway.routes.B = all(80); s.subway.routes.T = all(5); }), []);
  assert.deepEqual(changedRail((s) => { s.njt.stations = 158; s.njt.weekdayDepartures = 8200; s.njt.lastDate = "20270901"; }), []);
});

test("a partial feed is reported under a key that can be accepted", () => {
  assert.deepEqual(changed((s) => { s.subway.stations = 460; }), ["subway.stations"]);
  assert.deepEqual(changed((s) => { s.subway.stopTimes = 470_000; }), ["subway.stopTimes"]);
  assert.deepEqual(changed((s) => { s.subway.stationRoutes = 900; }), ["subway.stationRoutes"]);
  assert.deepEqual(changed((s) => { s.subway.sundayTrips = 0; }), ["subway.sundayTrips"]);
  assert.deepEqual(changed((s) => { s.path.stations = 12; }), ["path.stations"]);
  assert.deepEqual(changedRail((s) => { s.njt.weekdayDepartures = 4500; }), ["njt.weekdayDepartures"]);
  assert.deepEqual(changedRail((s) => { s.njt.weekendDepartures = 2500; }), ["njt.weekendDepartures"]);
  assert.deepEqual(changedRail((s) => { s.njt.lastDate = "20270228"; }), ["njt.lastDate"]);
  assert.deepEqual(changedRail((s) => { s.njt.stations = 150; }), ["njt.stations"]);
});

test("a lost route, or one that lost most of its trips, is reported", () => {
  assert.deepEqual(changed((s) => { delete s.subway.routes.Z; }), ["subway.route.Z"]);
  assert.deepEqual(changedRail((s) => { delete s.njt.routes.MAIN; }), ["njt.route.MAIN"]);
});

test("each kind of day is compared on its own", () => {
  assert.deepEqual(changed((s) => { s.subway.routes.B.saturday = 0; }), ["subway.route.B.saturday"]);
  assert.deepEqual(changedRail((s) => { s.njt.routes.BAY.sunday = 0; }), ["njt.route.BAY.sunday"]);
  assert.deepEqual(changedRail((s) => { s.njt.routes.MAIN.weekday = 30; }), ["njt.route.MAIN.weekday"]);
  assert.deepEqual(changed((s) => { s.subway.routes.Z = { weekday: 8, saturday: 0, sunday: 0 }; }), ["subway.route.Z.saturday", "subway.route.Z.sunday"]);
});

test("--accept covers a named fall only down to the figure that was checked", () => {
  const fallen = (stations: number) => drops(stats, { ...stats, subway: { ...stats.subway, stations } })[0];
  const accepted = parseAccept([acceptArgument([fallen(480)])]);
  assert.deepEqual([...accepted], [["subway.stations", 480]]);
  assert.equal(isAccepted(fallen(480), accepted), true);
  assert.equal(isAccepted(fallen(482), accepted), true);
  assert.equal(isAccepted(fallen(479), accepted), false);
  assert.equal(isAccepted({ key: "path.stations", value: 480, message: "" }, accepted), false);
  assert.equal(isAccepted({ key: "no-baseline", message: "" }, parseAccept(["--accept=no-baseline"])), true);
  for (const bad of ["--accept=subway.stations", "--accept=subway.stations=", "--accept=subway.stations=x", "--accept-drop"]) {
    assert.throws(() => parseAccept([bad]), /accept/);
  }
});

test("renaming a service_id changes no figure", () => {
  const files = {
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nW,1,1,1,1,1,0,0,20270104,20270110\nS,0,0,0,0,0,1,1,20270104,20270110\n",
    "calendar_dates.txt": "service_id,date,exception_type\n",
    "trips.txt": "route_id,service_id\n1,W\n1,W\n2,S\n",
  };
  const renamed = Object.fromEntries(Object.entries(files).map(([n, t]) => [n, t.replace(/^W,/gm, "Weekday-27,").replace(/,W$/gm, ",Weekday-27")]));
  const figures = tripFigures(files, (id) => id);
  assert.deepEqual(figures, {
    weekdayTrips: 2, saturdayTrips: 1, sundayTrips: 1,
    routes: { "1": { weekday: 2, saturday: 0, sunday: 0 }, "2": { weekday: 0, saturday: 1, sunday: 1 } },
  });
  assert.deepEqual(tripFigures(renamed, (id) => id), figures);
  assert.ok(Object.keys(tripFigures(fixture("njt"), () => "x").routes).length);
});

test("departures per date are averaged over weekdays and weekends", () => {
  const index = { dates: { "20270104": [0, 1], "20270105": [0], "20270109": [1] } } as never;
  const row = [0, 0, 0, ""] as [number, number, number, string];
  const file = { services: { "0": [row, row, row], "1": [row] } } as never;
  assert.deepEqual(departuresPerDate(index, [file]), { weekdayDepartures: 4, weekendDepartures: 1 });
});

test("a baseline counts only with every figure present and a number", () => {
  const paths = (o: object, at: string[] = []): string[][] =>
    Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? paths(v, [...at, k]) : [[...at, k]]));
  for (const [good, is] of [[stats, isStats], [rail, isNjtStats]] as const) {
    assert.equal(is(good), true);
    assert.equal(is(undefined), false);
    assert.equal(is({}), false);
    // Remove, or spoil, each figure in turn.
    assert.ok(paths(good).length >= 10);
    for (const path of paths(good)) {
      for (const spoiled of [undefined, null]) {
        const copy = structuredClone(good) as never as Record<string, any>;
        path.slice(0, -1).reduce((o, k) => o[k], copy)[path.at(-1)!] = spoiled;
        assert.equal(is(copy), false, `${path.join(".")} = ${spoiled}`);
      }
    }
  }
  assert.equal(isStats({ ...stats, subway: { ...stats.subway, routes: {} } }), false);
  assert.equal(isNjtStats({ njt: { ...rail.njt, routes: {} } }), false);
});

test("only the event-only Meadowlands line may vanish with no more than a warning", () => {
  const before = { njt: { ...rail.njt, routes: { ...rail.njt.routes, MRL: { weekday: 0, saturday: 1.7, sunday: 3.3 }, MRLX: all(1) } } };
  const after = (mrl?: ReturnType<typeof all>) => {
    const next = structuredClone(before);
    if (mrl) next.njt.routes.MRL = mrl;
    else delete (next.njt.routes as Partial<typeof next.njt.routes>).MRL;
    return njtDrops(before, next).map((d) => [d.key, d.expected]);
  };
  assert.deepEqual(after(), [["njt.route.MRL", true]]);
  assert.deepEqual(after({ weekday: 0, saturday: 1.7, sunday: 0 }), [["njt.route.MRL.sunday", true]]);
  // No other route is exempt, not even a tiny one with a similar name.
  const next = structuredClone(before);
  delete (next.njt.routes as Partial<typeof next.njt.routes>).MRLX;
  assert.deepEqual(njtDrops(before, next).map((d) => [d.key, d.expected]), [["njt.route.MRLX", undefined]]);
});
