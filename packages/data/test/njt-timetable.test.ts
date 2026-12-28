import assert from "node:assert/strict";
import { test } from "node:test";
import { njtData, serviceDates } from "../src/njt.ts";
import { nextDepartures, serviceDayStart } from "../src/njt-lookup.ts";
import { at, fixture } from "./helpers.ts";

const build = njtData(fixture("njt"), "2026-12-27T00:00:00Z");
const next = (stop: string, iso: string, horizonSeconds?: number) =>
  nextDepartures(build.index, build.timetables.get(stop)!, at(iso), { horizonSeconds }).departures;

test("a trip at 24:40 belongs to the previous service day", () => {
  // Service 8 runs on the 24th and not on the 25th.
  const [first] = next("501", "2026-12-25T00:30:00-05:00");
  assert.deepEqual(first, {
    route: "MAIN", color: "FFCC00", textColor: "000000",
    destination: "South Terminal",
    departsAt: at("2026-12-25T00:40:00-05:00"),
    source: "scheduled",
  });
  assert.equal(next("501", "2026-12-25T00:41:00-05:00", 3600).length, 0);
});

test("after-midnight departure is found from the evening before", () => {
  assert.equal(next("617", "2026-12-26T23:00:00-05:00")[0].departsAt, at("2026-12-27T00:05:00-05:00"));
});

test("results are soonest first, limited, and terminating trains are not departures", () => {
  const list = next("610", "2026-12-26T00:00:00-05:00", 86_400);
  assert.deepEqual(list.map((d) => d.departsAt), [at("2026-12-26T22:40:00-05:00")]);
  assert.equal(next("520", "2026-12-23T00:00:00-05:00").length, 0); // the MAIN trip ends there
  assert.equal(nextDepartures(build.index, build.timetables.get("501")!, at("2026-12-21T00:00:00-05:00"), { limit: 1, horizonSeconds: 3 * 86_400 }).departures.length, 1);
});

test("service day starts at noon minus 12 hours in New York, across daylight saving", () => {
  assert.equal(serviceDayStart("20261227"), at("2026-12-27T00:00:00-05:00"));
  assert.equal(serviceDayStart("20270704"), at("2027-07-04T00:00:00-04:00"));
  // Clocks go forward on 14 March and back on 7 November 2027.
  assert.equal(serviceDayStart("20270314"), at("2027-03-13T23:00:00-05:00"));
  assert.equal(serviceDayStart("20271107"), at("2027-11-07T01:00:00-04:00"));
});

test("departures keep their wall-clock time on a daylight saving day", () => {
  const files = fixture("njt");
  files["calendar_dates.txt"] += [12, 13, 14, 15, 16].map((d) => `8,202703${d},1\n`).join("");
  // Keep only March, so the range has no gaps.
  files["calendar_dates.txt"] = files["calendar_dates.txt"].replace(/^\d+,2026.*\n/gm, "");
  files["calendar_dates.txt"] += "7,20270312,1\n9,20270312,1\n";
  const spring = njtData(files, "2027-03-01T00:00:00Z");
  const penn = spring.timetables.get("501")!;
  const times = nextDepartures(spring.index, penn, at("2027-03-13T12:00:00-05:00"), { horizonSeconds: 2 * 86_400 }).departures.map((d) => d.departsAt);
  // 24:40 on the 13th is 00:40 EST; 24:40 on the 14th is 00:40 EDT on the 15th.
  assert.deepEqual(times, [at("2027-03-14T00:40:00-05:00"), at("2027-03-15T00:40:00-04:00")]);
});

test("calendar_dates adds and removes service on top of calendar.txt", () => {
  const dates = serviceDates({
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nW,1,1,1,1,1,0,0,20261221,20261227\n",
    "calendar_dates.txt": "service_id,date,exception_type\nW,20261225,2\nW,20261226,1\n",
  });
  assert.deepEqual([...dates.get("W")!].sort(), ["20261221", "20261222", "20261223", "20261224", "20261226"]);
});

test("an expired timetable or mixed builds are errors, not an empty list", () => {
  assert.throws(() => next("501", "2027-06-01T12:00:00-04:00"), /Timetable covers/);
  assert.throws(() => next("501", "2026-12-01T12:00:00-05:00"), /Timetable covers/);
  assert.throws(() => nextDepartures({ ...build.index, build: "other" }, build.timetables.get("501")!, at("2026-12-25T00:00:00-05:00")), /different builds/);
});
