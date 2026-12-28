/** Protections: checked input, the service worker's caches, the content policy and what leaves the phone. */
import { createNjtTimetableProvider, httpTimetable } from "@train-time/njt";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { badgeColors } from "../src/badges.ts";
import { routeLabel } from "../src/ui/bullets.ts";
import { createClock } from "../src/clock.ts";
import { securityPolicy } from "../vite.config.ts";
import { isStationResult, withTimetableFallback, workerSource } from "../src/sources.ts";
import { browserStore } from "../src/storage.ts";
import { browserLocation } from "../src/location.ts";
import { NOW, ok, ORCHARD, setup, train } from "./helpers.ts";

const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

test("station codes are sent sorted, not nearest first", async () => {
  const t = setup({ position: ORCHARD, answers: { sgbus: ok(), sgrail: ok() } });
  await t.app.start();
  assert.ok(t.asked.some((ids) => ids.length > 2));
  for (const ids of t.asked) assert.deepEqual(ids, [...ids].sort((a, b) => a.localeCompare(b)));
});

test("Worker requests carry no credentials or referrer and are never cached", async () => {
  let asked: RequestInit | undefined;
  const source = workerSource("https://worker.test", {
    fetch: async (_url, init) => ((asked = init), new Response(JSON.stringify({ generatedAt: NOW, results: [] }))),
  });
  await source.departures([{ id: "path:1", system: "path", name: "One", lat: 40, lon: -74, routes: [] }]);
  assert.deepEqual([asked!.credentials, asked!.referrerPolicy, asked!.cache], ["omit", "no-referrer", "no-store"]);
});

test("replies and saved data are checked field by field", () => {
  const good = { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW, departures: [train()] };
  assert.equal(isStationResult(good), true);
  for (const bad of [
    { ...good, feedUpdatedAt: -1e13 },
    { ...good, coveredUntil: 1e300 },
    { ...good, coveredUntil: 1e14 },
    { ...good, departures: [train({ direction: 3 as never })] },
    { ...good, departures: [train({ load: "full" as never })] },
    { ...good, departures: [train({ color: {} as never })] },
    { stationId: "sgrail:NS22", status: "info", updatedAt: NOW, lines: [{ route: "NS", alert: { text: "x" } }] },
    { stationId: "sgrail:NS22", status: "info", updatedAt: -1e13, lines: [] },
  ]) assert.equal(isStationResult(bad), false, JSON.stringify(bad));
});

test("a route named after something every object has draws as an ordinary route", async () => {
  for (const route of ["constructor", "__proto__", "toString"]) {
    for (const system of ["subway", "path", "njt", "sgrail"] as const) assert.doesNotThrow(() => badgeColors(system, route));
    assert.equal(routeLabel("subway", route), route);
  }
  const t = setup({ answers: { subway: ok((s) => (s.id === "subway:127" ? [train({ route: "constructor" }), train({ route: "__proto__" })] : [])) } });
  await t.app.start();
  assert.equal(t.root.querySelectorAll(".current .row").length, 2);
});

test("a source that answers nonsense fails that station and the others still age", async () => {
  const t = setup({
    answers: { subway: (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: s.id === "subway:127" ? [train()] : [train({ destination: 7 as never })] }) },
  });
  await t.app.start();
  assert.ok(t.find(".current .row"));
  t.world.now += 300;
  t.app.tick();
  assert.match(t.text(), /Old times/);
});

test("saved data that cannot be drawn is thrown away", async () => {
  const saved = { "subway:127": { last: { fetchedAt: NOW, result: { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW, departures: [train({ direction: 3 as never })] } } } };
  const t = setup({ position: "denied" }, { saved: { "tt.board": JSON.stringify(saved), "tt.lastPlace": "subway:127" } });
  await assert.doesNotReject(t.app.start());
});

test("storage that refuses to work is simply not remembered", async () => {
  const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("full"); } };
  Object.defineProperty(globalThis, "localStorage", { value: broken, configurable: true });
  const store = browserStore();
  assert.equal(await store.get("a"), null);
  await assert.doesNotReject(store.set("a", "b"));
});

