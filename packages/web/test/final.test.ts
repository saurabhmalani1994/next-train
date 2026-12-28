import { sayingEnded, timetableSource } from "../src/sources.ts";
import type { DepartureSource } from "../src/sources.ts";
import type { Region } from "@train-time/shared";
import type { System } from "@train-time/shared";
import type { Board } from "../src/model.ts";
import { groupPlaces } from "../src/places.ts";
/** The board, search, refresh and timing, in the harder cases. */
import type { Station } from "@train-time/shared";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, test } from "node:test";
import { packFeeds, relayFetch } from "@train-time/providers/relay";
import { subwayProvider } from "@train-time/providers/subway";
import config from "../vite.config.ts";
import { badgeColors } from "../src/badges.ts";
import { createClock } from "../src/clock.ts";
import { productionSources } from "../src/config.ts";
import { placeView } from "../src/model.ts";
import { providerSource, SourceError, withTimetableFallback } from "../src/sources.ts";
import { info, NOW, stations, ok, ORCHARD, setup, TIMES_SQ, train } from "./helpers.ts";

after(() => setTimeout(() => process.exit(), 100).unref());

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const spoken = (t: ReturnType<typeof setup>) => t.find('[role="status"].vh:not([data-key])')!.textContent!;
const focused = () => window.document.activeElement as unknown as HTMLElement;

test("a correction to the clock never changes the age of a result, whatever the system", async () => {
  let offset = 0;
  const clock = { now: () => NOW + offset, offset: () => offset, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined };
  // The Worker's time corrects the clock as its reply arrives, after the other systems are on screen.
  let calls = 0;
  const path = {
    departures: async (stations: readonly { id: string }[]) => {
      // Only the first answer: a later one would cover up a wrong age.
      if (calls++) await new Promise(() => {});
      await new Promise((resolve) => setTimeout(resolve, 2));
      offset = -1200;
      return { generatedAt: NOW - 1200, results: stations.map((s) => ok()(s as never, NOW - 1200)) };
    },
  };
  const t = setup({}, {}, { sources: { path }, deps: { clock, now: clock.now } });
  void t.app.start();
  await t.settle();
  await t.settle();
  const ages = Object.entries(t.app.state.board).map(([id, entry]) => [id, clock.now() - entry!.last!.fetchedAt]);
  assert.ok(ages.some(([id]) => (id as string).startsWith("path:")));
  for (const [id, age] of ages) assert.equal(age, 0, id as string);
});

const station = { id: "subway:127", system: "subway", name: "Times Sq", lat: 0, lon: 0, routes: ["1"] } as never;
const provider = (accept: (now: number) => boolean) => ({
  system: "subway" as const,
  departures: async (stations: readonly { id: string }[], ctx: { now: number }) =>
    stations.map((s) =>
      accept(ctx.now)
        ? { stationId: s.id as never, status: "ok" as const, feedUpdatedAt: ctx.now, departures: [] }
        : { stationId: s.id as never, status: "error" as const, error: "upstream_unavailable" as const },
    ),
});

test("when every feed looks wrong, the site's time is tried before blaming the agency", async () => {
  const phone = 2_000_000_000;
  const site = phone - 1200;
  const source = providerSource(provider((now) => now === site), { stationName: () => "x", now: () => phone, otherTime: async () => site });
  const reply = await source.departures([station]);
  assert.equal(reply.results[0]!.status, "ok");

  const neither = providerSource(provider(() => false), { stationName: () => "x", now: () => phone, otherTime: async () => site });
  await assert.rejects(neither.departures([station]), (e: SourceError) => e.kind === "clock");

  const agreeing = providerSource(provider(() => false), { stationName: () => "x", now: () => phone, otherTime: async () => phone + 5 });
  assert.equal((await agreeing.departures([station])).results[0]!.status, "error", "the clocks agree, so it is the feed");
  assert.ok(subwayProvider);
});

test("the site's time is only offered, never applied by itself", async () => {
  const clock = createClock({ device: () => 2_000_000_000, monotonic: () => 0, fetch: async () => new Response(null, { headers: { date: new Date((2_000_000_000 - 1200) * 1000).toUTCString() } }) });
  void clock.sync();
  assert.equal(await clock.other(), 2_000_000_000 - 1200);
  assert.equal(clock.offset(), 0);
});

test("a clock doubt is said as such, not as an outage", async () => {
  const t = setup({ answers: { subway: new SourceError("clock"), path: ok(), njt: ok() } });
  await t.app.start();
  assert.match(t.text(), /Times may be off/);
  assert.doesNotMatch(t.text(), /agency's feed|could not be reached/);
});

test("one failing system does not slow the others", async () => {
  const t = setup({ answers: { subway: ok(), path: new SourceError("unreachable"), njt: ok() } });
  await t.app.start();
  for (let i = 0; i < 4; i++) {
    t.world.now += 60;
    t.app.touched();
    await t.settle();
  }
  const asked = (prefix: string) => t.asked.filter((ids) => ids[0]!.startsWith(prefix)).length;
  assert.equal(asked("subway"), 5);
  assert.ok(asked("path") < 4, `path was asked ${asked("path")} times`);
});

test("an automatic refresh says nothing and moves no focus", async () => {
  const t = setup();
  await t.app.start();
  const before = spoken(t);
  const row = t.find(".current .row")!;
  row.focus();
  t.world.now += 61;
  await t.app.poll();
  assert.equal(spoken(t), before);
  assert.equal(focused().dataset.key, row.dataset.key);
});

test("focus survives a row moving, a button going away and a denial repeated", async () => {
  let order = [300, 600];
  const t = setup({ answers: { subway: ok((s, now) => (s.id === "subway:127" ? [train({ destination: "A", departsAt: now + order[0]! }), train({ destination: "B", departsAt: now + order[1]! })] : [])) } });
  await t.app.start();
  t.findAll(".current .row")[1]!.focus();
  order = [600, 300];
  t.world.now += 61;
  await t.app.poll();
  assert.match(focused().dataset.key!, /B/);

  const failing = setup({ answers: { subway: new SourceError("unreachable"), path: ok(), njt: ok() } });
  await failing.app.start();
  failing.find('.current [data-key="retry"][data-action="refresh"]')!.focus();
  failing.world.answers.subway = ok();
  await failing.click('.current [data-action="refresh"]');
  assert.ok(failing.find(".current")!.contains(focused()), focused().outerHTML.slice(0, 80));

  const denied = setup({ permission: "denied", position: "denied" });
  await denied.app.start();
  denied.find('.board [data-action="refresh"]')!.focus();
  await denied.click('.board [data-action="refresh"]');
  assert.ok(focused() !== (window.document.body as unknown));
});

test("first run moves focus once, and never takes it from the search field", async () => {
  const t = setup({ permission: "prompt" });
  await t.app.start();
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  t.find('[data-key="allow"]')!.focus();
  await t.click('[data-key="allow"]');
  assert.equal(focused().tagName, "H1");
  await t.click('[data-action="open-search"]');
  await t.type("gro");
  release();
  await t.settle();
  await t.settle();
  assert.equal(focused().id, "station-search");
  assert.equal((focused() as HTMLInputElement).value, "gro");
});

test("going offline is said, and so is being live again, once each", async () => {
  const t = setup();
  await t.app.start();
  t.world.online = false;
  t.app.tick();
  assert.match(spoken(t), /offline/i);
  t.world.online = true;
  t.world.now += 200;
  t.app.tick();
  t.world.now += 80;
  t.app.tick();
  assert.match(spoken(t), /old/i);
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  announcer.textContent = "";
  t.app.tick();
  assert.equal(announcer.textContent, "", "not repeated");
  t.app.touched();
  await t.settle();
  t.app.tick();
  assert.equal(announcer.textContent, "", "not before it has lasted");
  t.world.now += 80;
  t.app.tick();
  assert.equal(spoken(t), "Times are live again.");
});

test("the status never ends in two full stops or says old twice", async () => {
  const t = setup();
  await t.app.start();
  t.world.position = "unavailable";
  await t.app.refresh();
  assert.doesNotMatch(spoken(t), /\.\./);
  assert.ok((spoken(t).match(/\bold\b/gi) ?? []).length <= 1);
});

test("the bus number field stays while typed in, and an unlisted number is spoken", async () => {
  let services = 14;
  const t = setup({
    position: ORCHARD,
    answers: {
      sgbus: ok((s, now) => Array.from({ length: services }, (_, i) => train({ route: String(100 + i), destination: "X", direction: undefined, departsAt: now + 200 + i }))),
      sgrail: info(),
    },
  });
  await t.app.start();
  await t.type("999", "#bus-number");
  assert.match(t.find('[data-key="bus-status"]')!.textContent!, /Bus 999 is not listed/);
  services = 3;
  t.world.now += 61;
  await t.app.poll();
  assert.ok(t.find("#bus-number"));
});

test("a whole word comes before the start of one", async () => {
  const t = setup({ position: TIMES_SQ });
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.type("penn station");
  assert.match(t.find('[data-action="pick"] .dest')!.textContent!.replace(/\s/g, " "), /34 St-Penn/);
});

test("easily lost protections: labels, hidden text, line names and forced colours", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  assert.equal(focused().id, "station-search");
  assert.match(t.find("#station-search")!.closest("label")!.textContent!, /Station or stop name/);
  assert.match(read("src/view.ts"), /Bus number, to show one bus/);
  const css = read("src/styles.css");
  assert.doesNotMatch(css.match(/\.vh \{[^}]*\}/)![0], /display:\s*none|visibility:\s*hidden/);
  assert.match(css, /\.sign, \.bar, \.b \{ forced-color-adjust: none; \}/);
  assert.match(css, /\.seg \[aria-pressed=true\] \{ forced-color-adjust: none/);
});

