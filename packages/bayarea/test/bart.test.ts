import assert from "node:assert/strict";
import { test } from "node:test";
import { bartRules, BART_FEED, createBartProvider } from "../src/bart.ts";
import { readGtfsRealtime } from "../src/feeds.ts";
import { rowsBetween, type StationTimetable, type TimetableIndex } from "../src/timetable.ts";
import { ask, context, departures, fixture, load, madeUpFeed, pacific, replies, SAMPLE_TIME as T, show, type MadeUpTrip } from "./helpers.ts";

const sample = fixture("bart-tripupdate.pb");
const answer = (id: string, body: Uint8Array | string = sample, now = T, init?: ResponseInit) =>
  ask(createBartProvider({ load }), `bart:${id}`, context(now, replies(body, init)));
const list = async (...args: Parameters<typeof answer>) => show(departures(await answer(...args)));
/** A made-up feed of the sample's time, with trips that the real timetable knows. */
const made = (trips: MadeUpTrip[], at = T) => madeUpFeed(at, trips);

test("real feed: live times replace the timetable's, and trains it leaves out stay as scheduled", async () => {
  assert.deepEqual((await list("EMBR")).slice(0, 8), [
    "14:37:00 Blue Daly City (Platform 1) scheduled", "14:38:00 Green Berryessa (Platform 2) scheduled", "14:40:00 Yellow SFO Airport (Platform 1) scheduled",
    "14:40:00 Yellow Antioch (Platform 2) scheduled", "14:45:00 Green Daly City (Platform 1) scheduled", "14:46:00 Blue Dublin/Pleasanton (Platform 2) scheduled",
    "14:48:49 Red Millbrae (Platform 1) live", "14:50:25 Red Richmond (Platform 2) live",
  ]);
  const result = await answer("EMBR");
  assert.ok(result.status === "ok" && result.feedUpdatedAt === T);
});

test("real feed: Millbrae trains at the airport are listed once, though it calls there twice", async () => {
  const red = (await list("SFIA")).filter((d) => d.includes("Red Millbrae"));
  assert.deepEqual(red.slice(0, 2), ["14:46:05 Red Millbrae (Platform 2) live", "15:04:36 Red Millbrae (Platform 2) live"]);
});

test("real feed: trains that end at Millbrae, Antioch or Richmond are no departures there", async () => {
  for (const [id, name] of [["MLBR", "Millbrae"], ["ANTC", "Antioch"], ["RICH", "Richmond"]] as const) {
    assert.ok((await list(id)).every((d) => !d.includes(` ${name} [`)), id);
  }
});

test("real feed: the Antioch branch matches by time, since its trip IDs differ from the timetable's", async () => {
  assert.deepEqual((await list("PCTR")).slice(0, 3), [
    "14:34:30 Yellow SFO Airport (Platform 2) live", "14:46:29 Yellow Antioch (Platform 1) live", "14:54:00 Yellow SFO Airport (Platform 2) scheduled",
  ]);
  // The feed has the next one at 15:06:29, but it has yet to leave Pittsburg/Bay Point.
  assert.ok((await list("PCTR")).includes("15:05:00 Yellow Antioch (Platform 1) scheduled"));
  // Its train is due at 14:48:03 but has not set off, so this is the timetable's time.
  assert.equal((await list("ANTC"))[0], "14:47:00 Yellow SFO Airport (Platform 2) scheduled");
});

test("real feed: a train on time that waits at its first stop is scheduled, a late one is live", async () => {
  const green = (await list("DALY")).filter((d) => d.includes("Green"));
  assert.ok(green.every((d) => d.endsWith("scheduled")));
  assert.equal((await list("PITT"))[0], "14:35:08 Yellow SFO Airport (Platform 2) live"); // 8 minutes late at its first stop
});

