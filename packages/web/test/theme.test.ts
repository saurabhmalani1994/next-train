/** Themes change colour and type only: by the station's area, or as the rider chose. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Region, Station, System } from "@train-time/shared";
import { badgeColors } from "../src/badges.ts";
import type { DepartureSource } from "../src/sources.ts";
import { applyStoredTheme, asTheme } from "../src/theme.ts";
import { tie } from "../src/ui/rows.ts";
import { info, NOW, ok, ORCHARD, setup, sgStations, stations, TIMES_SQ, train } from "./helpers.ts";

const theme = () => document.documentElement.getAttribute("data-theme");
const byRegion = async (region: Region) => (region === "nynj" ? stations : sgStations);
type World = ReturnType<typeof setup>;
const pick = async (t: World, region: Region, id: string) => {
  await t.click('[data-action="open-search"]');
  await t.click(`[data-action="region"][data-id="${region}"]`);
  await t.type(region === "singapore" ? "Orchard" : "Times Sq");
  await t.click(`[data-action="pick"][data-id="${id}"]`);
};
const choose = async (t: World, id: string) => {
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="open-themes"]');
  await t.click(`[data-action="theme"][data-id="${id}"]`);
  await t.click('[data-action="close-search"]');
  await t.click('[data-action="close-search"]');
};

test("automatic follows the station on the screen, and not a refresh or a look at another region", async () => {
  const t = setup({}, { loadStations: byRegion });
  await t.app.start();
  assert.equal(theme(), null, "New York is the page with nothing set");
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="region"][data-id="singapore"]');
  assert.equal(theme(), null, "nothing is opened yet");
  await t.type("Orchard");
  await t.click('[data-action="pick"][data-id="sgrail:NS22"]');
  assert.equal(theme(), "singapore");
  assert.equal(t.store.data.get("theme-last"), "singapore");
  assert.equal(t.store.data.has("theme"), false, "no choice was made");
  await t.click('.bar [data-action="refresh"]');
  assert.equal(theme(), "singapore", "a refresh never changes it");
  // "Nearest" goes back to where the phone is.
  await t.click('[data-action="open-search"]');
  await t.click('.bar [data-action="refresh"]');
  assert.equal(theme(), null);
});

test("a chosen theme stays in every area and survives a restart", async () => {
  const t = setup({}, { loadStations: byRegion });
  await t.app.start();
  await choose(t, "bay-area");
  assert.equal(theme(), "bay-area");
  assert.equal(t.store.data.get("theme"), "bay-area");
  await pick(t, "singapore", "sgrail:NS22");
  assert.equal(theme(), "bay-area");

  const again = setup({ position: ORCHARD }, { loadStations: byRegion, saved: Object.fromEntries(t.store.data) });
  await again.app.start();
  assert.equal(theme(), "bay-area");
  // Back on automatic the station's own returns at once.
  await choose(again, "automatic");
  assert.equal(theme(), "singapore");
  assert.equal(asTheme(again.store.data.get("theme")), undefined);
});

test("before a station is known the theme shown last is up, and an unknown value means automatic", async () => {
  const first = setup({ permission: "prompt" }, { saved: { "theme-last": "singapore" } });
  await first.app.start();
  assert.equal(theme(), "singapore");
  const odd = setup({}, { saved: { theme: "martian", "theme-last": "venus" } });
  await odd.app.start();
  assert.equal(theme(), null);
  await odd.click('[data-action="open-search"]');
  assert.match(odd.find('[data-action="open-themes"]')!.textContent!, /^Theme: Automatic \(by area\)/);
});

test("no storage is no error", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("blocked"); } });
  try {
    assert.doesNotThrow(applyStoredTheme);
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("the Theme page is one group of radio buttons, applied at a tap and worked with arrows", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="open-themes"]');
  const radios = () => t.findAll('[role="radiogroup"][aria-label="Theme"] [role="radio"]');
  const checked = () => radios().filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.getAttribute("data-id"));
  assert.equal(t.title(), "Theme");
  assert.deepEqual(radios().map((r) => r.querySelector(".dest")!.textContent), ["Automatic (by area)", "New York", "Bay Area", "Singapore"]);
  assert.deepEqual(checked(), ["automatic"]);
  assert.equal(t.findAll('.mini[aria-hidden="true"]').length, 3);
  assert.deepEqual(radios().map((r) => r.getAttribute("tabindex")), ["0", "-1", "-1", "-1"]);
  radios()[0]!.dispatchEvent(new (globalThis as any).window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  await t.settle();
  assert.deepEqual(checked(), ["singapore"]);
  assert.equal(theme(), "singapore");
  assert.equal(t.title(), "Theme", "the page stays open");
  await t.click('[data-action="close-search"]');
  assert.equal(document.activeElement?.getAttribute("data-action"), "open-themes");
  assert.match(t.find('[data-action="open-themes"]')!.textContent!, /^Theme: Singapore/);
});

test("Hind's license is read in the app", async () => {
  const t = setup();
  const real = globalThis.fetch;
  const read: string[] = [];
  globalThis.fetch = (async (url: string) => (read.push(url), new Response("SIL OPEN FONT LICENSE"))) as typeof fetch;
  try {
    await t.app.start();
    await t.click('[data-action="open-search"]');
    await t.click('[data-action="open-credits"]');
    await t.click('[data-action="open-license-hind"]');
    assert.equal(t.title(), "Hind license");
    assert.deepEqual(read, ["./fonts/hind/LICENSE"]);
    assert.match(t.text(), /SIL OPEN FONT LICENSE/);
  } finally {
    globalThis.fetch = real;
  }
});

const at = (system: System, id: string, name: string, routes: string[], extra: Partial<Station> = {}): Station => ({
  id: `${system}:${id}`, system, name, lat: 37.7694, lon: -122.4292, routes, ...extra,
});
const answering = (departures: (s: Station) => ReturnType<typeof train>[]): DepartureSource => ({
  departures: async (wanted) => ({ generatedAt: NOW, results: wanted.map((s) => ok(() => departures(s))(s, NOW)) }),
});

test("a sign or panel of one system says so, a shared station's sign does not, and F alone is historic", async () => {
  for (const [routes, kind] of [[["J", "N"], null], [["F"], "historic"]] as const) {
    const list = [at("muni", "a", "Church St & Duboce Av", [...routes])];
    const t = setup({ position: { lat: 37.7694, lon: -122.4292 } }, { saved: { region: "bayarea" }, loadStations: async () => list }, { sources: { muni: answering((s) => [train({ route: s.routes[0]! })]) } });
    await t.app.start();
    assert.equal(t.find(".current .sign")!.getAttribute("data-system"), "muni");
    assert.equal(t.find(".current .sign")!.getAttribute("data-kind"), kind);
  }
  const both = [at("bart", "MLBR", "Millbrae", ["Red"], { complex: "bayarea:millbrae" }), at("caltrain", "mb", "Millbrae", ["Local"], { complex: "bayarea:millbrae" })];
  const t = setup(
    { position: { lat: 37.7694, lon: -122.4292 } },
    { saved: { region: "bayarea" }, loadStations: async () => both },
    { sources: { bart: answering(() => [train({ route: "Red", direction: "Platform 2" })]), caltrain: answering(() => [train({ route: "Local" })]) } },
  );
  await t.app.start();
  assert.equal(t.find(".current .sign")!.hasAttribute("data-system"), false);
  assert.deepEqual(t.findAll(".current .panel").map((p) => p.getAttribute("data-system")), ["bart", "caltrain"]);
  const heading = t.findAll(".current .dir").find((d) => d.textContent === "Platform 2")!;
  assert.equal(heading.querySelector(".num")!.textContent, "2", "the number stands alone and reads the same");
});

test("station codes follow the name, one part for each line, and a long word is measured", async () => {
  const list = [at("sgrail", "NS4", "Choa Chu Kang", ["NSL", "BPL"], { lat: 1.38533, lon: 103.74446, codes: ["NS4", "BP1"] })];
  const t = setup({ position: { lat: 1.38533, lon: 103.74446 } }, { saved: { region: "singapore" }, loadStations: async () => list });
  await t.app.start();
  const sign = t.find(".current .sign")!;
  const codes = sign.querySelector("h1 + .codes")!;
  assert.equal(codes.getAttribute("aria-label"), "Station codes NS4, BP1. Lines: BPL, NSL");
  assert.equal(sign.querySelector(".strip"), null, "the codes stand for the line badges");
  assert.deepEqual([...codes.querySelectorAll('span[aria-hidden="true"]')].map((s) => [s.textContent, s.getAttribute("style")]), [
    ["NS\u00a04", "--c:#E1261C;--t:#FFFFFF"],
    ["BP\u00a01", "--c:#718473;--t:#000000"],
  ]);
  // "Chu Kang" is held together, so it counts as one piece.
  assert.equal(sign.querySelector("h1")!.getAttribute("style"), "--long:8");
  assert.equal(badgeColors("sgrail", "BPL")!.fg, "000000");
});

const AREAS = {
  nynj: { at: TIMES_SQ, list: stations, id: "subway:127", search: "Times Sq", theme: null },
  singapore: { at: ORCHARD, list: sgStations, id: "sgrail:NS22", search: "Orchard", theme: "singapore" },
  bayarea: { at: { lat: 37.6, lon: -122.3867 }, list: [at("bart", "MLBR", "Millbrae", ["Red"], { lat: 37.6, lon: -122.3867 })], id: "bart:MLBR", search: "Millbrae", theme: "bay-area" },
} as const;
const everywhere = (position: { lat: number; lon: number }, saved: Record<string, string> = {}) =>
  setup(
    { position },
    { saved, loadStations: async (region) => [...AREAS[region].list] },
    { sources: { bart: answering(() => [train({ route: "Red", direction: "Platform 1" })]) } },
  );

/** Every way the app reads the location again, or only the times, while it stays in use. */
const AGAIN: Record<string, (t: World) => Promise<unknown>> = {
  "the Refresh button": (t) => t.click('.bar [data-action="refresh"]'),
  "a pull": (t) => t.app.refresh(),
  "the 30 s refresh": async (t) => {
    t.world.now += 31;
    t.app.tick();
    await t.app.poll();
  },
  "coming back after a minute": async (t) => {
    t.app.hidden();
    t.world.now += 90;
    await t.app.resumed();
  },
};