test("choosing a station and More move focus to what appeared", async () => {
  const t = setup({ answers: { subway: ok((s, now) => (s.id === "subway:127" ? ["1", "2", "3", "7", "N", "Q"].map((route, i) => train({ route, destination: `to ${route}`, departsAt: now + 60 * (i + 1) })) : [])) } });
  await t.app.start();
  const before = t.findAll(".current .row").length;
  assert.match(t.find('.current [data-action="more"] .vh')!.textContent!, /: .*[0-9NQ]/, "the lines in More are named");
  await t.click('.current [data-action="more"]');
  assert.ok(focused() === t.findAll(".current .row")[before]);
  assert.match(focused().textContent!, /to /);
  await t.click('[data-action="select"][data-id="subway:D16"]');
  assert.equal(focused().tagName, "H1");
});

test("the layout keeps its margins and the designer's sizes", () => {
  const css = read("src/styles.css");
  assert.match(css, /\.when \.u \{ margin-left: \.1875rem; \}/);
  assert.match(css, /main \.more\[data-key=nearest\] \{ padding-inline: var\(--gutter\)/);
  assert.match(css, /main:last-child \{ padding-bottom: env\(safe-area-inset-bottom\); \}/);
  assert.doesNotMatch(css, /min-width: min\((3\.75|4\.25)rem, 100%\)/);
});

// ---- Correctness verdict.

const subwayAt = (departures: (now: number) => ReturnType<typeof train>[]) => ok((s, now) => (s.id === "subway:127" ? departures(now) : []));
const NEWARK = { lat: 40.7347, lon: -74.1643 };

test("a train a little past its time reads Now; after a minute, Delayed", async () => {
  const t = setup({ answers: { subway: subwayAt((now) => [train({ departsAt: now - 40, overdue: true })]) } });
  await t.app.start();
  assert.match(t.find(".current .row .when")!.textContent!, /Now/);
  t.world.now += 40;
  t.app.tick();
  assert.match(t.find(".current .row .when")!.textContent!, /Delayed/);
});

test("Nearest in search and the offered nearest station are not choices", async () => {
  for (const how of ["search", "offer"]) {
    const t = setup();
    await t.app.start();
    await t.click('[data-action="select"][data-id="subway:D16"]');
    if (how === "search") {
      await t.click('[data-action="open-search"]');
      await t.click('.bar [data-action="refresh"]');
      assert.equal(t.title(), "Times Sq-42 St");
    } else {
      t.world.position = NEWARK;
      await t.app.refresh();
      await t.click('[data-action="nearest"]');
    }
    t.world.position = TIMES_SQ;
    await t.app.refresh();
    assert.equal(t.title(), "Times Sq-42 St", how);
  }
});

test("the times refresh after 30 seconds, not while hidden, and not once idle", async () => {
  const t = setup();
  await t.app.start();
  const count = () => t.asked.length;
  let before = count();
  t.world.now += 29;
  await t.app.poll();
  assert.equal(count(), before);
  t.world.now += 1;
  await t.app.poll();
  assert.ok(count() > before, "after 30 s");
  t.app.hidden();
  before = count();
  t.world.now += 120;
  await t.app.poll();
  assert.equal(count(), before, "hidden");
  await t.app.resumed();
  before = count();
  t.world.now += 1000;
  await t.app.poll();
  assert.equal(count(), before, "idle");
});

test("one failed automatic refresh does not make fresh times old, and is tried again in a minute", async () => {
  const t = setup();
  await t.app.start();
  t.world.answers.subway = new SourceError("unreachable");
  t.world.now += 61;
  await t.app.poll();
  assert.doesNotMatch(t.text(), /Old times/);
  const before = t.asked.length;
  t.world.now += 61;
  await t.app.poll();
  assert.ok(t.asked.length > before);
  assert.match(t.text(), /Old times/);
});

test("a rerouted train stays when the next second look fails, until its time passes", async () => {
  let fail = false;
  const t = setup({
    answers: { subway: ok() },
    more: async (stations, now) => {
      if (fail) throw new SourceError("unreachable");
      return stations.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: now, departures: s.id === "subway:127" ? [train({ route: "F", destination: "Rerouted", departsAt: now + 200 })] : [] }));
    },
  });
  await t.app.start();
  await t.settle();
  fail = true;
  t.world.now += 61;
  await t.app.poll();
  await t.settle();
  assert.match(t.text(), /Rerouted/);
  t.world.now += 200;
  await t.app.poll();
  await t.settle();
  assert.doesNotMatch(t.text(), /Rerouted/);
});

test("live NJ Transit times that are not old are not replaced by the timetable standing in", async () => {
  let timetable = false;
  const live = ok((s, now) => [train({ route: "NEC", destination: timetable ? "From timetable" : "Live one", direction: undefined, departsAt: now + 600, source: timetable ? "scheduled" : "live" })]);
  const source = { departures: async (stations: readonly { id: string }[]) => ({ generatedAt: NOW, results: stations.map((s) => live(s as never, t.world.now)), ...(timetable && { timetableOnly: new Set(stations.map((s) => s.id as never)) }) }) };
  const t = setup({ position: NEWARK }, {}, { sources: { njt: source } });
  await t.app.start();
  timetable = true;
  t.world.now += 61;
  await t.app.poll();
  assert.doesNotMatch(t.text(), /From timetable/);
});

test("when the correction changes a lot, everything is fetched again at once", async () => {
  let offset = 0;
  let time = NOW;
  const clock = { now: () => time + offset, offset: () => offset, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined };
  const t = setup({}, {}, { deps: { clock, now: clock.now } });
  await t.app.start();
  const before = t.asked.length;
  const fetched = t.app.state.board["subway:127"]!.last!.fetchedAt;
  offset = -150;
  t.app.tick();
  assert.equal(t.app.state.board["subway:127"]!.last!.fetchedAt, fetched - 150, "fetch times move with the clock");
  await t.app.poll();
  assert.ok(t.asked.length > before);
});

test("departed trains go, delayed ones stay while the data is current, and nearby shows a running one first", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) =>
        s.id === "subway:127"
          ? [train({ destination: "Gone", departsAt: now - 95 }), train({ destination: "Very late", departsAt: now - 7200, overdue: true })]
          : [train({ destination: "Late one", departsAt: now - 300, overdue: true }), train({ destination: "Late two", departsAt: now - 250, overdue: true }), train({ destination: "Running", departsAt: now + 70 })],
      ),
    },
  });
  await t.app.start();
  const current = t.find(".current")!.textContent!;
  assert.doesNotMatch(current, /Gone/);
  assert.match(current, /Very/);
  assert.match(t.find('.near[data-key="subway:D16"] .row .dest')!.textContent!, /Running/);
});

test("a station picked while the location fails is kept", async () => {
  const t = setup();
  await t.app.start();
  t.world.position = "unavailable";
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  const refreshing = t.app.refresh();
  await t.settle();
  await t.click('[data-action="select"][data-id="subway:D16"]');
  release();
  await refreshing;
  assert.equal(t.title(), "42 St-Bryant Pk");
  assert.doesNotMatch(t.text(), /Still showing/);
});

test("an incomplete or all-passed list is not treated as nothing listed", async () => {
  for (const [answer, shown] of [
    [(s: { id: string }) => ({ stationId: s.id, status: "ok", feedUpdatedAt: NOW, incomplete: true, departures: [] }), /Some trains may be missing/],
    [(s: { id: string }) => ({ stationId: s.id, status: "ok", feedUpdatedAt: NOW, departures: [train({ departsAt: NOW - 600 })] }), /No later trains in this list/],
  ] as const) {
    const t = setup({ answers: { subway: answer as never, path: ok(), njt: ok() } });
    await t.app.start();
    assert.match(t.text(), shown);
    assert.doesNotMatch(t.text(), /Trains nearby/);
  }
});

test("a timetable list is looked up again after an hour", async () => {
  const t = setup({ position: NEWARK, answers: { njt: ok((s, now) => Array.from({ length: 30 }, (_, i) => train({ route: "NEC", destination: "Trenton", direction: undefined, departsAt: now + 3700 + 600 * i, source: "scheduled" }))) } }, {}, { timetable: ["njt"] });
  await t.app.start();
  const before = t.asked.length;
  t.world.now += 1800;
  t.app.tick();
  await t.settle();
  assert.equal(t.asked.length, before);
  t.world.now += 1801;
  t.app.tick();
  await t.settle();
  assert.ok(t.asked.length > before);
});

test("the bar reads Refreshing to a screen reader and can show Refresh alone", () => {
  assert.match(read("src/view.ts"), /class: "ing" \}, "ing"/);
  assert.match(read("src/styles.css"), /@container \(max-width: 17em\)/);
});

test("one station of a system failing does not slow the rest of it", async () => {
  const t = setup({ answers: { subway: (s, now) => (s.id === "subway:127" ? ok()(s, now) : { stationId: s.id, status: "error", error: "upstream_unavailable" }), path: ok(), njt: ok() } });
  await t.app.start();
  const asked = () => t.asked.filter((ids) => ids.includes("subway:127")).length;
  for (let i = 0; i < 3; i++) {
    t.world.now += 61;
    t.app.touched();
    await t.settle();
  }
  assert.equal(asked(), 4);
});

test("old times are said once, not twice", async () => {
  const t = setup();
  await t.app.start();
  t.world.answers.subway = new SourceError("unreachable");
  await t.app.refresh();
  assert.match(spoken(t), /Old times/);
  assert.doesNotMatch(spoken(t), /Showing old times/);
});

// ---- Security verdict.

