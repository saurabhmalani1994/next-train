import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, pacificDate, serviceDayStart, weekday } from "../src/time.ts";
import { pacific } from "./helpers.ts";

test("the date changes at midnight in San Francisco, not in UTC", () => {
  assert.equal(pacificDate(pacific("2026-12-27T23:59:59")), "20261227");
  assert.equal(pacificDate(pacific("2026-12-28T00:00:00")), "20261228");
  assert.equal(pacificDate(pacific("2027-07-04T23:59:59", -7)), "20270704");
});

test("the service day starts 12 hours before noon, also when the clocks change", () => {
  assert.equal(serviceDayStart("20261227"), pacific("2026-12-27T00:00:00"));
  assert.equal(serviceDayStart("20270704"), pacific("2027-07-04T00:00:00", -7));
  // Spring: noon is 11 hours after midnight. Autumn: 13.
  assert.equal(serviceDayStart("20270314"), pacific("2027-03-14T12:00:00", -7) - 43_200);
  assert.equal(serviceDayStart("20271107"), pacific("2027-11-07T12:00:00") - 43_200);
});

test("dates count across months, years and clock changes", () => {
  assert.equal(addDays("20261231", 1), "20270101");
  assert.equal(addDays("20270315", -2), "20270313");
  assert.equal(weekday("20261227"), 0);
  assert.equal(weekday("20270118"), 1);
});
