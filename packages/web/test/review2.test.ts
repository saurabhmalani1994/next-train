/** Old limits, shared stations, focus and Back, saved data, the service worker and badge letters. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Window } from "happy-dom";
import { subwayProvider } from "@train-time/providers";
import { relayFetch } from "@train-time/providers/relay";
import type { Station, System } from "@train-time/shared";
import { newYorkData } from "../vite.config.ts";
import { handleBack } from "../src/back.ts";
import { badgeColors } from "../src/badges.ts";
import { createClock } from "../src/clock.ts";
import { productionSources } from "../src/config.ts";
import { placeView, type Board } from "../src/model.ts";
import { groupPlaces } from "../src/places.ts";
import { providerSource, SourceError, workerSource } from "../src/sources.ts";
import { NOW, setup, train, type Answer } from "./helpers.ts";

const station = (id: string, system: System, routes: string[], complex?: string): Station => ({ id: id as never, system, name: "Embarcadero", lat: 37.7929, lon: -122.3969, routes, ...(complex && { complex }) });
const SHARED = [station("bart:EMBR", "bart", ["Red", "Yellow"], "bayarea:embarcadero"), station("muni:1", "muni", ["J", "N"], "bayarea:embarcadero")];
const CALTRAIN = station("caltrain:x", "caltrain", ["Local"]);

test("Muni and Caltrain times are old after 300 seconds, judged by each part's own system in a shared station", () => {
  const board = (id: string, age: number) => ({ [id]: { last: { fetchedAt: NOW, receivedAt: NOW, result: { stationId: id as never, status: "ok", feedUpdatedAt: NOW - age, departures: [train({ departsAt: NOW + 900 })] } } } }) as unknown as Board;
  for (const [s, limit] of [[SHARED[0]!, 120], [SHARED[1]!, 300], [CALTRAIN, 300]] as const) {
    const place = groupPlaces(SHARED.includes(s) ? SHARED : [s])[0]!;
    assert.equal(placeView(place, board(s.id, limit - 1), NOW).old, false, s.id);
    assert.equal(placeView(place, board(s.id, limit), NOW).old, true, s.id);
  }
});

const bayArea = (muniAge: number, deps = {}) => {
  const source = (age: number) => ({ departures: async (wanted: readonly Station[]) => ({ generatedAt: NOW, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: NOW - age, departures: [train({ route: s.routes[0]!, departsAt: NOW + 900 })] })) }) });
  return setup({ position: { lat: 37.7929, lon: -122.3969 } }, { loadStations: async () => SHARED }, { sources: { bart: source(0), muni: source(muniAge) }, deps });
};

test("a shared station's old band names its system, and search speaks both systems' lines", async () => {
  const t = bayArea(400);
  await t.app.start();
  assert.match(t.find('.current [data-key="part:muni"] .band')!.textContent!, /^Muni: old times, from /);
  await t.click('[data-action="open-search"]');
  const input = t.find("#station-search") as HTMLInputElement;
  input.value = "embarc";
  input.dispatchEvent(new (window as any).Event("input", { bubbles: true }));
  const label = t.find('[data-action="pick"] .strip')!.getAttribute("aria-label")!;
  assert.match(label, /Red Line.*J/);
});

test("credits and license take focus on their titles, and Back from the license returns to the same place", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("Text.");
  try {
    const t = setup();
    await t.app.start();
    const scrolled: number[] = [];
    let y = 0;
    Object.defineProperty(window, "scrollY", { get: () => y });
    (window as any).scrollTo = (_x: number, to: number) => scrolled.push(to);
    await t.click('[data-action="open-search"]');
    await t.click('[data-action="open-credits"]');
    assert.equal(document.activeElement?.textContent, "Data and credits");
    y = 1700;
    await t.click('[data-action="open-license"]');
    assert.equal(document.activeElement?.textContent, "Font license");
    y = 0;
    await t.click('[data-action="close-search"]');
    assert.equal(scrolled.at(-1), 1700);
  } finally {
    globalThis.fetch = real;
  }
});

test("a change that has lasted a minute still waits for one more fetch to bear it out", async () => {
  let age = 0;
  const t = setup({}, {}, { sources: { subway: { departures: async (wanted) => ({ generatedAt: t.world.now, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now - age, departures: [train({ departsAt: t.world.now + 900 })] })) }) } } });
  await t.app.start();
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  announcer.textContent = "";
  age = 200;
  t.world.now += 30;
  await t.app.poll();
  t.app.tick();
  t.world.now += 65;
  t.app.tick();
  assert.equal(announcer.textContent, "", "65 s, but no fetch since");
  await t.app.poll();
  t.app.tick();
  assert.notEqual(announcer.textContent, "");
});

test("a system this build was published without leaves nothing saved on the phone", async () => {
  const entry = (id: string) => ({ last: { fetchedAt: NOW - 30, result: { stationId: id, status: "ok", feedUpdatedAt: NOW - 30, departures: [] } } });
  const t = setup({}, { saved: { "tt.board": JSON.stringify({ "njt:NWK": entry("njt:NWK"), "path:33S": entry("path:33S") }), "tt.recent": JSON.stringify(["njt:NWK", "path:33S"]) } }, { deps: { credits: { muni: false, live511: false, njt: false } } });
  await t.app.start();
  assert.doesNotMatch((await t.store.get("tt.board"))!, /njt:NWK/);
  const recent = (await t.store.get("tt.recent"))!;
  assert.doesNotMatch(recent, /njt:/);
  assert.match(recent, /path:33S/);
});

test("a station the timetable no longer has shows nothing saved from the older one", async () => {
  const saved = { "tt.board": JSON.stringify({ "njt:NWK": { last: { fetchedAt: NOW - 30, timetableOnly: true, result: { stationId: "njt:NWK", status: "ok", feedUpdatedAt: NOW - 30, departures: [train({ destination: "Old Build", departsAt: NOW + 600, source: "scheduled" })] } } } }) };
  const gone: Answer = (s) => ({ stationId: s.id, status: "error", error: "unknown_station" });
  const t = setup({ position: { lat: 40.7347, lon: -74.1641 }, answers: { njt: gone } }, { saved });
  await t.app.start();
  assert.match(t.text(), /No NJ Transit trains here in the current timetable/);
  assert.doesNotMatch(t.text(), /Old Build/);
});

test("the committed station list, which a build without NJ Transit publishes, has no station of it", () => {
  const list = readFileSync(new URL("../../data/dist-data/stations.json", import.meta.url), "utf8");
  const { stations } = JSON.parse(list) as { stations: Station[] };
  assert.ok(stations.length > 100);
  assert.deepEqual(stations.filter((s) => s.system === "njt"), []);
});

/** A clock that records when it is told the Worker's time. */
const told = () => {
  const times: number[] = [];
  return { times, clock: { now: () => NOW, offset: () => 0, suspect: () => false, evidence() {}, worker: (at: number) => void times.push(at), sync: async () => {}, other: async () => undefined } };
};

