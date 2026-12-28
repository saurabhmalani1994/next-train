/** The Android app's widget page and "Follow this station", with a pretended phone. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Station } from "@train-time/shared";
import { androidPhone, phonePlace, type Phone, type PhoneState } from "../src/phone.ts";
import { groupPlaces } from "../src/places.ts";
import { NOW, ok, setup, sgStations, stations, train } from "./helpers.ts";

const both = ok((s, now) => [train({ route: s.routes[0], departsAt: now + 245 }), train({ route: s.routes[0], destination: "South Ferry", direction: "Downtown", departsAt: now + 300 })]);

function pretend(first: Partial<PhoneState> = {}) {
  const calls: [string, unknown][] = [];
  const now: PhoneState = { available: true, notifications: "on", canAdd: true, widgets: [], ...first };
  let allow = true;
  const phone: Phone = {
    state: async () => {
      const { open, ...rest } = now;
      now.open = undefined;
      return { ...rest, open };
    },
    shown: async (what) => void calls.push(["shown", what]),
    follow: async ({ place }) => {
      calls.push(["follow", place]);
      if (allow) now.following = { id: place.id, until: NOW + 1800 };
      else now.notifications = "off";
      return { started: allow };
    },
    stopFollowing: async () => {
      calls.push(["stop", undefined]);
      now.following = undefined;
    },
    openNotificationSettings: async () => void calls.push(["settings", undefined]),
    setWidget: async (what) => {
      calls.push(["widget", what]);
      return { done: true };
    },
  };
  return { phone, now, calls, refuse: () => (allow = false), last: (name: string) => calls.findLast(([n]) => n === name)?.[1] as Record<string, unknown> };
}
const start = async (p: ReturnType<typeof pretend>, over = {}, options = {}) => {
  const t = setup({ answers: { subway: both, path: ok(), njt: ok(), sgbus: ok() }, ...over }, options, { deps: { phone: p.phone } });
  await t.app.start();
  return t;
};
const row = (t: ReturnType<typeof setup>) => t.find(".follow")?.textContent ?? "";

test("a browser, and an app without a times server, have neither", async () => {
  assert.equal(androidPhone(), undefined);
  for (const deps of [{}, { phone: pretend({ available: false }).phone }]) {
    const t = setup({}, {}, { deps });
    await t.app.start();
    assert.ok(!t.find(".follow"));
    await t.click('[data-action="open-search"]');
    assert.ok(!t.find('[data-action="open-widget"]'));
    await t.click('[data-action="open-credits"]');
    assert.doesNotMatch(t.text(), /widget/);
  }
});

test("follow, until when, and stop", async () => {
  const p = pretend();
  const t = await start(p);
  assert.match(row(t), /Follow this station.*Times in your notifications for 30 minutes/);
  await t.click('[data-action="follow"]');
  const place = p.last("follow");
  assert.equal(place.id, t.app.state.selected);
  assert.equal(place.region, "nynj");
  assert.match(row(t), /Following until \d+:\d\d\s[AP]M.*The times are in your notifications.*Stop/);
  // The row stays when the times are old: it is how to stop.
  t.world.answers.subway = new Error("down");
  t.world.now += 3600;
  t.app.tick();
  assert.match(row(t), /Following until/);
  await t.click('[data-action="stop-following"]');
  assert.ok(!t.find(".follow"), "old times cannot be followed");
});

test("notifications refused: the row leads to the settings, and back", async () => {
  const p = pretend({ notifications: "ask" });
  p.refuse();
  const t = await start(p);
  await t.click('[data-action="follow"]');
  assert.match(row(t), /Notifications are off.*Turn them on in the phone's settings/);
  await t.click('[data-action="notification-settings"]');
  assert.equal(p.calls.at(-1)![0], "settings");
  p.now.notifications = "on";
  await t.app.phoneChanged();
  assert.match(row(t), /Follow this station/);
});

test("it ends by itself while the page is open", async () => {
  const p = pretend();
  const t = await start(p);
  await t.click('[data-action="follow"]');
  p.now.following = undefined;
  await t.app.phoneChanged();
  assert.match(row(t), /Follow this station/);
});

test("the widget's page: a station, one direction, or the last one opened", async () => {
  const p = pretend();
  const t = await start(p);
  await t.click('[data-action="open-search"]');
  assert.match(t.find('[data-action="open-widget"]')!.textContent!, /Home screen widget: Off/);
  await t.click('[data-action="open-widget"]');
  assert.match(t.text(), /Home screen widget.*Always this station.*The last station I opened.*Which trains.*All directions.*Downtown.*Uptown.*about every half hour/);
  await t.click('[data-action="set-widget"]');
  assert.equal(p.last("widget").direction, "");
  assert.equal((p.last("widget").place as { id: string }).id, t.app.state.selected);
  await t.click('[data-action="widget-direction"][data-id="Downtown"]');
  await t.click('[data-action="set-widget"]');
  assert.equal(p.last("widget").direction, "Downtown");
  await t.click('[data-action="widget-station"][data-id="last"]');
  assert.doesNotMatch(t.text(), /Which trains/);
  await t.click('[data-action="set-widget"]');
  assert.deepEqual(p.last("widget"), { direction: "", widget: undefined });
  p.now.widgets = ["Times Sq-42 St", ""];
  await t.app.phoneChanged();
  await t.click('[data-action="close-search"]');
  assert.match(t.find('[data-action="open-widget"]')!.textContent!, /Times Sq-42 St and 1 more/);
});

test("a home screen that cannot add one gets an explanation instead of the button", async () => {
  const t = await start(pretend({ canAdd: false }));
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="open-widget"]');
  assert.ok(!t.find('[data-action="set-widget"]'));
  assert.match(t.text(), /The widget shows the last station you opened.*Touch and hold the home screen, then choose Widgets/);
  assert.ok(!t.find('[role="radio"]'), "a choice would do nothing");
});

test("a tap on the notification or a widget opens that station, at the start and later", async () => {
  const p = pretend({ open: { station: "subway:127" } });
  const t = await start(p);
  assert.equal(t.reads.length, 0, "no location is read for it");
  const first = t.app.state.selected;
  assert.ok(t.app.state.nearby[0]!.place.stations.some((s) => s.id === "subway:127"));
  const other = groupPlaces(stations).find((x) => x.id !== first && x.system === "subway")!;
  // The phone's request comes before the page knows that it is back, after a long time.
  t.app.hidden();
  t.world.now += 7200;
  p.now.open = { station: other.id };
  await t.app.phoneChanged();
  await t.app.resumed();
  assert.equal(t.app.state.selected, other.id);
  p.now.open = { station: "subway:gone" };
  await t.app.phoneChanged();
  assert.equal(t.app.state.selected, other.id);
});

test("Choose on a widget opens the page for that widget, also as the app starts", async () => {
  const p = pretend({ open: { widget: 12 } });
  const t = await start(p);
  assert.match(t.text(), /Always this station/, "offered once the app has found it");
  await t.click('[data-action="set-widget"]');
  assert.equal(p.last("widget").widget, 12);
  assert.ok(p.last("widget").place);
  assert.equal(t.app.state.phone!.page, undefined, "the page closes");
  assert.equal(t.app.state.screen, "board");
});

test("the phone learns the station and the theme, once each", async () => {
  const p = pretend();
  const t = await start(p);
  const shown = () => p.calls.filter(([n]) => n === "shown");
  assert.equal(shown().length, 1);
  assert.equal(p.last("shown").theme, "");
  t.app.tick();
  assert.equal(shown().length, 1);
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="open-themes"]');
  await t.click('[data-action="theme"][data-id="singapore"]');
  assert.equal(shown().length, 2);
  assert.equal(p.last("shown").theme, "singapore");
});

test("an MRT station has no row, and the page offers no such station", async () => {
  const p = pretend();
  const t = await start(p, { position: { lat: 1.30398, lon: 103.83223 } }, { loadStations: async () => sgStations.filter((s) => s.system === "sgrail") });
  assert.equal(t.app.state.selected, "sgrail:NS22");
  assert.ok(!t.find(".follow"));
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="open-widget"]');
  assert.doesNotMatch(t.text(), /Always this station/);
  assert.equal(t.find('[data-action="widget-station"][data-id="last"]')!.getAttribute("aria-checked"), "true");
});

test("the credits say what the server learns", async () => {
  const t = await start(pretend());
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="open-credits"]');
  assert.match(t.text(), /If you add a widget, the app sends that station's code to its times server about every half hour, also while the app is closed\. If you follow a station, it sends that code for up to 30 minutes\. It does so for the subway too, and the server does not save it\./);
});

test("a phone that does not answer changes nothing", async () => {
  for (const state of [() => Promise.reject(new Error("not implemented")), () => new Promise<never>(() => {})]) {
    const p = pretend();
    p.phone.state = state;
    const t = await start(p);
    assert.equal(t.app.state.screen, "board");
    assert.ok(!t.find(".follow"));
  }
});

test("every place in the lists fits what the times server and the phone accept", () => {
  const list = (path: string): Station[] => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")).stations;
  const places = [...groupPlaces(stations), ...groupPlaces(list("../../singapore/data/stations-sg.json"))];
  assert.ok(places.length > 1000);
  for (const place of places) {
    assert.ok(place.stations.length <= 6, `${place.id} has ${place.stations.length} stations`);
    const { id, ids, name } = phonePlace(place);
    for (const one of [id, ...ids]) assert.match(one, /^[a-z]{2,10}:[A-Za-z0-9_-]{1,40}$/);
    assert.ok(name.length > 0);
  }
});

test("the bridge asks the app's own plugin, by its names", async () => {
  const asked: unknown[] = [];
  const world = globalThis as { Capacitor?: unknown };
  try {
    world.Capacitor = { isNativePlatform: () => true, nativePromise: async (...all: unknown[]) => void asked.push(all) };
    const phone = androidPhone()!;
    await phone.state();
    await phone.setWidget({ direction: "" });
    assert.deepEqual(asked, [["Phone", "state", {}], ["Phone", "setWidget", { direction: "" }]]);
    const plugin = readFileSync(new URL("../../android/app/src/main/java/app/traintime/PhonePlugin.java", import.meta.url), "utf8");
    assert.match(plugin, /@CapacitorPlugin\(\s*name = "Phone"/);
    for (const name of Object.keys(phone)) assert.match(plugin, new RegExp(`public void ${name}\\(PluginCall`), name);
  } finally {
    delete world.Capacitor;
  }
});

const said = (t: ReturnType<typeof setup>) => document.querySelector('[role="status"]')!.textContent;
const focused = () => (document.activeElement as HTMLElement).dataset.action ?? document.activeElement!.tagName;
const tap = async (t: ReturnType<typeof setup>, selector: string) => {
  t.find(selector)!.focus();
  await t.click(selector);
};

test("the focus stays on the row, whatever its button is", async () => {
  const p = pretend({ notifications: "ask" });
  const t = await start(p);
  await tap(t, '[data-action="follow"]');
  assert.equal(focused(), "stop-following");
  assert.equal(t.find('[data-action="stop-following"]')!.getAttribute("aria-label"), "Stop following");
  assert.match(said(t), /^Following this station/);
  await tap(t, '[data-action="stop-following"]');
  assert.equal(focused(), "follow");
  assert.equal(said(t), "Stopped following.");
  await tap(t, '[data-action="follow"]');
  // It ends by itself.
  p.now.following = undefined;
  await t.app.phoneChanged();
  assert.equal(focused(), "follow");
  p.refuse();
  await tap(t, '[data-action="follow"]');
  assert.equal(focused(), "notification-settings");
  assert.equal(said(t), "Notifications are off. Turn them on in the phone's settings.");
  p.now.notifications = "on";
  await t.app.phoneChanged();
  assert.equal(focused(), "follow");
});

test("a question that was swiped away says nothing", async () => {
  const p = pretend({ notifications: "ask" });
  p.phone.follow = async () => ({ started: false });
  const t = await start(p);
  const before = said(t);
  await tap(t, '[data-action="follow"]');
  assert.equal(said(t), before);
  assert.match(row(t), /Follow this station/);
});

test("the widget's page: focus, roles, and arrow keys within a group", async () => {
  const t = await start(pretend());
  await t.click('[data-action="open-search"]');
  await tap(t, '[data-action="open-widget"]');
  assert.equal(focused(), "H1");
  const groups = () => t.findAll('[role="radiogroup"]').map((g) => [g.getAttribute("aria-label"), g.querySelectorAll('[role="radio"]').length]);
  assert.deepEqual(groups(), [["Station", 2], ["Which trains", 3]]);
  const press = (selector: string, key: string) => {
    t.find(selector)!.focus();
    t.find(selector)!.dispatchEvent(new (globalThis as unknown as { window: { KeyboardEvent: typeof KeyboardEvent } }).window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  const chosen = () => t.findAll('[role="radio"][aria-checked="true"]').map((r) => `${r.dataset.action} ${r.dataset.id}`);
  press('[data-action="widget-direction"][data-key="all"]', "ArrowUp");
  assert.deepEqual(chosen(), ["widget-station this", "widget-direction Uptown"]);
  press('[data-action="widget-direction"][data-id="Uptown"]', "ArrowDown");
  assert.deepEqual(chosen(), ["widget-station this", "widget-direction "]);
  press('[data-action="widget-station"][data-id="this"]', "ArrowUp");
  assert.deepEqual(chosen(), ["widget-station last"]);
  await tap(t, '[data-action="close-search"]');
  assert.equal(focused(), "open-widget");
});

test("a changed widget is said, and the focus goes to the station", async () => {
  for (const button of ["set-widget", "close-search"]) {
    const t = await start(pretend({ open: { widget: 12 } }));
    await tap(t, `[data-action="${button}"]`);
    assert.equal(focused(), "H1");
    if (button === "set-widget") assert.equal(said(t), "Widget changed.");
  }
});

test("without a station the page leads to the search, and the one found there is offered for that widget", async () => {
  const p = pretend({ open: { widget: 12 } });
  const t = await start(p, { position: { lat: 0, lon: 0 } });
  assert.match(t.text(), /To choose a station for the widget, open it in the app first\./);
  assert.ok(!t.find('[data-action="set-widget"]'), "it would change nothing");
  await tap(t, '[data-action="widget-search"]');
  assert.equal(t.app.state.searching, true);
  assert.equal((document.activeElement as HTMLElement).id, "station-search");
  await t.type("times sq");
  await tap(t, '[data-action="pick"]');
  assert.match(t.text(), /Always this station/);
  assert.equal(focused(), "H1");
  await t.click('[data-action="set-widget"]');
  assert.equal(p.last("widget").widget, 12);
  assert.match((p.last("widget").place as { name: string }).name, /Times Sq/);
  // Going back ends it: the next pick is only a pick.
  p.now.open = { widget: 12 };
  await t.app.phoneChanged();
  await t.click('[data-action="close-search"]');
  await t.click('[data-action="open-search"]');
  await t.type("times sq");
  await t.click('[data-action="pick"]');
  assert.equal(t.app.state.phone!.page, undefined);
});

test("a search for the widget's station that was given up does not come back", async () => {
  const p = pretend({ open: { widget: 12 } });
  const t = await start(p, { position: { lat: 0, lon: 0 } });
  await t.click('[data-action="widget-search"]');
  // "Nearest", now with a station near.
  t.world.position = { lat: 40.7559, lon: -73.9871 };
  await t.click('[data-action="refresh"]');
  await t.click('[data-action="open-search"]');
  await t.type("times sq");
  await t.click('[data-action="pick"]');
  assert.equal(t.app.state.phone!.page, undefined);
  assert.match(t.find("main h1")!.textContent!, /Times Sq/);
});

test("a station opened from outside ends the search for the widget's station", async () => {
  const p = pretend({ open: { widget: 12 } });
  const t = await start(p, { position: { lat: 0, lon: 0 } });
  await t.click('[data-action="widget-search"]');
  p.now.open = { station: "subway:127" };
  await t.app.phoneChanged();
  await t.click('[data-action="open-search"]');
  await t.type("times sq");
  await t.click('[data-action="pick"]');
  assert.equal(t.app.state.phone!.page, undefined);
});

test("an MRT station picked for the widget: the page says why it cannot be shown", async () => {
  const p = pretend({ open: { widget: 12 } });
  const t = await start(p, { position: { lat: 1.30398, lon: 103.83223 } }, { loadStations: async () => sgStations.filter((s) => s.system === "sgrail") });
  await t.click('[data-action="widget-search"]');
  await t.type("orchard");
  await t.click('[data-action="pick"]');
  assert.match(t.text(), /MRT stations have no train times\. Choose a bus stop\./);
  assert.ok(!t.find('[data-action="set-widget"]'));
  await t.click('[data-action="widget-search"]');
  assert.ok(t.find("#station-search"));
});

test("a phone that cannot add or change the widget says so", async () => {
  for (const [widget, text] of [[undefined, /could not add it\. Touch and hold the home screen/], [12, /The widget could not be changed\./]] as const) {
    for (const answer of [async () => ({ done: false }), async () => Promise.reject(new Error("no"))]) {
      const p = pretend(widget === undefined ? {} : { open: { widget } });
      p.phone.setWidget = answer;
      const t = await start(p);
      if (widget === undefined) {
        await t.click('[data-action="open-search"]');
        await t.click('[data-action="open-widget"]');
      }
      assert.doesNotMatch(t.text(), text);
      await t.click('[data-action="set-widget"]');
      assert.match(t.find("main")!.textContent!, text);
      assert.ok(t.find('[data-action="set-widget"]'), "the page stays");
    }
  }
});

test("a slow phone's tap still opens its station, unless the rider has gone on", async () => {
  for (const goesOn of [false, true]) {
    const p = pretend();
    const quick = p.phone.state;
    let answer = () => {};
    p.phone.state = () => new Promise((resolve) => (answer = () => void quick().then(resolve)));
    const t = await start(p);
    const first = t.app.state.selected;
    const other = groupPlaces(stations).find((x) => x.id !== first && x.system === "subway")!;
    p.now.open = { station: other.id };
    if (goesOn) await t.click('[data-action="refresh"]');
    answer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(t.app.state.selected, goesOn ? first : other.id);
    assert.ok(t.find(".follow"));
  }
});
