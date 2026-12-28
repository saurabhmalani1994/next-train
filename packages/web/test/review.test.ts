/** Edge cases of the board: ages, departures gone by, saved data, the service worker and odd replies. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createClock } from "../src/clock.ts";
import { placeView, STALE_SECONDS, type Board } from "../src/model.ts";
import { groupPlaces, nearbyPlaces, partName } from "../src/places.ts";
import { SourceError, timetableSource, withTimetableFallback, type DepartureSource, type SourceResponse } from "../src/sources.ts";
import { NOW, ok, ORCHARD, setup, stations, TIMES_SQ, train } from "./helpers.ts";
import type { Departure, Station, StationResult } from "@train-time/shared";

const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

const NEWARK = { lat: 40.7347, lon: -74.1643 };
const nj = (departsAt: number, over: Partial<Departure> = {}) =>
  train({ route: "NEC", destination: "Trenton", direction: undefined, source: "scheduled", departsAt, ...over });
const results = (wanted: readonly Station[], departures: Departure[], feedUpdatedAt = NOW): StationResult[] =>
  wanted.map((s) => ({ stationId: s.id, status: "ok", feedUpdatedAt, departures }));
const plain = (text: string) => text.replace(/\s+/g, " ");

/** A source whose answers the test gives out one by one. */
function manual() {
  const calls: { wanted: readonly Station[]; answer: (departures: Departure[]) => void; fail: () => void }[] = [];
  const source: DepartureSource = {
    departures: (wanted) =>
      new Promise<SourceResponse>((resolve, reject) =>
        calls.push({
          wanted,
          answer: (departures) => resolve({ generatedAt: NOW, results: results(wanted, departures) }),
          fail: () => reject(new SourceError("unreachable")),
        }),
      ),
  };
  return { source, calls };
}

test("a short timetable list is looked up again before it runs out, and never claims there are no trains", async () => {
  const list = (now: number) => Array.from({ length: 10 }, (_, i) => nj(now + 120 + i * 150));
  const t = setup({ position: NEWARK, answers: { njt: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: list(now) }) } }, {}, { timetable: ["njt"] });
  await t.app.start();
  const asked = t.asked.length;
  t.world.now += 3600;
  t.app.tick();
  await t.settle();
  assert.ok(t.asked.length > asked, "looked up again");
  assert.ok(t.find(".current .row"));
  assert.doesNotMatch(t.text(), /next 24 hours/);
});

test("saved departures that have all passed are not read as 'no trains in the next 24 hours'", async () => {
  const saved = { "njt:NWK": { last: { fetchedAt: NOW - 1800, timetableOnly: true, result: { stationId: "njt:NWK", status: "ok", feedUpdatedAt: NOW - 1800, departures: [nj(NOW - 900)] } } } };
  const t = setup({ position: NEWARK, answers: { njt: new SourceError("unreachable") } }, { saved: { "tt.board": JSON.stringify(saved) } });
  await t.app.start();
  assert.doesNotMatch(t.text(), /next 24 hours/);
  assert.match(t.text(), /No later trains in this list/);
});

test("only an empty list from the timetable says there are no trains for 24 hours", async () => {
  const t = setup({ position: NEWARK, answers: { njt: ok(() => []) } });
  await t.app.start();
  assert.match(t.text(), /No trains in the next 24 hours/);
});

test("cancelled lines do not push the next running train out of view", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) =>
        s.id === "subway:127"
          ? [...["1", "2", "3", "7", "N", "Q"].map((route, i) => train({ route, destination: route, departsAt: now + 60 + i, cancelled: true })), train({ route: "R", destination: "Bay Ridge", departsAt: now + 600 })]
          : [],
      ),
    },
  });
  await t.app.start();
  const rows = [...t.root.querySelectorAll(".current .row")];
  assert.ok(rows.length <= 3, "two cancelled at most above the running one");
  assert.match(rows.at(-1)!.textContent!, /Bay Ridge/);
});

for (const skew of [-600, -240, 300]) {
  test(`a phone clock ${skew} seconds out shows true minutes once corrected`, async () => {
    const clock = createClock({
      device: () => NOW + skew,
      monotonic: () => 0,
      fetch: async () => new Response(null, { headers: { date: new Date(NOW * 1000).toUTCString() } }),
    });
    const t = setup({ answers: { subway: ok((s) => (s.id === "subway:127" ? [train({ departsAt: NOW + 725 })] : [])) } }, {}, { deps: { now: undefined, clock } });
    await t.app.start();
    assert.equal(t.find(".current .when .n")!.textContent, "12");
    assert.equal(t.find('[data-key="clock"]'), null);
  });
}