test("coordinates go to no host, station codes go sorted, and only the MTA and the Worker are called", async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init });
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  try {
    const sources = productionSources({ workerUrl: "https://worker.test" }, () => "x");
    const position = { lat: 40.755311, lon: -73.987411 };
    const t = setup({ position }, {}, { sources });
    await t.app.start();
    await t.settle();
    assert.ok(calls.length > 1);
    for (const { url, init } of calls) {
      assert.doesNotMatch(`${url} ${init?.body ?? ""} ${JSON.stringify(init?.headers ?? {})}`, /40\.75|73\.98/, url);
      assert.match(url, /^(https:\/\/worker\.test\/|\.\/)/);
    }
    const relay = calls.filter((c) => c.url.includes("/v1/subway-feeds"));
    assert.ok(relay.length);
    for (const { url, init } of relay) {
      assert.match(new URL(url).search, /^\?feeds=[a-z,]+(&after=\d+)?$/, "feed names only, never a station");
      assert.equal(init?.cache, "no-store");
    }
    const worker = calls.filter((c) => c.url.includes("/v1/departures"));
    assert.ok(worker.length);
    for (const { url } of worker) {
      const ids = new URL(url).searchParams.get("stations")!.split(",");
      assert.deepEqual(ids, [...ids].sort((a, b) => a.localeCompare(b)));
    }
  } finally {
    // Never back to the real one: a request still on its way must not leave the machine.
    globalThis.fetch = (async () => new Response(null, { status: 503 })) as typeof fetch;
  }
  const t = setup({ answers: { subway: ok(), path: ok(), njt: ok() } });
  await t.app.start();
  for (const ids of t.asked) assert.deepEqual(ids, [...ids].sort((a, b) => a.localeCompare(b)));
});

test("the build keeps its guards: security policy, no referrer and no fixtures", () => {
  const names = (config.plugins as { name: string }[]).map((p) => p.name);
  for (const needed of ["content-security-policy", "no-fixtures", "service-worker"]) assert.ok(names.includes(needed), needed);
  assert.match(read("index.html"), /<meta name="referrer" content="no-referrer"/);
});

test("while everything fails the app backs off, and showing it again does not skip that", async () => {
  const down = new SourceError("unreachable");
  const t = setup({ answers: { subway: down, path: down, njt: down } });
  await t.app.start();
  const rounds = () => t.asked.filter((ids) => ids.includes("subway:127")).length;
  for (let i = 0; i < 60; i++) {
    t.app.hidden();
    t.world.now += 1;
    await t.app.resumed();
    t.app.touched();
  }
  // Sixty seconds have passed: one first retry, not sixty.
  assert.ok(rounds() <= 2, `${rounds()} rounds`);
  for (let i = 0; i < 10; i++) {
    t.world.now += 60;
    t.app.touched();
    await t.settle();
  }
  assert.ok(rounds() <= 5, `${rounds()} rounds in ten minutes`);
  const before = rounds();
  await t.app.online();
  assert.equal(rounds(), before + 1, "back online: at once");
});

test("a server that says how long to wait is believed, up to five minutes", async () => {
  const error = new SourceError("unreachable");
  error.retryAfter = 9999;
  const t = setup({ answers: { subway: error, path: ok(), njt: ok() } });
  await t.app.start();
  const rounds = () => t.asked.filter((ids) => ids.includes("subway:127")).length;
  t.world.now += 299;
  t.app.touched();
  await t.settle();
  assert.equal(rounds(), 1);
  t.world.now += 2;
  t.app.touched();
  await t.settle();
  assert.equal(rounds(), 2);
});

test("a phone clock that jumps makes stored times old and fetches at once", async () => {
  let jumps = 0;
  let time = NOW;
  const clock = { now: () => time, offset: () => 0, jumps: () => jumps, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined };
  const t = setup({}, {}, { deps: { clock, now: clock.now } });
  await t.app.start();
  const before = t.asked.length;
  time -= 3600;
  jumps = 1;
  t.app.tick();
  assert.equal(t.app.state.board["subway:127"]!.last!.restored, true, "never a countdown from the old reading");
  await t.settle();
  assert.ok(t.asked.length > before);
});

test("saved data is validated, a failed draw is survived, and a late region load changes nothing", async () => {
  const bad = { "subway:127": { last: { fetchedAt: NOW, result: { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW, departures: [{ route: "1", destination: "X", departsAt: NOW + 60, source: "live", load: "bogus" }] } } } };
  const t = setup({ answers: { subway: new SourceError("unreachable"), path: ok(), njt: ok() } }, { saved: { "tt.board": JSON.stringify(bad) } });
  await t.app.start();
  assert.equal(t.app.state.board["subway:127"]?.last, undefined);
  t.app.state.board["subway:127"] = { last: { fetchedAt: NOW, result: { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW, departures: null as never } } };
  t.app.tick();
  assert.equal(t.title(), "Times Sq-42 St");

  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  const denied = setup({ permission: "denied", position: "denied" }, { loadStations: async (region) => (region === "singapore" && (await slow), stations.filter((s) => (s.system.startsWith("sg") ? "singapore" : "nynj") === region)) });
  await denied.app.start();
  await denied.click('[data-action="region"][data-id="singapore"]');
  await denied.click('[data-action="region"][data-id="nynj"]');
  release();
  await denied.settle();
  assert.equal(denied.app.state.region, "nynj");
});

test("a colour from a feed is used only if it is one, and its text only if it can be read", () => {
  const odd = badgeColors("path", "X", "red;background:url(//evil)", "00FF00");
  assert.ok(!odd || /^[0-9A-F]{6}$/i.test(odd.bg));
  const unreadable = badgeColors("path", "X", "FFFFFF", "FFFFFF")!;
  assert.notEqual(unreadable.fg.toUpperCase(), unreadable.bg.toUpperCase());
});

test("delayed trains never crowd out two running ones", async () => {
  const t = setup({
    answers: {
      subway: subwayAt((now) => [
        ...["1", "2", "3", "7", "N"].map((route) => train({ route, destination: `late ${route}`, departsAt: now - 300, overdue: true })),
        train({ route: "Q", destination: "first running", departsAt: now + 120 }),
        train({ route: "R", destination: "second running", departsAt: now + 240 }),
      ]),
    },
  });
  await t.app.start();
  const shown = t.find(".current")!.textContent!;
  assert.match(shown, /first/);
  assert.match(shown, /second/);
});

// ---- Follow-up list.

test("strips name their lines", async () => {
  const t = setup();
  await t.app.start();
  assert.match(t.find('.near[data-key="subway:D16"] .strip')!.getAttribute("aria-label")!, /^Lines: .*B.*D/);
});

test("choosing a station from search moves focus to its name", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.type("hobo");
  await t.click('[data-action="pick"][data-id="path:HOB"]');
  assert.equal(focused().tagName, "H1");
});

test("a second look keeps no train whose time has passed, and nothing arrives after the rider moves on", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let looks = 0;
  const t = setup({
    answers: { subway: ok(), path: ok(), njt: ok() },
    more: async (wanted, now) => {
      looks++;
      if (looks > 1) await gate;
      return wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: now, departures: s.id === "subway:127" ? [train({ route: "F", destination: looks === 1 ? "Soon gone" : "Too late", departsAt: now + 100 })] : [] }));
    },
  });
  await t.app.start();
  await t.settle();
  const held = () => JSON.stringify(t.app.state.board["subway:127"]!.last!.result);
  assert.match(held(), /Soon gone/);
  t.world.now += 120;
  await t.app.poll();
  assert.doesNotMatch(held(), /Soon gone/, "its time has passed");
  await t.click('[data-action="open-search"]');
  await t.type("hobo");
  await t.click('[data-action="pick"][data-id="path:HOB"]');
  release();
  await t.settle();
  assert.doesNotMatch(held(), /Too late/);
});

test("an overdue train is never counted among a row's later trains", async () => {
  const t = setup({ answers: { subway: subwayAt((now) => [train({ departsAt: now + 100 }), train({ departsAt: now - 300, overdue: true }), train({ departsAt: now - 200, overdue: true })]) } });
  await t.app.start();
  const row = placeView(t.app.state.nearby[0]!.place, t.app.state.board, t.world.now).groups[0]!.rows[0]!;
  assert.equal(row.later.filter((x) => x.overdue).length, 0);
});

test("old live NJ Transit times give way to the timetable", async () => {
  let timetable = false;
  const source = {
    departures: async (wanted: readonly { id: string }[]) => ({
      generatedAt: NOW,
      results: wanted.map((s) => ({ stationId: s.id as never, status: "ok" as const, feedUpdatedAt: t.world.now, departures: [train({ route: "NEC", destination: timetable ? "From timetable" : "Live one", direction: undefined, departsAt: t.world.now + 600, source: timetable ? "scheduled" : "live" })] })),
      ...(timetable && { timetableOnly: new Set(wanted.map((s) => s.id as never)) }),
    }),
  };
  const t = setup({ position: NEWARK }, {}, { sources: { njt: source } });
  await t.app.start();
  timetable = true;
  t.world.now += 400;
  t.app.touched();
  await t.settle();
  assert.match(t.text(), /From timetable/);
});

test("a clock correction moves when things are due with it", async () => {
  let offset = 0;
  const clock = { now: () => NOW + offset, offset: () => offset, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined };
  const t = setup({}, {}, { deps: { clock, now: clock.now } });
  await t.app.start();
  const before = t.asked.length;
  // In small steps, none large enough to fetch again by itself.
  for (offset = 25; offset <= 75; offset += 25) t.app.tick();
  offset = 75;
  await t.app.poll();
  assert.equal(t.asked.length, before, "75 s of correction is not 75 s of waiting");
});

test("when the server fails, the timetable answers and the server is asked less often", async () => {
  let asked = 0;
  const first = { departures: async () => { asked++; const error = new SourceError("unreachable"); error.retryAfter = 240; throw error; } };
  const local = { departures: async (wanted: readonly { id: string }[]) => ({ generatedAt: NOW, results: wanted.map((s) => ({ stationId: s.id as never, status: "ok" as const, feedUpdatedAt: NOW, departures: [] })) }) };
  const source = withTimetableFallback(first as never, local as never);
  const reply = await source.departures([station]);
  assert.equal(reply.failed, true);
  assert.equal(reply.retryAfter, 240);

  const t = setup({ position: NEWARK }, {}, { sources: { njt: source } });
  asked = 0;
  await t.app.start();
  for (let i = 0; i < 3; i++) {
    t.world.now += 61;
    t.app.touched();
    await t.settle();
  }
  assert.equal(asked, 1, "Retry-After is kept");
  await t.app.online();
  assert.equal(asked, 1, "also when back online");
});

