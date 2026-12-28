/** Newer timetables for the Android app, from a stand-in for the published site. No network. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { Station } from "@train-time/shared";
import { appFiles } from "../scripts/whole.ts";
import { textsOf } from "../src/summary.ts";
import { productionSources } from "../src/config.ts";
import { checkWhole, createUpdates, keepUpdated, type SavedTimetables, type TimetableSystem } from "../src/updates.ts";
import { frozen } from "./timetables.ts";

const DAY = 86_400;
/** Inside Caltrain's timetable, which ends on 31 January 2027. */
const NOW = Date.parse("2027-01-06T17:00:00Z") / 1000;
const SITE = "https://site.example/train-time";
const { read: packed, stations: packedStations } = frozen("caltrain");
const data = (path: string) => JSON.stringify(packed(path.replace("caltrain/", "").replace(/\?.*/, "")));
const packedIndex = packed("index.json");

type Json = any;
const packedNewest = appFiles("caltrain", (name) => JSON.parse(data(`caltrain/${name}`)), packedStations)["newest.json"]!;
/** The packed Caltrain timetable, made again a week later and with one route renamed so that it can be told apart. */
function newer(change: (body: Json) => void = () => {}, build = "aaaaaaaaaaaa"): string {
  const body = JSON.parse(appFiles("caltrain", (name) => ({ ...JSON.parse(data(`caltrain/${name}`)), build }), packedStations)["whole.json"]!);
  body.index.generatedAt = new Date((NOW - DAY) * 1000).toISOString();
  body.index.destinations = body.index.destinations.map((d: Json) => (typeof d === "string" ? `New ${d}` : d));
  change(body);
  return JSON.stringify(body);
}
/** The small file that goes with a whole one. Text that is no timetable gets that of a good one. */
function newest(whole: string): string {
  const b = JSON.parse(whole);
  return appFiles("caltrain", (name) => (name === "index.json" ? b.index : b.files[name.slice(9, -5)]), b.stations)["newest.json"]!;
}
/** Runs until 28 February, on the same trains as in January. */
function longer(body: Json) {
  for (let i = 1; i <= 28; i++) body.index.dates[`202702${String(i).padStart(2, "0")}`] = body.index.dates[`202701${String(i + 3 > 31 ? i : i + 3).padStart(2, "0")}`];
  body.index.lastDate = "20270228";
}

