/** The timetable is Caltrain's own. No reply from 511.org has been seen, so the live feeds are MADE UP from that timetable. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { csvRecords } from "@train-time/data/csv";
import { caltrainRules, createCaltrainProvider } from "../src/caltrain.ts";
import { liveDepartures } from "../src/live.ts";
import type { StationData } from "../src/timetable.ts";
import { ask, context, departures, fixtureText, load, madeUpFeed, pacific, SAMPLE_TIME as T, show, type MadeUpTrip } from "./helpers.ts";
import { memoryStore } from "./memory-store.ts";

const MIDNIGHT = pacific("2026-12-27T00:00:00");
const stopTimes = [...csvRecords(fixtureText("gtfs/caltrain/stop_times.txt"), ["trip_id", "departure_time", "stop_id"])];

/** Train `id` as a feed would have it at 14:34:29: the stops ahead, all `late` seconds behind the timetable. */
function train(id: string, late = 0): MadeUpTrip {
  const calls = stopTimes.filter((s) => s.trip_id === id).map((s) => {
    const [h, m] = s.departure_time.split(":").map(Number) as [number, number];
    return { stop: s.stop_id, departure: MIDNIGHT + h * 3600 + m * 60 + late };
  });
  const ahead = calls.filter((c) => c.departure >= T);
  return {
    id, route: "Local Weekend", direction: Number(id) % 2 ? 0 : 1,
    calls: ahead.map((c, i) => (i === 0 && ahead.length === calls.length ? c : { ...c, arrival: c.departure - 40 })),
  };
}
const answer = (id: string, trips: MadeUpTrip[], now = T) => ask(createCaltrainProvider({ load, key: "k", store: memoryStore() }), `caltrain:${id}`,
  context(now, (async () => new Response(madeUpFeed(now, trips))) as unknown as typeof fetch));
const list = async (...args: Parameters<typeof answer>) => show(departures(await answer(...args)));

test("live trains with direction, type and last stop; those the feed leaves out are scheduled", async () => {
  assert.deepEqual((await list("palo_alto", [train("626", 30), train("631", 40)])).slice(0, 4), [
    "14:46:30 Local Tamien (Southbound) live", "14:54:40 Local San Francisco (Northbound) live",
    "15:16:00 Local San Jose Diridon (Southbound) scheduled", "15:24:00 Local San Francisco (Northbound) scheduled",
  ]);
});

test("trains with 511's prefix, or the letter of a modified schedule, are recognised", async () => {
  const trip = train("626", 30);
  const prefixed = { ...trip, id: "CT:M626", route: "CT:Local Weekend", calls: trip.calls.map((c) => ({ ...c, stop: `CT:${c.stop}` })) };
  assert.equal((await list("palo_alto", [prefixed]))[0], "14:46:30 Local Tamien (Southbound) live");
});

test("trains that end at San Jose Diridon are not listed there", async () => {
  const shown = await list("sj_diridon", [train("624", 60), train("626", 20)]);
  assert.ok(shown.includes("15:15:20 Local Tamien (Southbound) live"));
  assert.ok(shown.every((d) => !d.includes("Local San Jose")));
});

test("types on weekdays, and the South County trains", async () => {
  assert.ok((await list("palo_alto", [])).includes("06:43:00 Express San Francisco (Northbound) scheduled"));
  assert.ok((await list("palo_alto", [])).includes("06:10:00 Limited San Francisco (Northbound) scheduled"));
  assert.ok((await list("tamien", [])).includes("06:35:00 South County San Jose Diridon (Northbound) scheduled"));
});

test("a train that will start late is live, one that starts on time is scheduled", async () => {
  assert.equal((await list("san_francisco", [train("630", 600)]))[0], "15:05:00 Local Tamien (Southbound) live");
  assert.equal((await list("san_francisco", [train("630", 60)]))[0], "14:55:00 Local Tamien (Southbound) scheduled");
  assert.ok((await list("palo_alto", [train("630", 600)])).includes("15:56:00 Local Tamien (Southbound) live"));
});

test("a cancelled train without stops is found on the right day", async () => {
  // Sunday 27 December, 19:30. Train 805 leaves Tamien on Monday at 06:35, and not on Sundays.
  const evening = T + 17_731;
  const first = async (trip: Partial<MadeUpTrip>) => (await list("tamien", [{ id: "805", relationship: 3, calls: [], ...trip }], evening)).filter((d) => d.startsWith("06:35"))[0]!;
  assert.match(await first({}), /cancelled$/);
  // With a date, only that day's train.
  assert.match(await first({ date: "20261228" }), /cancelled$/);
  assert.match(await first({ date: "20261227" }), /scheduled$/);
  // Train 602 leaves San Francisco at 07:55 on Saturday and Sunday. Within 12 hours after one, a cancellation is not the next one's.
  const data = { index: await load("caltrain/index.json", context(T), { reload: false }), station: await load("caltrain/stations/san_francisco.json", context(T), { reload: false }) } as StationData;
  const next = (time: string) => liveDepartures(data, { timestamp: pacific(time), trips: [{ id: "602", route: "", cancelled: true, calls: [] }] }, pacific(time), caltrainRules)
    .departures.filter((d) => d.departsAt === pacific("2026-12-27T07:55:00")).map((d) => d.cancelled === true);
  assert.deepEqual([next("2026-12-26T19:50:00"), next("2026-12-26T20:00:00")], [[false], [true]]);
});