test("the train to Antioch keeps that name at stops before Pittsburg/Bay Point, where its live trip ends", async () => {
  const north = (await list("CONC")).filter((d) => d.includes("(Platform 1)"));
  assert.equal(north[0], "14:44:23 Yellow Antioch (Platform 1) live");
});

test("a train on its way is live, also at a stop where other trains begin (made up)", async () => {
  // On time, and next at Concord, where some trains begin. This one comes from Antioch.
  const shown = await list("CONC", made([{ id: "1973146", calls: [{ stop: "C60-2", departure: T + 1320, delay: 0 }, { stop: "C50-2", departure: T + 1700, delay: 0 }] }]));
  assert.ok(shown.includes("14:56:29 Yellow SFO Airport (Platform 2) live"), shown.join());
});

test("an on-time train that waits at Pittsburg/Bay Point is scheduled, though the timetable has it come from Antioch (made up)", async () => {
  const at = async (delay: number) => (await list("PITT", made([{ id: "1973146", calls: [{ stop: "C80-2", departure: T + 721 + delay, delay }, { stop: "C70-2", departure: T + 1100 + delay, delay }] }]))).filter((d) => d.includes("(Platform 2)"))[0];
  assert.equal(await at(0), "14:46:00 Yellow SFO Airport (Platform 2) scheduled");
  assert.equal(await at(100), "14:48:10 Yellow SFO Airport (Platform 2) live"); // the feed says it is late, if only a little
  assert.equal(await at(300), "14:51:30 Yellow SFO Airport (Platform 2) live");
});

test("a train that ends early is shown to its last served stop, and as cancelled from there on (made up)", async () => {
  // Train 1973604 to Millbrae turns back at Daly City. Its later stops are marked as skipped.
  const calls = [{ stop: "M16-1", departure: T + 900, delay: 60 }, { stop: "M90-1", departure: T + 2000, delay: 60 }, { stop: "W10-1", departure: T + 2200, skipped: true }, { stop: "Y10-1", departure: T + 2600, skipped: true }];
  assert.ok((await list("EMBR", made([{ id: "1973604", calls }]))).includes("14:49:29 Red Daly City (Platform 1) live"));
  assert.ok((await list("DALY", made([{ id: "1973604", calls }]))).includes("15:07:00 Red Millbrae (Platform 1) cancelled"));
  // Under an unknown name too, and then nothing is said of it at Daly City.
  const unknown = made([{ id: "999", calls }]);
  const atEmbarcadero = await list("EMBR", unknown);
  assert.ok(atEmbarcadero.includes("14:49:29 Red Daly City (Platform 1) live"));
  assert.ok(!atEmbarcadero.includes("14:48:00 Red Millbrae (Platform 1) scheduled")); // the same train
  assert.ok((await list("DALY", unknown)).every((d) => !d.endsWith("live")));
});

