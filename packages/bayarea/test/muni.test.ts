/** No reply from 511.org has been seen, so every live feed here is MADE UP from the published specification, and so is the timetable. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMuniProvider, muniDepartures, muniStop } from "../src/muni.ts";
import type { KeyedState } from "../src/shared-feed.ts";
import type { StationData } from "../src/timetable.ts";
import { ask, context, departures, madeUpFeed, pacific, SAMPLE_TIME as T, show, type MadeUpTrip } from "./helpers.ts";
import { loadMuni as load } from "./made-up-muni.ts";
import { memoryStore } from "./memory-store.ts";

const feed = (trips: MadeUpTrip[], at = T) => new Response(madeUpFeed(at, trips));
function setup(reply: () => Response, state?: unknown) {
  const store = memoryStore({ muni: state });
  const provider = createMuniProvider({ load, key: "k", store });
  const fetch = (async () => reply()) as unknown as typeof globalThis.fetch;
  const result = (now: number, id = "1001") => ask(provider, `muni:${id}`, context(now, fetch));
  return { store, result, at: async (now: number, id?: string) => show(departures(await result(now, id))) };
}
const live = (trips: MadeUpTrip[], id?: string) => setup(() => feed(trips)).at(T, id);
/** An outbound K: Hill Tunnel, then Balboa Park. Harbor is 1002 outbound in the timetable, 11002 on signs. */
const kay = (time: number, stop = "11002"): MadeUpTrip => ({
  id: "x", route: "K", calls: [{ stop: "11099", departure: time - 60 }, { stop, departure: time }, { stop: "11004", departure: time + 240 }, { stop: "11006", departure: time + 480 }, { stop: "11008", departure: time + 720 }],
});
const isK = (d: string) => d.includes(" K Balboa");

test("stop and line numbers are read with or without 511's prefix and in either numbering", () => {
  assert.deepEqual(["SF:19876", "19876", "9876", "SF:9876", "4321"].map(muniStop), ["9876", "9876", "9876", "9876", "4321"]);
});

test("a live car takes the place of the scheduled one of its line and platform", async () => {
  for (const stop of ["11002", "SF:11002", "1002"]) {
    // Scheduled at 14:36, 14:48, 15:00. The first car the feed has is at 14:49:29, so there is none at 14:36 or 14:48.
    assert.deepEqual((await live([kay(T + 900, stop)])).filter(isK).slice(0, 2), ["14:49:29 K Balboa Park (Outbound) live", "15:00:00 K Balboa Park (Outbound) scheduled"]);
  }
});

test("a live car changes nothing for other lines or the other platform, and buses are ignored", async () => {
  const others = (list: string[]) => list.filter((d) => !isK(d));
  const quiet = others(await live([]));
  assert.ok(quiet.length > 10);
  assert.deepEqual(others(await live([kay(T + 900), { id: "bus", route: "14", calls: [{ stop: "11002", departure: T + 60 }] }])), quiet);
});

test("a live time that has passed is never shown", async () => {
  const { at } = setup(() => feed([kay(T + 30)]));
  assert.ok((await at(T)).some((d) => d.endsWith("live")));
  assert.ok((await at(T + 40)).every((d) => !d.endsWith("live") && !d.startsWith("14:34")));
});

test("a car that ends its trip here is no departure, one that goes on is", async () => {
  const inbound = (...last: string[]): MadeUpTrip => ({ id: "x", route: "K", calls: ["11003", "11001", ...last].map((stop, i) => ({ stop, departure: T + 100 * (i + 1) })) });
  assert.ok((await live([inbound()])).every((d) => !d.endsWith("live")));
  // On to Folsom Street, under the name of its last stop, since trips with different signs end there.
  assert.ok((await live([inbound("11040")])).includes("14:37:49 K The Quay & Rope St live"));
  // The feed's list can stop early. A last stop where no trip ends says nothing.
  assert.ok((await live([{ id: "x", route: "K", calls: [{ stop: "11002", departure: T + 200 }] }])).some((d) => d.startsWith("14:37:49 K")));
});