function setup(t: TestContext, options: { whole?: string | (() => Response | Promise<Response>); index?: unknown; saved?: Map<string, string>; memory?: Map<string, string>; full?: boolean; systems?: TimetableSystem[]; now?: number } = {}) {
  const saved = options.saved ?? new Map<string, string>();
  const memory = options.memory ?? new Map<string, string>();
  const time = { now: options.now ?? NOW };
  const asked: { url: string; init?: RequestInit }[] = [];
  const site: { whole: string | (() => Response | Promise<Response>); index: unknown } = { whole: options.whole ?? newer(longer), index: options.index };
  const get = (async (input: string, init?: RequestInit) => {
    if (input.startsWith("./bayarea/")) return new Response(input.endsWith("newest.json") ? packedNewest : data(input.slice("./bayarea/".length)));
    asked.push({ url: input, init });
    if (input === `${SITE}/bayarea/caltrain/newest.json`) {
      if (site.index instanceof Response) return site.index;
      if (site.index instanceof Error) throw site.index;
      return new Response((site.index as string | undefined) ?? newest(typeof site.whole === "string" ? site.whole : newer(longer)));
    }
    if (input === `${SITE}/bayarea/caltrain/whole.json`) return typeof site.whole === "string" ? new Response(site.whole) : site.whole();
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const store: SavedTimetables = {
    read: async (s) => saved.get(s),
    write: async (s, text) => {
      if (options.full) throw new DOMException("full", "QuotaExceededError");
      saved.set(s, text);
    },
    remove: async (s) => void saved.delete(s),
  };
  const open = () =>
    createUpdates({ site: SITE, systems: options.systems ?? ["caltrain"], now: () => time.now, saved: store, memory: { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) }, fetch: get });
  const real = globalThis.fetch;
  globalThis.fetch = (() => assert.fail("not through the app's own fetch")) as typeof fetch;
  t.after(() => (globalThis.fetch = real));
  return { updates: open(), open, asked, saved, memory, time, site };
}
const check = async (u: { check(s: AbortSignal): Promise<TimetableSystem[]> }) => (await u.check(new AbortController().signal)).length > 0;
const buildOf = async (u: { fetch: typeof fetch }) => ((await (await u.fetch("./bayarea/caltrain/index.json")).json()) as Json).build;

test("a newer timetable is used at once, as a whole, and again after a restart", async (t) => {
  const s = setup(t);
  assert.equal(await buildOf(s.updates), packedIndex.build);
  assert.deepEqual(s.asked, []); // reading never asks the site
  assert.equal(await check(s.updates), true);
  for (const u of [s.updates, s.open()]) {
    assert.equal(await buildOf(u), "aaaaaaaaaaaa");
    for (const station of packedStations) {
      const file = (await (await u.fetch(`./bayarea/caltrain/stations/${station.id.slice(9)}.json`)).json()) as Json;
      assert.equal(file.build, "aaaaaaaaaaaa");
    }
    assert.equal(((await (await u.fetch("./bayarea/caltrain/stations.json")).json()) as Json).stations.length, packedStations.length);
    assert.equal((await u.fetch("./bayarea/caltrain/stations/../index.json")).status, 404);
  }
});

test("the sources read the newer one after a check, with nothing kept from the old one", async (t) => {
  const s = setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const source = productionSources({}, () => undefined, undefined, s.updates).caltrain!;
  const names = async () => {
    const { results } = await source.departures([packedStations.find((x) => x.name === "Palo Alto")!]);
    assert.equal(results[0]!.status, "ok");
    return results[0]!.status === "ok" ? results[0]!.departures.map((d) => d.destination) : [];
  };
  assert.ok((await names()).every((n) => !n.startsWith("New ")));
  await check(s.updates);
  const after = await names();
  assert.ok(after.length && after.every((n) => n.startsWith("New ")), after.join());
});

test("nothing is sent but the fixed address, and no redirect is followed", async (t) => {
  const s = setup(t);
  await check(s.updates);
  assert.deepEqual(s.asked.map((a) => a.url), [`${SITE}/bayarea/caltrain/newest.json`, `${SITE}/bayarea/caltrain/whole.json`]);
  for (const { init } of s.asked) {
    const { signal, ...rest } = init!;
    assert.ok(signal);
    assert.deepEqual(rest, { redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
  }
});

test("once a day when it answered; after a failure once more in an hour, then daily", async (t) => {
  const s = setup(t);
  await check(s.updates);
  s.asked.length = 0;
  s.time.now += DAY - 60;
  await check(s.open());
  assert.equal(s.asked.length, 0);
  s.time.now += 120;
  await check(s.open());
  assert.equal(s.asked.length, 1); // the same build: the index only

  const f = setup(t, { index: new TypeError("offline") });
  const counts: number[] = [];
  for (const wait of [0, 60, 3600, 3600, DAY]) {
    f.time.now += wait;
    assert.equal(await check(f.open()), false);
    counts.push(f.asked.length);
  }
  assert.deepEqual(counts, [1, 1, 2, 2, 3]);
});

test("a refused timetable is not fetched again the same day", async (t) => {
  const s = setup(t, { whole: "{" , index: newest(newer(longer)) });
  await check(s.updates);
  await check(s.open());
  assert.equal(s.asked.length, 2);
});

test("a wrong clock does not stop the checks, and a phone that keeps nothing never asks", async (t) => {
  const s = setup(t, { memory: new Map([["timetable-checks", JSON.stringify({ caltrain: { next: NOW + 900 * DAY, failed: 0 } })]]) });
  assert.equal(await check(s.updates), true);
  const forgets = createUpdates({ site: SITE, systems: ["caltrain"], now: () => NOW, saved: { read: async () => undefined, write: async () => {}, remove: async () => {} }, memory: { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem() {} }, fetch: () => assert.fail("asked") });
  assert.equal(await check(forgets), false);
});

test("on a full phone a newer timetable serves until the app is closed", async (t) => {
  const s = setup(t, { full: true });
  assert.equal(await check(s.updates), true);
  assert.equal(await buildOf(s.updates), "aaaaaaaaaaaa");
  const next = s.open();
  assert.equal(await buildOf(next), packedIndex.build);
  // Fetched again, but not at every opening.
  assert.equal(await check(next), false);
  s.time.now += 3601;
  assert.equal(await check(next), true);
});

test("storage that fails or never answers leaves the timetable inside the app", async (t) => {
  const s = setup(t);
  for (const read of [() => Promise.reject(new Error("broken")), () => new Promise<undefined>(() => {}), () => { throw new Error("no caches"); }]) {
    const u = createUpdates({ site: SITE, systems: ["caltrain"], now: () => NOW, saved: { read, write: async () => {}, remove: async () => { throw new Error(); } }, memory: { getItem: () => null, setItem() {}, removeItem() {} }, fetch: async (i) => new Response(data(String(i).slice("./bayarea/".length))) });
    assert.equal(await buildOf(u), packedIndex.build);
  }
  assert.deepEqual(s.asked, []);
});

const first = (body: Json) => body.files[Object.keys(body.files)[0]!];
/** More stations of the same kind, that no other rule refuses. */
function addStations(b: Json, count: number, change: (station: Json, file: Json) => void) {
  for (let i = 0; i < count; i++) {
    const [station, file] = structuredClone([b.stations[0], first(b)]);
    station.id = file.stationId = `caltrain:more_${i}`;
    change(station, file);
    b.stations.push(station);
    b.index.stations.push(`more_${i}`);
    b.files[`more_${i}`] = file;
  }
}
const refused: [string, (body: Json) => void][] = [
  ["another version", (b) => (b.version = 2)],
  ["an index of another version", (b) => (b.index.version = 2)],
  ["another system", (b) => (b.system = "bart")],
  ["another system's index", (b) => (b.index.system = "bart")],
  ["one station of another build", (b) => (first(b).build = "bbbbbbbbbbbb")],
  ["a station file missing", (b) => delete b.files[Object.keys(b.files)[0]!]],
  ["a station file too many", (b) => (b.files.extra = first(b))],
  ["a station without trains", (b) => (first(b).services = {})],
  ["half of the stations gone", (b) => {
    for (const s of b.stations.splice(0, Math.ceil(b.stations.length / 2))) delete b.files[s.id.slice(9)];
  }],
  ["an end within a week, before that of the one in the app", (b) => { b.index.lastDate = "20270112"; }],
  ["an end years away", (b) => (b.index.lastDate = "20400101")],
  ["a day missing", (b) => delete b.index.dates["20270215"]],
  ["one not begun yet", (b) => (b.index.firstDate = "20270201")],
  ["a longest day of nothing, so that trains after midnight would vanish", (b) => (b.index.maxMinutes = 0)],
  ["a longest day that is just too short", (b) => (b.index.maxMinutes = 1528)],
  ["no longest day", (b) => delete b.index.maxMinutes],
  ["made in the future", (b) => (b.index.generatedAt = "2028-01-01T00:00:00Z")],
  ["markup as a color", (b) => (b.index.routes[0].color = '0;background:url("https://evil.example")')],
  ["a very long name", (b) => (b.stations[0].name = "x".repeat(5000))],
  ["a name that turns the text around", (b) => (b.stations[0].name = "\u202egnp.exe")],
  ["a station elsewhere", (b) => (b.stations[0].lat = 1.3)],
  ["a station of another system", (b) => (b.stations[0].id = "bart:12TH")],
  ["a station ID with a path", (b) => (b.stations[0].id = "caltrain:../../x")],
  ["a station twice", (b) => (b.stations[1] = b.stations[0])],
  ["times that are not numbers", (b) => { for (const f of Object.values<Json>(b.files)) f.services = { 0: "x", 1: [[{}, ["a"]]] }; }],
  ["no routes", (b) => delete b.index.routes],
  ["a station two miles away", (b) => (b.stations[0].lat += 0.03)],
  ["a service many times on a later day", (b) => (b.index.dates["20270210"] = Array(50_000).fill(b.index.dates["20270210"][0]))],
  ["many services on a later day", (b) => (b.index.dates["20270210"] = Array.from({ length: 41 }, (_, i) => i))],
  ["a million times in one row", (b) => (Object.values<Json>(first(b).services)[0][0][1] = Array(1_000_000).fill(0))],
  ["a hundred thousand rows for a service that never runs", (b) => (first(b).services[99] = Array(100_000).fill([0, [1]]))],
  ["too much in all, though not at any station", (b) => {
    addStations(b, 30, (_, file) => (file.services = { 0: [[0, Array(19_000).fill(0)]] }));
  }],
  // Each of these breaks one limit only.
  ["a new station far away", (b) => addStations(b, 1, (station) => (station.lat = 47.6))],
  ["too many rows in all, though not at any station", (b) => addStations(b, 45, (_, file) => (file.services = { 0: Array(1900).fill([0, [300]]) }))],
  ["too many times at one station", (b) => (first(b).services[99] = [[0, Array(20_001).fill(0)]])],
  ["too many groups", (b) => { while (first(b).groups.length <= 100) first(b).groups.push(first(b).groups[0]); }],
  ["too many stops", (b) => { while (first(b).stops.length <= 40) first(b).stops.push(["70021", ""]); }],
  ["an end more than 400 days away, with every day until then", (b) => {
    for (let at = Date.UTC(2027, 2, 1); at <= Date.UTC(2028, 2, 5); at += DAY * 1000) b.index.dates[new Date(at).toISOString().slice(0, 10).replaceAll("-", "")] = [0];
    b.index.lastDate = "20280305";
  }],
  ["too many services in all, though not on any day", (b) => ["20270208", "20270209", "20270210", "20270211"].forEach((d, i) => (b.index.dates[d] = Array.from({ length: 26 }, (_, n) => 26 * i + n)))],
  ["a list that is too long", (b) => { for (let i = 0; i <= 2000; i++) b.index.names[`x${i}`] = "x"; }],
  ["a list for an index", (b) => (b.index = [])],
];
for (const [what, change] of refused) {
  test(`refused: ${what}`, async (t) => {
    // The index alone looks right, so that the whole is fetched and judged by itself.
    const s = setup(t, { index: newest(newer(longer)), whole: newer((b) => (longer(b), change(b))) });
    assert.equal(await check(s.updates), false);
    assert.equal(s.asked.length, 2);
    assert.equal(s.saved.size, 0);
    assert.equal(await buildOf(s.updates), packedIndex.build);
  });
}

test("refused: a file that is right but larger than allowed; just below that it is taken", async (t) => {
  const text = newer(longer);
  for (const [size, expected] of [[2_500_000, true], [2_500_001, false]] as const) {
    assert.equal(await check(setup(t, { index: newest(text), whole: () => new Response(text.padEnd(size)) }).updates), expected);
  }
  // A station a mile from where it was, and more stations, are no reason to refuse.
  assert.equal(await check(setup(t, { whole: newer((b) => (longer(b), (b.stations[0].lat += 0.0145))) }).updates), true);
  assert.equal(await check(setup(t, { whole: newer((b) => (longer(b), addStations(b, 45, () => {}))) }).updates), true);
});

test("refused: replies that are cut off, too large, no JSON, a page, or an error", async (t) => {
  const endless = () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(65_536).fill(32)) }));
  const text = newer(longer);
  const replies: (() => Response)[] = [
    () => new Response(text.slice(0, -100)), endless, () => new Response("<!doctype html><script>alert(1)</script>"), () => new Response("", { status: 404 }),
    () => new Response(text, { status: 500 }), () => new Response(new Uint8Array([0xff, 0xfe, 0])), () => new Response("null"), () => new Response("[]"), () => new Response(null),
  ];
  const index = newest(text);
  for (const whole of replies) {
    const s = setup(t, { index, whole });
    assert.equal(await check(s.updates), false);
    assert.equal(await buildOf(s.updates), packedIndex.build);
    assert.equal(s.saved.size, 0);
  }
  for (const reply of [endless(), new Response("<html>"), new Response("null"), new Response("", { status: 404 })]) {
    const s = setup(t, { index: reply });
    assert.equal(await check(s.updates), false);
    assert.equal(s.asked.length, 1);
  }
});

