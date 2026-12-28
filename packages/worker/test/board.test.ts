/** /v1/board, from the address to the answer, with pretend operators. Times in feeds and NJ Transit's and Muni's timetables are MADE UP; BART's feed is a real one. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fixture, load, madeUpFeed, SAMPLE_TIME as T } from "../../bayarea/test/helpers.ts";
import { loadMuni } from "../../bayarea/test/made-up-muni.ts";
import { item, NOON, server, TIMETABLE } from "../../njt/test/live-helpers.ts";
import { feed } from "../../providers/test/feeds.ts";
import { createApp, createBoards } from "../src/app.ts";
import { makeBoard, type Found, type StationBoardAnswer } from "../src/board.ts";
import { createRefusals } from "../src/clients.ts";
import { createHeldFeeds } from "../src/held-feeds.ts";
import { createSharedObject, SHARED, type ObjectNamespace } from "../src/shared.ts";
import { createSystems, type Env } from "../src/systems.ts";
import type { Departure, Station, StationId, StationResult } from "@train-time/shared";

const NJT_LOGIN = { NJT_USERNAME: "rider", NJT_PASSWORD: "secret" };
const FILES = { TIMETABLE_URL: "https://app.example/njt", BAYAREA_TIMETABLE_URL: "https://app.example/bayarea" };
const PATH_FEED = readFileSync(new URL("../../providers/test/fixtures/ridepath.json", import.meta.url), "utf8");

interface Options {
  /** A feed, or the status of a failure. */
  subway?: (name: string) => Uint8Array<ArrayBuffer> | number;
  systems?: typeof SHARED;
  /** What every object has in its storage at first. */
  stored?: Record<string, unknown>;
  /** What each call to an operator waits for. */
  before?: () => Promise<void>;
}

function setup(now: number, secrets: Partial<Env> = {}, { subway = () => feed(now), systems = SHARED, stored = {}, before }: Options = {}) {
  const state = { now: now + 0.5, isDown: false };
  const calls: string[] = [];
  const objects: string[] = [];
  const bodies: string[] = [];
  const logged: unknown[] = [];
  const api = server(() => [item()]);
  const upstream: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "app.example") {
      const path = url.pathname.split("/").slice(2).join("/");
      const file = url.pathname.startsWith("/njt/") ? TIMETABLE[path as keyof typeof TIMETABLE] : await (path.startsWith("muni/") ? loadMuni : load)(path, undefined!, { reload: false });
      return file ? Response.json(file) : new Response(null, { status: 404 });
    }
    const name = url.pathname.split("%2Fgtfs")[1];
    calls.push(name !== undefined ? `subway${name}` : url.host);
    await before?.();
    if (url.host === "upstream.example") return new Response();
    if (state.isDown) return new Response(null, { status: 500 });
    if (name !== undefined) {
      const reply = subway(name);
      return typeof reply === "number" ? new Response(null, { status: reply }) : new Response(reply);
    }
    if (url.host === "api.bart.gov") return new Response(new Uint8Array(fixture("bart-tripupdate.pb")));
    if (url.host === "api.511.org") return new Response(madeUpFeed(Math.floor(state.now), []));
    if (url.host.includes("panynj")) return new Response(PATH_FEED);
    return api.fetch(input, init);
  };
  const clock = () => state.now;
  const log = (entry: unknown) => void logged.push(entry);
  const SharedSystem = createSharedObject(systems, upstream, clock, log, () => createBoards({ fetch: upstream, now: clock, log }));
  const running = new Map<string, InstanceType<typeof SharedSystem>>();
  const SHARED_SYSTEM: ObjectNamespace = {
    idFromName: (name) => name,
    get(id) {
      const name = id as string;
      const saved = new Map<string, unknown>(Object.entries(stored));
      const object = running.get(name) ?? new SharedSystem({ storage: { get: async (key) => saved.get(key), put: async (key, value) => void saved.set(key, value) } }, env);
      running.set(name, object);
      return {
        fetch: (url, init) => {
          objects.push(name);
          bodies.push(String(init?.body));
          return object.fetch(new Request(url, init));
        },
      };
    },
  };
  const env: Env = { BOARDS: "on", ALLOWED_ORIGINS: "https://app.example", PATH_LIVE: "on", ...FILES, ...secrets, SHARED_SYSTEM };
  const app = createApp({ now: clock, log, fetch: () => assert.fail("only the objects make calls") });
  const get = (query: string, headers: Record<string, string> = {}, path = "/v1/board", use = env) =>
    app(new Request(`https://w.example${path}?${query}`, { headers: { "CF-Connecting-IP": "192.0.2.1", ...headers } }), use);
  const ask = async (query: string, headers?: Record<string, string>) => {
    const response = await get(query, headers);
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return JSON.parse(text) as StationBoardAnswer;
  };
  return { state, calls, objects, bodies, logged, env, get, ask };
}

