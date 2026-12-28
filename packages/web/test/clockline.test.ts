import { readFileSync } from "node:fs";
/** The line with the clock, countdowns on old times, and pulling down to refresh. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SourceError } from "../src/sources.ts";
import { NOW, ok, setup, train } from "./helpers.ts";

type T = ReturnType<typeof setup>;
const clock = (t: T) => t.find(".current .sign .clk")!.textContent!;
const rows = (t: T) => t.findAll(".current .row").map((r) => r.textContent!.replace(/\s+/g, " "));
const pass = async (t: T, seconds: number) => {
  for (let done = 0; done < seconds; done += 5) {
    t.world.now += 5;
    t.app.tick();
    await t.app.poll();
  }
};

test("the sign says the time and how old the answer is, in steps a rider can use", async () => {
  const t = setup();
  await t.app.start();
  assert.match(clock(t), /^\d+:\d\d\s[AP]M now, refreshed just now$/);
  t.world.now += 25;
  t.app.tick();
  assert.match(clock(t), /refreshed 20 sec ago$/);
  assert.equal(t.findAll(".current .sign .clk").length, 1);
  assert.equal(t.findAll(".near .clk").length, 0);
});

test("with the network gone the minutes keep falling, the answer ages, trains leave, and it all comes back", async () => {
  const t = setup({ answers: { subway: ok((_s, now) => [train({ departsAt: now + 100 }), train({ departsAt: now + 605 })]) } });
  await t.app.start();
  const start = t.world.now;
  assert.match(rows(t)[0]!, /1 min$/);
  // Gone without the phone knowing yet, as underground.
  t.world.answers.subway = new SourceError("unreachable");
  await pass(t, 60);
  assert.match(clock(t), /refreshed 1 min ago$/, "a failed fetch does not start the age again");
  assert.doesNotMatch(t.text(), /Old times/);
  await pass(t, 70);
  assert.match(t.text(), /Old times/);
  assert.match(clock(t), /now$/, "the band says how old");
  // The first train left 30 s ago: it is still listed, and says only what can be said.
  assert.match(rows(t)[0]!, /old time.*due about now, then \d+:\d\d/);
  assert.doesNotMatch(t.find(".current .board")!.textContent!, /Delayed/);
  await pass(t, 120);
  assert.match(rows(t)[0]!, /old time.*in about 5 min/);
  assert.doesNotMatch(t.text(), /due about now/);
  assert.ok(t.world.now - start > 100 + 60);
  t.world.online = true;
  t.world.answers.subway = ok((_s, now) => [train({ departsAt: now + 420 })]);
  await t.app.online();
  await t.settle();
  assert.doesNotMatch(t.text(), /Old times|about/);
  assert.match(clock(t), /refreshed just now$/);
  await pass(t, 10);
  assert.match(rows(t)[0]!, /[67] min$/);
});

test("an old train due within a minute is due about now, and a later one stays a clock time", async () => {
  const t = setup({ answers: { subway: ok((_s, now) => [train({ departsAt: now + 160 }), train({ departsAt: now + 600 })]) } });
  await t.app.start();
  t.world.online = false;
  t.world.answers.subway = new SourceError("unreachable");
  await pass(t, 130);
  assert.match(rows(t)[0]!, /old time.*due about now, then \d+:\d\d/);
});

test("a refresh the rider asked for says it is refreshing, then that it failed, for five seconds", async () => {
  const t = setup();
  await t.app.start();
  let release = () => {};
  t.hold(new Promise<void>((done) => (release = done)));
  const refreshing = t.app.refresh();
  assert.match(clock(t), /refreshing$/);
  t.world.answers.subway = new SourceError("unreachable");
  t.world.now += 20;
  release();
  await refreshing;
  assert.match(clock(t), /refresh failed$/);
  assert.match(t.find('[role="status"].vh:not([data-key])')!.textContent!, /Refresh failed/);
  t.world.now += 5;
  t.app.tick();
  // A refresh the rider asked for that fails leaves old times: the band says so, and the line only the time.
  assert.match(clock(t), /now$/);
  assert.match(t.text(), /Old times/);
});

/** A finger on the board: from a point, through each move, then lifted. */
function drag(t: T, moves: [number, number][], { fingers = 1, lift = true } = {}) {
  const target = t.find(".current .sign") ?? t.find("main")!;
  const at = (type: string, x: number, y: number) => {
    const event = new (window as any).Event(type, { bubbles: true, cancelable: true });
    event.touches = Array.from({ length: fingers }, () => ({ clientX: x, clientY: y }));
    target.dispatchEvent(event);
    return event as Event;
  };
  at("touchstart", 100, 100);
  const events = moves.map(([x, y]) => at("touchmove", 100 + x, 100 + y));
  if (lift) at("touchend", 100, 100);
  return events;
}