test("a Worker reply that was long on its way says nothing about the time", async () => {
  const real = [globalThis.fetch, performance.now] as const;
  let elapsed = 0;
  let took = 0;
  performance.now = () => elapsed;
  try {
    const departures = () => (elapsed += took, new Response(JSON.stringify({ generatedAt: NOW, results: [] })));
    for (const [slow, expected] of [[9_000, 1], [11_000, 0]] as const) {
      took = slow;
      const heard: number[] = [];
      await workerSource("https://worker.test", { fetch: async () => departures(), onTime: (at) => heard.push(at) }).departures([station("path:x", "path", [])]);
      assert.equal(heard.length, expected, `departures ${slow}`);
      // The subway's feeds come through the same server, packed: an empty pack will do.
      const { packFeeds } = await import("../../providers/src/relay.ts");
      globalThis.fetch = async () => (elapsed += took, new Response(await new Response(packFeeds(NOW, [{ name: "1234567S" } as never])).arrayBuffer()));
      const { times, clock } = told();
      await productionSources({ workerUrl: "https://worker.test" }, () => "x", clock).subway!.departures([station("subway:127", "subway", ["1"])]).catch(() => {});
      assert.equal(times.length > 0, expected === 1, `relay ${slow}`);
    }
  } finally {
    [globalThis.fetch, performance.now] = real;
  }
});

test("a server's time a day or more from the phone's is not believed", () => {
  const clock = createClock({ device: () => NOW, monotonic: () => 0, local: true });
  clock.worker(NOW + 90_000);
  clock.evidence(NOW + 90_000);
  assert.equal(clock.offset(), 0);
});

test("a wait the server asks for reaches the subway through the relay", async () => {
  const fetch = relayFetch("https://worker.test", { fetch: (async () => new Response(null, { status: 429, headers: { "Retry-After": "90" } })) as typeof globalThis.fetch });
  const response = await providerSource(subwayProvider, { stationName: () => "x", fetch }).departures([station("subway:127", "subway", ["1"])]);
  assert.equal(response.retryAfter, 90);
});

