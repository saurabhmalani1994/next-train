import assert from "node:assert/strict";
import { test } from "node:test";
import { badgeColors, contrast } from "../src/badges.ts";
import { ageText, clockText, isOld, minutesUntil, placeView, STALE_SECONDS, type Board } from "../src/model.ts";
import { groupPlaces } from "../src/places.ts";
import { NOW, stations, train } from "./helpers.ts";

const timesSq = groupPlaces(stations).find((p) => p.id === "subway:127")!;
const entry = (departures = [train()], over: { fetchedAt?: number; feedUpdatedAt?: number } = {}) => ({
  last: {
    fetchedAt: over.fetchedAt ?? NOW,
    result: { stationId: "subway:127" as const, status: "ok" as const, feedUpdatedAt: over.feedUpdatedAt ?? NOW, departures },
  },
});

test("countdown rounds down and never goes negative", () => {
  assert.equal(minutesUntil(NOW + 119, NOW), 1);
  assert.equal(minutesUntil(NOW + 59, NOW), 0);
  assert.equal(minutesUntil(NOW - 20, NOW), 0);
});

test("ages and clock times read naturally", () => {
  assert.equal(ageText(3), "just now");
  assert.equal(ageText(45), "40 seconds ago");
  assert.equal(ageText(300), "5 minutes ago");
  assert.equal(ageText(3 * 3600), "3 hours ago");
  const at = Date.UTC(2026, 11, 27, 17, 5) / 1000;
  assert.equal(clockText(at, "nynj"), "12:05\u00a0PM");
  assert.equal(clockText(at, "singapore"), "1:05\u00a0AM");
});

test("data is old by age, by an old feed, after a failure, or when restored", () => {
  assert.equal(isOld(entry(), NOW + STALE_SECONDS.subway, "subway"), false);
  assert.equal(isOld(entry(), NOW + STALE_SECONDS.subway + 1, "subway"), true);
  assert.equal(isOld(entry([train()], { feedUpdatedAt: NOW - 600 }), NOW, "subway"), true);
  assert.equal(isOld({ ...entry(), error: "offline" }, NOW, "subway"), true);
  assert.equal(isOld({ last: { ...entry().last, restored: true } }, NOW, "subway"), true);
});

test("an old feed with no trains is old, not an empty timetable", () => {
  assert.equal(isOld(entry([], { feedUpdatedAt: NOW - 600 }), NOW, "subway"), true);
});

test("PATH's late-published feed is not called old at once", () => {
  assert.equal(isOld(entry([train()], { feedUpdatedAt: NOW - 140 }), NOW, "path"), false);
});

test("a timetable's publication date does not make scheduled times old; a subway feed's does", () => {
  const scheduled = entry([train({ source: "scheduled" })], { feedUpdatedAt: NOW - 86_400 });
  assert.equal(isOld(scheduled, NOW, "njt"), false);
  assert.equal(isOld(scheduled, NOW, "subway"), true);
});

test("north comes first, whatever the platform signs call the two directions", () => {
  const signed = groupPlaces([{ ...timesSq.stations[0]!, directions: { N: "Uptown", S: "Brooklyn" } }])[0]!;
  const view = placeView(signed, { "subway:127": entry([train({ direction: "Brooklyn" }), train({ direction: "Uptown", departsAt: NOW + 400 })]) }, NOW);
  assert.deepEqual(view.groups.map((g) => g.direction), ["Uptown", "Brooklyn"]);
});

test("routes the source could not fetch are reported as missing", () => {
  const e = entry();
  const view = placeView(timesSq, { "subway:127": { last: { ...e.last, result: { ...e.last.result, missingRoutes: ["7"] } } } }, NOW);
  assert.deepEqual(view.missingRoutes, ["7"]);
});

test("departures group by direction, sorted, without departed or duplicate trains", () => {
  const board: Board = {
    "subway:127": entry([
      train({ departsAt: NOW + 600 }),
      train({ departsAt: NOW - 100 }),
      train({ direction: "Downtown", destination: "South Ferry", departsAt: NOW + 120 }),
    ]),
    "subway:R16": entry([train({ departsAt: NOW + 60 }), train({ departsAt: NOW + 600 })]),
  };
  const view = placeView(timesSq, board, NOW);
  assert.deepEqual(
    view.groups.map((g) => [g.direction, g.rows.map((r) => [r.departsAt - NOW, ...r.later.map((l) => l.departsAt - NOW)])]),
    [["Downtown", [[120]]], ["Uptown", [[60, 600]]]],
  );
});

test("status distinguishes loading, failed and partly missing", () => {
  assert.equal(placeView(timesSq, {}, NOW).status, "loading");
  const failed: Board = Object.fromEntries(timesSq.stations.map((s) => [s.id, { error: "timeout" }]));
  assert.equal(placeView(timesSq, failed, NOW).status, "failed");
  const partial = placeView(timesSq, { ...failed, "subway:127": entry() }, NOW);
  assert.equal(partial.status, "ok");
  assert.deepEqual(partial.missingRoutes, ["7", "GS", "N", "Q", "R", "W"]);
});

test("route badges are always readable", () => {
  for (const route of ["1", "4", "7", "A", "B", "G", "J", "L", "N", "S"]) {
    const { bg, fg } = badgeColors("subway", route)!;
    assert.ok(contrast(bg, fg) >= 4.5 || contrast(bg, fg) >= 3, `${route}: ${contrast(bg, fg)}`);
  }
  assert.equal(badgeColors("path", "X", "FFFF00", "FFFFFF")!.fg, "000000", "unreadable feed colour is replaced");
  assert.equal(badgeColors("njt", "NEC")!.bg, "DD3439");
  assert.equal(badgeColors("njt", "ZZZ"), undefined);
});

test("an overdue train is kept in old data until it is over an hour late", () => {
  const listed = (lateBy: number) =>
    placeView(timesSq, { "subway:127": entry([train({ departsAt: NOW - lateBy, overdue: true })], { fetchedAt: NOW - 1800, feedUpdatedAt: NOW - 1800 }) }, NOW).groups.flatMap((g) => g.rows).length;
  assert.equal(listed(1800), 1);
  assert.equal(listed(3700), 0);
});