test("the destination comes from the trip's own last stop. If that says nothing, only the direction is shown, and the list is incomplete", async () => {
  // Late in the evening a short N to Mill & Park comes 10 minutes behind its time, next to a scheduled N to the ballpark.
  const short = (...last: string[]): MadeUpTrip => ({ id: "x", route: "N", calls: [{ stop: "11020", departure: T + 200 }, ...last.map((stop, i) => ({ stop, departure: T + 400 + i * 100 }))] });
  const at = async (trip: MadeUpTrip) => {
    const result = await setup(() => feed([trip])).result(T, "1020");
    return [show(departures(result)).find((d) => d.endsWith("live")), result.status === "ok" && result.incomplete];
  };
  assert.deepEqual(await at(short("11021")), ["14:37:49 N Mill & Park (Inbound) live", undefined]);
  assert.deepEqual(await at(short("11021", "11003", "11001", "11023")), ["14:37:49 N Caltrain/Ballpark (Inbound) live", undefined]);
  assert.deepEqual(await at(short("11003", "11001")), ["14:37:49 N Harbor (Inbound) live", undefined]);
  assert.deepEqual(await at(short("11033")), ["14:37:49 N Inbound (Inbound) live", true]);
});

test("a trip whose last stops are skipped is shown to the last one it serves, and not from there", async () => {
  const cut = kay(T + 900);
  cut.calls[3]!.skipped = cut.calls[4]!.skipped = true; // Hill Tunnel and Balboa Park
  assert.ok((await live([cut])).includes("14:49:29 K Bell Tower (Outbound) live"));
  const atEnd = await live([cut], "1003");
  assert.ok(atEnd.every((d) => !d.endsWith("live")));
  // There it is the scheduled car that is cancelled, and no other.
  assert.deepEqual(atEnd.filter((d) => d.endsWith("cancelled")), ["14:52:00 K Balboa Park (Outbound) cancelled"]);
  assert.ok(!atEnd.includes("14:52:00 K Balboa Park (Outbound) scheduled"));
  // One that nobody expects, or whose scheduled time has passed, is not listed.
  assert.ok((await live([{ ...cut, route: "L" }], "1003")).every((d) => d.endsWith("scheduled")));
  const now = T + 431; // 14:41:40; the car of 14:40 is late
  const late = kay(now - 200);
  late.calls[3]!.skipped = late.calls[4]!.skipped = true;
  const shown = await setup(() => feed([late], now)).at(now, "1003");
  assert.ok(shown.every((d) => !d.includes(" K Balboa Park (Outbound) cancelled")) && shown.includes("14:52:00 K Balboa Park (Outbound) scheduled"));
});

test("cancelled trips and skipped stops give no live car", async () => {
  const skipped = kay(T + 900);
  skipped.calls[1]!.skipped = true;
  for (const trip of [{ ...kay(T + 900), relationship: 3 }, skipped]) assert.ok((await live([trip])).every((d) => d.endsWith("scheduled")));
});