test("after midnight, a trip is recognised by the service date or the calendar's, in either form", async () => {
  // Train 668 of Saturday 26 December leaves San Francisco on Sunday at 00:05, and Sunday's on Monday at 00:05.
  const now = pacific("2026-12-27T00:01:00");
  const at = async (trip: Partial<MadeUpTrip>) => (await list("san_francisco", [{ id: "668", calls: [], ...trip }], now)).filter((d) => d.startsWith("00:"));
  const late = [{ stop: "70012", departure: now + 840 }, { stop: "70172", departure: now + 3900 }];
  for (const date of ["20261226", "20261227", "2026-12-26", "2026-12-27", undefined, "", "27.12.2026", "December"]) {
    assert.deepEqual(await at({ date, calls: late }), ["00:15:00 Local Tamien (Southbound) live"], date);
    assert.deepEqual((await at({ date, calls: late, relationship: 3 })), ["00:05:00 Local Tamien (Southbound) cancelled"], date);
    assert.deepEqual(await at({ date, relationship: 3 }), ["00:05:00 Local Tamien (Southbound) cancelled"], date);
  }
  // A skipped stop may have no time.
  assert.deepEqual(await at({ calls: [{ stop: "70012", skipped: true }, late[1]!] }), ["00:05:00 Local Tamien (Southbound) cancelled"]);
  // Another day's.
  for (const date of ["20261225", "20261228"]) {
    assert.deepEqual(await at({ date, relationship: 3 }), ["00:05:00 Local Tamien (Southbound) scheduled"], date);
  }
  // On Saturday evening, Sunday's date without times means the train a day later, which is what the specification says.
  const evening = pacific("2026-12-26T23:30:00");
  assert.ok((await list("san_francisco", [{ id: "668", date: "20261227", relationship: 3, calls: [] }], evening)).includes("00:05:00 Local Tamien (Southbound) scheduled"));
  // With times it is clear which one is meant, also for the train of Monday 00:05 with Sunday's date.
  const sunday = pacific("2026-12-27T23:50:00");
  const next = async (date: string) => (await list("san_francisco", [{ id: "668", date, calls: [{ stop: "70012", departure: sunday + 1500 }, { stop: "70172", departure: sunday + 4500 }] }], sunday)).filter((d) => d.startsWith("00:"));
  for (const date of ["20261227", "20261228"]) assert.ok((await next(date)).includes("00:15:00 Local Tamien (Southbound) live"), date);
});

test("a stop beyond the end of a shortened list is scheduled, and not before the train can get there", async () => {
  const cut = (late: number) => { const t = train("626", late); return { ...t, calls: t.calls.slice(0, late ? 4 : 2) }; };
  assert.ok((await list("palo_alto", [cut(0)])).includes("14:46:00 Local Tamien (Southbound) scheduled"));
  // Half an hour late, it leaves the last stop in the list at 14:49.
  assert.ok((await list("palo_alto", [cut(1800)])).includes("14:49:00 Local Tamien (Southbound) scheduled"));
  // The same if the last one listed is skipped and has no time. 70142 is the last stop before Palo Alto.
  const late = cut(1800);
  const skips = { ...late, calls: [late.calls.at(-1)!, { stop: "70142", skipped: true }, { stop: "70192", departure: T + 3000 }] };
  assert.ok((await list("palo_alto", [skips])).includes("14:49:00 Local Tamien (Southbound) scheduled"));
  assert.ok((await list("palo_alto", [{ ...skips, calls: skips.calls.slice(1) }])).includes("14:46:00 Local Tamien (Southbound) scheduled"));
});

test("a train that has passed the station is not listed again, and a trip without stops hides nothing", async () => {
  const trip = train("626");
  assert.ok((await list("palo_alto", [{ ...trip, calls: trip.calls.filter((c) => Number(c.stop) > 70172) }])).every((d) => !d.startsWith("14:46")));
  assert.ok((await list("palo_alto", [{ ...trip, calls: [] }])).includes("14:46:00 Local Tamien (Southbound) scheduled"));
});

test("a cancelled train and a skipped stop are shown as cancelled", async () => {
  assert.ok((await list("palo_alto", [{ ...train("626"), relationship: 3 }])).includes("14:46:00 Local Tamien (Southbound) cancelled"));
  const trip = train("626");
  const skipped = { ...trip, calls: trip.calls.map((c) => (c.stop === "70172" ? { ...c, skipped: true } : c)) };
  assert.ok((await list("palo_alto", [skipped])).includes("14:46:00 Local Tamien (Southbound) cancelled"));
});