test("only the last listed stop skipped: the train still goes to its end, which the feed does not list (made up)", async () => {
  const at = async (station: string, id: string, stops: string[], skipped: number, from = 900) => {
    const calls = stops.map((stop, i) => ({ stop, departure: T + from + i * 200, delay: 60, skipped: i >= stops.length - skipped }));
    return (await list(station, made([{ id, calls }]))).filter((d) => !d.endsWith("scheduled"));
  };
  // To Richmond, which is after El Cerrito del Norte (R50).
  const data = { index: await load("bart/index.json", context(T), { reload: false }) as TimetableIndex, station: await load("bart/stations/DELN.json", context(T), { reload: false }) as StationTimetable };
  const row = rowsBetween(data.index, data.station, T + 600, T + 7200).find((r) => r.stop === "R50-1" && r.destination === "Richmond")!;
  const from = row.time - T - 400;
  const north = (station: string, skipped: number) => at(station, row.trip!, ["R30-1", "R40-1", "R50-1"], skipped, from);
  assert.deepEqual((await north("PLZA", 1)).map((d) => d.slice(9)), [`${row.route.name} Richmond (Platform 1) live`]);
  assert.deepEqual((await north("DELN", 1)).map((d) => d.slice(9)), [`${row.route.name} Richmond (Platform 1) cancelled`]);
  assert.deepEqual((await north("PLZA", 2)).map((d) => d.slice(9)), [`${row.route.name} Richmond (Platform 1) cancelled`]);
  // The same under an unknown name.
  assert.deepEqual((await at("PLZA", "999", ["R30-1", "R40-1", "R50-1"], 1, from)).map((d) => d.slice(d.lastIndexOf("Richmond"))), ["Richmond (Platform 1) live"]);
  // To Millbrae, with a list that is cut off after a skipped stop: stations beyond it still have the train.
  const red = ["M16-1", "M20-1", "M30-1"];
  assert.deepEqual(await at("EMBR", "1973604", red, 1), ["14:49:29 Red Millbrae (Platform 1) live"]);
  assert.ok((await list("DALY", made([{ id: "1973604", calls: red.map((stop, i) => ({ stop, departure: T + 900 + i * 100, delay: 60, skipped: i === 2 })) }]))).includes("15:07:00 Red Millbrae (Platform 1) scheduled"));
  // Some trains end at the airport, but for this one it is the last stop before its end.
  assert.deepEqual(await at("EMBR", "1973604", ["M16-1", "W30-1", "Y10-2"], 1), ["14:49:29 Red Millbrae (Platform 1) live"]);
  // After Pittsburg Center, Antioch is listed alone. Before that, only Pittsburg Center is, as in the real sample.
  assert.deepEqual((await at("PCTR", "999", ["E20-1"], 0)).map((d) => d.slice(9)), ["Yellow Antioch (Platform 1) live"]);
  assert.deepEqual((await at("PCTR", "999", ["E20-1"], 1)).map((d) => d.slice(9)), ["Yellow Antioch (Platform 1) cancelled"]);
  // If Antioch were listed with it, so there a single skipped stop is the end.
  assert.deepEqual((await at("PCTR", "999", ["E20-1", "E30-2"], 1)), []);
  assert.deepEqual((await at("PCTR", "999", ["E20-1", "E30-2"], 0)).map((d) => d.slice(9)), ["Yellow Antioch (Platform 1) live"]);
});

test("a list cut off at a stop where few trains end does not cancel the train beyond it (made up)", async () => {
  // One train a day ends at Bay Fair (A50-2). A train from further south that skips it goes on.
  const data = { index: await load("bart/index.json", context(T), { reload: false }) as TimetableIndex };
  assert.ok(data.index.terminals.includes("A50-2"));
  const calls = [{ stop: "M16-1", departure: T + 900, delay: 60 }, { stop: "A50-2", departure: T + 2000, delay: 60, skipped: true }];
  assert.ok((await list("EMBR", made([{ id: "1973604", calls }]))).includes("14:49:29 Red Millbrae (Platform 1) live"));
});

test("a trip without stops that is not cancelled hides nothing (made up)", async () => {
  assert.ok((await list("EMBR", made([{ id: "1973604", calls: [] }]))).includes("14:48:00 Red Millbrae (Platform 1) scheduled"));
});

test("a train on time that goes on from a stop where others begin is live there (made up)", async () => {
  const data = { index: await load("bart/index.json", context(T), { reload: false }) as TimetableIndex, station: await load("bart/stations/DALY.json", context(T), { reload: false }) as StationTimetable };
  const rows = rowsBetween(data.index, data.station, T + 600, T + 7200).filter((r) => r.stop === "M90-2");
  // The timetable has trains that begin at this platform, and trains from further south.
  const sourceOf = async (begins: boolean) => {
    const row = rows.find((r) => (r.origin === "M90-2") === begins)!;
    const shown = departures(await answer("DALY", made([{ id: row.trip!, calls: [{ stop: "M90-2", departure: row.time, delay: 0 }, { stop: "M80-2", departure: row.time + 240, delay: 0 }] }])));
    return shown.filter((d) => d.departsAt === row.time && d.route === row.route.name && d.direction === "Platform 2").map((d) => d.source);
  };
  assert.deepEqual([await sourceOf(false), await sourceOf(true)], [["live"], ["scheduled"]]);
});