test("names are data: markup in one stays text, and unknown fields are left out", async () => {
  const whole = await checkWhole(JSON.parse(newer((b) => { longer(b); b.stations[0].name = "<img src=x onerror=alert(1)>"; b.stations[0].evil = 1; })), "caltrain", NOW);
  assert.equal(whole.stations[0]!.name, "<img src=x onerror=alert(1)>"); // the app writes every text with append(), never as HTML
  assert.equal("evil" in whole.stations[0]!, false);
  assert.doesNotMatch(readFileSync(new URL("../src/dom.ts", import.meta.url), "utf8"), /innerHTML|insertAdjacent/);
  const polluted = newer(longer).replace('"files":{', '"files":{"__proto__":{"services":{}},');
  await assert.rejects(checkWhole(JSON.parse(polluted), "caltrain", NOW));
});

test("a damaged saved timetable is dropped", async (t) => {
  for (const text of ["", "{", `${NOW}\n{`, newer(longer), `x\n${newer(longer)}`, `${NOW}\n${newer((b) => (longer(b), delete b.files[Object.keys(b.files)[0]!]))}`]) {
    const s = setup(t, { saved: new Map([["caltrain", text]]), memory: new Map([["timetable-checks", JSON.stringify({ caltrain: { next: NOW + DAY / 2, failed: 0, saved: true } })]]) });
    assert.equal(await buildOf(s.updates), packedIndex.build);
    assert.equal(s.saved.size, 0);
    assert.equal(await check(s.updates), true); // the day it was good for is over
  }
  const cleared = setup(t, { memory: new Map([["timetable-checks", JSON.stringify({ caltrain: { next: NOW + DAY / 2, failed: 0, saved: true } })]]) });
  await buildOf(cleared.updates);
  assert.equal(await check(cleared.updates), true);
});