test("a feed well ahead of a clock that could not be corrected is warned about", async () => {
  const t = setup({
    answers: { subway: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now + 360, departures: [train({ departsAt: now + 900 })] }) },
  });
  await t.app.start();
  assert.match(t.text(), /clock may be wrong/);
});

test("an older request that answers or fails late changes nothing", async () => {
  const subway = manual();
  const t = setup({ answers: {} }, {}, { sources: { subway: subway.source } });
  void t.app.start();
  await t.settle();
  // Picking a station from search asks again while the first request is still out.
  await t.click('[data-action="open-search"]');
  await t.type("Times Sq");
  await t.click('[data-action="pick"][data-id="subway:127"]');
  const [first, second] = subway.calls;
  second!.answer([train({ route: "1", destination: "Newer", departsAt: NOW + 300 })]);
  await t.settle();
  first!.answer([train({ route: "1", destination: "Older", departsAt: NOW + 300 })]);
  await t.settle();
  assert.match(t.text(), /Newer/);
  assert.doesNotMatch(t.text(), /Older/);
});

test("an older request's failure does not mark a newer answer old", async () => {
  const subway = manual();
  const t = setup({ answers: {} }, {}, { sources: { subway: subway.source } });
  void t.app.start();
  await t.settle();
  await t.click('[data-action="open-search"]');
  await t.type("Times Sq");
  await t.click('[data-action="pick"][data-id="subway:127"]');
  subway.calls[1]!.answer([train({ route: "1", departsAt: NOW + 300 })]);
  await t.settle();
  subway.calls[0]!.fail();
  await t.settle();
  assert.equal(t.find(".current .sign.old"), null);
});

test("a nearby board shows the next train of the two soonest directions", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) =>
        s.id === "subway:D16"
          ? [
              train({ route: "B", destination: "Later", direction: "Northbound", departsAt: now + 900 }),
              train({ route: "D", destination: "Soon", direction: "Southbound", departsAt: now + 120 }),
              train({ route: "F", destination: "Next", direction: "Southbound", departsAt: now + 240 }),
              train({ route: "M", destination: "Gone", direction: "Southbound", departsAt: now + 60, cancelled: true }),
            ]
          : [],
      ),
    },
  });
  await t.app.start();
  const names = [...t.find('[data-key="subway:D16"]')!.querySelectorAll(".dest")].map((d) => d.textContent);
  assert.deepEqual(names, ["Soon", "Later"]);
});

test("a nearby bus stop shows its two soonest buses, not its two lowest numbers", async () => {
  const t = setup({
    position: ORCHARD,
    answers: { sgbus: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: [["7", 900], ["14", 600], ["36", 60]].map(([route, after]) => train({ route: String(route), destination: `to ${route}`, direction: undefined, departsAt: now + Number(after) })) }) },
  });
  await t.app.start();
  const board = t.root.querySelector('.near[data-key="sgbus:09023"], [data-key="sgbus:09023"]')!;
  assert.deepEqual([...board.querySelectorAll(".dest")].map((d) => d.textContent!.replace(/\s/g, " ")), ["to 36", "to 14"]);
});

test("returning to the app says it is finding the station and drops the old distance", async () => {
  const t = setup();
  await t.app.start();
  assert.match(t.find(".current .sign")!.textContent!, /\d ft/);
  t.app.hidden();
  t.world.now += 120;
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  const resumed = t.app.resumed();
  await t.settle();
  assert.doesNotMatch(t.find(".current .sign")!.textContent!, /\d ft/);
  // Said of a slow reading only.
  await new Promise((done) => setTimeout(done, 2100));
  assert.match(t.text(), /Finding your station/);
  release();
  await resumed;
  assert.doesNotMatch(t.text(), /Finding your station/);
});

test("a choice does not outlast reopening the app", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="select"][data-id="subway:D16"]');
  t.app.hidden();
  t.world.now += 300;
  await t.app.resumed();
  assert.equal(t.title(), "42 St-Bryant Pk", "a short absence keeps it");
  t.app.hidden();
  t.world.now += 700;
  await t.app.resumed();
  assert.equal(t.title(), "Times Sq-42 St");
});