test("a trip under an unknown name that is cancelled, or skips the stop, is not listed (made up)", async () => {
  const calls = [{ stop: "M16-1", departure: T + 840, delay: 60 }, { stop: "M80-1", departure: T + 2000 }];
  for (const trip of [{ id: "999", relationship: 3, calls }, { id: "999", calls: [{ ...calls[0]!, skipped: true }, calls[1]!] }]) {
    assert.ok((await list("EMBR", made([trip]))).every((d) => d.endsWith("scheduled")));
  }
});

test("a train past its time is overdue only while the feed still has it there (made up)", async () => {
  const feed = (departure: number, at = T) => made([{ id: "1973604", calls: [{ stop: "M16-1", departure: T + departure, delay: 100 }, { stop: "M20-1", departure: T + departure + 60 }] }], at);
  assert.equal((await list("EMBR", feed(-30)))[0], "14:33:59 Red Millbrae (Platform 1) overdue");
  assert.ok((await list("EMBR", feed(-901))).every((d) => !d.includes("overdue")));
  // The feed is a minute old and the train was due after it was made: it has left by now.
  const later = await list("EMBR", feed(30), T + 60);
  assert.ok(later.every((d) => !d.includes("overdue") && !d.startsWith("14:34:59")));
  // And its scheduled row, 14 minutes later, must not come back.
  assert.ok(later.every((d) => !d.startsWith("14:48:00")));
});

test("cancelled trips and skipped stops are shown as cancelled at the scheduled time (made up)", async () => {
  const cancelled = await list("EMBR", made([{ id: "1973604", relationship: 3, calls: [] }]));
  assert.ok(cancelled.includes("14:48:00 Red Millbrae (Platform 1) cancelled"));
  assert.ok(!cancelled.includes("14:48:00 Red Millbrae (Platform 1) scheduled"));
  const skipped = await list("EMBR", made([{ id: "1973604", calls: [{ stop: "K20-2", departure: T + 60, delay: 0 }, { stop: "M16-1", departure: T + 900, skipped: true }, { stop: "M20-1", departure: T + 960 }] }]));
  assert.ok(skipped.includes("14:48:00 Red Millbrae (Platform 1) cancelled"));
  // Skipped where it would have ended: not a departure in the first place.
  assert.ok((await list("MLBR", made([{ id: "1973602", relationship: 3, calls: [] }]))).every((d) => !d.includes("cancelled")));
});

test("a stop missing from the middle of a trip is shown as scheduled, not before the train can be there (made up)", async () => {
  const calls = (delay: number) => [{ stop: "K30-2", departure: T + 500 + delay, delay }, { stop: "M20-1", departure: T + 900 + delay, delay }];
  assert.ok((await list("EMBR", made([{ id: "1973604", calls: calls(0) }]))).includes("14:48:00 Red Millbrae (Platform 1) scheduled"));
  // 20 minutes late: it leaves the stop before at 15:02:49.
  assert.ok((await list("EMBR", made([{ id: "1973604", calls: calls(1200) }]))).includes("15:02:49 Red Millbrae (Platform 1) scheduled"));
  // A skipped stop without a time says nothing about when. Here the list is cut off after one.
  const at = async (stops: MadeUpTrip["calls"]) => (await list("EMBR", made([{ id: "1973604", calls: stops }]))).filter((d) => d.includes("Red Millbrae"))[0];
  const skipped = { stop: "K20-2", skipped: true };
  assert.equal(await at([calls(1200)[0]!, skipped]), "15:02:49 Red Millbrae (Platform 1) scheduled");
  for (const stops of [[skipped], [skipped, calls(0)[1]!]]) assert.equal(await at(stops), "14:48:00 Red Millbrae (Platform 1) scheduled");
});