test("the subway: rows with colors, live and scheduled times, a rerouted train, and one direction alone", async () => {
  const { ask, objects, calls } = setup(NOON, {}, { subway: (name) => feed(NOON - 10, name === "-l" ? [
    { route: "L", assigned: true, stops: [["L06N", NOON + 120], ["L01N", NOON + 600]] },
    { route: "L", stops: [["L06N", NOON + 500], ["L01N", NOON + 900]] },
    { route: "L", assigned: true, stops: [["L06S", NOON + 300], ["L29S", NOON + 1900]] },
  ] : name === "-g" ? [{ route: "G", id: "rerouted", assigned: true, stops: [["L06S", NOON + 200], ["L29S", NOON + 1700]] }] : []) });
  const board = await ask("stations=subway:L06");
  assert.deepEqual(board, {
    v: 1, at: NOON, status: "ok", dataAt: NOON - 10, oldAt: NOON + 110, until: NOON + 200,
    rows: [
      { system: "subway", line: "L", color: "7C858C", textColor: "FFFFFF", to: "8 Av", direction: "West Side", times: [{ at: NOON + 120, live: true }, { at: NOON + 500, live: false }] },
      { system: "subway", line: "G", color: "799534", textColor: "FFFFFF", to: "Canarsie-Rockaway Pkwy", direction: "Southbound", times: [{ at: NOON + 200, live: true }] },
      { system: "subway", line: "L", color: "7C858C", textColor: "FFFFFF", to: "Canarsie-Rockaway Pkwy", direction: "Brooklyn", times: [{ at: NOON + 300, live: true }] },
    ],
  });
  assert.deepEqual((await ask("stations=subway:L06&direction=Brooklyn")).rows, [board.rows[2]]);
  // One call to one object for each answer, and the feeds are fetched once.
  assert.deepEqual([objects, calls.length], [["boards:nynj", "boards:nynj"], 8]);
});

test("a feed that fails: unavailable if it is the station's own, otherwise a flag", async () => {
  const trips = [{ route: "L", assigned: true, stops: [["L06N", NOON + 120], ["L01N", NOON + 600]] as [string, number][] }];
  const own = setup(NOON, {}, { subway: (name) => (name === "-l" ? 500 : feed(NOON)) });
  assert.deepEqual(await own.ask("stations=subway:L06"), { v: 1, at: NOON, status: "unavailable", rows: [] });
  const other = setup(NOON, {}, { subway: (name) => (name === "-g" ? 500 : feed(NOON, name === "-l" ? trips : [])) });
  const { status, otherLines, rows } = await other.ask("stations=subway:L06");
  assert.deepEqual([status, otherLines, rows.length], ["ok", true, 1]);
});

test("NJ Transit: live with a login, else the timetable, which only widgets get from the Worker", async () => {
  const live = await setup(NOON, NJT_LOGIN).ask("stations=njt:105");
  assert.deepEqual([live.status, live.dataAt, live.rows[0]!.line, live.rows[0]!.times[0]], ["ok", NOON, "NEC", { at: NOON + 1800, live: true, track: "4" }]);
  const { ask, get, calls } = setup(NOON);
  const board = await ask("stations=njt:105");
  assert.ok(board.rows.length && board.rows.every((row) => row.times.every((time) => !time.live)));
  assert.deepEqual([board.status, board.dataAt, board.oldAt, calls], ["ok", undefined, undefined, []]);
  // The app has the timetable itself.
  assert.match(await (await get("stations=njt:105", {}, "/v1/departures")).text(), /not_configured/);
});