test("a Worker's time alone never moves the clock, and nonsense proves nothing", async () => {
  const clock = createClock({ device: () => NOW, monotonic: () => 0, fetch: async () => new Response(null, { headers: { date: new Date((NOW + 1e7) * 1000).toUTCString() } }) });
  await clock.sync();
  clock.evidence(NOW + 1e7);
  clock.worker(NOW + 600);
  assert.equal(clock.now(), NOW);
});

test("a production page may reach only the app and the Worker", () => {
  const plugin = securityPolicy() as any;
  plugin.configResolved({ env: { VITE_WORKER_URL: "https://w.example/api" } });
  const content: string = plugin.transformIndexHtml()[0].attrs.content;
  assert.match(content, /default-src 'self'/);
  assert.match(content, /connect-src 'self' https:\/\/w\.example;/);
  assert.match(content, /object-src 'none'/);
});

// ---- The service worker.

function worker(network: (url: string) => Promise<Response>, saved = new Map<string, Response>(), folders = ["./njt/", "./bayarea/bart/", "./bayarea/caltrain/"]) {
  const handlers: Record<string, (event: any) => void> = {};
  const caches: Record<string, any> = {
    match: async (url: string | Request) => saved.get(String(url))?.clone(),
    open: async () => ({
      put: async (url: string, r: Response) => void saved.set(url, r),
      match: async (url: string) => saved.get(url)?.clone(),
      keys: async () => [...saved.keys()].map((url) => ({ url })),
      delete: async (r: string | { url: string }) => saved.delete(typeof r === "string" ? r : r.url),
    }),
    keys: async () => ["train-time:https://app.test/:old", "train-time:https://app.test/two/:v", "train-time:https://app.test/:stations"],
    delete: async (name: string) => void deleted.push(name),
  };
  const deleted: string[] = [];
  const code = readFileSync(new URL("../src/sw.js", import.meta.url), "utf8").replace("__VERSION__", "new").replace("__FILES__", "[]").replace("__FOLDERS__", JSON.stringify(folders));
  new Function("self", "caches", "fetch", code)(
    { location: { href: "https://app.test/sw.js" }, registration: { scope: "https://app.test/" }, clients: { claim: async () => {} }, addEventListener: (n: string, f: any) => (handlers[n] = f) },
    caches,
    (input: string | Request) => network(typeof input === "string" ? input : input.url),
  );
  const get = (path: string, mode = "cors") =>
    new Promise<Response>((done) => handlers.fetch!({ request: { method: "GET", mode, url: `https://app.test/${path}` }, respondWith: (r: Promise<Response>) => void r.then(done), waitUntil() {} }));
  return { get, saved, deleted, handlers };
}

test("error pages and unreadable replies never replace a saved copy", async () => {
  const url = "https://app.test/stations.json";
  for (const reply of [new Response("gone", { status: 404 }), new Response("<html>sign in</html>")]) {
    const sw = worker(async () => reply.clone(), new Map([[url, new Response("[1]")]]));
    await sw.get("stations.json");
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(await sw.saved.get(url)!.clone().text(), "[1]");
  }
});

const indexOf = (build: string) =>
  JSON.stringify({ version: 1, build, firstDate: "20260101", lastDate: "20990101", generatedAt: "2026-01-01T00:00:00Z", maxTime: 90_000, destinations: [], dates: {}, routes: [] });
const stationOf = (build: string) => JSON.stringify({ version: 1, build, stationId: "njt:1", services: {} });
const at = (path: string) => `https://app.test/njt/${path}`;
const oldSet = () => new Map([[at("index.json"), new Response(indexOf("a"))], [at("stations/1.json"), new Response(stationOf("a"))]]);
const later = () => new Promise((resolve) => setTimeout(resolve, 10));

test("a timetable error page gives way to the saved copy, and a wrong shape is never saved", async () => {
  for (const status of [404, 500]) {
    const sw = worker(async () => new Response("no", { status }), oldSet());
    assert.equal(await (await sw.get("njt/stations/1.json")).text(), stationOf("a"));
  }
  for (const reply of ['{"message":"busy"}', '{"build":"zz"}', "[]"]) {
    const sw = worker(async () => new Response(reply), oldSet());
    await sw.get("njt/index.json");
    await sw.get("njt/stations/1.json");
    await later();
    assert.equal(await sw.saved.get(at("index.json"))!.clone().text(), indexOf("a"), reply);
    assert.equal(await sw.saved.get(at("stations/1.json"))!.clone().text(), stationOf("a"), reply);
  }
  const stations = worker(async () => new Response('{"message":"busy"}'), new Map([["https://app.test/stations.json", new Response("kept")]]));
  await stations.get("stations.json");
  await later();
  assert.equal(await stations.saved.get("https://app.test/stations.json")!.clone().text(), "kept");
});