test("a train that has passed the station already is not listed again from the timetable (made up)", async () => {
  // Early: it has left Embarcadero (M16) and is on its way to Montgomery (M20).
  const early = await list("EMBR", made([{ id: "1973604", calls: [{ stop: "M20-1", departure: T + 60, delay: -810 }] }]));
  assert.ok(early.every((d) => !d.startsWith("14:48:00")));
});

test("a trip under an unknown name replaces the scheduled train closest in time, or is shown by itself (made up)", async () => {
  const unknown = (departure: number, last = "Y10-1") => made([{ id: "999", calls: [{ stop: "M16-1", departure: T + departure, delay: 60 }, { stop: last, departure: T + departure + 1800 }] }]);
  const near = await list("EMBR", unknown(840));
  assert.ok(near.includes("14:48:29 Red Millbrae (Platform 1) live"));
  assert.ok(!near.includes("14:48:00 Red Millbrae (Platform 1) scheduled"));
  // Whatever delay it reports: here only the live time counts.
  const late = await list("EMBR", made([{ id: "999", calls: [{ stop: "M16-1", departure: T + 840, delay: 840 }, { stop: "Y10-1", departure: T + 2640 }] }]));
  assert.ok(!late.includes("14:48:00 Red Millbrae (Platform 1) scheduled"));
  // To Daly City two lines run, but only one train is near enough.
  assert.ok((await list("EMBR", unknown(600, "M80-1"))).includes("14:44:29 Green Daly City (Platform 1) live"));
  // At night there is none near. The line cannot be told, so none is claimed.
  const night = T + 12 * 3600;
  const alone = await list("EMBR", madeUpFeed(night, [{ id: "999", calls: [{ stop: "M16-1", departure: night + 60, delay: 0 }, { stop: "M80-1", departure: night + 1000 }] }]), night);
  assert.equal(alone[0], "02:35:29 BART Daly City (Platform 1) live");
});

test("an unknown trip is matched to a train with the same destination, not just the closest one (made up)", async () => {
  // The closest is the Red train at 14:48. This one goes to Daly City, like the Green train at 14:45.
  const shown = await list("EMBR", made([{ id: "999", calls: [{ stop: "M16-1", departure: T + 800, delay: 60 }, { stop: "M80-1", departure: T + 1700 }] }]));
  assert.ok(shown.includes("14:47:49 Green Daly City (Platform 1) live") && shown.includes("14:48:00 Red Millbrae (Platform 1) scheduled"));
});

test("several unknown trips take the scheduled trains' places in order of time (made up)", async () => {
  const times = departures(await answer("EMBR", made([]))).filter((d) => d.destination === "SFO Airport").map((d) => d.departsAt);
  const i = times.findIndex((t, n) => n > 0 && t - times[n - 1]! === 1200 && times[n + 1]! - t === 1200);
  assert.ok(i > 0);
  // The second train is as near to the first one's time as to its own. If it were looked at first, it would take that.
  const trip = (id: string, time: number) => ({ id, calls: [{ stop: "M16-1", departure: time, delay: 60 }, { stop: "W30-1", departure: time + 1600 }, { stop: "Y10-1", departure: time + 1800 }] });
  const trips = [trip("999", times[i]! + 600), trip("998", times[i]! + 60)];
  const shown = await Promise.all([trips, [...trips].reverse()].map((order) => list("EMBR", made(order))));
  assert.deepEqual(shown[0], shown[1]);
});

test("a feed with fewer than three old trips is not frozen (made up)", async () => {
  const old = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), calls: [{ stop: "M16-1", departure: T - 400 }] }));
  const live = { id: "1973604", calls: [{ stop: "M16-1", departure: T + 900, delay: 60 }] };
  const isLive = async (n: number) => (await list("EMBR", made([...old(n), live]))).some((d) => d.endsWith("live"));
  assert.deepEqual([await isLive(2), await isLive(3)], [true, false]);
});