test("a flapping connection does not become a stream of requests", async () => {
  const t = setup();
  await t.app.start();
  const before = t.asked.length;
  for (let i = 0; i < 20; i++) await t.app.online();
  assert.ok(t.asked.length - before <= 3, `${t.asked.length - before}`);
});

test("words for buses that may be missing, and for a location that was stopped", async () => {
  const t = setup({ position: ORCHARD, answers: { sgbus: (s) => ({ stationId: s.id, status: "ok", feedUpdatedAt: NOW, incomplete: true, departures: [] }), sgrail: info() } });
  await t.app.start();
  assert.match(t.text(), /Some buses may be missing/);
  assert.doesNotMatch(t.text(), /No buses listed/);
  const stopped = setup({ permission: "granted", position: "stopped" });
  await stopped.app.start();
  assert.equal(stopped.find('.board [data-action="refresh"]')!.textContent, "Use my location");
});

test("nothing is said over someone typing a name", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.type("ho");
  const before = spoken(t);
  t.world.online = false;
  t.app.tick();
  assert.equal(spoken(t), before);
});

test("every refresh button is disabled while a refresh runs, and the Android app registers no worker", async () => {
  const t = setup({ answers: { subway: new SourceError("unreachable"), path: ok(), njt: ok() } });
  await t.app.start();
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  const refreshing = t.app.refresh();
  await t.settle();
  const buttons = t.findAll('[data-action="refresh"]');
  assert.ok(buttons.length > 1);
  for (const b of buttons) assert.ok(b.getAttribute("aria-disabled") === "true", b.textContent!);
  release();
  await refreshing;
  for (const b of t.findAll('[data-action="refresh"]')) assert.ok(!b.hasAttribute("aria-disabled"));
  assert.match(read("src/main.ts"), /!\("Capacitor" in globalThis\)\) \{\s*handOverFetched\(\);\s*registerServiceWorker/);
});

// ---- The subway through the Worker.

test("without a Worker the subway says it is not connected, and nothing asks the MTA", async () => {
  const sources = productionSources({}, () => "x");
  assert.equal(sources.subway, undefined);
  const t = setup({ answers: { path: ok(), njt: ok() } });
  await t.app.start();
  assert.match(t.text(), /Subway times are not in this app yet/);
  assert.equal(t.find('.current [data-action="refresh"]'), null);
});

test("data a minute old on arrival says so, with its age now, until the next answer", async () => {
  const feed = (written: number, got: number) => ({
    departures: async (wanted: readonly { id: string }[]) => ({
      generatedAt: NOW,
      receivedAt: got,
      results: wanted.map((s) => ({ stationId: s.id as never, status: "ok" as const, feedUpdatedAt: written, departures: [train({ departsAt: NOW + 600 })] })),
    }),
  });
  const sign = async (written: number, got: number) => {
    const t = setup({}, {}, { sources: { subway: feed(written, got) } });
    await t.app.start();
    return t.find(".current .sign .meta")!.textContent!;
  };
  assert.match(await sign(NOW - 75, NOW - 2), /data 1 min old/);
  assert.match(await sign(NOW - 75, NOW - 30), /data 1 min old/, "however soon the server had it");
  const prompt = await sign(NOW - 59, NOW - 30);
  assert.match(prompt, /refreshed/);
  assert.doesNotMatch(prompt, /min old/);
});

test("the relay's receipt time is read from each feed, and the earliest is used", async () => {
  let n = 0;
  const source = providerSource(
    {
      system: "subway",
      departures: async (wanted, ctx) => {
        await Promise.all(["a", "b"].map((name) => ctx.fetch(`https://subway-feeds.invalid/${name}`)));
        return wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: ctx.now, departures: [] }));
      },
    },
    { stationName: () => "x", fetch: async () => new Response("x", { headers: { date: new Date((NOW - 10 * ++n) * 1000).toUTCString() } }) },
  );
  assert.equal((await source.departures([station])).receivedAt, NOW - 20);
});

// ---- Data and credits.

test("Data and credits opens from the end of the search, and Back returns with the text kept", async () => {
  const t = setup({});
  await t.app.start();
  t.click('[data-action="open-search"]');
  await t.settle();
  t.type("hob", "#station-search");
  t.click('[data-action="open-credits"]');
  assert.equal(t.find("main h1")!.textContent, "Data and credits");
  assert.ok(document.activeElement === t.find("main h1"), document.activeElement?.outerHTML.slice(0, 120));
  const text = t.find("main")!.textContent!;
  for (const words of ["Not an official app", "Subway data from the MTA", "Data from NJ Transit", "not made or endorsed by PATH", "Singapore Open Data Licence version 1.0", "Overused Grotesk"]) assert.ok(text.includes(words), words);
  assert.match(text, /San Francisco Bay Area.*BART data provided.*Caltrain data provided/);
  assert.doesNotMatch(text, /511|Muni/, "not in a build that has neither");
  assert.equal(t.findAll(".bar button").length, 1);
  assert.equal(t.findAll(".cred a").length, 3, "BART, Caltrain and the Singapore licence");
  for (const a of t.findAll(".cred a")) assert.equal(a.getAttribute("rel"), "noopener noreferrer");
  await t.app.online();
  await t.settle();
  assert.equal(t.find("main h1")!.textContent, "Data and credits", "a refresh in the background leaves it open");
  t.click('[data-action="close-search"]');
  assert.ok(document.activeElement === t.find('[data-action="open-credits"]'), document.activeElement?.outerHTML.slice(0, 120));
  assert.equal((t.find("#station-search") as HTMLInputElement).value, "hob");
});

test("Data and credits is there when location is off", async () => {
  const t = setup({ permission: "denied", position: "denied" });
  await t.app.start();
  await t.app.refresh();
  t.click('[data-action="open-credits"]');
  assert.equal(t.find("main h1")!.textContent, "Data and credits");
  t.click('[data-action="close-search"]');
  assert.match(t.text(), /Location is off/);
});

test("a first load asks the Worker twice, and every refresh after it once, for all the feeds together", async () => {
  const fixtures = new URL("../../providers/test/fixtures/", import.meta.url);
  const at = 1798407753;
  const asked: string[] = [];
  const server: typeof fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url.searchParams.get("feeds")!);
    const packed = packFeeds(at, url.searchParams.get("feeds")!.split(",").map((name) => {
      const file = new URL(`nyct-${name}.pb`, fixtures);
      return existsSync(file) ? { name, receivedAt: at * 1000, body: new Uint8Array(readFileSync(file)) } : { name };
    }));
    return new Response(packed);
  };
  const source = providerSource(subwayProvider, { stationName: (id) => id, now: () => at, reroutes: true, fetch: relayFetch("https://worker.test", { fetch: server }) });
  const look = async () => {
    const first = await source.departures([{ id: "subway:127", system: "subway", name: "Times Sq-42 St", lat: 40.755, lon: -73.987, routes: ["1", "2", "3"] }]);
    assert.equal(first.results[0]!.status, "ok");
    assert.equal((await first.more!()).results[0]!.status, "ok");
  };
  await look();
  assert.equal(asked.length, 2);
  for (const round of [1, 2]) {
    asked.length = 0;
    await look();
    assert.equal(asked.length, 1, `round ${round}: ${asked}`);
    assert.ok(asked[0]!.split(",").length >= 7, asked[0]);
  }
});

test("the font license is a page of the app, and Back returns to the credits", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => new Response(String(input) === "./fonts/LICENSE" ? readFileSync(new URL("../public/fonts/LICENSE", import.meta.url), "utf8") : null);
  try {
    const t = setup({});
    await t.app.start();
    t.click('[data-action="open-search"]');
    await t.settle();
    t.click('[data-action="open-credits"]');
    t.click('[data-action="open-license"]');
    await t.settle();
    assert.equal(t.find("main h1")!.textContent, "Font license");
    assert.match(t.find("main")!.textContent!, /SIL OPEN FONT LICENSE Version 1\.1/);
    t.click('[data-action="close-search"]');
    assert.equal(t.find("main h1")!.textContent, "Data and credits");
    assert.ok(document.activeElement === t.find('[data-action="open-license"]'), "focus returns to the link");
  } finally {
    globalThis.fetch = real;
  }
});

// ---- Late data: what is shown and what is spoken.

/** A subway source whose feed was `arrives()` seconds old when our server got it, `ago` seconds back. */
function lateFeed(clock: { now: () => number }, arrives: () => number, departures?: (now: number) => ReturnType<typeof train>[]) {
  return {
    departures: async (wanted: readonly { id: string }[]) => {
      const now = clock.now();
      return {
        generatedAt: now,
        receivedAt: now,
        results: wanted.map((s) => ({ stationId: s.id as never, status: "ok" as const, feedUpdatedAt: now - arrives(), departures: departures?.(now) ?? [train({ departsAt: now + 900 })] })),
      };
    },
  };
}

function late(arrives: number, departures?: (now: number) => ReturnType<typeof train>[]) {
  const world = { age: arrives, now: () => t.world.now };
  const t = setup({}, {}, { sources: { subway: lateFeed(world, () => world.age, departures) } });
  const meta = () => t.find(".current .sign .meta")!.textContent!;
  const said = () => t.find('[role="status"].vh:not([data-key])')!.textContent!;
  /** Seconds pass; the screen is redrawn every few of them and times are fetched when due. */
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 5) {
      t.world.now += 5;
      t.app.touched();
      await t.settle();
      t.app.tick();
    }
  };
  return { t, world, meta, said, pass };
}