test("after an update of the app the better of the saved and the packed one is used", async (t) => {
  const older = newer((b) => (b.index.generatedAt = "2026-12-01T00:00:00Z"));
  const s = setup(t, { saved: new Map([["caltrain", `${NOW}\n${older}`]]) });
  assert.equal(await buildOf(s.updates), packedIndex.build);
  assert.equal(s.saved.size, 0);
  // Of two that have ended, or one, the app goes on with what it has: it is the page that says so.
  const ended = setup(t, { saved: new Map([["caltrain", `${NOW}\n${newer(longer)}`]]), now: Date.parse("2027-03-10T17:00:00Z") / 1000, index: new TypeError("gone") });
  assert.equal(await buildOf(ended.updates), "aaaaaaaaaaaa");
  assert.equal(await check(ended.updates), false);
});

test("a site that is gone leaves an ended timetable ended, and the app says so", async (t) => {
  const now = Date.parse("2027-02-10T17:00:00Z") / 1000;
  const s = setup(t, { index: new Response("", { status: 404 }), now });
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const source = productionSources({}, () => undefined, undefined, s.updates).caltrain!;
  assert.equal(await check(s.updates), false);
  const { results } = await source.departures([packedStations[0]!]);
  // No trains, and covered only to the end of 31 January: from this the page says that the timetable has ended.
  assert.ok(results[0]!.status === "ok" && results[0]!.departures.length === 0);
  assert.equal(results[0]!.coveredUntil, Date.parse("2027-02-01T08:00:00Z") / 1000);
});

test("a system this version may not have is neither asked for nor kept", async (t) => {
  const s = setup(t, { saved: new Map([["muni", "x"], ["njt", "x"]]) });
  await check(s.updates);
  assert.deepEqual([...s.saved.keys()], ["caltrain"]);
  assert.ok(s.asked.every((a) => a.url.includes("/caltrain/")));
});