test("a newer timetable replaces the saved set only when all of it has arrived, and builds never mix", async () => {
  const partial = worker(async (url) => (url.endsWith("index.json") ? new Response(indexOf("b")) : new Response("no", { status: 500 })), oldSet());
  const given = await partial.get("njt/index.json");
  assert.equal(await given.text(), indexOf("a"), "the older set goes on being used");
  await later();
  assert.equal(await partial.saved.get(at("index.json"))!.clone().text(), indexOf("a"));
  assert.equal(await partial.saved.get(at("stations/1.json"))!.clone().text(), stationOf("a"));

  const whole = worker(async (url) => new Response(url.endsWith("index.json") ? indexOf("b") : stationOf("b")), oldSet());
  await whole.get("njt/index.json");
  await later();
  assert.equal(await whole.saved.get(at("index.json"))!.clone().text(), indexOf("b"));
  assert.equal(await whole.saved.get(at("stations/1.json"))!.clone().text(), stationOf("b"));

  const other = worker(async () => new Response(stationOf("b")), oldSet());
  await other.get("njt/stations/1.json");
  await later();
  assert.equal(await other.saved.get(at("stations/1.json"))!.clone().text(), stationOf("a"), "a file of another build is not saved");
});

test("an update removes only this folder's old caches", async () => {
  const sw = worker(async () => new Response());
  let work: Promise<unknown> | undefined;
  sw.handlers.activate!({ waitUntil: (p: Promise<unknown>) => (work = p) });
  await work;
  assert.deepEqual(sw.deleted, ["train-time:https://app.test/:old"]);
});

test("the page is the saved one that matches its saved files", async () => {
  const sw = worker(async () => new Response("new page"), new Map([["https://app.test/index.html", new Response("saved page")]]));
  assert.equal(await (await sw.get("", "navigate")).text(), "saved page");
});

// ---- Accessibility and Android.

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

test("the styles keep focus visible, respect less motion and forced colours, and clear the bar and the camera", () => {
  assert.match(css, /:focus-visible \{ outline: 3px solid/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /forced-colors: active/);
  assert.match(css, /\.vh \{[^}]*(clip|width: 1px)/);
  assert.match(css, /scroll-padding-bottom/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /\.bar div \{ flex-wrap: nowrap; \}/);
});

test("bullets are hidden from screen readers, and strips and buttons say the line names", async () => {
  const t = setup();
  await t.app.start();
  for (const b of t.root.querySelectorAll(".b")) assert.equal(b.getAttribute("aria-hidden"), "true");
  for (const b of t.root.querySelectorAll(".strip[role=img], .strip button")) assert.ok(b.getAttribute("aria-label"));
  for (const list of t.root.querySelectorAll("ul")) assert.equal(list.getAttribute("role"), "list");
});

test("a row is read as line, destination, next train, then later ones", async () => {
  const t = setup({ answers: { subway: ok((s, now) => (s.id === "subway:127" ? [train({ departsAt: now + 200 }), train({ departsAt: now + 700 })] : [])) } });
  await t.app.start();
  const row = t.find(".current .row")!;
  assert.match(row.textContent!, /Q to.*96 St.*3 minutes.*then 11 min/);
  assert.equal(row.querySelector(".when")!.getAttribute("aria-hidden"), "true");
});

test("focus goes to what a button reveals, and never to the page", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  assert.ok(t.find("#station-search, .field input"));
  await t.click('[data-action="close-search"]');
  assert.equal((window.document.activeElement as HTMLElement | null)?.getAttribute("data-action"), "open-search");
});