test("a feed that is always 75 seconds late stays live, says its age, and speaks no change", async () => {
  const { t, meta, said, pass } = late(75);
  await t.app.start();
  assert.match(said(), /Times refreshed, data 1 min old\.$/);
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  announcer.textContent = "";
  for (let i = 0; i < 40; i++) {
    await pass(5);
    assert.doesNotMatch(t.text(), /Old times|old time/, `after ${(i + 1) * 5} s`);
    assert.match(meta(), /Live.*data [12] min old/);
  }
  assert.equal(said(), "");
  assert.ok(t.findAll(".current .sign .meta .state").at(-1)!.textContent!.startsWith("data"), "bold, like the state");
});

test("the age in the notice counts on", async () => {
  const { t, meta, pass } = late(100);
  await t.app.start();
  assert.match(meta(), /data 1 min old/);
  t.world.now += 25;
  t.app.tick();
  assert.match(meta(), /data 2 min old/);
});

test("once old, data is live again only when it arrives under 100 seconds old", async () => {
  const { t, world, meta, pass } = late(125);
  await t.app.start();
  assert.match(t.text(), /Old times/);
  world.age = 110;
  await pass(65);
  assert.match(t.text(), /Old times/);
  world.age = 90;
  await pass(65);
  assert.doesNotMatch(t.text(), /Old times/);
  assert.match(meta(), /data 1 min old/);
  world.age = 110;
  await pass(65);
  assert.doesNotMatch(t.text(), /Old times/, "110 is not old for data that was live");
});

test("the notice stands with scheduled trains and on an empty board, not on a timetable-only one", async () => {
  const both = late(75, (now) => [train({ departsAt: now + 900 }), train({ departsAt: now + 1200, source: "scheduled" })]);
  await both.t.app.start();
  assert.match(both.meta(), /Live and scheduled.*data 1 min old/);
  assert.doesNotMatch(both.meta(), /at \d/);
  const empty = late(75, () => []);
  await empty.t.app.start();
  assert.match(empty.meta(), /data 1 min old.*now/);
  const scheduled = late(75, (now) => [train({ departsAt: now + 900, source: "scheduled" })]);
  await scheduled.t.app.start();
  assert.doesNotMatch(scheduled.meta(), /min old/);
});

test("with one feed old and another late, the notice counts the oldest live one", () => {
  const entry = (age: number) => ({ last: { fetchedAt: NOW, receivedAt: NOW, delayed: age > 60, result: { stationId: "subway:1" as never, status: "ok" as const, feedUpdatedAt: NOW - age, departures: [train({ departsAt: NOW + 600 })] } } });
  const place = { id: "x" as never, system: "subway" as const, name: "X", stations: ["subway:1", "subway:2", "subway:3"].map((id) => ({ id: id as never, system: "subway" as const, name: "X", lat: 0, lon: 0, routes: ["1"] })), routes: [], lat: 0, lon: 0 };
  const view = placeView(place, { "subway:1": entry(240), "subway:2": entry(70), "subway:3": entry(30) } as never, NOW);
  assert.equal(view.dataTime, NOW - 240);
  assert.equal(view.liveTime, NOW - 70);
});

test("a bus stop with part of its feed missing says so above the list", async () => {
  const t = setup({ position: ORCHARD, answers: { sgrail: info(), sgbus: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, incomplete: true, departures: [train({ departsAt: now + 300, direction: undefined })] }) } });
  await t.app.start();
  assert.match(t.find(".current .band")!.textContent!, /Some buses may be missing.*Some times could not be read/);
});

test("with nothing below that has times, no other station is offered", async () => {
  const t = setup({ answers: {} });
  await t.app.start();
  assert.match(t.text(), /not in this app yet/);
  assert.doesNotMatch(t.text(), /Pick another station below/);
});

test("Try again looks busy while it tries", async () => {
  const t = setup({ answers: { subway: new SourceError("unreachable") } });
  await t.app.start();
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  const trying = t.app.refresh();
  await t.settle();
  const retry = t.find('[data-key="retry"] button')!;
  assert.equal(retry.textContent, "Trying Subway");
  assert.equal(retry.getAttribute("aria-disabled"), "true");
  release();
  await trying;
  assert.equal(t.find('[data-key="retry"] button')!.textContent, "Try Subway again");
});

// ---- Caching, clocks and refreshes.

/** The production sources with a stand-in server, the real subway provider and saved feeds. */
function relayed(reply: (url: URL) => Response, clock: ReturnType<typeof createClock>) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => (String(input).startsWith("https://worker.test") ? reply(new URL(String(input))) : new Response(null, { status: 503 }));
  const source = productionSources({ workerUrl: "https://worker.test" }, (id) => id, clock).subway!;
  return { source, done: () => void (globalThis.fetch = real) };
}

const SAVED = 1798407753;
const feedsReply = (url: URL, headers: Record<string, string> = {}) => {
  const fixtures = new URL("../../providers/test/fixtures/", import.meta.url);
  return new Response(
    packFeeds(SAVED, url.searchParams.get("feeds")!.split(",").map((name) => {
      const file = new URL(`nyct-${name}.pb`, fixtures);
      return existsSync(file) ? { name, receivedAt: SAVED * 1000, body: new Uint8Array(readFileSync(file)) } : { name };
    })),
    { headers },
  );
};
const timesSq = { id: "subway:127", system: "subway" as const, name: "Times Sq-42 St", lat: 40.755, lon: -73.987, routes: ["1", "2", "3"] };

test("in the Android app, a clock more than ten minutes out still gets subway times, by the server's time", async () => {
  for (const skew of [-900, 900]) {
    const clock = createClock({ device: () => SAVED + skew, monotonic: () => 0, local: true });
    const { source, done } = relayed(feedsReply, clock);
    try {
      const response = await source.departures([timesSq as never]);
      assert.equal(response.results[0]!.status, "ok", `${skew}`);
      assert.ok(Math.abs(response.generatedAt - SAVED) <= 1);
      // What the app does with each feed's time: with the server's, that confirms the correction.
      clock.evidence((response.results[0] as { feedUpdatedAt: number }).feedUpdatedAt);
      assert.ok(Math.abs(clock.now() - SAVED) <= 1, `${skew}: ${clock.now() - SAVED}`);
    } finally {
      done();
    }
  }
});

test("a reply that waited in a cache is not used as the time, nor are its feeds", async () => {
  const told: number[] = [];
  const stub = { now: () => SAVED, offset: () => 0, suspect: () => false, evidence() {}, worker: (at: number) => void told.push(at), sync: async () => {}, other: async () => undefined };
  for (const [age, untimed] of [["200", true], ["2", undefined]] as const) {
    const { source, done } = relayed((url) => feedsReply(url, { age }), stub);
    try {
      assert.equal((await source.departures([timesSq as never])).untimed, untimed);
    } finally {
      done();
    }
  }
  assert.deepEqual(told, [SAVED], "told once, by the fresh reply");
});

test("a server that cannot be reached, or refuses, is not blamed on the agency", async () => {
  for (const reply of [() => new Response(null, { status: 429, headers: { "retry-after": "90" } }), () => new Response("no", { status: 502 }), () => { throw new TypeError("no network"); }]) {
    const { source, done } = relayed(reply, createClock({ device: () => SAVED, monotonic: () => 0, local: true }));
    try {
      await assert.rejects(source.departures([timesSq as never]), (e: SourceError) => e.kind === "unreachable" && (e.retryAfter === 90 || e.retryAfter === undefined));
    } finally {
      done();
    }
  }
});

test("a phone 90 seconds fast in the app is corrected, so nothing turns old for part of each minute", () => {
  const clock = createClock({ device: () => SAVED + 90, monotonic: () => 0, local: true });
  clock.worker(SAVED);
  clock.evidence(SAVED - 10);
  assert.ok(Math.abs(clock.now() - SAVED) <= 1);
});

test("a system whose answer was only the timetable is asked less often", async () => {
  let asked = 0;
  const t = setup({}, {}, {
    sources: {
      njt: {
        departures: async (wanted) => (asked++, { generatedAt: NOW, failed: true, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now, departures: [] })), timetableOnly: new Set(wanted.map((s) => s.id)) }),
      },
    },
    deps: {},
  });
  t.world.position = { lat: 40.7347, lon: -74.1643 };
  await t.app.start();
  assert.equal(asked, 1);
  for (let i = 0; i < 34; i++) {
    t.world.now += 5;
    t.app.touched();
    await t.settle();
  }
  assert.equal(asked, 2, "after one minute, then not for two more");
});

test("live times kept over a timetable stand-in give way as soon as they turn old", async () => {
  let down = false;
  const t = setup({}, {}, {
    sources: {
      njt: {
        departures: async (wanted) => ({
          generatedAt: t.world.now,
          ...(down && { failed: true, timetableOnly: new Set(wanted.map((s) => s.id)) }),
          results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now, departures: [train({ departsAt: t.world.now + 900, destination: down ? "Timetable" : "Live one", source: down ? "scheduled" : "live" })] })),
        }),
      },
    },
  });
  t.world.position = { lat: 40.7347, lon: -74.1643 };
  await t.app.start();
  assert.match(t.text(), /Live one/);
  down = true;
  let waited = 0;
  while (/Live one/.test(t.text()) && waited < 600) {
    t.world.now += 5;
    waited += 5;
    t.app.touched();
    await t.settle();
  }
  assert.ok(waited <= 310, `${waited} s`);
  assert.doesNotMatch(t.text(), /Old times/);
});