test("data is late from 60 s old on arrival, whenever the server got it", async () => {
  for (const [arrived, age, late] of [[2, 59, false], [2, 60, true], [59, 59, false], [61, 61, true]] as const) {
    const t = setup({}, {}, { sources: { subway: { departures: async (wanted) => ({ generatedAt: NOW, receivedAt: NOW - age + arrived, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: NOW - age, departures: [train({ departsAt: NOW + 900 })] })) }) } } });
    await t.app.start();
    assert.equal(/data 1 min old/.test(t.text()), late, `${arrived} ${age}`);
  }
});

test("Bay Area badges have one letter colour each, whatever the data says", () => {
  for (const [system, route, fg] of [["bart", "Red", "000000"], ["bart", "Blue", "000000"], ["caltrain", "Express", "FFFFFF"], ["caltrain", "Local", "000000"], ["muni", "F", "000000"], ["muni", "J", "FFFFFF"]] as const) {
    for (const said of [undefined, "FFFFFF", "000000"]) assert.equal(badgeColors(system, route, undefined, said)!.fg, fg, `${system} ${route} ${said}`);
  }
});

test("Back waits for its own step back before adding another entry, and after a reload takes the extra one away", async () => {
  const win = new Window({ url: "https://app.test/" });
  const root = win.document.createElement("div");
  win.document.body.append(root);
  const log: string[] = [];
  let state: unknown = { back: true };
  Object.defineProperty(win, "history", { value: { get state() { return state; }, pushState: () => (log.push("push"), (state = { back: true })), back: () => (log.push("back"), (state = null)) } });
  const settle = () => new Promise((done) => setTimeout(done, 5));
  const popped = () => win.dispatchEvent(new win.Event("popstate"));
  // Reloaded on the extra entry, with nothing open.
  handleBack(root as never, win as never);
  assert.deepEqual(log, ["back"]);
  // Something opens before the browser has got there.
  root.innerHTML = '<button data-action="close-search">Back</button>';
  await settle();
  assert.deepEqual(log, ["back"]);
  popped();
  assert.deepEqual(log, ["back", "push"]);
});

// ---- The service worker.

function worker(network: (url: string) => Promise<Response>, saved: Map<string, Response>, folders: string[], files: string[] = [], unreadable = false, full?: "open" | "put") {
  const handlers: Record<string, (event: any) => void> = {};
  const caches = {
    match: async (url: string) => {
      if (unreadable) throw new Error("unreadable");
      return saved.get(String(url))?.clone();
    },
    open: async () => unreadable || full === "open" ? Promise.reject(new Error("full")) : ({ addAll: async () => {}, put: async (url: string, r: Response) => { if (full === "put") throw new Error("full"); saved.set(url, r); }, match: async (url: string) => saved.get(url)?.clone(), keys: async () => [...saved.keys()].map((url) => ({ url })), delete: async (url: string) => saved.delete(url) }),
    keys: async () => [],
    delete: async () => true,
  };
  const code = readFileSync(new URL("../src/sw.js", import.meta.url), "utf8").replace("__VERSION__", "new").replace("__FILES__", JSON.stringify(files)).replace("__FOLDERS__", JSON.stringify(folders));
  const scope: Record<string, any> = { location: { href: "https://app.test/sw.js" }, registration: { scope: "https://app.test/" }, clients: { claim: async () => {} }, addEventListener: (n: string, f: any) => (handlers[n] = f) };
  new Function("self", "caches", "fetch", code)(
    scope,
    caches,
    (input: string | Request) => network(typeof input === "string" ? input : input.url),
  );
  const get = async (path: string) => {
    await new Promise((done) => handlers.fetch!({ request: { method: "GET", mode: "cors", url: `https://app.test/${path}` }, respondWith: (r: Promise<Response>) => void r.then(done), waitUntil() {} }));
    await new Promise((done) => setTimeout(done, 10));
  };
  return { get, handlers, self: scope };
}

const njt = (path: string) => `https://app.test/njt/${path}`;
const index = (build: string) => JSON.stringify({ version: 1, build, firstDate: "20260101", lastDate: "20990101", generatedAt: "2026-01-01T00:00:00Z", maxTime: 90_000, destinations: [], dates: {}, routes: [] });
const file = (build: string) => JSON.stringify({ version: 1, build, stationId: "x", services: {} });

test("a new index of one timetable leaves another's saved files alone", async () => {
  const bart = "https://app.test/bayarea/bart/stations/A.json";
  const saved = new Map([[njt("index.json"), new Response(index("a"))], [njt("stations/1.json"), new Response(file("a"))], [bart, new Response(file("z"))]]);
  const asked: string[] = [];
  const sw = worker(async (url) => (asked.push(url), new Response(url.endsWith("index.json") ? index("b") : file("b"))), saved, ["./njt/"]);
  await sw.get("njt/index.json");
  assert.ok(!asked.includes(bart));
  assert.equal(await saved.get(bart)!.clone().text(), file("z"));
  assert.equal(await saved.get(njt("stations/1.json"))!.clone().text(), file("b"));
});