test("search results are announced, typing mistakes forgiven, and the Search key opens the first", async () => {
  const t = setup();
  await t.app.start();
  await t.click('[data-action="open-search"]');
  for (const [typed, found] of [["times sqaure", /Times Sq/], ["tmes sq", /Times Sq/], ["timessquare", /Times Sq/], ["grandcentral", /Grand Central/], ["hobokn", /Hoboken/], ["penn station", /34 St-Penn/]] as const) {
    await t.type(typed);
    assert.match((t.find('[data-action="pick"] .dest')?.textContent ?? "NOTHING").replace(/\s/g, " "), found, typed);
  }
  await t.type("qqqq");
  assert.equal(t.find('[data-key="count"]')!.textContent, "No match");
  await t.type("hobo");
  t.find("#station-search")!.dispatchEvent(new (window as any).KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await t.settle();
  assert.match(t.title(), /Hoboken/);
});

test("the spoken status never says updated when it was not", async () => {
  const t = setup({ answers: { subway: ok(() => []), path: ok(), njt: ok() } });
  await t.app.start();
  assert.match(t.find('[role="status"].vh:not([data-key])')!.textContent!, /No trains listed/);
  assert.doesNotMatch(t.find('[role="status"].vh:not([data-key])')!.textContent!, /refreshed/);
});

test("switched off for the whole phone has its own advice; a stopped reading is no error", async () => {
  const off = setup({ permission: "granted", position: "off" });
  await off.app.start();
  assert.match(off.text(), /switched off on this phone/);
  const stopped = setup({ permission: "granted", position: "stopped" });
  await stopped.app.start();
  assert.doesNotMatch(stopped.text(), /off|Couldn't|No location|too long/);
});

// ---- The last round.

test("a server with no access to an operator is not an outage: no retry, and NJ Transit uses the timetable", async () => {
  let asked = 0;
  const station = { id: "njt:107", system: "njt", name: "Secaucus", lat: 0, lon: 0, routes: [] } as never;
  const first = { departures: async () => (asked++, { generatedAt: NOW, results: [{ stationId: "njt:107", status: "error", error: "not_configured" }] }) };
  const local = { departures: async () => ({ generatedAt: NOW, results: [{ stationId: "njt:107", status: "ok", feedUpdatedAt: NOW, departures: [] }] }) };
  const source = withTimetableFallback(first as never, local as never);
  for (let i = 0; i < 3; i++) {
    const reply = await source.departures([station]);
    assert.equal(reply.results[0]!.status, "ok");
    assert.ok(reply.timetableOnly!.has("njt:107"));
  }
  assert.equal(asked, 1);
});

test("not configured shows as not connected, with nothing to retry", async () => {
  const t = setup({
    answers: {
      subway: ((s: { id: string }) => ({ stationId: s.id, status: "error", error: "not_configured" })) as never,
    },
  });
  await t.app.start();
  assert.match(t.text(), /Subway times are not in this app yet/);
  assert.equal(t.find('.current [data-action="refresh"]'), null);
});

test("when the clocks disagree, the clock time stands beside the minutes", async () => {
  const t = setup({ answers: { subway: ok((s, now) => (s.id === "subway:127" ? [train({ departsAt: now + 200 })] : [])) } }, {}, { deps: { clock: { now: () => NOW, offset: () => 0, suspect: () => true, evidence() {}, worker() {}, sync: async () => {}, other: async () => undefined } } });
  await t.app.start();
  assert.match(t.find(".current .row .when")!.textContent!.replace(/\s/g, " "), /3 min\d+:\d\d [AP]M/);
});

test("a saved timetable list over an hour old is not shown; nothing says last train", async () => {
  for (const file of ["view.ts", "ui/rows.ts", "app.ts"]) assert.doesNotMatch(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"), /last train/i);
  assert.match(readFileSync(new URL("../src/app.ts", import.meta.url), "utf8"), /last\.timetableOnly \? KEEP_TIMETABLE_SECONDS/);
});

test("saved data with a bad late list or an impossible end never stops the app", async () => {
  for (const bad of [{ late: 5 }, { late: {} }, { result: { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW, coveredUntil: 1e300, departures: [] } }]) {
    const entry = { last: { result: { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW, departures: [] }, fetchedAt: NOW, ...bad } };
    const t = setup({}, { saved: { "tt.board": JSON.stringify({ "subway:127": entry }) } });
    await t.app.start();
    assert.equal(t.title(), "Times Sq-42 St");
  }
});

// ---- Android: the location time limit.

test("time the permission prompt is open does not count against the limit", async () => {
  const clear: unknown[] = [];
  const target = new EventTarget();
  const asked: number[] = [];
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, window: (globalThis as any).window };
  Object.assign(globalThis, {
    window: target,
    setTimeout: (_: unknown, ms: number) => asked.push(ms),
    clearTimeout: (id: unknown) => clear.push(id),
  });
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  let answer!: PositionCallback;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { geolocation: { getCurrentPosition: (ok: PositionCallback) => (answer = ok) }, permissions: { query: async () => ({ state: "granted" }) } },
  });
  try {
    const reading = browserLocation().read({ fresh: true });
    await new Promise((resolve) => real.setTimeout.call(globalThis, resolve, 0));
    assert.deepEqual(asked, [30_000]);
    target.dispatchEvent(new CustomEvent("traintime:prompt", { detail: { open: true } }));
    assert.equal(clear.length, 2, "the limit is stopped while the prompt is open");
    target.dispatchEvent(new CustomEvent("traintime:prompt", { detail: { open: false } }));
    assert.deepEqual(asked, [30_000, 30_000]);
    answer({ coords: { latitude: 1, longitude: 2, accuracy: 3 } } as GeolocationPosition);
    assert.deepEqual(await reading, { lat: 1, lon: 2, accuracyMeters: 3 });
  } finally {
    Object.assign(globalThis, real);
    Object.defineProperty(globalThis, "navigator", nav);
  }
});