test("leaving the app ends a check, and two never run at once", async (t) => {
  const abort = new AbortController();
  const hangs = (_: string, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  let asked = 0;
  const u = createUpdates({ site: SITE, systems: ["bart", "caltrain"], now: () => NOW, saved: { read: async () => undefined, write: async () => {}, remove: async () => {} }, memory: (() => { let v: string | null = null; return { getItem: () => v, setItem: (_k: string, x: string) => void (v = x), removeItem() {} }; })(), fetch: ((url: string, init?: RequestInit) => (asked++, hangs(url, init))) as typeof fetch });
  const running = u.check(abort.signal);
  assert.equal(await check(u), false);
  abort.abort();
  assert.deepEqual(await running, []);
  assert.equal(asked, 1);
  void t;
});

test("NJ Transit: its stations are replaced in the shared list, the others stay", async (t) => {
  const own = frozen("njt");
  const file = (name: string) => JSON.stringify(own.read(name));
  const list = { version: 1, stations: [{ id: "path:1", system: "path", name: "Hoboken", lat: 40.7349, lon: -74.0278, routes: [] }, ...own.stations] as Station[] };
  const now = NOW;
  const body = JSON.parse(appFiles("njt", (name) => ({ ...JSON.parse(file(name)), build: "cccccccccccc" }), list.stations)["whole.json"]!);
  body.index.generatedAt = new Date((now - DAY) * 1000).toISOString();
  body.stations[0].name = "Renamed";
  const get = (async (url: string) => {
    if (url === "./stations.json") return new Response(JSON.stringify(list));
    if (url === `${SITE}/njt/newest.json`) return new Response(appFiles("njt", (n) => (n === "index.json" ? body.index : body.files[n.slice(9, -5)]), body.stations)["newest.json"]!);
    if (url === "./njt/newest.json") return new Response("", { status: 404 });
    if (url === `${SITE}/njt/whole.json`) return new Response(JSON.stringify(body));
    return new Response(file(url.slice("./njt/".length)));
  }) as typeof fetch;
  const memory = new Map<string, string>();
  const u = createUpdates({ site: SITE, systems: ["njt"], now: () => now, saved: { read: async () => undefined, write: async () => {}, remove: async () => {} }, memory: { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) }, fetch: get });
  assert.equal(await check(u), true);
  const { stations } = (await (await u.fetch("./stations.json")).json()) as { stations: Station[] };
  assert.equal(stations.length, list.stations.length);
  assert.ok(stations.some((x) => x.name === "Renamed" && x.system === "njt"));
  assert.deepEqual(stations.filter((x) => x.system !== "njt"), list.stations.filter((x) => x.system !== "njt"));
});

const REST = (body: Json) => body.index.destinations.forEach((d: string, i: number) => (body.index.destinations[i] = d.replace(/^New /, "")));

test("the same trains under another build ID, numbering and first day are not fetched", async (t) => {
  const same = newer((b) => {
    REST(b);
    delete b.index.dates[b.index.firstDate];
    b.index.firstDate = String(+b.index.firstDate + 1);
    // Services numbered the other way round.
    const flip = (n: number | string) => 100 - Number(n);
    for (const d of Object.keys(b.index.dates)) b.index.dates[d] = b.index.dates[d].map(flip);
    for (const f of Object.values<Json>(b.files)) f.services = Object.fromEntries(Object.entries(f.services).map(([n, rows]) => [flip(n), rows]));
    // And destinations.
    const last = b.index.destinations.length - 1;
    b.index.destinations.reverse();
    for (const f of Object.values<Json>(b.files)) for (const g of f.groups) g[1] = last - g[1];
    for (const stop of Object.keys(b.index.ends)) b.index.ends[stop] = last - b.index.ends[stop];
  });
  const s = setup(t, { whole: same });
  assert.equal(await check(s.updates), false);
  assert.equal(s.asked.length, 1);
  await check(s.updates);
  assert.equal(s.asked.length, 1);
  // One train at another time, on one day from now on, is a change; on a day that is over it is not.
  for (const [date, expected] of [["20270120", true], ["20261222", false]] as const) {
    const other = setup(t, { whole: newer((b) => (REST(b), (b.index.dates[date] = [1])) ) });
    assert.equal(await check(other.updates), expected, date);
  }
});

test("the same trains for longer are fetched only when what is here runs out within a month", async (t) => {
  const more = newer((b) => (REST(b), longer(b)));
  assert.equal(await check(setup(t, { whole: more }).updates), true); // ends in 25 days
  const early = setup(t, { whole: newer((b) => (REST(b), longer(b), (b.index.generatedAt = "2026-12-28T09:00:00Z"))), now: Date.parse("2026-12-28T20:00:00Z") / 1000 });
  assert.equal(await check(early.updates), false);
  assert.equal(early.asked.length, 1);
});

test("an earlier end is taken if it covers one more week", async (t) => {
  const shorter = (last: string) => newer((b) => { b.index.lastDate = last; for (const d of Object.keys(b.index.dates)) if (d > last) delete b.index.dates[d]; });
  assert.equal(await check(setup(t, { whole: shorter("20270113") }).updates), true);
  assert.equal(await check(setup(t, { whole: shorter("20270112") }).updates), false);
});