test("on the Antioch branch, a scheduled train that the feed leaves out before a live one is not coming (made up)", async () => {
  const shown = await list("PCTR", made([{ id: "662", calls: [{ stop: "E20-1", departure: T + 700, delay: 0 }] }, { id: "9", calls: [{ stop: "E20-2", departure: T + 1900 }] }]));
  assert.ok(!shown.includes("14:54:00 Yellow SFO Airport (Platform 2) scheduled"));
  assert.ok(shown.includes("15:06:09 Yellow SFO Airport (Platform 2) live") && shown.includes("15:34:00 Yellow SFO Airport (Platform 2) scheduled"));
});

test("on the Antioch branch, a cancelled trip or a skipped stop cancels its scheduled train (made up from the real sample)", async () => {
  const real = readGtfsRealtime(sample).trips.filter((t) => t.calls.some((c) => c.stop.startsWith("E")));
  const at = async (station: string, change: (t: MadeUpTrip) => MadeUpTrip) => (await list(station, made(real.map((t) => change({ ...t, relationship: undefined })))))
    .filter((d) => d < "15:50").map((d) => d.replace(/ Yellow (.).*\) /, " $1 "));
  const skip = (stop: string, timed: boolean) => (t: MadeUpTrip): MadeUpTrip => ({ ...t, calls: t.calls.map((c) => (!c.stop.startsWith(stop) ? c : timed ? { ...c, skipped: true } : { stop: c.stop, skipped: true })) });
  const cancel = (id: string) => (t: MadeUpTrip): MadeUpTrip => (t.id === id ? { ...t, relationship: 3 } : t);
  const same = (t: MadeUpTrip) => t;
  assert.deepEqual(await at("PCTR", same), ["14:34:30 S live", "14:46:29 A live", "14:54:00 S scheduled", "15:05:00 A scheduled", "15:14:00 S scheduled", "15:25:00 A scheduled", "15:34:00 S scheduled", "15:45:00 A scheduled"]);
  const none = ["14:45:00 A cancelled", "14:54:00 S cancelled", "15:05:00 A cancelled", "15:14:00 S cancelled", "15:25:00 A cancelled", "15:34:00 S cancelled", "15:45:00 A cancelled"];
  assert.deepEqual(await at("PCTR", skip("E20", true)), none);
  // Without times, only trips with another stop can be placed.
  assert.deepEqual(await at("PCTR", skip("E20", false)), none.map((d) => (d.includes(" A ") ? d.replace("cancelled", "scheduled") : d)));
  assert.deepEqual(await at("ANTC", skip("E30", false)), ["14:47:00 S cancelled", "15:07:00 S cancelled", "15:27:00 S cancelled", "15:47:00 S cancelled"]);
  // One trip, among others that come.
  for (const station of ["PCTR", "ANTC"]) {
    const [before, after] = [await at(station, same), await at(station, cancel("667"))];
    const its = station === "PCTR" ? "15:14:00 S" : "15:07:00 S";
    assert.deepEqual(after, before.map((d) => (d.startsWith(its) ? `${its} cancelled` : d)));
  }
  // Its time at this stop counts, not the one before: 15:03 is closer to the train of 14:54.
  const slow = await at("PCTR", (t) => (t.id === "667" ? { ...t, relationship: 3, calls: [{ stop: "E30-2", departure: T + 1711 }, { stop: "E20-2", departure: T + 2491 }] } : t));
  assert.ok(slow.includes("15:14:00 S cancelled") && slow.includes("14:54:00 S scheduled"));
  // The train that arrives at Antioch, listed there alone, is no departure, cancelled or not.
  for (const change of [cancel("658"), (t: MadeUpTrip) => (t.id === "658" ? { ...t, relationship: 3, calls: [{ stop: "E30-2", arrival: T + 700 }] } : t)]) {
    assert.deepEqual(await at("ANTC", change), await at("ANTC", same));
  }
});

