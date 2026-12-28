/** Every screen state, driven through the real controller and view. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { partName } from "../src/places.ts";
import { SourceError } from "../src/sources.ts";
import { NOW, ok, setup, stations, TIMES_SQ, train } from "./helpers.ts";

test("opening shows the nearest place's trains by direction with no taps", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) =>
        s.id === "subway:R16"
          ? [train({ departsAt: now + 245 }), train({ direction: "Downtown", destination: "Coney Island", departsAt: now + 30 })]
          : [],
      ),
      path: ok(),
      njt: ok(),
    },
  });
  await t.app.start();
  assert.equal(t.title(), "Times Sq-42 St");
  assert.deepEqual([...t.root.querySelectorAll(".current h2.dir")].map((h) => h.textContent), ["Downtown", "Uptown"]);
  assert.match(t.text(), /Q toQConey IslandNow/);
  assert.match(t.text(), /96 St4 min/);
  assert.match(t.find(".current .sign")!.textContent!, /Live\d+:\d\d\s[AP]M now, refreshed just now/);
  assert.equal(t.find(".current .row .vh")!.textContent, "Q to");
  assert.equal(t.reads.length, 1);
});

test("countdowns tick and go old locally, without reading location or fetching", async () => {
  const t = setup();
  await t.app.start();
  const requests = t.asked.length;
  t.world.now += 60;
  t.app.tick();
  assert.equal(t.find(".current .when .n")!.textContent, "3");
  t.world.now += 90;
  t.app.tick();
  assert.match(t.text(), /Old times, from/);
  assert.doesNotMatch(t.find(".current .sign")!.textContent!, /Live/);
  assert.match(t.find(".current .when.old")!.textContent!, /old time/, "old times are not shown as a countdown");
  assert.ok(t.find(".current .sign.old"));
  assert.equal(t.asked.length, requests);
  assert.equal(t.reads.length, 1);
});

test("Refresh reads location again and moves to the new nearest station", async () => {
  const t = setup();
  await t.app.start();
  t.world.position = { lat: 40.7359, lon: -74.0292 };
  await t.click('.bar [data-action="refresh"]');
  assert.equal(t.title(), "Hoboken");
  assert.deepEqual(t.reads, [{ fresh: false }, { fresh: true }]);
});

test("a nearby alternative is one tap, and Refresh keeps that choice", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="select"][data-id="path:33S"]');
  assert.equal(t.title(), "33rd Street");
  await t.click('.bar [data-action="refresh"]');
  assert.equal(t.title(), "33rd Street");
});

test("coordinates are never stored or sent to a source", async () => {
  const t = setup();
  await t.app.start();
  const stored = [...t.store.data.values()].join();
  for (const value of [String(TIMES_SQ.lat), String(TIMES_SQ.lon), "accuracy"]) assert.ok(!stored.includes(value));
  assert.ok(t.asked.flat().every((id) => /^(subway|path|njt):/.test(id)));
});

test("first run explains before prompting; the button asks", async () => {
  const t = setup({ permission: "prompt" });
  await t.app.start();
  assert.match(t.text(), /The next train, nearest you/);
  assert.equal(t.reads.length, 0);
  assert.equal(t.find('.bar [data-action="refresh"]'), null);
  await t.click('[data-key="allow"]');
  assert.equal(t.title(), "Times Sq-42 St");
});

test("after the first time, opening does not stop at the explainer", async () => {
  const t = setup({ permission: "prompt" }, { saved: { "tt.located": "1" } });
  await t.app.start();
  assert.equal(t.reads.length, 1);
});

test("denied: search by name and pick a station, which is remembered", async () => {
  const t = setup({ permission: "denied", position: "denied" });
  await t.app.start();
  assert.match(t.text(), /Location is off/);
  await t.type("hobo");
  await t.click('[data-action="pick"][data-id="path:HOB"]');
  assert.equal(t.title(), "Hoboken");
  assert.doesNotMatch(t.text(), / away\b|\d mi\b|\d ft\b/);
  assert.match(t.text(), /min/);
  assert.equal(t.store.data.get("tt.lastPlace"), "path:HOB");

  const again = setup({ permission: "denied", position: "denied" }, { saved: Object.fromEntries(t.store.data) });
  await again.app.start();
  assert.equal(again.title(), "Hoboken", "without a location the last station is shown");
  assert.match(again.text(), /Location is off\. Showing your last station/);
});

test("search reports no match and can be opened and closed from the board", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.type("qqqq");
  assert.match(t.text(), /No station or stop matches/);
  await t.click('[data-action="close-search"]');
  assert.equal(t.title(), "Times Sq-42 St");
});

test("position unavailable and timed out each say so and offer search", async () => {
  for (const [problem, message] of [["unavailable", /could not get a position/], ["timeout", /Location took too long/]] as const) {
    const t = setup({ position: problem });
    await t.app.start();
    assert.match(t.text(), message);
    assert.ok(t.find("#station-search"));
    t.world.position = TIMES_SQ;
    await t.click('[data-action="refresh"]');
    assert.equal(t.title(), "Times Sq-42 St");
  }
});

test("if location fails on Refresh, the station stays, without stale distances", async () => {
  const t = setup();
  await t.app.start();
  t.world.position = "timeout";
  await t.click('.bar [data-action="refresh"]');
  assert.equal(t.title(), "Times Sq-42 St");
  assert.match(t.text(), /Couldn't update your location\. Still showing Times Sq-42 St/);
  assert.doesNotMatch(t.text(), / away/);
});

test("an inaccurate reading is flagged", async () => {
  const t = setup({ position: { ...TIMES_SQ, accuracy: 2000 } });
  await t.app.start();
  assert.match(t.text(), /only accurate to about 1\.2 mi/);
});

test("far outside the area says so instead of showing a distant station", async () => {
  const t = setup({ position: { lat: 37.77, lon: -122.42 } });
  await t.app.start();
  assert.match(t.text(), /No stations near you/);
  assert.ok(t.find("#station-search"));
  assert.equal(t.asked.length, 0);
});

test("offline refresh keeps the last result, clearly marked old", async () => {
  const t = setup();
  await t.app.start();
  t.world.online = false;
  t.world.answers.subway = new SourceError("unreachable");
  await t.click('.bar [data-action="refresh"]');
  assert.match(t.text(), /You are offline/);
  assert.match(t.text(), /Old times, from/);
    assert.ok(t.find(".current .when.old"));
  assert.doesNotMatch(t.find(".current .sign")!.textContent!, /Live/);
});

test("a failed refresh while online explains why", async () => {
  const t = setup();
  await t.app.start();
  t.world.answers.subway = new SourceError("timeout");
  await t.click('.bar [data-action="refresh"]');
  assert.match(t.text(), /Old times.*The times service took too long/);
});

test("reopening offline shows saved times as old, never as live", async () => {
  const first = setup();
  await first.app.start();
  const t = setup(
    { online: false, now: NOW + 20, answers: { subway: new SourceError("unreachable") } },
    { saved: Object.fromEntries(first.store.data) },
  );
  await t.app.start();
  assert.match(t.text(), /Old times, from/);
  assert.ok(t.find(".current .when.old"));
  assert.doesNotMatch(t.find(".current .sign")!.textContent!, /Live/);
});

test("failure with nothing saved", async () => {
  const t = setup({ answers: { subway: new SourceError("unreachable") } });
  await t.app.start();
  assert.match(t.text(), /Subway times are not available/);
  assert.match(t.text(), /cannot be reached right now/);
});

test("one system failing leaves the others working", async () => {
  const t = setup({
    answers: { subway: ok(), njt: ok(), path: (s) => ({ stationId: s.id, status: "error", error: "upstream_unavailable" }) },
  });
  await t.app.start();
  assert.match(t.text(), /Live/);
  assert.match(t.find('[data-key="path:33S"]')!.textContent!, /not available/);
  assert.match(t.find('[data-key="njt:NYP"]')!.textContent!, /4 min/);
  await t.click('[data-action="select"][data-id="path:33S"]');
  assert.match(t.text(), /agency is not sending times/);
});

test("part of a complex failing is stated", async () => {
  const t = setup({
    answers: { subway: (s, now) => (s.id === "subway:725" ? { stationId: s.id, status: "error", error: "upstream_unavailable" } : ok()(s, now)) },
  });
  await t.app.start();
  assert.match(t.text(), /No times for 7This list is incomplete/);
});

test("there is one top-level heading, even beside a problem", async () => {
  const t = setup({ answers: { subway: new SourceError("unreachable") } });
  await t.app.start();
  assert.equal(t.root.querySelectorAll("h1").length, 1);
});

test("a system with no source is 'not connected'", async () => {
  const t = setup({ answers: { subway: ok() } });
  await t.app.start();
  assert.match(t.find('[data-key="path:33S"]')!.textContent!, /Times are not available yet/);
  await t.click('[data-action="select"][data-id="path:33S"]');
  assert.match(t.text(), /PATH times are not in this app yet/);
});

test("no upcoming trains", async () => {
  const t = setup({ answers: { subway: ok(() => []) } });
  await t.app.start();
  assert.match(t.text(), /No trains listed/);
});

test("an incomplete list says so", async () => {
  const t = setup({
    answers: { subway: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: [], missingRoutes: ["Q"] }) },
  });
  await t.app.start();
  assert.match(t.text(), /No times for QThis list is incomplete/);
  assert.doesNotMatch(t.text(), /Live times are working|Service may have ended/);
});

test("subway track codes are not shown", async () => {
  const t = setup({ answers: { subway: ok((s, now) => [train({ track: "A1", departsAt: now + 300 })]) } });
  await t.app.start();
  assert.doesNotMatch(t.text(), /Track/);
});

test("scheduled times are labelled as scheduled", async () => {
  const t = setup({ answers: { subway: ok((s, now) => [train({ source: "scheduled", departsAt: now + 300 })]) } });
  await t.app.start();
  assert.match(t.find(".current .sign")!.textContent!, /Timetabledelays not known/);
  assert.match(t.find(".current .when.clock")!.textContent!, /scheduled/);
  assert.equal(t.find(".current .when .now"), null);
  assert.doesNotMatch(t.find(".current .sign")!.textContent!, /Live/);
});

test("station list failing to load can be retried", async () => {
  let fail = true;
  const t = setup({}, { loadStations: async () => (fail ? Promise.reject(new Error("no")) : stations) });
  await t.app.start();
  assert.match(t.text(), /Could not load the stations/);
  fail = false;
  await t.click('.bar [data-action="refresh"]');
  assert.equal(t.title(), "Times Sq-42 St");
});

test("damaged saved data is ignored", async () => {
  const t = setup({}, { saved: { "tt.board": "{nope", "tt.lastPlace": "subway:gone" } });
  await t.app.start();
  assert.match(t.text(), /Live/);
});

test("returning after a while counts as opening; a quick glance does not", async () => {
  const t = setup();
  await t.app.start();
  t.app.hidden();
  t.world.now += 20;
  await t.app.resumed();
  assert.equal(t.reads.length, 1);
  t.app.hidden();
  t.world.now += 600;
  await t.app.resumed();
  assert.equal(t.reads.length, 2);
});

test("redrawing keeps the same nodes, so focus and scroll survive", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  const input = t.find("#station-search")!;
  await t.type("penn");
  assert.equal(t.find("#station-search"), input);
  t.world.online = false;
  t.app.tick();
  assert.equal(t.find("#station-search"), input);
});

test("screen readers get one announcement per update", async () => {
  const t = setup();
  await t.app.start();
  assert.equal(t.find('[role="status"]')!.textContent, "Times Sq-42 St. Times refreshed.");
});

test("one row per destination, with the following times under it", async () => {
  const t = setup({ answers: { subway: ok((s, now) => (s.id === "subway:127" ? [245, 725, 965, 1400].map((d) => train({ departsAt: now + d })) : [])) } });
  await t.app.start();
  assert.equal(t.root.querySelectorAll(".current .row").length, 1);
  assert.equal(t.find(".current .then")!.textContent!.trim(), "then 12, 16 min");
});

test("live first and scheduled after are told apart", async () => {
  const t = setup({
    answers: { subway: ok((s, now) => (s.id === "subway:127" ? [train({ departsAt: now + 245 }), train({ departsAt: now + 1200, source: "scheduled" })] : [])) },
  });
  await t.app.start();
  assert.match(t.find(".current .then")!.textContent!.trim(), /^then scheduled \d+:\d\d$/);
});

test("a busy station shows a few rows and More, and one line can be shown alone", async () => {
  const t = setup({
    answers: { subway: ok((s, now) => s.routes.map((route, i) => train({ route, destination: `${route} end`, departsAt: now + 200 + i * 60 }))) },
  });
  await t.app.start();
  const rows = () => t.root.querySelectorAll(".current .row").length;
  assert.equal(rows(), 4, "nine routes: four rows, then More");
  await t.click('.current [data-action="more"]');
  assert.equal(rows(), 9);
  await t.click('.current [data-action="filter"][data-id="Q"]');
  assert.equal(rows(), 1);
  assert.equal(t.find('[data-action="filter"][data-id="Q"]')!.getAttribute("aria-pressed"), "true");
  await t.click('[data-key="all"]');
  assert.equal(rows(), 9, "the opened list stays open");
});

test("a station with nothing coming points to the nearest place that has trains, looking farther if needed", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) => (s.id === "subway:631" ? [train({ departsAt: now + 300 })] : [])),
      path: ok(() => []),
      njt: ok(() => []),
    },
  });
  await t.app.start();
  assert.match(t.text(), /No trains listed/);
  assert.equal(t.find(".sect")!.textContent, "Trains nearby");
  assert.match(t.find(".near")!.textContent!, /Grand Central.*96 St/);
});

test("no pointing elsewhere when data failed or is old", async () => {
  const t = setup({ answers: { subway: new SourceError("unreachable") } });
  await t.app.start();
  const asked = t.asked.length;
  assert.doesNotMatch(t.text(), /No trains listed/);
  assert.equal(t.find(".sect")!.textContent, "Also nearby");
  assert.equal(asked, 1, "one request for the one connected system, no wider search");
});

test("a timetable that has ended says it needs an update, not that there are no trains", async () => {
  const t = setup({ answers: { subway: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: [], coveredUntil: now }) } });
  await t.app.start();
  assert.match(t.text(), /Timetable needs an update/);
  assert.doesNotMatch(t.text(), /No trains listed/);
});

test("departures more than a day away are not coming up", async () => {
  const t = setup({ answers: { subway: ok((s, now) => [train({ departsAt: now + 3 * 86_400, source: "scheduled" })]) } });
  await t.app.start();
  assert.match(t.text(), /No trains listed/);
});

test("names, destinations and alerts are plain text, never markup", async () => {
  const bad = '<img src=x onerror="alert(1)"><b>bold</b>';
  const t = setup(
    { answers: { subway: ok((s, now) => [train({ destination: bad, direction: bad, route: "Q", departsAt: now + 300 })]) } },
    { loadStations: async () => stations.map((s) => ({ ...s, name: `${s.name} ${bad}` })) },
  );
  await t.app.start();
  assert.equal(t.root.querySelector("img"), null);
  assert.equal(t.root.querySelector("main b"), null);
  assert.ok(t.text().includes("<b>bold</b>"));
});

test("a cancelled train never leads while a later one runs, and is not counted as the next", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) =>
        s.id === "subway:127"
          ? [
              train({ departsAt: now + 120, cancelled: true }),
              train({ departsAt: now + 600 }),
              train({ departsAt: now + 900 }),
              train({ destination: "Coney Island", departsAt: now + 300, cancelled: true }),
            ]
          : [],
      ),
    },
  });
  await t.app.start();
  const rows = [...t.root.querySelectorAll(".current .row")].map((r) => r.textContent!.replace(/\s+/g, " "));
  assert.equal(rows.length, 2);
  assert.match(rows[0]!, /Coney Island.*No later train listed.*cancelled/);
  assert.match(rows[1]!, /\d cancelled.*then 15 min.*10 min/);
});

test("while the location is read, the last station shows with its old times", async () => {
  const first = setup();
  await first.app.start();
  let answer!: () => void;
  const t = setup({ now: NOW + 30 }, { saved: Object.fromEntries(first.store.data) });
  const read = t.app.state;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  t.hold(gate);
  const started = t.app.start();
  await t.settle();
  assert.equal(t.title(), "Times Sq-42 St");
  assert.match(t.text(), /Finding your station/);
  assert.ok(t.find(".current .when.old"));
  answer();
  await started;
  assert.equal(read.notice, undefined);
  assert.equal(t.find(".current .when.old"), null);
});

test("a timetable on the phone says delays are unknown and does not turn old", async () => {
  const at = { lat: 40.734753, lon: -74.164374 };
  const scheduled = ok((s, now) => [train({ route: "NEC", destination: "Trenton", direction: undefined, source: "scheduled", departsAt: now + 4000 })]);
  const t = setup({ position: at, answers: { njt: scheduled, subway: ok(), path: ok() } }, {}, { timetable: ["njt"] });
  await t.app.start();
  assert.match(t.find(".current .sign")!.textContent!, /Timetabledelays and cancellations not known/);
  t.world.now += 1000;
  t.app.tick();
  assert.doesNotMatch(t.find(".current")!.textContent!, /old time|Old times/);
});

test("live and scheduled together: one list, and the sign says both", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) =>
        s.id === "subway:127"
          ? [train({ departsAt: now + 245 }), train({ destination: "Coney Island", departsAt: now + 400, source: "scheduled" }), train({ destination: "Coney Island", departsAt: now + 900 })]
          : [],
      ),
    },
  });
  await t.app.start();
  assert.match(t.find(".current .sign")!.textContent!, /Live and scheduled/);
  assert.ok(t.find(".current .sign .dot.half"));
  const scheduled = t.root.querySelectorAll(".current .row")[1]!.textContent!;
  assert.match(scheduled, /in 6 min, then 15 min live/);
});

test("an ended timetable says so and offers a check, never 'no trains'", async () => {
  const t = setup({ answers: { subway: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: [], coveredUntil: now - 100 }) } });
  await t.app.start();
  assert.match(t.text(), /This timetable has ended/);
  assert.match(t.text(), /Check for a new timetable/);
  assert.doesNotMatch(t.text(), /No trains listed/);
});

test("trains up to the timetable's end are shown, then later times are unknown", async () => {
  const t = setup({
    answers: { subway: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: [train({ departsAt: now + 300 })], coveredUntil: now + 3600 }) },
  });
  await t.app.start();
  assert.match(t.text(), /Later times are not known yet/);
});

test("directions are shown as the provider names them: rerouted trains stay neutral, the M keeps Marcy Av's words", async () => {
  // At Marcy Av the M runs the other way round; the provider has already applied that.
  const marcy = stations.map((s) =>
    s.id === "subway:127" ? { ...s, directions: { N: "Queens", S: "Manhattan" }, routeDirections: { M: { N: "Manhattan", S: "Middle Village" } } } : s,
  );
  const t = setup(
    {
      answers: {
        subway: ok((s, now) =>
          s.id === "subway:127"
            ? [
                train({ route: "F", destination: "Jamaica", direction: "Northbound", departsAt: now + 200 }),
                train({ route: "M", destination: "Forest Hills", direction: "Manhattan", departsAt: now + 300 }),
              ]
            : [],
        ),
      },
    },
    { loadStations: async () => marcy },
  );
  await t.app.start();
  assert.deepEqual([...t.root.querySelectorAll(".current h2.dir")].map((h) => h.textContent), ["Manhattan", "Northbound"]);
});

test("an overdue train is shown as delayed, stays first and is never counted", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) => (s.id === "subway:127" ? [train({ departsAt: now - 200, overdue: true }), train({ departsAt: now + 480 })] : [])),
    },
  });
  await t.app.start();
  const row = () => t.find(".current .row")!;
  assert.equal(row().querySelector(".when.overdue .n")!.textContent, "Delayed");
  assert.match(row().querySelector(".say")!.textContent!, /delayed, was due \d/);
  assert.match(row().querySelector(".then")!.textContent!.trim(), /^then \d+ min$/);
  t.world.now += 60;
  t.app.tick();
  assert.ok(row().querySelector(".when.overdue"), "still listed, and still not a countdown");
});

test("rerouted trains found by the second look are added below the rows already shown", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const first = (now: number) => [train({ departsAt: now + 600 })];
  const t = setup({
    answers: { subway: ok((s, now) => (s.id === "subway:127" ? first(now) : [])) },
    more: async (stations, now) => {
      await gate;
      return stations.map((s) => ({
        stationId: s.id,
        status: "ok" as const,
        feedUpdatedAt: now,
        departures: s.id === "subway:127" ? [train({ route: "F", destination: "Jamaica-179 St", departsAt: now + 60 }), ...first(now)] : [],
      }));
    },
  });
  await t.app.start();
  const routes = () => [...t.root.querySelectorAll(".current .row .dest")].map((d) => d.textContent!.replace(/\s/g, " "));
  assert.equal(routes().length, 1);
  const before = routes()[0];
  release();
  await t.settle();
  assert.deepEqual(routes(), [before, "Jamaica-179 St"]);
});

test("a part of a complex is named without what the sign already says", () => {
  assert.equal(partName("42 St-Port Authority Bus Terminal", "Times Sq-42 St"), "Port Authority");
  assert.equal(partName("Grand Central-42 St", "Grand Central-42 St"), "Grand Central-42 St");
});

test("a wider answer that arrives after the rider has moved on is dropped", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  const t = setup({
    answers: { subway: ok() },
    more: async (stations, now) => {
      if (!first) return [];
      first = false;
      await gate;
      return stations.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: now, departures: [train({ route: "F", destination: "Too Late", departsAt: now + 60 })] }));
    },
  });
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.type("hobo");
  await t.click('[data-action="pick"][data-id="path:HOB"]');
  release();
  await t.settle();
  assert.doesNotMatch(t.text(), /Too Late/);
});