test("pulling the board down from the top refreshes, and nothing else does", async () => {
  const t = setup();
  await t.app.start();
  const asked = () => t.reads.length;
  let before = asked();
  const [first] = drag(t, [[2, 160]], { lift: false });
  assert.equal(first!.defaultPrevented, true);
  assert.equal(t.find(".pull")!.textContent, "Release to refresh");
  assert.equal(t.find(".pull")!.getAttribute("aria-hidden"), "true");
  drag(t, [[2, 160]]);
  await t.settle();
  assert.equal(asked(), before + 1, "location included, as the button does");

  before = asked();
  for (const [name, moves, options] of [
    ["too short", [[0, 60]], {}],
    ["upwards", [[0, -40], [0, 200]], {}],
    ["sideways", [[80, 20], [80, 200]], {}],
    ["two fingers", [[0, 200]], { fingers: 2 }],
    ["pulled back", [[0, 200], [0, 20]], {}],
  ] as [string, [number, number][], object][]) {
    drag(t, moves, options);
    await t.settle();
    assert.equal(asked(), before, name);
  }
  Object.defineProperty(window, "scrollY", { value: 40, configurable: true });
  drag(t, [[0, 200]]);
  await t.settle();
  assert.equal(asked(), before, "not from further down");
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  await t.click('[data-action="open-search"]');
  drag(t, [[0, 200]]);
  await t.settle();
  assert.equal(asked(), before, "not in the search");
});

test("every live system says the age of its data from 60 seconds old on arrival, or 90 on show; a timetable does not", async () => {
  for (const [age, source, said] of [[59, "live", false], [60, "live", true], [200, "live", true], [200, "scheduled", false]] as const) {
    const t = setup({ answers: { subway: ok(), path: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now - age, departures: [train({ departsAt: now + 600, source })] }) }, position: { lat: 40.7347, lon: -74.1641 } });
    await t.app.start();
    assert.equal(/data \d min old/.test(t.find(".current .sign")!.textContent!), said, `${age} ${source}`);
  }
});