test("a new build where every saved station file is missing keeps the old set", async () => {
  const saved = new Map([[njt("index.json"), new Response(index("a"))], [njt("stations/1.json"), new Response(file("a"))], [njt("stations/2.json"), new Response(file("a"))]]);
  const sw = worker(async (url) => (url.endsWith("index.json") ? new Response(index("b")) : new Response("no", { status: 404 })), saved, ["./njt/"]);
  await sw.get("njt/index.json");
  assert.equal(saved.size, 3);
  assert.equal(await saved.get(njt("index.json"))!.clone().text(), index("a"));
});

test("a build without NJ Transit drops its saved timetable", async () => {
  const saved = new Map([[njt("index.json"), new Response(index("a"))], [njt("stations/1.json"), new Response(file("a"))]]);
  const sw = worker(async () => new Response(), saved, ["./bayarea/bart/"]);
  let done: Promise<unknown> | undefined;
  sw.handlers.activate!({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  assert.equal(saved.size, 0);
});

test("each system of a shared station is heard for itself when its times turn old and come back", async () => {
  let muniAge = 0;
  let bartAge = 0;
  let t!: ReturnType<typeof setup>;
  const source = (age: () => number) => ({ departures: async (wanted: readonly Station[]) => ({ generatedAt: t.world.now, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now - age(), departures: [train({ route: s.routes[0]!, departsAt: t.world.now + 900 })] })) }) });
  t = setup({ position: { lat: 37.7929, lon: -122.3969 } }, { loadStations: async () => SHARED }, { sources: { bart: source(() => bartAge), muni: source(() => muniAge) } });
  await t.app.start();
  const announcer = t.find('[role="status"].vh:not([data-key])')!;
  const pass = async () => {
    announcer.textContent = "";
    for (let i = 0; i < 24; i++) {
      t.world.now += 5;
      t.app.touched();
      await t.settle();
      t.app.tick();
      if (announcer.textContent) return announcer.textContent;
    }
    return "";
  };
  muniAge = 900;
  assert.match(await pass(), /Muni: old times/);
  bartAge = 900;
  assert.match(await pass(), /BART: old times/, "heard although Muni already was old");
  muniAge = 0;
  assert.equal(await pass(), "Muni times are live again.");
});

test("the usual pace counts from when a fetch began, a failure's wait from when it ended", async () => {
  const began: number[] = [];
  let fail = false;
  let t!: ReturnType<typeof setup>;
  t = setup({}, {}, {
    sources: {
      subway: {
        departures: async (wanted) => {
          began.push(t.world.now);
          t.world.now += 8;
          if (fail) throw new SourceError("unreachable");
          return { generatedAt: t.world.now, results: wanted.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: t.world.now, departures: [train({ departsAt: t.world.now + 900 })] })) };
        },
      },
    },
  });
  await t.app.start();
  const next = async () => {
    const before = began.length;
    while (began.length === before) {
      t.world.now += 1;
      t.app.touched();
      await t.settle();
    }
    return began.at(-1)!;
  };
  const first = began[0]!;
  assert.equal(await next(), first + 30);
  fail = true;
  const failing = await next();
  // It ran for 8 s, and then 60 s are waited.
  assert.equal(await next(), failing + 8 + 60);
});

test("an index with an unreadable date is not kept, and an error in its place gives the saved one", async () => {
  const saved = new Map([[njt("index.json"), new Response(index("a"))]]);
  const sw = worker(async () => new Response(index("b").replace("20990101", "soon")), saved, ["./njt/"]);
  await sw.get("njt/index.json");
  assert.equal(await saved.get(njt("index.json"))!.clone().text(), index("a"));
  let served = "";
  await new Promise<void>((done) => sw.handlers.fetch!({ request: { method: "GET", mode: "cors", url: njt("index.json") }, respondWith: (r: Promise<Response>) => void r.then(async (reply) => ((served = await reply.text()), done())), waitUntil() {} }));
  assert.equal(served, index("a"));
});

test("NJ_TRANSIT=off takes the committed list and no timetable, whatever was built", () => {
  const before = process.env.NJ_TRANSIT;
  process.env.NJ_TRANSIT = "off";
  try {
    const data = newYorkData("/somewhere/data");
    assert.deepEqual(data, { stations: "/somewhere/data/dist-data/stations.json" });
  } finally {
    if (before === undefined) delete process.env.NJ_TRANSIT;
    else process.env.NJ_TRANSIT = before;
  }
});