test("the Bay Area: live or the timetable, and an off switch that also holds here", async () => {
  const { ask, calls } = setup(T, { API_511_KEY: "made-up-key", MUNI_LIVE: "off" });
  const board = await ask("stations=bart:EMBR,muni:1001");
  assert.deepEqual([...new Set(board.rows.map(({ system }) => system))].sort(), ["bart", "muni"]);
  assert.ok(board.rows.some(({ system, times }) => system === "bart" && times[0]!.live));
  assert.ok(board.rows.every(({ system, times }) => system === "bart" || times.every(({ live }) => !live)));
  assert.deepEqual(calls, ["api.bart.gov"]);
  const off = setup(T);
  assert.equal((await off.ask("stations=caltrain:palo_alto")).status, "ok");
  assert.deepEqual(off.calls, []);
});

test("the app's own board has the same first times", async () => {
  const { ask, get } = setup(T);
  const board = await ask("stations=bart:EMBR");
  const { results } = await (await get("stations=bart:EMBR", {}, "/v1/departures")).json() as { results: Extract<StationResult, { status: "ok" }>[] };
  const { departures } = results[0]!;
  assert.ok(board.rows.length > 2);
  for (const { line, to, times } of board.rows) {
    const own = departures.filter((d) => d.route === line && d.destination === to && d.departsAt >= T - 30);
    assert.deepEqual(times, own.filter((d, i) => i < 3 || d.departsAt <= T + 3600).slice(0, 12).map((d) => ({ at: d.departsAt, live: d.source === "live" })), `${line} ${to}`);
  }
});

test("a row has the trains of an hour, but at least three, and says how far it goes", () => {
  const every = (route: string, seconds: number) => Array.from({ length: 30 }, (_, i) => departure(route, NOON + 60 + seconds * i));
  const { rows, until } = makeBoard([found("bart", { departures: [...every("Red", 1500), ...every("Blue", 600), ...every("Green", 120)] })], NOON);
  assert.deepEqual(rows.map(({ line, times }) => [line, times.length]), [["Blue", 6], ["Green", 12], ["Red", 3]]);
  // The first row to run out, whatever the others still have.
  assert.equal(until, NOON + 60 + 120 * 11);
});

test("rows with equal times always come in the same order", () => {
  const trains = ["Red", "Blue", "Green"].map((route) => departure(route, NOON + 60));
  const order = (departures: Departure[]) => makeBoard([found("bart", { departures })], NOON).rows.map(({ line }) => line);
  assert.deepEqual([order(trains), order(trains.toReversed())], [["Blue", "Green", "Red"], ["Blue", "Green", "Red"]]);
});

test("a request without an Origin is let in, as Android's own requests have none", async () => {
  const { get } = setup(NOON);
  const own = await get("stations=sgrail:NS24");
  assert.deepEqual([own.status, own.headers.get("Access-Control-Allow-Origin"), own.headers.get("Cache-Control")], [200, null, "no-store"]);
});

test("stations without times, unknown ones and operators that fail are told apart", async () => {
  const { ask } = setup(NOON, { PATH_LIVE: "off" });
  const status = async (stations: string) => (await ask(`stations=${stations}`)).status;
  assert.deepEqual([await status("path:NWK"), await status("sgrail:NS24"), await status("sgbus:83139"), await status("subway:NOPE"), await status("njt:0")], ["unsupported", "unsupported", "unsupported", "unknown", "unknown"]);
  const down = setup(NOON);
  down.state.isDown = true;
  assert.equal((await down.ask("stations=path:NWK")).status, "unavailable");
});