test("the late notice shows beside scheduled trains at Times Sq, Court Sq and Flushing", async () => {
  const all = JSON.parse(readFileSync(new URL("../../data/dist-data/stations.json", import.meta.url), "utf8")).stations as Station[];
  for (const name of ["Times Sq-42 St", "Court Sq", "Flushing-Main St"]) {
    const here = all.find((s) => s.system === "subway" && s.name.startsWith(name))!;
    assert.ok(here, name);
    const t = setup({ position: { lat: here.lat, lon: here.lon } }, { loadStations: async () => all }, {
      sources: { subway: lateFeed({ now: () => NOW }, () => 75, (now) => [train({ route: "7", departsAt: now + 300 }), train({ route: "7", destination: "Other", departsAt: now + 900, source: "scheduled" })]) },
    });
    await t.app.start();
    assert.match(t.find(".current .sign .meta")!.textContent!, /Live and scheduled.*data 1 min old/, name);
  }
});

test("open on screen, times are fetched every 30 seconds, and a change is spoken only after a minute", async () => {
  const asked: number[] = [];
  let age = 0;
  const t = setup({}, {}, {
    sources: {
      subway: {
        departures: async (wanted) => {
          asked.push(t.world.now);
          return { generatedAt: t.world.now, receivedAt: t.world.now, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now - age, departures: [train({ departsAt: t.world.now + 900 })] })) };
        },
      },
    },
  });
  await t.app.start();
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  announcer.textContent = "";
  const start = t.world.now;
  age = 200;
  let spokenAt: number | undefined;
  for (let i = 0; i < 30; i++) {
    t.world.now += 5;
    t.app.touched();
    await t.settle();
    t.app.tick();
    if (announcer.textContent && spokenAt === undefined) spokenAt = t.world.now - start;
  }
  assert.deepEqual(asked.slice(0, 4).map((at) => at - start), [0, 30, 60, 90]);
  assert.ok(spokenAt! >= 90 && spokenAt! <= 110, `spoken after ${spokenAt} s: old from 30 s, then a minute`);
});

test("a station that has left the timetable says so, and offers no retry", async () => {
  const t = setup({ position: { lat: 40.7347, lon: -74.1641 }, answers: { njt: (s) => ({ stationId: s.id, status: "error", error: "unknown_station" }) } });
  await t.app.start();
  assert.match(t.text(), /No NJ Transit trains here in the current timetable/);
  assert.doesNotMatch(t.find(".current")!.textContent!, /Try .* again/);
});

test("credits name NJ Transit only in a build that has it, and date the Singapore list by when it was built", async () => {
  const t = setup({}, {}, { deps: { credits: { muni: false, live511: false, njt: false, sgBuilt: Date.parse("2026-01-02T12:00:00Z") / 1000 } } });
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="open-credits"]');
  const page = t.find("main")!;
  assert.doesNotMatch(page.textContent!, /NJ Transit,|NJ TransitData/);
  assert.match(page.textContent!, /accessed on 2 January 2026/);
  assert.ok([...page.querySelectorAll("h3")].some((h) => h.textContent === "PATH"));
});

test("a license that cannot be had says where to read it; one that can is in paragraphs without its rules", async () => {
  const real = globalThis.fetch;
  try {
    for (const [reply, expected] of [[new Response("Not found", { status: 404 }), ["The license could not be read."]], [new Response("Title\nline two\n\n-----------\nPREAMBLE\n-----------\n\nText."), ["Title line two", "PREAMBLE", "Text."]]] as const) {
      globalThis.fetch = async () => reply;
      const t = setup();
      await t.app.start();
      await t.click('[data-action="open-search"]');
      await t.click('[data-action="open-credits"]');
      await t.click('[data-action="open-license"]');
      await t.settle();
      const paragraphs = t.findAll(".license p").map((p) => p.textContent!);
      assert.equal(paragraphs.length, expected.length, paragraphs.join("|"));
      expected.forEach((text, i) => assert.ok(paragraphs[i]!.startsWith(text), paragraphs[i]));
    }
  } finally {
    globalThis.fetch = real;
  }
});

test("data that has passed the limit since it came in says its age before it turns old", () => {
  const board: Board = { "subway:127": { last: { fetchedAt: NOW - 70, receivedAt: NOW - 70, result: { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW - 125, departures: [train({ departsAt: NOW + 600 })] } } } };
  const station: Station = { id: "subway:127", system: "subway", name: "x", lat: 0, lon: 0, routes: ["1"] };
  const shown = placeView(groupPlaces([station])[0]!, board, NOW);
  assert.equal(shown.old, false);
  assert.equal(shown.delayed, true);
});

test("old data of a station with no train listed still names its lines", () => {
  const stations: Station[] = ["1", "7"].map((route) => ({ id: `subway:${route}`, system: "subway", name: "x", lat: 0, lon: 0, routes: [route], complex: "c" }));
  const last = (id: string, age: number, departures: ReturnType<typeof train>[]) => ({ last: { fetchedAt: NOW, receivedAt: NOW, result: { stationId: id as never, status: "ok" as const, feedUpdatedAt: NOW - age, departures } } });
  const board: Board = { "subway:1": last("subway:1", 0, [train({ route: "1", departsAt: NOW + 600 })]), "subway:7": last("subway:7", 600, []) };
  assert.deepEqual(placeView(groupPlaces(stations)[0]!, board, NOW).partlyOld?.routes, ["7"]);
});

test("a region goes on with the station lists that loaded, says which did not, and asks again", async () => {
  let broken = true;
  const asked: Region[] = [];
  const t = setup(
    { position: { lat: 37.7929, lon: -122.3969 } },
    {
      loadStations: async (region) => {
        asked.push(region);
        const stations: Station[] & { missing?: System[] } = [{ id: "bart:EMBR" as never, system: "bart", name: "Embarcadero", lat: 37.7929, lon: -122.3969, routes: ["Red"] }];
        if (broken) stations.missing = ["caltrain"];
        return stations;
      },
    },
  );
  await t.app.start();
  assert.match(t.text(), /Caltrain stations could not be loaded/);
  assert.equal(t.title(), "Embarcadero");
  broken = false;
  await t.click('[data-action="refresh"]');
  await t.settle();
  assert.equal(asked.length, 2);
  assert.doesNotMatch(t.text(), /could not be loaded/);
});

test("a server that hangs is reported once, as too slow, and nothing more is asked of it", async () => {
  let requests = 0;
  // As a fetch that ran out of the relay's own time limit.
  const hang = (async () => {
    requests++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    throw new DOMException("too slow", "TimeoutError");
  }) as typeof globalThis.fetch;
  const source = providerSource(subwayProvider, { stationName: () => "x", fetch: relayFetch("https://worker.test", { fetch: hang }), reroutes: true, server: () => ({ down: true, held: false }) });
  const station: Station = { id: "subway:127", system: "subway", name: "x", lat: 0, lon: 0, routes: ["1"] };
  await assert.rejects(source.departures([station]), (error: SourceError) => error.kind === "timeout");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(requests, 1);
});


test("a clock correction moves what was said of a failed refresh", async () => {
  let offset = 0;
  const clock = { now: () => NOW + offset, offset: () => offset, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined };
  const t = setup({}, {}, { deps: { clock, now: clock.now } });
  await t.app.start();
  t.app.state.refreshFailed = NOW;
  offset = -3600;
  t.app.tick();
  assert.equal(t.app.state.refreshFailed, NOW - 3600);
});

test("a phone clock set back during a wait does not make it longer than a wait can be", async () => {
  let time = NOW;
  let jumps = 0;
  const clock = { now: () => time, offset: () => 0, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined, jumps: () => jumps };
  const t = setup({}, {}, { deps: { clock, now: clock.now } });
  t.world.answers.subway = Object.assign(new SourceError("unreachable"), { retryAfter: 120 });
  await t.app.start();
  time -= 3600;
  jumps++;
  t.app.tick();
  assert.match(t.text(), /Trying again in 5 min/);
});

test("during a server's wait the timetable on the phone still answers, at a new station and when a list turns old", async () => {
  for (const system of ["njt", "bart", "muni", "caltrain"] as const) {
    let busyNow = false;
    let t!: ReturnType<typeof setup>;
    const answer = (timetable: boolean) => async (wanted: readonly { id: string }[]) => {
      if (!timetable && busyNow) throw Object.assign(new SourceError("unreachable"), { retryAfter: 300 });
      return { generatedAt: t.world.now, results: wanted.map((s) => ({ stationId: s.id as never, status: "ok" as const, feedUpdatedAt: t.world.now, departures: [train({ departsAt: t.world.now + 1800, source: timetable ? "scheduled" : "live" })] })) };
    };
    const local = { departures: answer(true), local: undefined as never };
    local.local = local as never;
    const at = system === "njt" ? { lat: 40.75, lon: -74.0 } : { lat: 37.79, lon: -122.39 };
    const stations: Station[] = [1, 2].map((n) => ({ id: `${system}:S${n}` as Station["id"], system, name: `Stop ${n}`, lat: at.lat + n / 400, lon: at.lon, routes: ["X"] }));
    t = setup({ position: { lat: at.lat + 0.001, lon: at.lon } }, { loadStations: async () => stations }, { sources: { [system]: { departures: answer(false), local } } });
    await t.app.start();
    busyNow = true;
    t.world.now += 30;
    await t.app.poll();
    // Past the age at which these times turn old, and still inside the wait.
    for (let i = 0; i < 55; i++) {
      t.world.now += 5;
      t.app.tick();
      await t.settle();
    }
    assert.match(t.find(".current")!.textContent!, /Timetable/, `${system}: a list turned old`);
    assert.doesNotMatch(t.find(".current")!.textContent!, /Old times/, system);
    await t.click('[data-action="open-search"]');
    await t.type("Stop 2");
    await t.click(`[data-action="pick"][data-id="${system}:S2"]`);
    assert.match(t.find(".current h1")!.textContent!, /Stop 2/);
    assert.doesNotMatch(t.find(".current")!.textContent!, /not available/, `${system}: a station picked`);
  }
});