test("a train that ends early is shown to its last served stop, and as cancelled from there on", async () => {
  // It goes no further than California Av.
  const trip = train("626", 30);
  const at = trip.calls.findIndex((c) => c.stop === "70192");
  const short = { ...trip, calls: trip.calls.map((c, i) => (i > at ? { ...c, skipped: true } : c)) };
  assert.equal((await list("palo_alto", [short]))[0], "14:46:30 Local California Avenue (Southbound) live");
  assert.equal((await list("california_ave", [short]))[0], "14:49:00 Local Tamien (Southbound) cancelled");
  assert.ok((await list("sj_diridon", [short])).includes("15:15:00 Local Tamien (Southbound) cancelled"));
});

test("where the feed's list ends with skipped stops, the train does not come to those beyond it either", async () => {
  const trip = train("626", 30);
  const at = trip.calls.findIndex((c) => c.stop === "70142"); // Palo Alto is 70172
  const short = { ...trip, calls: trip.calls.slice(0, at + 1).map((c, i) => (i === at ? { ...c, skipped: true } : c)) };
  assert.ok((await list("palo_alto", [short])).includes("14:46:00 Local Tamien (Southbound) cancelled"));
});

test("a cancelled train is not listed once its time has passed", async () => {
  const cancelled = [{ ...train("626"), relationship: 3 }];
  assert.ok((await list("palo_alto", cancelled, T + 691)).some((d) => d.startsWith("14:46:00")));
  assert.ok((await list("palo_alto", cancelled, T + 692)).every((d) => !d.startsWith("14:46:00")));
});

test("a train still at its first stop after its time is live further on, and scheduled before that", async () => {
  const at = async (first: number) => (await list("palo_alto", [{ id: "630", route: "Local Weekend", direction: 1, calls: [{ stop: "70012", departure: first }, { stop: "70172", arrival: T + 4245, departure: T + 4291 }] }])).find((d) => d.startsWith("15:46"));
  assert.deepEqual([await at(T + 10), await at(T - 10)], ["15:46:00 Local Tamien (Southbound) scheduled", "15:46:00 Local Tamien (Southbound) live"]);
});

test("a trip under an unknown name takes the nearest train's place, but not its destination", async () => {
  // The feed's names for trips and types may turn out to be others.
  const trip = train("626", 60);
  for (const route of ["Local Weekend", "L1", ""]) {
    const shown = await list("palo_alto", [{ ...trip, id: "x", route }]);
    assert.equal(shown[0], `14:47:00 ${route === "Local Weekend" ? "Local" : "Caltrain"} Southbound (Southbound) live`);
    assert.ok(shown.every((d) => !d.startsWith("14:46:00")));
  }
});

test("an unknown train is not taken for one that ends here", () => {
  const noon = pacific("2027-01-04T12:00:00");
  const data: StationData = {
    index: {
      version: 1, system: "caltrain", build: "b", generatedAt: "2027-01-01T00:00:00Z", firstDate: "20270104", lastDate: "20270104", maxMinutes: 1440,
      routes: [{ name: "Local" }], destinations: ["Here", "Beyond"], directions: ["Southbound"], dates: { 20270104: [0] }, origins: ["1"], terminals: [], ends: {}, stations: ["X"], names: {},
    },
    // One ends here at 12:10. Another goes on at 12:14.
    station: { version: 1, build: "b", stationId: "caltrain:x", stops: [["70262", ""]], groups: [[0, 0, 0, 0, 1, 0], [0, 1, 0, 0, 0, 0]], services: { 0: [[0, [730], [1]], [1, [734], [2]]] } },
  };
  const trip = { id: "x", route: "Local", direction: 1, cancelled: false, calls: ["70262", "70272"].map((stop, i) => ({ stop, arrival: noon + 660 + i, departure: noon + 660 + i, skipped: false })) };
  const { departures: found } = liveDepartures(data, { timestamp: noon, trips: [trip] }, noon, caltrainRules);
  assert.deepEqual(found.map((d) => [d.destination, d.departsAt - noon, d.source]), [["Southbound", 660, "live"]]);
});

test("an extra train is shown with its direction only, and the list is then incomplete", async () => {
  const result = await answer("palo_alto", [{ ...train("626", 1000), id: "9001" }]);
  const shown = show(departures(result));
  assert.ok(shown.includes("15:02:40 Local Southbound (Southbound) live"));
  assert.ok(shown.includes("14:46:00 Local Tamien (Southbound) scheduled"));
  assert.ok(result.status === "ok" && result.incomplete);
});

test("a feed that stands still gives the timetable", async () => {
  const later = T + 7200;
  assert.ok((await list("palo_alto", ["626", "627", "628", "631"].map((id) => train(id)), later)).every((d) => d.endsWith("scheduled")));
});
