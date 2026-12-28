import assert from "node:assert/strict";
import { test } from "node:test";
import { nextDepartures, type NjtIndex, type NjtRow, type NjtStationFile } from "../src/njt-lookup.ts";
import { at } from "./helpers.ts";

const h = (hours: number, minutes = 0) => hours * 3600 + minutes * 60;

/** Two services, both running on 1 and 2 May 2027, the last date. */
const index: NjtIndex = {
  version: 1, build: "b", generatedAt: "", timezone: "America/New_York",
  firstDate: "20270430", lastDate: "20270501", maxTime: h(27),
  routes: [{ shortName: "A", name: "A" }, { shortName: "B", name: "B" }],
  destinations: ["X", "Y"],
  dates: { "20270430": [0, 1], "20270501": [0, 1] },
};
const station = (first: NjtRow[], second: NjtRow[] = []): NjtStationFile => ({
  version: 1, build: "b", stationId: "njt:1", services: { "0": first, "1": second },
});
const look = (file: NjtStationFile, iso: string, options = {}) => nextDepartures(index, file, at(iso), options);
const times = (l: ReturnType<typeof look>) => l.departures.map((d) => d.departsAt);

test("departures from different services come out in time order, before the limit is applied", () => {
  const file = station([[h(10), 0, 0, "1"]], [[h(9), 0, 0, "2"]]);
  assert.deepEqual(times(look(file, "2027-04-30T08:00:00-04:00", { horizonSeconds: h(3), limit: 1 })), [at("2027-04-30T09:00:00-04:00")]);
  assert.deepEqual(times(look(file, "2027-04-30T08:00:00-04:00", { horizonSeconds: h(3) })),
    [at("2027-04-30T09:00:00-04:00"), at("2027-04-30T10:00:00-04:00")]);
});

test("identical route, destination and time are listed once", () => {
  const file = station([[h(10), 0, 0, "3805"], [h(10), 1, 0, "1"], [h(10), 0, 1, "2"]], [[h(10), 0, 0, "7805"]]);
  assert.equal(look(file, "2027-04-30T09:00:00-04:00", { horizonSeconds: h(2) }).departures.length, 3);
});

test("says when the timetable ends inside the time asked about", () => {
  const file = station([[h(5), 0, 0, "1"], [h(23), 0, 0, "2"]]);
  const early = look(file, "2027-04-30T12:00:00-04:00", { horizonSeconds: h(12) });
  assert.equal(early.complete, true);
  assert.equal(early.coveredUntil, at("2027-05-02T00:00:00-04:00"));
  const late = look(file, "2027-05-01T22:00:00-04:00");
  assert.deepEqual(times(late), [at("2027-05-01T23:00:00-04:00")]);
  assert.equal(late.complete, false);
  // Enough departures before the end to fill the limit: nothing is missing from what was asked.
  assert.equal(look(file, "2027-05-01T22:00:00-04:00", { limit: 1 }).complete, true);
  assert.equal(look(station([]), "2027-05-01T22:00:00-04:00").complete, false);
});

test("the last date's after-midnight trips are still served", () => {
  const file = station([[h(24, 1), 0, 0, "1"]]);
  const l = look(file, "2027-05-02T00:00:30-04:00");
  assert.deepEqual(times(l), [at("2027-05-02T00:01:00-04:00")]);
  assert.equal(l.complete, false);
  assert.deepEqual(times(look(file, "2027-05-02T00:02:00-04:00")), []);
  assert.throws(() => look(file, "2027-05-02T03:00:01-04:00"), /Timetable covers/);
});

test("early on the first date is marked incomplete", () => {
  assert.equal(look(station([]), "2027-04-30T00:30:00-04:00", { horizonSeconds: h(1) }).complete, false);
});

test("a date missing inside the range is an error", () => {
  const gap = { ...index, firstDate: "20270429", dates: { "20270429": [0], "20270501": [0] } };
  assert.throws(() => nextDepartures(gap, station([]), at("2027-04-29T12:00:00-04:00")), /no entry for 20270430/);
});