test("Refresh keeps a chosen station however far, and offers the nearest", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="select"][data-id="subway:D16"]');
  t.world.position = NEWARK;
  await t.app.refresh();
  assert.equal(t.title(), "42 St-Bryant Pk");
  assert.match(plain(t.find('[data-key="nearest"]')!.textContent!), /Nearest: Newark/);
  await t.click('[data-key="nearest"]');
  assert.match(t.title(), /Newark/);
  assert.equal(t.find('[data-key="nearest"]'), null);
});

test("Refresh is not run twice at once", async () => {
  const t = setup();
  await t.app.start();
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  const first = t.app.refresh();
  const second = t.app.refresh();
  release();
  await Promise.all([first, second]);
  assert.equal(t.reads.length, 2);
});

test("a station picked while the location is read is kept", async () => {
  const t = setup();
  await t.app.start();
  t.app.hidden();
  t.world.now += 120;
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  const reopening = t.app.resumed();
  await t.settle();
  await t.click('[data-action="select"][data-id="subway:D16"]');
  release();
  await reopening;
  assert.equal(t.title(), "42 St-Bryant Pk");
});

test("the first rows are the ones shown", async () => {
  const t = setup({ answers: { subway: ok((s, now) => (s.id === "subway:127" ? ["1", "2", "3", "7", "N", "Q"].map((route, i) => train({ route, destination: `to ${route}`, departsAt: now + 60 * (i + 1) })) : [])) } });
  await t.app.start();
  assert.deepEqual([...t.root.querySelectorAll(".current .dest")].map((d) => plain(d.textContent!)), ["to 1", "to 2", "to 3", "to 7"]);
});

test("later times are in time order, live or scheduled", async () => {
  const t = setup({
    answers: { subway: ok((s, now) => (s.id === "subway:127" ? [train({ departsAt: now + 120 }), train({ departsAt: now + 480, source: "scheduled" }), train({ departsAt: now + 900 })] : [])) },
  });
  await t.app.start();
  assert.match(plain(t.find(".current .then")!.textContent!), /scheduled \d+:\d\d, 15 min/);
});

test("a train on another day has its day shown", async () => {
  const t = setup({ answers: { subway: ok((s, now) => (s.id === "subway:127" ? [train({ departsAt: now + 20 * 3600, source: "scheduled" })] : [])) } });
  await t.app.start();
  assert.match(t.find(".current .when .cap")!.textContent!, /(Mon|Tue|Wed|Thu|Fri|Sat|Sun), scheduled/);
});

test("a slow Worker is not waited for: the timetable shows, then the live answer", async () => {
  const worker = manual();
  const local: DepartureSource = { departures: async (wanted) => ({ generatedAt: NOW, results: results(wanted, [nj(NOW + 300, { destination: "Timetabled" })]) }) };
  const t = setup({ position: NEWARK, answers: {} }, {}, { sources: { njt: withTimetableFallback(worker.source, local, 5) } });
  await t.app.start();
  assert.match(t.text(), /Timetabled/);
  assert.match(t.text(), /delays and cancellations not known/);
  worker.calls[0]!.answer([nj(NOW + 300, { destination: "Live one", source: "live" })]);
  await t.settle();
  assert.match(t.text(), /Live one/);
  assert.equal(timetableSource(local).local !== undefined, true);
});

test("a Singapore bus list with services missing says so", async () => {
  const t = setup({
    position: ORCHARD,
    answers: { sgbus: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: [train({ route: "7", departsAt: now + 300 })], missingRoutes: ["14"] }) },
  });
  await t.app.start();
  if (t.find('[data-action="select"][data-id="sgbus:09022"]')) await t.click('[data-action="select"][data-id="sgbus:09022"]');
  assert.match(t.find(".current")!.textContent!, /No times for 14/);
});

// ---- Each of these once could be broken with every test still passing.

const place = (id: string) => groupPlaces(stations).find((p) => p.id === id)!;
const entry = (stationId: string, over: Partial<Extract<StationResult, { status: "ok" }>> = {}, fetchedAt = NOW) => ({
  last: { fetchedAt, result: { stationId: stationId as Station["id"], status: "ok" as const, feedUpdatedAt: NOW, departures: [train()], ...over } },
});

test("PATH data goes old after five minutes", () => {
  assert.equal(STALE_SECONDS.path, 300);
  const path = place("path:33S");
  assert.equal(placeView(path, { "path:33S": entry("path:33S", { feedUpdatedAt: NOW - 301 }) }, NOW).old, true);
});