for (const [here, there] of Object.keys(AREAS).flatMap((a) => Object.keys(AREAS).filter((b) => b !== a).map((b) => [a, b] as [Region, Region]))) {
  test(`a station chosen in ${there} stays, with its theme, for a phone in ${here}`, async () => {
    const t = everywhere(AREAS[here].at);
    await t.app.start();
    await t.click('[data-action="open-search"]');
    await t.click(`[data-action="region"][data-id="${there}"]`);
    await t.type(AREAS[there].search);
    await t.click(`[data-action="pick"][data-id="${AREAS[there].id}"]`);
    const chosen = t.title();
    for (const [how, run] of Object.entries(AGAIN)) {
      await run(t);
      await t.settle();
      assert.equal(t.title(), chosen, how);
      assert.equal(theme(), AREAS[there].theme, how);
      assert.doesNotMatch(t.text(), /Still showing|Finding your/, how);
    }
    // The way back is on the board, naming the station near the phone, and goes there in its own theme.
    const back = t.find('.current [data-action="nearest"]')!;
    assert.match(back.textContent!, /^Nearest: /);
    assert.equal(t.findAll('[data-action="nearest"]').length, 1);
    const offered = back.textContent!.replace(/\s/g, " ");
    await back.click();
    await t.settle();
    assert.equal(`Nearest: ${t.title()}`, offered);
    assert.equal(theme(), AREAS[here].theme);
    assert.equal(t.find('[data-action="nearest"]'), null);
    await t.click('[data-action="open-search"]');
    await t.click(`[data-action="region"][data-id="${there}"]`);
    await t.type(AREAS[there].search);
    await t.click(`[data-action="pick"][data-id="${AREAS[there].id}"]`);
    assert.equal(t.find('[data-action="nearest"]'), null, "nothing is offered until the location is read again");
    await t.click('.bar [data-action="refresh"]');
    // After a long while away, and when opened afresh, it is the nearest station again, in its own theme.
    t.app.hidden();
    t.world.now += 3600;
    await t.app.resumed();
    assert.notEqual(t.title(), chosen);
    assert.equal(theme(), AREAS[here].theme);
    const again = everywhere(AREAS[here].at, Object.fromEntries(t.store.data));
    await again.app.start();
    assert.notEqual(again.title(), chosen);
    assert.equal(theme(), AREAS[here].theme);
  });
}