const BROADWAY: Station = { id: "caltrain:broadway" as Station["id"], system: "caltrain", name: "Broadway", lat: 37.587, lon: -122.363, routes: ["Local"] };
const caltrain = (answer: DepartureSource, credits = {}) => setup({ position: { lat: BROADWAY.lat, lon: BROADWAY.lon } }, { loadStations: async () => [BROADWAY] }, { sources: { caltrain: answer }, deps: { credits: { muni: false, live511: false, ...credits } } });

test("an empty list is live or timetable by its source, and says which", async () => {
  for (const phone of [false, true]) {
    const t = caltrain({ departures: async (wanted) => ({ generatedAt: NOW, ...(phone && { timetableOnly: new Set(wanted.map((s) => s.id)) }), results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: NOW - 200, departures: [] })) }) });
    await t.app.start();
    const text = t.find(".current")!.textContent!;
    assert.equal(/data 3 min old/.test(text), !phone, text);
    assert.equal(/The timetable shows no trains/.test(text), phone, text);
    assert.equal(/Live times are working/.test(text), !phone, text);
  }
});

test("a refresh tapped while the same fetch is under way sends nothing more", async () => {
  let calls = 0;
  let release!: () => void;
  let held: Promise<void> | undefined;
  let t!: ReturnType<typeof setup>;
  t = caltrain({
    departures: async (wanted) => {
      calls++;
      await held;
      return { generatedAt: t.world.now, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now, departures: [] })) };
    },
  });
  await t.app.start();
  held = new Promise((done) => (release = done));
  t.world.now += 30;
  const due = t.app.poll();
  const tapped = t.app.refresh();
  await t.settle();
  assert.equal(calls, 2);
  release();
  await Promise.all([due, tapped]);
  assert.equal(t.app.state.refreshFailed, undefined);
});

test("a timetable on the phone that cannot be read is asked at most once a minute during a wait", async () => {
  let asked = 0;
  let busy = false;
  let t!: ReturnType<typeof setup>;
  const local: DepartureSource = {
    departures: async () => {
      asked++;
      throw new Error("no file");
    },
  };
  t = caltrain({
    local,
    departures: async (wanted) => {
      if (busy) throw Object.assign(new SourceError("unreachable"), { retryAfter: 300 });
      return { generatedAt: t.world.now, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now - 290, departures: [train({ departsAt: t.world.now + 1800 })] })) };
    },
  });
  await t.app.start();
  busy = true;
  t.world.now += 30;
  await t.app.poll();
  asked = 0;
  for (let i = 0; i < 150; i++) {
    t.world.now += 1;
    t.app.tick();
    await t.settle();
  }
  assert.ok(asked >= 2 && asked <= 3, `${asked}`);
});

/** A clock whose timer stands still while the phone sleeps, as on Android. */
const sleeper = (start: number) => {
  const phone = { device: start, timer: 0 };
  const clock = createClock({ device: () => phone.device, monotonic: () => phone.timer, local: true });
  return { phone, clock };
};

test("a sleep is not a changed clock: what was on screen keeps its real age", async () => {
  const { phone, clock } = sleeper(NOW);
  const t = setup({}, {}, { deps: { clock, now: clock.now } });
  await t.app.start();
  t.world.answers.subway = new SourceError("unreachable");
  t.app.hidden();
  phone.device += 30;
  t.world.now += 30;
  // A timer may run before the app hears that it is back.
  clock.now();
  await t.app.resumed();
  assert.equal(clock.jumps!(), 0);
  assert.equal(t.find(".current .sign.old"), null, t.text());
  // Set back, or set while the app is watched, is still a changed clock.
  phone.device -= 600;
  assert.equal(clock.jumps!(), 1);
  phone.device += 600;
  assert.equal(clock.jumps!(), 2);
});

test("how long the app was away is told by the phone's own clock, whatever the correction", async () => {
  for (const [offset, gone, reads] of [[200, 90, 2], [-700, 25, 1]] as const) {
    const phone = { device: NOW, offset: offset as number };
    const clock = { now: () => phone.device + phone.offset, device: () => phone.device, offset: () => phone.offset, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined };
    const t = setup({}, {}, { deps: { clock, now: clock.now } });
    await t.app.start();
    t.app.hidden();
    phone.device += gone;
    phone.offset = 0;
    await t.app.resumed();
    await t.settle();
    assert.equal(t.reads.length, reads, `${offset} ${gone}`);
  }
});

test("search or credits left open for long read the location again when they close", async () => {
  for (const [credits, hide] of [[false, false], [false, true], [true, true], [true, false]] as const) {
    const t = setup({}, {}, { deps: { credits: { muni: false, live511: false } } });
    await t.app.start();
    await t.click('[data-action="open-search"]');
    if (credits) await t.click('[data-action="open-credits"]');
    if (hide) t.app.hidden();
    t.world.now += 7200;
    if (hide) await t.app.resumed();
    await t.settle();
    const before = t.reads.length;
    await t.click('[data-action="close-search"]');
    if (credits) await t.click('[data-action="close-search"]');
    assert.equal(t.reads.length, before + 1, `${credits} ${hide}`);
  }
});

test("a timetable inside the app that has ended says so, and in the Android app asks for an update", async () => {
  const until = NOW - 100;
  const failing: DepartureSource = { departures: async (wanted) => ({ generatedAt: NOW, results: wanted.map((s) => ({ stationId: s.id, status: "error" as const, error: "upstream_unavailable" as const })) }) };
  for (const inApp of [false, true]) {
    if (inApp) Object.assign(globalThis, { Capacitor: {} });
    try {
      const t = caltrain(timetableSource(sayingEnded(failing, () => until, () => NOW)));
      await t.app.start();
      assert.match(t.text(), /This timetable has ended/);
      assert.doesNotMatch(t.text(), /not sending times/);
      assert.equal(/Update the app/.test(t.text()), inApp);
      const looks = caltrain(timetableSource(sayingEnded(failing, () => until, () => NOW)), { updates: true });
      await looks.app.start();
      assert.match(looks.text(), /This timetable has ended/);
      assert.equal(/looks for a new timetable about once a day\. If none comes, look for a new version of the app/.test(looks.text()), inApp);
      assert.doesNotMatch(looks.text(), /Update the app/);
    } finally {
      delete (globalThis as { Capacitor?: unknown }).Capacitor;
    }
  }
});

test("a rider who chose a station rather than share a location is not asked for it on coming back", async () => {
  for (const way of ["search", "away"] as const) {
    const t = setup({ permission: "prompt" });
    await t.app.start();
    await t.click('[data-action="open-search"]');
    await t.type("Times Sq");
    await t.click('[data-action="pick"][data-id="subway:127"]');
    if (way === "search") await t.click('[data-action="open-search"]');
    else t.app.hidden();
    t.world.now += 70;
    const fetched = t.asked.length;
    if (way === "search") await t.click('[data-action="close-search"]');
    else await t.app.resumed();
    await t.settle();
    assert.equal(t.reads.length, 0, way);
    assert.doesNotMatch(t.text(), /Finding your station/, way);
    assert.ok(t.asked.length > fetched, `${way}: times are fetched`);
  }
});

test("coming back says it is finding the station only when that is slow, and never for a chosen one", async () => {
  for (const chosen of [false, true]) {
    const t = setup();
    await t.app.start();
    if (chosen) {
      await t.click('[data-action="open-search"]');
      await t.type("Times Sq");
      await t.click('[data-action="pick"][data-id="subway:127"]');
    }
    t.app.hidden();
    t.world.now += 70;
    let release!: () => void;
    t.hold(new Promise<void>((done) => (release = done)));
    const back = t.app.resumed();
    await t.settle();
    assert.doesNotMatch(t.text(), /Finding your station/, "not at once");
    await new Promise((done) => setTimeout(done, 2100));
    assert.equal(/Finding your station/.test(t.text()), !chosen);
    release();
    await back;
    assert.doesNotMatch(t.text(), /Finding your station/);
  }
});

test("a station that changed behind the search is named when the search closes", async () => {
  const t = setup();
  await t.app.start();
  let release!: () => void;
  t.hold(new Promise<void>((done) => (release = done)));
  t.world.position = { lat: 40.7347, lon: -74.1641 };
  const reading = t.app.refresh();
  await t.settle();
  await t.click('[data-action="open-search"]');
  release();
  await reading;
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  announcer.textContent = "";
  await t.click('[data-action="close-search"]');
  assert.match(announcer.textContent!, /Newark/);
});

test("a station chosen while the location is slow is never covered by the finding band", async () => {
  const t = setup();
  await t.app.start();
  t.app.hidden();
  t.world.now += 70;
  let release!: () => void;
  t.hold(new Promise<void>((done) => (release = done)));
  const back = t.app.resumed();
  await t.settle();
  await t.click('[data-action="select"][data-id="subway:D16"]');
  await new Promise((done) => setTimeout(done, 2100));
  assert.doesNotMatch(t.text(), /Finding your station/);
  release();
  await back;
  assert.doesNotMatch(t.text(), /Finding your station/);
});

test("a clock set back during a short sleep is still a changed clock", () => {
  const { phone, clock } = sleeper(NOW);
  clock.hidden!();
  phone.device -= 600;
  clock.resumed!();
  assert.equal(clock.jumps!(), 1);
});

test("a clock that reads earlier on return counts as long enough away to read the location", async () => {
  const phone = { device: NOW };
  const clock = { now: () => NOW, device: () => phone.device, offset: () => 0, suspect: () => false, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined };
  const t = setup({}, {}, { deps: { clock, now: clock.now } });
  await t.app.start();
  t.app.hidden();
  phone.device -= 600;
  await t.app.resumed();
  await t.settle();
  assert.equal(t.reads.length, 2);
});