test("a departed train leaves the list after half a minute, a bus after one", () => {
  const gone = (id: string, ago: number) =>
    placeView({ ...place("path:33S"), system: id as "path", stations: place("path:33S").stations.map((s) => ({ ...s, system: id as "path" })) }, { "path:33S": entry("path:33S", { departures: [train({ departsAt: NOW - ago })] }) }, NOW).groups.length === 0;
  assert.equal(gone("path", 29), false);
  assert.equal(gone("path", 31), true);
  assert.equal(gone("sgbus", 59), false);
  assert.equal(gone("sgbus", 61), true);
});

test("a result with only cancellations is not a timetable that stays good for ever", () => {
  const board: Board = { "njt:NWK": entry("njt:NWK", { feedUpdatedAt: NOW - 600, departures: [nj(NOW + 300, { cancelled: true })] }) };
  assert.equal(placeView(place("njt:NWK"), board, NOW).old, true);
});

test("a complex shows its earliest end of timetable, its oldest data time, and is old if any part is", () => {
  const board: Board = {
    "subway:127": entry("subway:127", { coveredUntil: NOW + 7200 }),
    "subway:725": entry("subway:725", { coveredUntil: NOW + 3600, feedUpdatedAt: NOW - 600 }),
  };
  const view = placeView(place("subway:127"), board, NOW);
  assert.equal(view.coveredUntil, NOW + 3600);
  assert.equal(view.dataTime, NOW - 600);
  assert.equal(view.old, true);
  const first: Board = { "subway:127": entry("subway:127", { feedUpdatedAt: NOW - 600 }), "subway:725": entry("subway:725") };
  assert.equal(placeView(place("subway:127"), first, NOW).old, true, "whichever part is old");
});

test("distance to a complex is to its closest entry", () => {
  const complex = place("subway:127");
  const entryPoint = complex.stations.at(-1)!;
  const found = nearbyPlaces(entryPoint.lat, entryPoint.lon, [complex])[0]!;
  assert.equal(Math.round(found.meters), 0);
});

// ---- The service worker's timetable files.

/** Runs src/sw.js with stand-ins and returns how it answers one request for a timetable file. */
function serviceWorker(network: () => Promise<Response>) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const saved = new Response("saved copy");
  const code = readFileSync(new URL("../src/sw.js", import.meta.url), "utf8").replace("__FILES__", "[]").replace("__FOLDERS__", "[]").replace("TIMETABLE_WAIT_MS = 2000", "TIMETABLE_WAIT_MS = 5");
  new Function("self", "caches", "fetch", code)(
    { location: { href: "https://app.test/sw.js" }, registration: { scope: "https://app.test/" }, addEventListener: (name: string, run: (e: unknown) => void) => (handlers[name] = run) },
    { match: async () => saved.clone(), open: async () => ({ put: async () => {} }) },
    network,
  );
  return new Promise<Response>((respond) =>
    handlers.fetch!({ request: { method: "GET", mode: "cors", url: "https://app.test/njt/index.json" }, respondWith: (r: Promise<Response>) => void r.then(respond), waitUntil() {} }),
  );
}

test("a slow or failing server does not hold up the saved timetable", async () => {
  assert.equal(await (await serviceWorker(() => new Promise(() => {}))).text(), "saved copy");
  assert.equal(await (await serviceWorker(async () => new Response("down", { status: 503 }))).text(), "saved copy");
  assert.equal(await (await serviceWorker(async () => new Response("new"))).text(), "new");
});

test("both levels of Secaucus are one station, with the level on the row", () => {
  const level = (id: string, name: string): Station => ({ id: `njt:${id}`, system: "njt", name, lat: 40.761, lon: -74.076, routes: ["NEC"], complex: "njt:secaucus" });
  const places = groupPlaces([level("38174", "Secaucus Lower Level"), level("38187", "Secaucus Upper Level")]);
  assert.deepEqual(places.map((p) => p.name), ["Secaucus"]);
  assert.equal(partName("Secaucus Lower Level", "Secaucus"), "Lower Level");
});

test("equally near stations are ordered by system, whatever the order of the list", () => {
  const at = (id: `${string}:${string}`, system: Station["system"]): Station => ({ id: id as Station["id"], system, name: "Newark", lat: 40.734, lon: -74.164, routes: [] });
  const list = [at("njt:107", "njt"), at("path:NWK", "path")];
  for (const order of [list, [...list].reverse()]) {
    assert.deepEqual(nearbyPlaces(NEWARK.lat, NEWARK.lon, groupPlaces(order)).map((n) => n.place.system), ["path", "njt"]);
  }
});