test("a reading stopped because the rider left is taken again on return, however soon", async () => {
  const t = setup();
  await t.app.start();
  let release!: () => void;
  t.hold(new Promise<void>((resolve) => (release = resolve)));
  t.world.position = "stopped";
  const reading = t.app.refresh();
  await t.settle();
  t.app.hidden();
  release();
  await reading;
  const before = t.reads.length;
  t.world.position = ORCHARD;
  t.world.now += 10;
  await t.app.resumed();
  assert.equal(t.reads.length, before + 1);
});

test("nothing is logged, and a new version takes over without waiting", () => {
  const sourceFiles = ["app.ts", "location.ts", "main.ts", "sources.ts", "storage.ts", "clock.ts", "places.ts", "view.ts", "model.ts", "sw.js"];
  for (const file of sourceFiles) assert.doesNotMatch(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"), /console\./, file);
  assert.match(readFileSync(new URL("../src/sw.js", import.meta.url), "utf8"), /skipWaiting\(\)/);
});

test("a later train due this minute reads as now, never 0", async () => {
  const t = setup({
    answers: {
      subway: ok((s, now) => (s.id === "subway:127" ? [train({ departsAt: now - 200, overdue: true }), train({ departsAt: now + 20 }), train({ departsAt: now + 370 })] : [])),
    },
  });
  await t.app.start();
  assert.match(t.find(".current .row .then")!.textContent!.replace(/\s+/g, " "), /then now, 6 min/);
});

test("an incomplete NJ Transit timetable says event trains are not listed, with nothing to retry", async () => {
  const t = setup(
    {
      position: { lat: 40.7347, lon: -74.1643 },
      answers: { njt: (s) => ({ stationId: s.id, status: "ok", feedUpdatedAt: NOW, incomplete: true, departures: [] }) },
    },
    {},
    { timetable: ["njt"] },
  );
  await t.app.start();
  assert.match(t.text(), /Event trains are not listed/);
  assert.doesNotMatch(t.text(), /Part of the feed/);
  assert.equal(t.find('.current .board [data-action="refresh"]'), null);
});

test("a station that was never saved gets an index and a file of the same build, whatever happens to the saved ones", async () => {
  // NJ Transit's files are built at publishing, so these are made up in their shape.
  // Days around today, so that the timetable has neither ended nor yet to begin.
  const days = Array.from({ length: 40 }, (_, i) => new Date(Date.now() + i * 86_400_000).toISOString().slice(0, 10).replaceAll("-", ""));
  const index = { version: 1, build: "a", firstDate: days[0]!, lastDate: days.at(-1)!, generatedAt: "2026-01-01T00:00:00Z", maxTime: 90_000, routes: [{ shortName: "NEC", longName: "Northeast Corridor" }], destinations: ["TRENTON"], dates: Object.fromEntries(days.map((day) => [day, ["s"]])) };
  const file = (path: string, build = index.build) =>
    JSON.stringify(path === "index.json" ? { ...index, build } : { version: 1, build, stationId: `njt:${/(\d+)\.json$/.exec(path)![1]}`, services: { s: [[64_800, 0, 0, "3800"]] } });
  const [held, other] = ["107", "105"];
  for (const status of [404, 500]) {
    // Build B is published, but the one station this phone has saved cannot be had.
    const server = async (url: string) => {
      const path = new URL(url).pathname.replace("/njt/", "");
      return path === `stations/${held}.json` ? new Response("no", { status }) : new Response(file(path, "b"));
    };
    const sw = worker(server, new Map([[at("index.json"), new Response(file("index.json"))], [at(`stations/${held}.json`), new Response(file(`stations/${held}.json`))]]));
    const lookUp = async (stop: string) => {
      const provider = createNjtTimetableProvider({ load: httpTimetable("./njt") });
      const fetch = async (input: string | URL | Request) => sw.get(String(input).replace("./", ""));
      const now = Date.parse(`${index.firstDate.replace(/(....)(..)(..)/, "$1-$2-$3")}T17:00:00Z`) / 1000;
      const [result] = await provider.departures([{ id: `njt:${stop}`, system: "njt", name: "x", lat: 0, lon: 0, routes: [] }], { fetch: fetch as never, now, stationName: () => "x" });
      return result!.status;
    };
    // Twice: once when the newer build is first seen, and on the next visit.
    for (const visit of [1, 2]) assert.equal(await lookUp(other), "ok", `${status}, visit ${visit}`);
    // Gone from the new build: it is told apart from a failure, which keeps the old set.
    assert.equal(await lookUp(held), status === 404 ? "error" : "ok", `${status}, the saved station`);
    assert.equal(sw.saved.has(at(`stations/${held}.json`)), status !== 404);
    assert.equal(JSON.parse(await sw.saved.get(at("index.json"))!.clone().text()).build, status === 404 ? "b" : index.build);
  }
});

test("a timetable that has ended gives way to the newer one even while the rest cannot be had", async () => {
  const index = (build: string, lastDate: string) => JSON.stringify({ ...JSON.parse(indexOf(build)), lastDate });
  const saved = new Map([[at("index.json"), new Response(index("a", "20200101"))], [at("stations/1.json"), new Response(stationOf("a"))]]);
  const sw = worker(async (url) => (url.endsWith("index.json") ? new Response(index("b", "20990101")) : new Response("no", { status: 500 })), saved);
  assert.equal(await (await sw.get("njt/index.json")).text(), index("b", "20990101"));
});

test("a Bay Area set takes a newer build without a station that has gone, and keeps the old one through a failure", async () => {
  const data = (path: string) => readFileSync(new URL(`../../bayarea/data/bart/${path}`, import.meta.url), "utf8");
  const index = JSON.parse(data("index.json"));
  const file = (build: string, times: number) => JSON.stringify({ version: 1, build, stationId: "bart:x", services: { times } });
  const bart = (path: string) => `https://app.test/bayarea/bart/${path}`;
  const set = () => new Map([[bart("index.json"), new Response(data("index.json"))], [bart("stations/A.json"), new Response(file(index.build, 1))], [bart("stations/B.json"), new Response(file(index.build, 1))]]);
  for (const status of [404, 410, 500]) {
    const saved = set();
    const sw = worker(async (url) => {
      if (url.endsWith("index.json")) return new Response(JSON.stringify({ ...index, build: "new" }));
      return url.endsWith("B.json") ? new Response("no", { status }) : new Response(file("new", 2));
    }, saved);
    await sw.get("bayarea/bart/index.json");
    await later();
    assert.equal(JSON.parse(await saved.get(bart("stations/A.json"))!.clone().text()).services.times, status === 500 ? 1 : 2, `${status}`);
    assert.equal(saved.has(bart("stations/B.json")), status === 500, `${status}`);
  }
});

test("a new version drops the saved files of a timetable it no longer publishes, and only those", async () => {
  const urls = ["bayarea/muni/index.json", "bayarea/muni/stations.json", "bayarea/bart/index.json", "njt/index.json", "stations.json"].map((p) => `https://app.test/${p}`);
  const saved = new Map(urls.map((url) => [url, new Response("{}")]));
  const sw = worker(async () => new Response(), saved);
  let done: Promise<unknown> | undefined;
  sw.handlers.activate!({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  assert.deepEqual([...saved.keys()], urls.slice(2));
});