test("the credits say who receives the requests, and in the Android app that the timetables are inside", async () => {
  for (const inApp of [false, true]) {
    if (inApp) Object.assign(globalThis, { Capacitor: {} });
    try {
      const t = setup({}, {}, { deps: { credits: { muni: false, live511: false } } });
      await t.app.start();
      await t.click('[data-action="open-search"]');
      await t.click('[data-action="open-credits"]');
      assert.match(t.text(), /never sends or stores your coordinates\..*only groups of lines, to its times server, run on Cloudflare.*internet address/);
      assert.equal(/GitHub Pages/.test(t.text()), !inApp);
      assert.equal(/timetables are inside the app/.test(t.text()), inApp);
      if (!inApp) continue;
      const u = setup({}, {}, { deps: { credits: { muni: false, live511: false, updates: true } } });
      await u.app.start();
      await u.click('[data-action="open-search"]');
      await u.click('[data-action="open-credits"]');
      assert.match(u.text(), /timetables are inside the app\. About once a day it asks its site on GitHub Pages for newer ones, always for every system.*can change the times, the names and places of stations.*internet address, the time and the kind of phone or browser/);
    } finally {
      delete (globalThis as { Capacitor?: unknown }).Capacitor;
    }
  }
});

test("the Android app shows the licenses of its libraries, and the website has no such button", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  let fails = false;
  globalThis.fetch = (async (url: string) => (asked.push(url), new Response("1. MIT License: Capacitor.\n\n1. MIT LICENSE\n\nApache License\n\n   1. Definitions.", { status: fails ? 404 : 200 }))) as typeof fetch;
  try {
    for (const inApp of [false, true]) {
      if (inApp) Object.assign(globalThis, { Capacitor: {} });
      const t = setup({}, {}, { deps: { credits: { muni: false, live511: false } } });
      await t.app.start();
      await t.click('[data-action="open-search"]');
      await t.click('[data-action="open-credits"]');
      assert.equal(!!t.find('[data-action="open-software"]'), inApp);
      if (!inApp) continue;
      await t.click('[data-action="open-software"]');
      assert.equal(asked.at(-1), "./android/LICENSE");
      assert.equal(t.find("main h1")!.textContent, "Software licenses");
      assert.match(t.text(), /Apache License/);
      assert.deepEqual([...t.findAll(".license h2")].map((e) => e.textContent), ["1. MIT LICENSE"]);
      await t.click('[data-action="close-search"]');
      assert.equal(document.activeElement?.getAttribute("data-action"), "open-software");
      fails = true;
      await t.click('[data-action="open-software"]');
      assert.match(t.text(), /software licenses could not be read/);
      const announcer = t.find('[role="status"].vh:not([data-key])')!;
      assert.equal(announcer.textContent, "The software licenses could not be read.");
      announcer.textContent = "";
      t.app.tick();
      assert.equal(announcer.textContent, "", "once");
      assert.doesNotMatch(t.text(), /Font License/);
    }
  } finally {
    globalThis.fetch = real;
    delete (globalThis as { Capacitor?: unknown }).Capacitor;
  }
});

test("a later time says AM or PM when it is in another half-day than the one before it", async () => {
  // NOW is 2:33 PM in New York.
  const at = (hours: number) => NOW + Math.round(hours * 3600);
  for (const [times, source, expected] of [
    [[at(0.5), at(1)], "scheduled", /then \d+:\d\d$/],
    [[at(0.5), at(10)], "scheduled", /12:33\sAM/],
    [[at(0.5), at(23.5)], "scheduled", /then \S+\s2:03\sPM/],
    [[at(0.2), at(10)], "live", /12:33\sAM/],
    [[at(10), at(10.5)], "scheduled", /then (\S+\s)?1:03$/],
  ] as const) {
    const t = setup({ answers: { subway: ok(() => times.map((departsAt, i) => train({ departsAt, source: i && source === "live" ? "scheduled" : source }))) } });
    await t.app.start();
    const then = t.find(".current .row .then span")!;
    assert.match(then.textContent!.replace(/scheduled /g, ""), expected, `${source} ${times.map((x) => (x - NOW) / 3600)}`);
  }
});

test("Caltrain's extra New Year's Eve trains are named as not listed, not as unread", async () => {
  // Midday on 31 December in California, and a week before.
  for (const [now, eve] of [[Date.UTC(2026, 11, 31, 20) / 1000, true], [Date.UTC(2026, 11, 24, 20) / 1000, false]] as const) {
    const t = setup({ position: { lat: BROADWAY.lat, lon: BROADWAY.lon } }, { loadStations: async () => [BROADWAY] }, { sources: { caltrain: { departures: async (wanted) => ({ generatedAt: now, timetableOnly: new Set(wanted.map((s) => s.id)), results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: now, incomplete: true, departures: [train({ route: "Local", departsAt: now + 900, source: "scheduled" })] })) }) } } });
    t.world.now = now;
    await t.app.start();
    assert.equal(/Extra New Year.s Eve trains are not listed/.test(t.text()), eve, t.text());
    assert.equal(/could not be read/.test(t.text()), !eve);
  }
});

test("once one time of a row has its weekday, every time of that day has it", async () => {
  // NOW is Sunday 2:33 PM in New York: the trains are early on Monday, only the last over 6 hours off.
  const at = (hours: number) => NOW + Math.round(hours * 3600);
  const t = setup({ answers: { subway: ok(() => [train({ departsAt: at(10), source: "scheduled" }), train({ departsAt: at(10.5), source: "scheduled" })]) } });
  await t.app.start();
  const row = t.find(".current .row")!;
  assert.match(row.querySelector(".cap")!.textContent!, /^Mon, scheduled/);
  assert.match(row.querySelector(".then")!.textContent!, /then Mon\s1:03$/);
  const near = setup({ answers: { subway: ok(() => [train({ departsAt: at(5.9), source: "scheduled" }), train({ departsAt: at(9.6), source: "scheduled" })]) } });
  near.world.now = at(4);
  await near.app.start();
  const caps = near.find(".current .row")!;
  assert.equal(/Mon/.test(caps.querySelector(".cap")!.textContent!), /Mon/.test(caps.querySelector(".then")!.textContent!));
});

test("in a newer station list a station can join another place or be gone, and what is open stays", async () => {
  const at = (id: string, name: string, north: number, complex?: string): Station => ({ ...BROADWAY, id: `caltrain:${id}`, name, lat: BROADWAY.lat + north, complex });
  const old = [at("m", "Main", 0), at("s", "Side", 0.003), at("g", "Gone", 0.005), at("k", "Kept", 0.007)];
  const joined = [at("a", "Main", 0, "c"), at("m", "Main", 0, "c"), at("s", "Main", 0.003, "c"), at("k", "Kept", 0.007)];
  const source: DepartureSource = { departures: async (wanted) => ({ generatedAt: NOW, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: NOW, departures: [] })) }) };
  for (const open of ["m", "s", "g"]) {
    let list = old;
    const t = setup({ position: { lat: BROADWAY.lat, lon: BROADWAY.lon } }, { loadStations: async () => list }, { sources: { caltrain: source } });
    await t.app.start();
    assert.equal(t.app.state.nearby.length, 4);
    if (open !== "m") await t.click(`[data-id="caltrain:${open}"]`);
    assert.equal(t.app.state.selected, `caltrain:${open}`);
    list = joined;
    await t.app.renewed(["caltrain"]);
    const gone = open === "g";
    assert.deepEqual(t.app.state.nearby.map((n) => n.place.id), ["caltrain:a", ...(gone ? ["caltrain:g"] : []), "caltrain:k"]);
    assert.equal(t.app.state.selected, gone ? "caltrain:g" : "caltrain:a");
    for (const id of ["k", "a"]) {
      await t.click(`[data-id="caltrain:${id}"]`);
      assert.equal(t.app.state.selected, `caltrain:${id}`);
    }
  }
});

test("after a newer timetable came, stations can be tapped and found, and a new name is on the open board", async () => {
  let lists = "old";
  const far: Station = { ...BROADWAY, id: "caltrain:far", name: "Far Away", lat: BROADWAY.lat + 0.01 };
  const load = async () => {
    if (lists === "broken") throw new Error("no list");
    return lists === "old" ? [BROADWAY, far] : [{ ...BROADWAY, name: `Broadway ${lists}` }, far, { ...far, id: "caltrain:new" as const, name: "Brand New", lat: BROADWAY.lat + 0.02 }];
  };
  const asked: string[][] = [];
  const source: DepartureSource = { departures: async (wanted) => (asked.push(wanted.map((s) => s.id)), { generatedAt: NOW, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: NOW, departures: [] })) }) };
  const t = setup({ position: { lat: BROADWAY.lat, lon: BROADWAY.lon } }, { loadStations: load }, { sources: { caltrain: source } });
  await t.app.start();
  assert.match(t.find(".current, main")!.textContent!, new RegExp(BROADWAY.name));

  // With search open.
  await t.click('[data-action="open-search"]');
  lists = "new";
  const before = asked.length;
  await t.app.renewed(["caltrain"]);
  assert.ok(asked.length > before, "the open board is read again");
  await t.type("Brand");
  assert.match(t.text(), /Brand New/);
  await t.click('[data-action="pick"][data-id="caltrain:new"]');
  assert.equal(t.app.state.selected, "caltrain:new");

  // On the board: the name, and a tap on another station.
  await t.app.refresh();
  assert.match(t.text(), /Broadway new/);
  lists = "again";
  await t.app.renewed(["caltrain"]); // and nothing else
  assert.match(t.text(), /Broadway again/);
  await t.click(`[data-action="pick"][data-id="caltrain:far"], [data-id="caltrain:far"]`);
  assert.equal(t.app.state.selected, "caltrain:far");

  // Lists that cannot be read leave those that are here, and another region's update changes nothing.
  lists = "broken";
  await t.app.renewed(["caltrain", "njt"]);
  await t.click('[data-action="open-search"]');
  await t.type("Brand");
  assert.match(t.text(), /Brand New/);
  const loads = t.loadedRegions.length;
  await t.app.renewed(["njt"]);
  assert.equal(t.loadedRegions.length, loads);
});