test("bad requests are refused before an object is asked", async () => {
  const { get, objects } = setup(NOON);
  const seven = Array(7).fill("path:NWK").join();
  for (const [query, error] of [["", "missing_stations"], ["stations=", "missing_stations"], ["stations=path:NWK,", "missing_stations"], [`stations=${seven}`, "too_many_stations"],
    [`stations=path:${"x".repeat(300)}`, "too_many_stations"], ["stations=nope:1", "not_one_place"], ["stations=constructor:1", "not_one_place"], ["stations=path:NWK,bart:EMBR", "not_one_place"],
    ["stations=path:NWK&direction=", "bad_direction"], [`stations=path:NWK&direction=${"x".repeat(61)}`, "bad_direction"]] as const) {
    const response = await get(query);
    assert.deepEqual([response.status, await response.json()], [400, { error }], query);
  }
  assert.equal((await get("stations=path:NWK", { Origin: "https://evil.example" })).status, 403);
  assert.equal((await get("stations=path:NWK", { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.deepEqual(objects, []);
});

test("without an answer from the object the phone is told to try again, and its address is not passed on", async () => {
  const { get, env, bodies, ask } = setup(NOON);
  for (const SHARED_SYSTEM of [undefined, { idFromName: () => 0, get: () => ({ fetch: async () => { throw new Error("exceeded CPU"); } }) }, { idFromName: () => 0, get: () => ({ fetch: async () => new Response("broken", { status: 500 }) }) }]) {
    const response = await get("stations=path:NWK", {}, "/v1/board", { ...env, SHARED_SYSTEM });
    assert.deepEqual([response.status, response.headers.get("Retry-After"), await response.json()], [503, "30", { error: "try_again" }]);
  }
  await ask("stations=path:NWK");
  assert.match(bodies[0]!, /^[0-9a-f]{64}$/);
});

test("widgets have limits of their own, and the app goes on", async () => {
  const { state, get, objects } = setup(NOON);
  const statuses = async (n: number, address: (i: number) => string) => {
    const all = [];
    for (let i = 0; i < n; i++) all.push((await get("stations=sgrail:NS24", { "CF-Connecting-IP": address(i) })).status);
    return [all.filter((s) => s === 200).length, all.filter((s) => s === 429).length];
  };
  assert.deepEqual(await statuses(40, () => "192.0.2.1"), [30, 10]);
  assert.equal(objects.length, 30);
  assert.equal((await get("stations=sgrail:NS24", {}, "/v1/departures")).status, 200);
  // One client's day: refused by the object, for an hour.
  for (let minute = 0; minute < 40; minute++) { state.now += 60; await statuses(30, () => "192.0.2.1"); }
  const refused = await get("stations=sgrail:NS24");
  state.now += 60;
  assert.deepEqual([(await get("stations=sgrail:NS24")).headers.get("Retry-After"), refused.status], ["3120", 429]);
  assert.equal((await get("stations=sgrail:NS24", { "CF-Connecting-IP": "192.0.2.2" })).status, 200);
  // Everybody's day: 1,000 of the first client, one, and 8,999 more.
  assert.deepEqual(await statuses(9_010, (i) => `198.51.${100 + (i >> 8)}.${i & 255}`), [8_999, 11]);
  assert.equal((await get("stations=sgrail:NS24", {}, "/v1/departures")).status, 200);
});

test("calls to an operator for widgets end when a third of the key's day is left, and a person's app and widget count as one client", async () => {
  // A provider that makes a call for each answer.
  const systems: typeof SHARED = { njt: { ...SHARED.njt!, maxDailyCalls: 90, maxDailyCallsPerClient: 40, create: () => ({
    system: "njt",
    async departures(stations, ctx) {
      await ctx.fetch("https://upstream.example/").catch(() => {});
      return stations.map(({ id }) => ({ stationId: id, status: "error", error: "upstream_unavailable" }));
    },
  }) } };
  const { state, calls, get } = setup(NOON, NJT_LOGIN, { systems, stored: { "client secret": "a".repeat(32) } });
  const count = async (n: number, client: string, path?: string) => {
    state.now += 60;
    const before = calls.length;
    for (let i = 0; i < n; i++) assert.equal((await get("stations=njt:105", { "CF-Connecting-IP": client }, path)).status, 200);
    return calls.length - before;
  };
  const APP = "/v1/departures";
  assert.equal(await count(30, "192.0.2.1"), 20); // half of the client's
  assert.equal(await count(30, "192.0.2.1", APP), 20); // the rest is there for the app
  assert.deepEqual([await count(30, "192.0.2.2"), await count(5, "192.0.2.3")], [20, 0]); // 60 of 90
  assert.equal(await count(40, "192.0.2.4", APP), 30);
});

test("a refusal by the object is remembered until it ends, so that it costs one object call", async () => {
  const { state, get, objects } = setup(NOON);
  const all = async (n: number, address: (i: number) => string) => { for (let i = 0; i < n; i++) await get("stations=sgrail:NS24", { "CF-Connecting-IP": address(i) }); };
  for (let minute = 0; minute < 40; minute++) { state.now += 60; await all(30, () => "192.0.2.1"); }
  assert.equal(objects.length, 1_001);
  await all(12_000, (i) => `198.51.${100 + (i >> 8)}.${i & 255}`);
  assert.equal(objects.length, 10_002); // 10,000 answers, and one refusal each for the client and the region
  // Another region goes on.
  assert.equal((await get("stations=sgrail:NS24", { "CF-Connecting-IP": "192.0.2.9" })).status, 429);
  assert.equal((await get("stations=path:NWK", { "CF-Connecting-IP": "192.0.2.9" })).status, 200);
  state.now += 86_400;
  assert.equal((await get("stations=sgrail:NS24")).status, 200);
});

test("refusals that have ended make room for new ones", () => {
  let now = 0;
  const { left, add } = createRefusals(() => now, 2);
  add("a", 10); add("b", 20); add("c", 30);
  assert.deepEqual([left("a"), left("b"), left("c")], [10, 20, 0]);
  now = 10.5;
  add("c", 30);
  assert.deepEqual([left("a"), left("b"), left("c")], [0, 10, 30]);
});

test("a refused widget does not hold back the app's requests to 511.org", async () => {
  // Widgets have had their two thirds of the day's 1,600.
  const { state, calls, get } = setup(T, { API_511_KEY: "made-up-key", MUNI_LIVE: "on" }, { stored: { "muni:calls": { period: "20261227", used: 1_067 } } });
  let board = 0;
  for (let t = 0; t < 1_800; t += 5) {
    state.now = T + t + 0.5;
    if ((await get("stations=muni:1001", { "CF-Connecting-IP": "192.0.2.2" })).status === 200) board++;
    if (t % 100 === 5) await get("stations=muni:1001", {}, "/v1/departures");
  }
  // With each second question of the app's, which are 100 s apart, as without widgets. Their own tries may not use up the hour's 30 either.
  assert.deepEqual([board, calls.filter((host) => host === "api.511.org").length], [360, 9]);
});

test("switched off, nothing is asked, and the app goes on", async () => {
  const { get, env, objects } = setup(T);
  for (const BOARDS of [undefined, "off", "true"]) {
    const response = await get("stations=bart:EMBR", {}, "/v1/board", { ...env, BOARDS });
    assert.deepEqual([response.status, response.headers.get("Retry-After"), await response.json()], [503, "3600", { error: "switched_off" }]);
  }
  assert.deepEqual(objects, []);
  assert.equal((await get("stations=bart:EMBR", {}, "/v1/departures", { ...env, BOARDS: "off" })).status, 200);
});

test("many boards at once read the feeds once, and more than fifty are told to try again", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { get, calls } = setup(NOON, {}, { subway: () => feed(NOON - 10), before: () => held });
  const many = Array.from({ length: 60 }, (_, i) => get("stations=subway:L06", { "CF-Connecting-IP": `192.0.2.${i}` }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  const statuses = (await Promise.all(many)).map(({ status }) => status);
  assert.deepEqual([statuses.filter((s) => s === 200).length, statuses.filter((s) => s === 503).length, calls.length], [50, 10, 8]);
  // They are no longer in work.
  assert.equal((await get("stations=subway:L06")).status, 200);
});

test("a read feed is shared for 20 s, and longer while upstream gives the same copy", async () => {
  let now = NOON;
  let copy = NOON;
  let isDown = false;
  const asked: (number | undefined)[] = [];
  const heldFeeds = createHeldFeeds(() => now, 20);
  const notes: number[] = [];
  const answer = () => heldFeeds(async (_, newerThan) => {
    asked.push(newerThan);
    return isDown ? new Response(null, { status: 503 }) : new Response(feed(copy), { headers: { "Received-At": String(copy * 1000) } });
  }, (at) => notes.push(at));
  const load = (loader = answer(), again = "") => loader(`https://feeds.example/x${again}`, undefined!);
  const [first, second] = await Promise.all([load(), load()]);
  assert.deepEqual([first === second, asked.length, notes], [true, 1, [NOON, NOON]]);
  now += 19;
  assert.equal(await load(), first);
  assert.equal(asked.length, 1);
  now += 1;
  assert.equal(await load(), first); // asked, and it was the same copy
  assert.equal(asked.length, 2);
  isDown = true;
  await assert.rejects(load());
  isDown = false;
  assert.equal(await load(), first);
  // One answer wants a newer copy than it had. Another that had the older one then gets that too.
  [now, copy] = [NOON + 30, NOON + 30];
  const [one, other] = [answer(), answer()];
  const old = await load(one);
  await load(other);
  now += 5;
  copy += 5;
  const newer = await load(one, "?again=1");
  assert.deepEqual([newer !== old, newer.timestamp, asked.at(-1)], [true, copy, NOON + 30]);
  const before = asked.length;
  assert.equal(await load(other, "?again=1"), newer);
  assert.equal(asked.length, before);
});

const departure = (route: string, at: number, more: Partial<Departure> = {}): Departure => ({ route, destination: "Trenton", departsAt: at, source: "live", ...more });
const found = (system: Station["system"], result: Partial<Extract<StationResult, { status: "ok" }>> | "upstream_unavailable" | "not_configured", routes: string[] = []): Found => {
  const id = `${system}:1` as StationId;
  return {
    station: { id, system, name: id, lat: 0, lon: 0, routes },
    result: typeof result === "string" ? { stationId: id, status: "error", error: result } : { stationId: id, status: "ok", feedUpdatedAt: NOON, departures: [], ...result },
  };
};

test("cancelled and delayed trains are marked, and a passed one is left out", () => {
  const { rows } = makeBoard([found("njt", { departures: [
    departure("NEC", NOON - 300, { overdue: true }), departure("NEC", NOON + 60, { cancelled: true }), departure("NEC", NOON + 600), departure("RV", NOON - 40), departure("ME", NOON + 50, { cancelled: true }),
  ] })], NOON);
  assert.deepEqual(rows.map(({ line, times }) => [line, times]), [
    ["NEC", [{ at: NOON - 300, live: true, state: "delayed" }, { at: NOON + 60, live: true, state: "cancelled" }, { at: NOON + 600, live: true }]],
    ["ME", [{ at: NOON + 50, live: true, state: "cancelled" }]],
  ]);
});

test("track and crowding belong to one train, not to the row", () => {
  const { rows } = makeBoard([found("njt", { departures: [
    departure("NEC", NOON + 60, { cancelled: true, track: "9" }), departure("NEC", NOON + 600, { track: "4", load: "seats" }), departure("NEC", NOON + 1200),
  ] })], NOON);
  assert.deepEqual(rows[0]!.times, [
    { at: NOON + 60, live: true, state: "cancelled", track: "9" }, { at: NOON + 600, live: true, track: "4", load: "seats" }, { at: NOON + 1200, live: true },
  ]);
  assert.deepEqual(Object.keys(rows[0]!).filter((key) => key === "track" || key === "load"), []);
});

test("the end of the promise is a running train that is still to come", () => {
  const until = (...departures: Departure[]) => makeBoard([found("njt", { departures })], NOON).until;
  assert.equal(until(departure("NEC", NOON + 60), departure("NEC", NOON + 300), departure("NEC", NOON + 480, { cancelled: true })), NOON + 300);
  // A row with only a late or a cancelled train says nothing, but the others do.
  const late = departure("RV", NOON - 300, { overdue: true });
  assert.equal(until(late), undefined);
  assert.equal(until(late, departure("ME", NOON + 50, { cancelled: true }), departure("NEC", NOON + 900)), NOON + 900);
  assert.equal(until(late, departure("RV", NOON + 700)), NOON + 700);
});

test("a row says which part of a large station it leaves from, as the app does", async () => {
  const { ask } = setup(NOON, {}, { subway: (name) => feed(NOON, name === "-ace" ? [{ route: "A", assigned: true, stops: [["A27N", NOON + 120], ["A02N", NOON + 1600]] }]
    : name === "" ? [{ route: "1", assigned: true, stops: [["127N", NOON + 180], ["101N", NOON + 1900]] }] : []) });
  const from = async (query: string) => (await ask(query)).rows.map((row) => [row.line, row.from]);
  assert.deepEqual(await from("stations=subway:127,subway:725,subway:902,subway:A27,subway:R16"), [["A", "Port Authority"], ["1", undefined]]);
  // One part alone is the place.
  assert.deepEqual(await from("stations=subway:A27"), [["A", undefined]]);
  const part = (id: StationId, name: string) => ({ station: { id, system: "njt" as const, name, lat: 0, lon: 0, routes: [], complex: "njt:secaucus" },
    result: { stationId: id, status: "ok" as const, feedUpdatedAt: NOON, departures: [departure("NEC", NOON + 60, { destination: name })] } });
  assert.deepEqual(makeBoard([part("njt:38174", "Secaucus Lower Level"), part("njt:38187", "Secaucus Upper Level")], NOON).rows.map((row) => row.from), ["Lower Level", "Upper Level"]);
  // Where the Worker does not know the names, it says nothing.
  assert.deepEqual(makeBoard([part("njt:1", "njt:1"), part("njt:2", "njt:2")], NOON).rows.map((row) => row.from), [undefined, undefined]);
  const systems = createSystems({ TIMETABLE_URL: "x" }, { client: "", forWidget: true, report: () => {} });
  assert.deepEqual(["njt:38174", "njt:38187"].map((id) => systems.find(({ system }) => system === "njt")!.station(id as StationId)!.name), ["Secaucus Lower Level", "Secaucus Upper Level"]);
});

test("a station of the place that no longer exists or is not set up makes the answer partly", async () => {
  const { ask } = setup(T);
  const { status, missing, rows } = await ask("stations=bart:EMBR,bart:GONE");
  assert.deepEqual([status, missing, rows.length > 0], ["partly", undefined, true]);
  assert.equal(makeBoard([found("bart", { departures: [departure("Red", NOON + 60)] }), found("muni", "not_configured")], NOON).status, "partly");
});

test("the answer has the time when it was made, not when it was asked for", async () => {
  const { state, ask } = setup(NOON, {}, { before: async () => { state.now = NOON + 6.5; } });
  assert.equal((await ask("stations=subway:L06")).at, NOON + 6);
});

test("the status: complete, partly, old, and an empty list that is complete", () => {
  const trains = { departures: [departure("Red", NOON + 60)] };
  const view = (list: Found[]) => { const { status, missing, dataAt, oldAt, rows } = makeBoard(list, NOON); return [status, missing, dataAt, oldAt, rows.length]; };
  assert.deepEqual(view([found("path", {})]), ["ok", undefined, NOON, NOON + 300, 0]);
  assert.deepEqual(view([found("bart", trains), found("caltrain", "upstream_unavailable")]), ["partly", ["caltrain"], NOON, NOON + 120, 1]);
  assert.deepEqual(view([found("subway", trains, ["1"]), found("subway", "upstream_unavailable", ["7", "7X"])].map((f, i) => ({ ...f, station: { ...f.station, id: `subway:${i}` as StationId }, result: { ...f.result, stationId: `subway:${i}` as StationId } }))), ["partly", ["7", "7X"], NOON, NOON + 120, 1]);
  assert.deepEqual(view([found("bart", { ...trains, incomplete: true })]), ["partly", undefined, NOON, NOON + 120, 1]);
  assert.deepEqual(view([found("bart", { ...trains, feedUpdatedAt: NOON - 200 })]), ["old", undefined, NOON - 200, NOON - 80, 1]);
  // A timetable was made days ago and is not old.
  const timetable = { feedUpdatedAt: NOON - 200_000, departures: [departure("Red", NOON + 60, { source: "scheduled" })], coveredUntil: NOON + 900 };
  assert.deepEqual(view([found("bart", timetable)]), ["ok", undefined, undefined, undefined, 1]);
  assert.deepEqual(view([{ ...found("bart", { ...timetable, departures: [] }), timetableOnly: true }]), ["ok", undefined, undefined, undefined, 0]);
  assert.equal(makeBoard([found("bart", timetable)], NOON).coveredUntil, NOON + 900);
  assert.deepEqual(view([found("bart", "not_configured"), found("caltrain", "upstream_unavailable")]), ["unavailable", undefined, undefined, undefined, 0]);
});

test("the largest station fits in 8 KB and every direction has its first train", () => {
  const long = "Ü".repeat(50);
  const departures = Array.from({ length: 40 }, (_, row) => Array.from({ length: 30 }, (_, i) => departure(`Line ${row}`, NOON + 60 * row + 200 * i, {
    destination: `${long} ${row}`, direction: row === 39 ? "The other way" : long, track: long, color: "0062CF" }))).flat();
  const board = makeBoard([found("njt", { departures, missingRoutes: Array.from({ length: 40 }, (_, i) => `Route ${i}`) })], NOON);
  assert.deepEqual([board.more, board.rows.length < 12, board.rows.at(-1)!.direction, board.rows[0]!.times.length], [true, true, "The other way", 12]);
  const size = new TextEncoder().encode(JSON.stringify(board)).length;
  assert.ok(size > 6500 && size <= 8192, `${size}`);
});