test("on the Antioch branch, a late train is matched by its reported delay, and leaves the next one its place (made up)", async () => {
  // The train of 14:54 comes 13 minutes late, after which the one of 15:14 is cancelled.
  const row = pacific("2026-12-27T14:54:00");
  const trips = (delay: number | undefined): MadeUpTrip[] => [{ id: "665", calls: [{ stop: "E20-2", departure: row + 780, delay }] }, { id: "667", relationship: 3, calls: [{ stop: "E20-2", departure: row + 1980, delay: 780 }] }];
  const south = async (delay?: number) => (await list("PCTR", made(trips(delay)))).filter((d) => d.includes("Platform 2") && d > "14:50" && d < "15:30").map((d) => `${d.slice(0, 5)} ${d.split(" ").at(-1)}`);
  assert.deepEqual(await south(780), ["15:07 live", "15:14 cancelled"]);
});

test("yesterday's run of a trip is not taken for today's (made up)", async () => {
  const morning = T - 9 * 3600; // 05:34; trip 1973604 runs at 14:48
  const result = await list("EMBR", madeUpFeed(morning, [{ id: "1973604", calls: [{ stop: "M16-1", departure: morning + 120, delay: 60 }, { stop: "M80-1", departure: morning + 2000 }] }]), morning);
  assert.equal(result[0], "05:36:29 BART Daly City (Platform 1) live");
  // A train whose end cannot be told is left out rather than given a guess.
  const vague = await list("EMBR", madeUpFeed(morning, [{ id: "999", calls: [{ stop: "M16-1", departure: morning + 120, delay: 60 }, { stop: "S50-9", departure: morning + 2000 }] }]), morning);
  assert.ok(vague.every((d) => d.endsWith("scheduled")));
  // The app must then not say that the list is complete.
  const incomplete = async (last: string) => {
    const result = await answer("EMBR", madeUpFeed(morning, [{ id: "999", calls: [{ stop: "M16-1", departure: morning + 120, delay: 60 }, { stop: last, departure: morning + 2000 }] }]), morning);
    return result.status === "ok" && result.incomplete;
  };
  assert.deepEqual([await incomplete("S50-9"), await incomplete("M80-1")], [true, undefined]);
});

test("when the feed fails or is old or frozen, the timetable is shown and nothing is live", async () => {
  const frozen = made([1, 2, 3].map((n) => ({ id: String(n), calls: [{ stop: "M16-1", departure: T - 400 }] })));
  const cases: [string, Promise<string[]>][] = [
    ["HTTP 500", list("EMBR", sample, T, { status: 500 })], ["a page", list("EMBR", "<html>")], ["empty", list("EMBR", "")],
    ["cut off", list("EMBR", sample.subarray(0, 5000))], ["181 s old", list("EMBR", made([{ id: "1973604", calls: [{ stop: "M16-1", departure: T + 900, delay: 100 }] }], T - 181))],
    ["from the future", list("EMBR", made([{ id: "1973604", calls: [{ stop: "M16-1", departure: T + 900, delay: 100 }] }], T + 301))],
    ["frozen", list("EMBR", frozen)],
    ["no network", ask(createBartProvider({ load }), "bart:EMBR", context(T)).then((r) => show(departures(r)))],
  ];
  for (const [name, result] of cases) {
    const shown = await result;
    assert.ok(shown.length > 10 && shown.every((d) => d.endsWith("scheduled")), name);
    assert.ok(shown.includes("14:48:00 Red Millbrae (Platform 1) scheduled"), name);
  }
  assert.ok((await list("EMBR", made([{ id: "1973604", calls: [{ stop: "M16-1", departure: T + 900, delay: 100 }] }], T - 180))).some((d) => d.endsWith("live")));
});

