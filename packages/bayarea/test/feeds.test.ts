import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_CALLS, MAX_CALLS_PER_TRIP, MAX_TRIPS, readGtfsRealtime } from "../src/feeds.ts";
import { fixture, madeUpFeed, SAMPLE_TIME } from "./helpers.ts";

test("reads a real BART feed", () => {
  const feed = readGtfsRealtime(fixture("bart-tripupdate.pb"));
  assert.equal(feed.timestamp, SAMPLE_TIME);
  assert.equal(feed.trips.length, 26);
  assert.deepEqual(feed.trips.find((t) => t.id === "1973145")!.calls[0], {
    stop: "C80-2", arrival: SAMPLE_TIME + 15, departure: SAMPLE_TIME + 39, delay: 509, skipped: false,
  });
});

test("reads delays below zero, cancelled trips and skipped stops (made up)", () => {
  const feed = readGtfsRealtime(madeUpFeed(1000, [
    { id: "a", route: "N", direction: 1, calls: [{ stop: "1", departure: 1100, delay: -61 }, { stop: "2", arrival: 1200, skipped: true }] },
    { id: "b", relationship: 3, date: "20261228", calls: [] }, { id: "c", relationship: 7, calls: [] }, { id: "d", relationship: 0, calls: [] },
    { id: "e", deleted: true, calls: [] },
  ]));
  assert.deepEqual(feed.trips.map((t) => [t.id, t.cancelled]), [["a", false], ["b", true], ["c", true], ["d", false]]);
  assert.deepEqual(feed.trips.map((t) => t.date), [undefined, "20261228", undefined, undefined]);
  assert.deepEqual(feed.trips[0], {
    id: "a", route: "N", direction: 1, cancelled: false,
    calls: [{ stop: "1", arrival: 0, departure: 1100, delay: -61, skipped: false }, { stop: "2", arrival: 1200, departure: 0, skipped: true }],
  });
});

test("trips of unwanted routes are left out", () => {
  const bytes = madeUpFeed(1000, [{ id: "a", route: "N", calls: [] }, { id: "b", route: "14", calls: [{ stop: "1", departure: 1100 }] }]);
  assert.deepEqual(readGtfsRealtime(bytes, (r) => r === "N").trips.map((t) => t.id), ["a"]);
});

test("damaged protobuf is an error, never an empty feed", () => {
  const good = fixture("bart-tripupdate.pb");
  assert.throws(() => readGtfsRealtime(new Uint8Array()), /timestamp/);
  assert.throws(() => readGtfsRealtime(new TextEncoder().encode("<html>Service unavailable</html>")));
  assert.throws(() => readGtfsRealtime(good.subarray(0, good.length - 1)), /Malformed/);
  // Numbers have at most 10 bytes. This one would go on.
  const long = [0x08, ...Array(10).fill(0x80), 0x01];
  assert.throws(() => readGtfsRealtime(Uint8Array.of(...madeUpFeed(1000, []), ...long)), /Malformed/);
  assert.equal(readGtfsRealtime(Uint8Array.of(...madeUpFeed(1000, []), 0x20, ...Array(9).fill(0x80), 0x01)).timestamp, 1000);
});

test("a service date is read in two forms, and anything else is no date (made up)", () => {
  const read = (date: string) => readGtfsRealtime(madeUpFeed(1000, [{ id: "a", date, calls: [] }])).trips[0]!.date;
  assert.deepEqual(["20261227", "2026-12-27", "2026/12/27", "2026-12-27T00:00:00-08:00"].map(read), Array(4).fill("20261227"));
  assert.deepEqual(["", "27122026", "12/27/2026", "20261327", "20261232", "2026-1227", "202612270", "1798410869"].map(read), Array(8).fill(undefined));
});

test("a feed with impossibly many stops or trips is refused before it fills the memory (made up)", () => {
  // Written by hand: a million empty stops take 2 MB in the feed, and would take a hundred times that in memory.
  const size = (n: number) => [n & 127 | 128, (n >> 7) & 127 | 128, (n >> 14) & 127 | 128, n >> 21];
  const head = madeUpFeed(1000, []);
  const withStops = (n: number) => {
    const update = 2 * n;
    const bytes = new Uint8Array(head.length + 10 + update);
    bytes.set([...head, 0x12, ...size(update + 5), 0x1a, ...size(update)]);
    for (let i = 0; i < n; i++) bytes[head.length + 10 + 2 * i] = 0x12;
    return bytes;
  };
  assert.equal(readGtfsRealtime(withStops(MAX_CALLS_PER_TRIP)).trips[0]!.calls.length, MAX_CALLS_PER_TRIP);
  assert.throws(() => readGtfsRealtime(withStops(MAX_CALLS_PER_TRIP + 1)), /Too many stops/);
  const before = process.memoryUsage().arrayBuffers + process.memoryUsage().heapUsed;
  assert.throws(() => readGtfsRealtime(withStops(1_000_000)), /Too many stops/);
  assert.ok(process.memoryUsage().arrayBuffers + process.memoryUsage().heapUsed - before < 30e6);

  const many = (trips: number, calls: number) => {
    const trip = madeUpFeed(1000, [{ id: "a", calls: Array.from({ length: calls }, () => ({ stop: "1" })) }]).subarray(head.length);
    const bytes = new Uint8Array(head.length + trips * trip.length);
    bytes.set(head);
    for (let i = 0; i < trips; i++) bytes.set(trip, head.length + i * trip.length);
    return bytes;
  };
  assert.equal(readGtfsRealtime(many(MAX_TRIPS, 1)).trips.length, MAX_TRIPS);
  assert.throws(() => readGtfsRealtime(many(MAX_TRIPS + 1, 1)), /Too many trips/);
  assert.equal(readGtfsRealtime(many(MAX_CALLS / 250, 250)).trips.length, MAX_CALLS / 250);
  assert.throws(() => readGtfsRealtime(many(MAX_CALLS / 250 + 1, 250)), /Too many trips/);
});