test("whatever was published by mistake, the next good publication replaces it", async (t) => {
  // An end a year away, many invented stations, and made "tomorrow".
  const bad = newer((b) => {
    longer(b);
    for (let at = Date.UTC(2027, 2, 1); at <= Date.UTC(2028, 0, 20); at += DAY * 1000) b.index.dates[new Date(at).toISOString().slice(0, 10).replaceAll("-", "")] = [0];
    b.index.lastDate = "20280120";
    b.index.generatedAt = new Date((NOW + DAY - 60) * 1000).toISOString();
    for (let i = 0; i < 60; i++) {
      const id = `made_up_${i}`;
      b.stations.push({ ...b.stations[0], id: `caltrain:${id}`, name: `Made up ${i}` });
      b.files[id] = { ...first(b), stationId: `caltrain:${id}` };
      b.index.stations.push(id);
    }
  }, "badbadbadbad");
  for (const restart of [false, true]) {
    const s = setup(t, { whole: bad });
    assert.equal(await check(s.updates), true);
    s.time.now = Date.parse("2027-01-26T17:00:00Z") / 1000;
    const u = restart ? s.open() : s.updates;
    assert.equal(await buildOf(u), "badbadbadbad");
    // The right one has less than a week left, no more than the one inside the app.
    s.site.whole = newer((b) => (REST(b), (b.index.generatedAt = "2027-01-07T20:00:00Z")), "goodgoodgood");
    assert.equal(await check(u), true);
    assert.equal(await buildOf(u), "goodgoodgood");
    assert.equal(await buildOf(s.open()), "goodgoodgood");
  }
});

test("a cut-off download does not cost the day", async (t) => {
  const text = newer(longer);
  let abort: AbortController;
  const hangs = () => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode(text.slice(0, 1000))); setTimeout(() => { abort.abort(); c.error(new TypeError("aborted")); }, 10); } }));
  const s = setup(t, { index: newest(text), whole: hangs });
  for (let i = 0; i < 3; i++) {
    abort = new AbortController();
    assert.deepEqual(await s.updates.check(abort.signal), []);
    assert.equal(s.asked.length, 2 * (i + 1));
    assert.equal(await check(s.updates), false); // not at once
    assert.equal(s.asked.length, 2 * (i + 1));
    s.time.now += 3601;
  }
  s.site.whole = text;
  assert.equal(await check(s.updates), true);
});

test("a timetable that begins today waits until last night's trains are in", async (t) => {
  const starts = newer((b) => { longer(b); for (const d of Object.keys(b.index.dates)) if (d < "20270106") delete b.index.dates[d]; b.index.firstDate = "20270106"; });
  const s = setup(t, { whole: starts, now: Date.parse("2027-01-06T08:30:00Z") / 1000 }); // 0:30 AM in California
  assert.equal(await check(s.updates), false);
  assert.equal(s.asked.length, 1);
  s.time.now = Date.parse("2027-01-06T12:01:00Z") / 1000;
  assert.equal(await check(s.updates), true);
});

test("checks two seconds after the times are there, on a short visit too, and never in the background", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const listeners: (() => void)[] = [];
  const page = { hidden: false, addEventListener: (_: string, f: () => void) => void listeners.push(f) };
  const real = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  t.after(() => (real ? Object.defineProperty(globalThis, "document", real) : delete (globalThis as Json).document));
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const signals: AbortSignal[] = [];
  const got: Json[] = [];
  let shown: () => void = () => {};
  keepUpdated({ check: async (signal) => (signals.push(signal), ["bart"]) }, () => new Promise<void>((r) => (shown = r)), (systems) => got.push(systems));
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(signals.length, 0); // no times yet
  shown();
  await settle();
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual([signals.length, got], [1, [["bart"]]]);
  page.hidden = true;
  listeners[0]!();
  assert.equal(signals[0]!.aborted, true);
  t.mock.timers.tick(3_600_000);
  await settle();
  assert.equal(signals.length, 1);
  // Back, and the times are slow: not waited for any longer than six seconds.
  page.hidden = false;
  listeners[0]!();
  t.mock.timers.tick(6000);
  await settle();
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(signals.length, 2);
  assert.equal(signals[1]!.aborted, false);
});

test("a saved timetable that stopped the app is deleted unread at the next start", async (t) => {
  const reading = "timetable-reading:caltrain";
  const s = setup(t, { saved: new Map([["caltrain", `${NOW}\n${newer(longer)}`]]), memory: new Map([[reading, "1"]]) });
  assert.equal(await buildOf(s.updates), packedIndex.build);
  assert.deepEqual([s.saved.size, s.memory.has(reading)], [0, false]);
  // Perhaps the app was only closed at that moment: fetched again, and from then on read as ever.
  assert.equal(await check(s.updates), true);
  for (let i = 0; i < 3; i++) assert.equal(await buildOf(s.open()), "aaaaaaaaaaaa");
  assert.equal(s.asked.length, 2);
  assert.equal(s.memory.has(reading), false);
});

test("the mark stands while a saved timetable is read, and not after", async (t) => {
  const memory = new Map<string, string>();
  let during: boolean | undefined;
  const s = setup(t, { memory });
  const u = createUpdates({ site: SITE, systems: ["caltrain"], now: () => NOW, saved: { read: async () => ((during = memory.has("timetable-reading:caltrain")), undefined), write: async () => {}, remove: async () => {} }, memory: { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) }, fetch: async (i) => new Response(data(String(i).slice("./bayarea/".length))) });
  await buildOf(u);
  assert.deepEqual([during, memory.has("timetable-reading:caltrain")], [true, false]);
  void s;
});