test("which scheduled car a live one stands for: same line, same platform, within 15 minutes, and none within 5 minutes after the last", () => {
  // Two lines and two platforms. Times are minutes after noon.
  const noon = pacific("2027-01-04T12:00:00");
  const run = (scheduled: [line: "A" | "B", platform: 0 | 1, minutes: number[]][], cars: [line: string, platform: string, minute: number][], first = "0", feedAge = 0) => {
    const data: StationData = {
      index: {
        version: 1, system: "muni", build: "b", generatedAt: "2027-01-01T00:00:00Z", firstDate: "20270104", lastDate: "20270104", maxMinutes: 1440,
        routes: [{ name: "A" }, { name: "B" }], destinations: ["End"], directions: ["Inbound", "Outbound"], dates: { 20270104: [0] }, origins: ["1"], terminals: [], ends: { 99: 0 }, stations: ["1"], names: {},
      },
      station: {
        version: 1, build: "b", stationId: "muni:1", stops: [["10", ""], ["11", ""]],
        groups: scheduled.map(([line, platform]) => [line === "A" ? 0 : 1, 0, platform, platform, 0, 0]),
        services: { 0: scheduled.map(([, , minutes], i) => [i, minutes.map((m, j) => (j ? m - minutes[j - 1]! : 720 + m))]) },
      },
    };
    const trips = cars.map(([route, stop, minute]) => ({ route, endsEarly: false, calls: [{ stop: first, time: noon + minute * 60 - 1 }, { stop, time: noon + minute * 60 }, { stop: "99", time: noon + 9999 }] }));
    const { departures: list, incomplete } = muniDepartures(data, trips, noon + feedAge, noon);
    assert.equal(incomplete, false);
    return list.map((d) => `${d.route} ${d.direction} ${(d.departsAt - noon) / 60} ${d.source}`).sort();
  };
  assert.deepEqual(run([["A", 0, [20]]], [["A", "10", 6]]), ["A Inbound 6 live"]); // 14 minutes
  assert.deepEqual(run([["A", 0, [20]]], [["A", "10", 4]]), ["A Inbound 20 scheduled", "A Inbound 4 live"]); // 16 minutes
  assert.deepEqual(run([["B", 0, [6]], ["A", 0, [8]]], [["A", "10", 6]]), ["A Inbound 6 live", "B Inbound 6 scheduled"]);
  assert.deepEqual(run([["A", 1, [6]], ["A", 0, [8]]], [["A", "10", 6]]), ["A Inbound 6 live", "A Outbound 6 scheduled"]);
  // A scheduled time that has passed is not shown, but its late car is still recognised.
  assert.deepEqual(run([["A", 0, [-5, 10]]], []), ["A Inbound 10 scheduled"]);
  assert.deepEqual(run([["A", 0, [-5, 7]]], [["A", "10", 0.5]]), ["A Inbound 0.5 live", "A Inbound 7 scheduled"]);
  // The live car is the one of 12:10. The next is 5 minutes after it, or 6.
  assert.deepEqual(run([["A", 0, [10, 18]]], [["A", "10", 13]]), ["A Inbound 13 live"]);
  assert.deepEqual(run([["A", 0, [10, 19]]], [["A", "10", 13]]), ["A Inbound 13 live", "A Inbound 19 scheduled"]);
  // The last of several live cars counts, in whatever order the feed has them.
  assert.deepEqual(run([["A", 0, [10, 20, 23]]], [["A", "10", 19], ["A", "10", 9]]), ["A Inbound 19 live", "A Inbound 9 live"]);
  // On time to the second: scheduled while it waits where it begins, live once on its way.
  assert.deepEqual(run([["A", 0, [6]]], [["A", "10", 6]], "1"), ["A Inbound 6 scheduled"]);
  assert.deepEqual(run([["A", 0, [6]]], [["A", "10", 6]]), ["A Inbound 6 live"]);
  assert.deepEqual(run([["A", 0, [6]]], [["A", "10", 6]], "1", 360), ["A Inbound 6 live"]); // it has set off when the feed is made
  assert.deepEqual(run([["A", 0, [6]]], [["A", "10", 8]], "1"), ["A Inbound 8 live"]);
});