test("a zoomed page is not pulled, and the browser's own pull to reload is off", async () => {
  const t = setup();
  await t.app.start();
  const before = t.reads.length;
  Object.defineProperty(window, "visualViewport", { value: { scale: 2 }, configurable: true });
  drag(t, [[0, 200]]);
  await t.settle();
  assert.equal(t.reads.length, before);
  assert.match(readFileSync(new URL("../src/styles.css", import.meta.url), "utf8"), /html, body \{ overscroll-behavior-y: contain;/);
});

test("a refresh that failed is not spoken of once times have arrived", async () => {
  const t = setup();
  await t.app.start();
  t.world.answers.subway = new SourceError("unreachable");
  t.world.now += 10;
  await t.app.refresh();
  assert.equal(t.app.state.refreshFailed !== undefined, true);
  t.world.answers.subway = ok();
  t.world.now += 61;
  await t.app.poll();
  assert.equal(t.app.state.refreshFailed, undefined);
});

test("an old row's counted minutes are heard once", async () => {
  const t = setup({ answers: { subway: ok((_s, now) => [train({ departsAt: now + 600 })]) } });
  await t.app.start();
  t.world.answers.subway = new SourceError("unreachable");
  await pass(t, 180);
  const row = t.find(".current .row")!;
  const heard = row.cloneNode(true) as HTMLElement;
  for (const hidden of heard.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  assert.equal(heard.textContent!.match(/about/g)!.length, 1, heard.textContent!);
  assert.match(row.textContent!, /in about 7 min/);
});

const busy = () => Object.assign(new SourceError("unreachable"), { retryAfter: 150 });

test("a wait is said for its own system only, by name, and no tap is suggested", async () => {
  const t = setup({ position: { lat: 40.7347, lon: -74.1641 } });
  await t.app.start();
  t.world.answers.path = busy();
  t.world.now += 30;
  await t.app.refresh();
  assert.match(t.find(".current")!.textContent!, /PATH: cannot refresh yet\. Trying again in 3 min/);
  await pass(t, 100);
  assert.doesNotMatch(t.find(".current")!.textContent!, /Tap Refresh/);
  t.world.position = { lat: 40.758, lon: -73.9855 };
  t.world.now += 5;
  await t.app.refresh();
  assert.match(t.find(".current")!.textContent!, /Subway/);
  assert.doesNotMatch(t.find(".current")!.textContent!, /cannot refresh/, "another system's wait is not this station's");
});

test("a refresh that failed is forgotten when another station is chosen", async () => {
  const t = setup();
  await t.app.start();
  t.world.answers.subway = new SourceError("unreachable");
  t.world.now += 10;
  await t.app.refresh();
  const other = t.find('[data-action="select"]')!;
  await t.click(`[data-action="select"][data-id="${other.getAttribute("data-id")}"]`);
  assert.equal(t.app.state.refreshFailed, undefined);
});

test("a station picked during a wait says so without a tap, and times that then come are spoken once", async () => {
  const t = setup();
  t.world.answers.subway = busy();
  await t.app.start();
  assert.match(t.find(".current")!.textContent!, /Subway: cannot refresh yet/);
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  t.app.tick();
  announcer.textContent = "";
  t.world.answers.subway = ok();
  await pass(t, 200);
  assert.doesNotMatch(t.text(), /cannot refresh/);
  assert.match(announcer.textContent!, /Times refreshed/);
  // Said once: nothing is put in the region again.
  announcer.textContent = "";
  await pass(t, 100);
  assert.equal(announcer.textContent, "");
});

test("a pull is not started while searching", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  const before = t.reads.length;
  drag(t, [[0, 200]]);
  await t.settle();
  assert.equal(t.reads.length, before);
  assert.equal(t.find(".pull"), null);
});

test("an empty live list says how old it is too", async () => {
  const t = setup({ answers: { path: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now - 280, departures: [] }) }, position: { lat: 40.7347, lon: -74.1641 } });
  await t.app.start();
  assert.match(t.find(".current .sign")!.textContent!, /data 4 min old/);
});

test("a change to the timetable and back is said once each, after the same delay as old times", async () => {
  let source: "live" | "scheduled" = "live";
  const t = setup({ answers: { subway: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: [train({ departsAt: now + 900, source })] }) } });
  await t.app.start();
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  const listen = async (seconds: number) => {
    const said: string[] = [];
    for (let i = 0; i < seconds / 5; i++) {
      announcer.textContent = "";
      await pass(t, 5);
      if (announcer.textContent) said.push(announcer.textContent);
    }
    return said;
  };
  source = "scheduled";
  assert.deepEqual(await listen(45), [], "a passing change is not spoken");
  assert.deepEqual(await listen(200), ["Subway: timetable times."]);
  source = "live";
  assert.deepEqual(await listen(200), ["Subway times are live again."]);
});

test("short waits one after another leave the band where it is", async () => {
  const t = setup();
  t.world.answers.subway = Object.assign(new SourceError("unreachable"), { retryAfter: 45 });
  await t.app.start();
  for (let i = 0; i < 30; i++) {
    t.world.now += 5;
    t.app.tick();
    assert.match(t.text(), /cannot refresh yet/, `after ${(i + 1) * 5} s`);
    await t.app.poll();
    await t.settle();
  }
});