test("a bomb that was saved by an earlier version is refused quickly, or not read at all if the app has a later one", async (t) => {
  const bomb = (when: number) => newer((b) => {
    longer(b);
    b.index.generatedAt = new Date(when * 1000).toISOString();
    b.index.dates["20270210"] = Array(50_000).fill(0);
    Object.values<Json>(first(b).services)[0][0][1] = Array(1_000_000).fill(0);
  });
  for (const when of [NOW - DAY, Date.parse("2026-12-01T00:00:00Z") / 1000]) {
    const s = setup(t, { saved: new Map([["caltrain", `${NOW}\n${bomb(when)}`]]) });
    const began = performance.now();
    assert.equal(await buildOf(s.updates), packedIndex.build);
    assert.ok(performance.now() - began < 1000);
    assert.equal(s.saved.size, 0);
  }
});

test("NJ Transit's timetable has the same limits", async () => {
  const { read, stations } = frozen("njt");
  const now = NOW;
  const make = (change: (b: Json) => void = () => {}) => {
    const b = JSON.parse(appFiles("njt", read, stations)["whole.json"]!);
    change(b);
    return b;
  };
  assert.equal((await checkWhole(make(), "njt", now)).stations.length, 3);
  for (const change of [
    (b: Json) => (b.index.dates["20270125"] = Array(50_000).fill(1)),
    (b: Json) => (b.index.dates["20270125"] = [1, 1]),
    (b: Json) => (b.files["107"].services[77] = Array(3000).fill([1, 0, 0, "1"])),
  ]) await assert.rejects(checkWhole(make(change), "njt", now), /service|trains/);
});

test("what is not a train counts as a difference too", async (t) => {
  for (const change of [
    (b: Json) => (b.index.maxMinutes += 1),
    (b: Json) => (b.index.names["70011"] = "Elsewhere"),
    (b: Json) => (b.index.ends["70011"] = 1),
    (b: Json) => b.index.terminals.pop(),
    (b: Json) => (b.index.later = "a field that nobody knows yet"),
    (b: Json) => (b.stations[0].name = "Elsewhere"),
  ]) assert.equal(await check(setup(t, { whole: newer((b) => (REST(b), change(b))) }).updates), true, String(change));
});

test("a small file that is too much, or not one, is refused without fetching the timetable", async (t) => {
  const good = newest(newer(longer));
  assert.equal(await check(setup(t, { index: good }).updates), true);
  for (const change of [
    (b: Json) => (b.stations = "x"), (b: Json) => (b.rest = "0".repeat(17)), (b: Json) => (b.services[0] = "A".repeat(16)), (b: Json) => delete b.rest,
    (b: Json) => (b.dates["20270110"] = Array.from({ length: 41 }, (_, i) => i)), (b: Json) => (b.dates["20270110"] = ["0"]), (b: Json) => (b.dates.x = [0]),
    (b: Json) => { for (let i = 0; i < 101; i++) b.services[i] = "0".repeat(16); },
    (b: Json) => (b.pad = "x".repeat(60_000)),
  ]) {
    const body = JSON.parse(good);
    change(body);
    const s = setup(t, { index: JSON.stringify(body) });
    assert.equal(await check(s.updates), false);
    assert.equal(s.asked.length, 1, String(change));
  }
});

for (const system of ["bart", "caltrain", "muni", "njt"] as const) {
  const own = frozen(system);
  test(`the site is always right: ${system}'s own older build repairs a mistake, once, with the app open, reopened or updated`, async (t) => {
    const folder = system === "njt" ? "njt/" : `bayarea/${system}/`;
    const good = appFiles(system, own.read, own.stations);
    // The same build ID and trains, but an end far away, the later date, and no trains after today's.
    const body = JSON.parse(good["whole.json"]!);
    const some = Object.keys(body.index.dates).find((d) => d > "20270110")!;
    for (let at = Date.UTC(2026, 11, 28); at <= Date.UTC(2028, 0, 20); at += DAY * 1000) body.index.dates[new Date(at).toISOString().slice(0, 10).replaceAll("-", "")] = body.index.dates[some];
    body.index.lastDate = "20280120";
    body.index.generatedAt = new Date((NOW + DAY / 2) * 1000).toISOString();
    const bad = appFiles(system, (n) => (n === "index.json" ? body.index : body.files[n.slice(9, -5)]), body.stations);
    for (const way of ["open", "reopened", "updated"]) {
      let [onSite, now, asked] = [bad, NOW, 0];
      const [saved, memory] = [new Map<string, string>(), new Map<string, string>()];
      let inApp = own.read;
      const get = (async (url: string) => {
        if (url.startsWith(SITE)) return asked++, new Response(onSite[url.slice(`${SITE}/${folder}`.length)]);
        if (url === "./stations.json") return new Response(JSON.stringify({ version: 1, stations: own.stations }));
        const name = url.slice(2 + folder.length);
        return new Response(name === "newest.json" ? good[name] : JSON.stringify(inApp(name)));
      }) as typeof fetch;
      const open = () => createUpdates({ site: SITE, systems: [system], now: () => now, fetch: get, saved: { read: async (x) => saved.get(x), write: async (x, y) => void saved.set(x, y), remove: async (x) => void saved.delete(x) }, memory: { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) } });
      const end = async (u: { fetch: typeof fetch }) => ((await (await u.fetch(`./${folder}index.json`)).json()) as Json).lastDate;
      let u = open();
      assert.equal(await check(u), true, "the mistake is taken");
      assert.equal(await end(u), "20280120");
      now += DAY + 60;
      onSite = good;
      if (way !== "open") {
        // A new version of the app brings the same old files, or those of a build in between.
        if (way === "updated") inApp = (name) => ({ ...own.read(name), build: "betweenbuild" });
        u = open();
      }
      assert.equal(await check(u), true, way);
      assert.equal(await end(u), own.read("index.json").lastDate);
      assert.equal(asked, 4);
      // From then on the small file only, whether it starts with the saved one or not.
      for (let i = 1; i <= 4; i++) {
        now += DAY + 60;
        u = open();
        assert.equal(await check(u), false);
        assert.equal(await end(u), own.read("index.json").lastDate);
        assert.equal(asked, 4 + i);
      }
    }
  });
}