test("a late car that ends here does not cancel the next one, which comes on time", () => {
  const noon = pacific("2027-01-04T12:00:00");
  const data: StationData = {
    index: {
      version: 1, system: "muni", build: "b", generatedAt: "2027-01-01T00:00:00Z", firstDate: "20270104", lastDate: "20270104", maxMinutes: 1440,
      routes: [{ name: "A" }], destinations: ["End"], directions: ["Inbound"], dates: { 20270104: [0] }, origins: ["1"], terminals: [], ends: { 99: 0 }, stations: ["1"], names: {},
    },
    station: { version: 1, build: "b", stationId: "muni:1", stops: [["10", ""]], groups: [[0, 0, 0, 0, 0, 0]], services: { 0: [[0, [720, 12, 12, 12]]] } },
  };
  const at = (now: number, cars: [minute: number, ends: boolean][]) => muniDepartures(data, cars.map(([minute, ends]) => (
    { route: "A", endsEarly: ends, calls: [{ stop: "9", time: noon + minute * 60 - 60 }, { stop: "10", time: noon + minute * 60 }, ...(ends ? [] : [{ stop: "99", time: noon + 9999 }])] })), noon, noon + now * 60)
    .departures.map((d) => `${(d.departsAt - noon) / 60} ${d.cancelled ? "cancelled" : d.source}`).sort();
  // The car of 12:12 ends here at 12:20. The one of 12:24 goes on.
  assert.deepEqual(at(1, [[20, true], [24, false]]), ["12 cancelled", "24 live", "36 scheduled"]);
  assert.deepEqual(at(13, [[20, true], [24, false]]), ["24 live", "36 scheduled"]);
  // One that ends here after the last live one still covers what is due before it.
  assert.deepEqual(at(1, [[34, true], [24, false]]), ["24 live", "36 cancelled"]);
  assert.deepEqual(at(1, [[10, true], [34, false]]), ["12 cancelled", "34 live"]);
});

test("a car with no scheduled one near gets a direction only if all of its line go the same way from that platform", async () => {
  const noon = pacific("2027-01-04T12:00:00");
  const at = (ways: number[]) => {
    const data: StationData = {
      index: {
        version: 1, system: "muni", build: "b", generatedAt: "2027-01-01T00:00:00Z", firstDate: "20270104", lastDate: "20270104", maxMinutes: 1440,
        routes: [{ name: "A" }], destinations: ["End"], directions: ["Inbound", "Outbound"], dates: { 20270104: [0] }, origins: ["1"], terminals: [], ends: { 99: 0 }, stations: ["1"], names: {},
      },
      station: { version: 1, build: "b", stationId: "muni:1", stops: [["10", ""]], groups: ways.map((way) => [0, 0, way, 0, 0, 0]), services: { 0: ways.map((_, i) => [i, [900]]) } },
    };
    const trip = { route: "A", endsEarly: false, calls: [{ stop: "10", time: noon + 600 }, { stop: "99", time: noon + 900 }] };
    return muniDepartures(data, [trip], noon, noon).departures.filter((d) => d.source === "live").map((d) => [d.destination, d.direction]);
  };
  assert.deepEqual([at([0]), at([1]), at([1, 0])], [[["End", "Inbound"]], [["End", "Outbound"]], [["End", undefined]]]);
});

test("a whole feed of rail trips fits in the store, and is read back after a restart", async () => {
  const trips = Array.from({ length: 120 }, (_, i): MadeUpTrip => ({
    id: `${i}`, route: "N", calls: Array.from({ length: 40 }, (_, j) => ({ stop: String(13_000 + j), departure: T + 1000 + j * 60 })),
  }));
  // Buses are not kept: they would not fit.
  const buses = trips.flatMap((t) => [1, 2, 3].map((n): MadeUpTrip => ({ ...t, id: `${t.id}-${n}`, route: "14" })));
  const first = setup(() => feed([...buses, ...trips, kay(T + 900)]));
  await first.at(T);
  const saved = first.store.data.get("muni") as KeyedState;
  assert.ok(saved.trips?.length === 121 && JSON.stringify(saved).length < 120_000);
  const second = setup(() => new Response("", { status: 500 }), saved);
  assert.ok((await second.at(T + 60)).some((d) => isK(d) && d.endsWith("live")));
});