test("real feed: a train arriving at Antioch has a placeholder departure, and is not listed", async () => {
  const arriving = readGtfsRealtime(sample).trips.find((t) => t.id === "658")!;
  assert.deepEqual(arriving.calls, [{ stop: "E30-2", arrival: T - 19, departure: 2_147_483, delay: 0, skipped: false }]);
  assert.ok((await list("ANTC")).every((d) => !d.startsWith("14:34")));
});

test("one request serves all stations, to BART's feed", async () => {
  const urls: string[] = [];
  const fetch = (async (url: string) => { urls.push(url); return new Response(new Uint8Array(sample)); }) as unknown as typeof globalThis.fetch;
  const stations = ["EMBR", "CONC", "RICH"].map((id) => ({ id: `bart:${id}`, system: "bart", name: id, lat: 0, lon: 0, routes: [] }) as never);
  const results = await createBartProvider({ load }).departures(stations, context(T, fetch));
  assert.deepEqual(results.map((r) => r.status), ["ok", "ok", "ok"]);
  assert.deepEqual(urls, [BART_FEED]);
});

test("BART is asked again after 30 seconds, not before", async () => {
  let asked = 0;
  const fetch = (async () => { asked++; return new Response(new Uint8Array(sample)); }) as unknown as typeof globalThis.fetch;
  const provider = createBartProvider({ load });
  const counts: number[] = [];
  for (const later of [0, 1, 29, 30, 59, 60]) {
    await ask(provider, "bart:EMBR", context(T + later, fetch));
    counts.push(asked);
  }
  assert.deepEqual(counts, [1, 1, 1, 2, 2, 3]);
});

test("a BART feed that does not answer holds riders up for less than 4 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const never = (() => new Promise(() => {})) as unknown as typeof globalThis.fetch;
  const answers: string[][] = [];
  void ask(createBartProvider({ load }), "bart:EMBR", context(T, never)).then((r) => answers.push(show(departures(r))));
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  await settle();
  t.mock.timers.tick(3_000);
  await settle();
  assert.equal(answers.length, 0);
  t.mock.timers.tick(1_000);
  await settle();
  assert.equal(answers.length, 1);
  assert.ok(answers[0]!.length > 10 && answers[0]!.every((d) => d.endsWith("scheduled")));
});

test("a train on another platform than planned is listed under the live one (made up)", async () => {
  const at = async (stop: string) => (await list("EMBR", made([{ id: "1973604", calls: [{ stop, departure: T + 900, delay: 60 }, { stop: "W30-1", departure: T + 2000 }] }]))).find((d) => d.endsWith("live"));
  assert.equal(await at("M16-2"), "14:49:29 Red Millbrae (Platform 2) live");
});

test("times that cannot be right make the whole feed unusable, and each problem is reported", async () => {
  const report = async (body: Uint8Array | string, init?: ResponseInit) => {
    const problems: unknown[] = [];
    const shown = show(departures(await ask(createBartProvider({ load, onProblem: (p) => problems.push(p) }), "bart:EMBR", context(T, replies(body, init)))));
    return [problems, shown.some((d) => d.endsWith("live"))];
  };
  const inMilliseconds = made([{ id: "1973604", calls: [{ stop: "M16-1", departure: T + 900, delay: 60 }, { stop: "M20-1", departure: T * 1000 }] }]);
  assert.deepEqual(await report(inMilliseconds), [["unusable"], false]);
  assert.deepEqual(await report("<html>"), [["unreadable"], false]);
  assert.deepEqual(await report("", { status: 503 }), [[503], false]);
  assert.deepEqual(await report(sample), [[], true]);
});

test("ownNames is true for the Antioch branch only", () => {
  assert.deepEqual(["E20-1", "E30-2", "C80-1", "M16-1"].map(bartRules.ownNames), [true, true, false, false]);
});