test("a site that is behind the app is followed once per version of the app, without going back and forth", async (t) => {
  const s = setup(t, { whole: newer((b) => (longer(b), (b.index.generatedAt = "2026-12-20T00:00:00Z"))) });
  assert.equal(await check(s.updates), true);
  for (let i = 1; i <= 3; i++) {
    s.time.now += DAY + 60;
    const u = s.open();
    assert.equal(await buildOf(u), "aaaaaaaaaaaa");
    assert.equal(await check(u), false);
    assert.equal(s.asked.length, 2 + i);
  }
});

test("changed trains are fetched however long the timetable in use still lasts, and so is a right end that is earlier", async (t) => {
  // 33 days before the end of the one inside the app.
  const now = Date.parse("2026-12-29T17:00:00Z") / 1000;
  const site = (change: (b: Json) => void) => setup(t, { now, whole: newer((b) => (REST(b), (b.index.generatedAt = "2026-12-29T09:00:00Z"), change(b))) });
  assert.equal(await check(site(() => {}).updates), false); // the same
  assert.equal(await check(site(longer).updates), false); // the same for longer
  assert.equal(await check(site((b) => (b.index.dates["20270120"] = [1])).updates), true);
  assert.equal(await check(site((b) => (longer(b), (b.index.dates["20270120"] = [1]))).updates), true);
  const earlier = (b: Json) => { for (const d of Object.keys(b.index.dates)) if (d > "20270125") delete b.index.dates[d]; b.index.lastDate = "20270125"; };
  assert.equal(await check(site(earlier).updates), true);
});

test("the summary has everything a rider would see differently, and not the order or the numbers in the files", () => {
  const texts = (system: TimetableSystem, change: (b: Json) => void = () => {}) => {
    const { read, stations } = frozen(system);
    const body = JSON.parse(appFiles(system, read, stations)["whole.json"]!);
    change(body);
    return createHash("sha256").update(JSON.stringify(textsOf(body))).digest("hex");
  };
  const rowsOf = (b: Json, n = 0): Json[] => Object.values<Json>(Object.values<Json>(b.files)[n].services)[0];
  const both: [string, (b: Json) => void][] = [
    ["a station's latitude", (b) => (b.stations[0].lat += 0.001)], ["its longitude", (b) => (b.stations[0].lon += 0.001)], ["its name", (b) => (b.stations[0].name += "x")],
    ["its lines", (b) => b.stations[0].routes.push("X")], ["its place", (b) => (b.stations[0].complex = "x")],
    ["one train fewer", (b) => rowsOf(b).pop()], ["a line's color", (b) => (b.index.routes[0].color = "123456")],
  ];
  const bayArea: typeof both = [
    ["a time", (b) => (rowsOf(b)[0][1][0] += 1)], ["a trip's number", (b) => (rowsOf(b)[0][2] = rowsOf(b)[0][1].map(() => 7))],
    ...["line", "destination", "direction", "stop", "end", "origin"].map((what, i): (typeof both)[number] => [what, (b) => {
      const group = Object.values<Json>(b.files)[0].groups[rowsOf(b)[0][0]];
      group[i] = group[i] ? 0 : 1;
    }]),
  ];
  const njt: typeof both = [["a time", (b) => (rowsOf(b)[0][0] += 60)], ["a destination", (b) => (rowsOf(b)[0][2] ^= 1)], ["a train's number", (b) => (rowsOf(b)[0][3] = "9")]];
  for (const [system, cases] of [["caltrain", [...both, ...bayArea]], ["njt", [...both, ...njt]]] as const) {
    const before = texts(system);
    for (const [what, change] of cases) assert.notEqual(texts(system, change), before, `${system}: ${what}`);
    // The same trains, all at one station or all at another.
    const only = (n: number) => (b: Json) => {
      const file = Object.values<Json>(b.files)[0];
      Object.keys(b.files).forEach((id, i) => (b.files[id] = i === n ? file : { ...file, services: {} }));
    };
    assert.notEqual(texts(system, only(0)), texts(system, only(1)), `${system}: which station a train is at`);
    const reorder = (b: Json) => {
      b.stations.reverse();
      for (const f of Object.values<Json>(b.files)) for (const rows of Object.values<Json[]>(f.services)) rows.reverse();
    };
    assert.equal(texts(system, reorder), before, system);
  }
});