test("a typeface that reaches a few pixels past the last line does not offer Read all", async () => {
  const alert = "Due to a track fault, expect delays. ".repeat(12);
  const t = setup({ position: ORCHARD, answers: { sgbus: ok(), sgrail: info({ alert }) } }, { saved: { region: "singapore" }, loadStations: byRegion });
  await t.app.start();
  await t.click('[data-action="select"][data-id="sgrail:NS22"]');
  const text = t.find(".current .alert .long")!;
  // In a stylesheet: a redraw takes away what is set on the element itself.
  const sheet = document.createElement("style");
  sheet.textContent = ".long { line-height: 20px; }";
  document.head.append(sheet);
  const hidden = (past: number) => {
    Object.defineProperty(text, "clientHeight", { configurable: true, value: 80 });
    Object.defineProperty(text, "scrollHeight", { configurable: true, value: 80 + past });
    t.app.tick();
    return text.closest(".txt")!.querySelector<HTMLElement>(".open")!.hidden;
  };
  assert.equal(hidden(2), true);
  assert.equal(hidden(10), true);
  assert.equal(hidden(20), false, "a line cut off is offered");
});

test("a bus stop's own sign has no number plates, and a nearby stop keeps them", async () => {
  const t = setup({ position: ORCHARD, answers: { sgbus: ok((s, now) => s.routes.map((route) => train({ route, departsAt: now + 300 }))), sgrail: info() } }, { saved: { region: "singapore" }, loadStations: byRegion });
  await t.app.start();
  await t.click('[data-action="select"][data-id^="sgbus:"]');
  assert.equal(t.find(".current .sign .strip"), null);
  assert.ok(t.findAll(".current .row").length >= 1, "each service has its row");
  assert.ok(t.findAll(".near .sign .strip .b.bus").length > 0);
});