test("what was fetched before the worker was in charge is kept, the index first", async () => {
  const saved = new Map<string, Response>();
  const asked: string[] = [];
  const sw = worker(async (url) => {
    asked.push(String(url));
    return new Response(String(url).endsWith("index.json") ? index("a") : JSON.stringify({ version: 1, build: "a", stationId: "njt:NWK", services: {} }));
  }, saved, ["./njt/"]);
  let done: Promise<unknown> = Promise.resolve();
  const hand = () => sw.handlers.message!({ data: { fetched: [njt("NWK.json"), `${njt("NWK.json")}?fresh=1#x`, njt("index.json"), "https://elsewhere.test/x.json"] }, waitUntil: (p: Promise<unknown>) => void (done = p) });
  hand();
  await done;
  assert.deepEqual(asked, [njt("index.json"), njt("NWK.json")]);
  assert.deepEqual([...saved.keys()].sort(), [njt("NWK.json"), njt("index.json")]);
  hand();
  await done;
  assert.equal(asked.length, 2, "what is saved is not asked for again");
});

test("a build without Muni leaves no Muni station saved on the phone", async () => {
  const entry = (id: string) => ({ last: { fetchedAt: NOW - 30, result: { stationId: id, status: "ok", feedUpdatedAt: NOW - 30, departures: [] } } });
  const t = setup({}, { saved: { "tt.board": JSON.stringify({ "muni:1": entry("muni:1"), "path:33S": entry("path:33S") }), "tt.recent": JSON.stringify(["muni:1", "path:33S"]) } }, { deps: { credits: { muni: false, live511: false } } });
  await t.app.start();
  assert.doesNotMatch((await t.store.get("tt.board"))!, /muni:/);
  assert.doesNotMatch((await t.store.get("tt.recent"))!, /muni:/);
});

test("saved files that cannot be read leave the page and its files to the network", async () => {
  const sw = worker(async (url) => new Response(`net ${url}`), new Map(), ["./njt/"], ["./index.html", "./app.js"], true);
  for (const [url, mode] of [["https://app.test/", "navigate"], ["https://app.test/app.js", "no-cors"], ["https://app.test/stations.json", "cors"], [njt("index.json"), "cors"]] as const) {
    const reply = await new Promise<Response>((done, failed) => sw.handlers.fetch!({ request: { method: "GET", mode, url }, respondWith: (r: Promise<Response>) => void r.then(done, failed), waitUntil() {} }));
    assert.match(await reply.text(), /^net /, url);
  }
});

test("a phone too full to keep a station list still uses the one the network sent", async () => {
  const list = JSON.stringify({ version: 1, stations: [{ id: "x" }] });
  for (const full of ["open", "put"] as const) {
    const sw = worker(async () => new Response(list), new Map(), [], [], false, full);
    const reply = await new Promise<Response>((done, failed) => sw.handlers.fetch!({ request: { method: "GET", mode: "cors", url: "https://app.test/stations-sg.json" }, respondWith: (r: Promise<Response>) => void r.then(done, failed), waitUntil() {} }));
    assert.equal(await reply.text(), list, full);
  }
});

test("told that it is still waiting, the worker asks to take over again", () => {
  let asked = 0;
  const sw = worker(async () => new Response(""), new Map(), []);
  sw.self.skipWaiting = async () => void asked++;
  sw.handlers.message!({ data: "skip", waitUntil() {} });
  assert.equal(asked, 1);
});

test("a new worker asks again by itself only while it is still waiting, and not after its last timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** Install, then run time on: how often it asked, when it stops being in the waiting place after `until` ms. */
  const asked = async (until: number) => {
    let count = 0;
    const sw = worker(async () => new Response(""), new Map(), []);
    sw.self.skipWaiting = async () => void count++;
    sw.self.registration.waiting = {};
    let installed: Promise<unknown> | undefined;
    sw.handlers.install!({ waitUntil: (p: Promise<unknown>) => (installed = p) });
    await installed;
    assert.equal(count, 1, "as it installs");
    for (let ms = 0; ms < 60_000; ms += 100) {
      if (ms === until) sw.self.registration.waiting = null;
      t.mock.timers.tick(100);
    }
    return count;
  };
  assert.equal(await asked(Infinity), 5, "at 0.2, 0.5, 1 and 2 seconds, and never again");
  assert.equal(await asked(600), 3, "no longer once it has taken over");
  assert.equal(await asked(0), 1);
});