test("an ampersand stays with the name before it", () => {
  assert.equal(tie("Church St & Duboce Ave"), "Church St\u00a0& Duboce\u00a0Ave");
  assert.equal(tie("16th Street / Mission"), "16th Street\u00a0/\u00a0Mission".replace(/\u00a0(?=Mission)/, " "));
});

test("no nearest is offered across areas when the phone is near no station, or cannot say where it is", async () => {
  const t = everywhere(TIMES_SQ);
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="region"][data-id="singapore"]');
  await t.type("Orchard");
  await t.click('[data-action="pick"][data-id="sgrail:NS22"]');
  const again = async () => {
    await t.click('.bar [data-action="refresh"]');
    return t.find('.current [data-action="nearest"]');
  };
  assert.ok(await again());
  t.world.position = "unavailable";
  assert.equal(await again(), null);
  t.world.position = { lat: 39.74, lon: -104.99 };
  assert.equal(await again(), null);
  assert.match(t.title(), /Orchard/);
});

/** In New York, with a Singapore station chosen, and a refresh that waits to be let go. */
async function slowRefresh() {
  const t = everywhere(TIMES_SQ);
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="region"][data-id="singapore"]');
  await t.type("Orchard");
  await t.click('[data-action="pick"][data-id="sgrail:NS22"]');
  await t.click('.bar [data-action="refresh"]');
  let release = () => {};
  t.hold(new Promise<void>((done) => (release = done)));
  await t.click('.bar [data-action="refresh"]');
  assert.equal(t.app.state.busy, true);
  return { t, go: async () => (release(), await t.settle(), await t.settle()) };
}
const nearest = '.current [data-action="nearest"]';

test("Nearest pressed during a slow refresh says so at once and goes there when it ends", async () => {
  const { t, go } = await slowRefresh();
  await t.click(nearest);
  assert.equal(t.find(nearest)!.textContent, "Finding the nearest station");
  assert.equal(t.find(nearest)!.getAttribute("aria-disabled"), "true");
  await t.click(nearest);
  assert.match(t.title(), /Orchard/, "not before the refresh ends");
  await go();
  assert.match(t.title(), /Times Sq/);
  assert.equal(theme(), null);
  assert.equal(t.find('[data-action="nearest"]'), null);
});

test("a station picked while the press waits wins, and so does opening Stations", async () => {
  const picked = await slowRefresh();
  await picked.t.click(nearest);
  const other = picked.t.find('.near [data-action="select"]')!;
  const name = other.textContent!.replace(/\s/g, " ");
  await other.click();
  await picked.t.settle();
  await picked.go();
  assert.equal(picked.t.title(), name);
  assert.equal(theme(), "singapore");

  const searching = await slowRefresh();
  await searching.t.click(nearest);
  await searching.t.click('[data-action="open-search"]');
  await searching.go();
  assert.ok(searching.t.find("#station-search"), "the search is not closed under the rider");
  await searching.t.click('[data-action="close-search"]');
  assert.match(searching.t.title(), /Orchard/);
  await searching.t.click('.bar [data-action="refresh"]');
  assert.match(searching.t.title(), /Orchard/, "and nothing jumps later");
});

test("Stations opened while the app is on its way keeps the keyboard", async () => {
  const t = everywhere(TIMES_SQ);
  await t.app.start();
  await t.click('[data-action="open-search"]');
  await t.click('[data-action="region"][data-id="singapore"]');
  await t.type("Orchard");
  await t.click('[data-action="pick"][data-id="sgrail:NS22"]');
  await t.click('.bar [data-action="refresh"]');
  let release = () => {};
  t.hold(new Promise<void>((done) => (release = done)));
  await t.click(nearest);
  await t.click('[data-action="open-search"]');
  const field = t.find("#station-search")!;
  field.focus();
  release();
  await t.settle();
  await t.settle();
  assert.equal(document.activeElement, field);
});
