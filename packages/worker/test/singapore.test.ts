import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { DeparturesResponse, Station } from "@train-time/shared";
import { createApp } from "../src/app.ts";

const file = (name: string) => readFileSync(new URL(`../../singapore/test/fixtures/${name}`, import.meta.url), "utf8");
const KEY = "made-up-key-for-tests==";
const BUS_NOW = Date.parse("2026-12-28T09:20:00+08:00") / 1000;

function setup(env: { LTA_ACCOUNT_KEY?: string } = { LTA_ACCOUNT_KEY: KEY }, now = BUS_NOW) {
  const state = {
    now,
    calls: [] as { url: URL; init: RequestInit }[],
    /** The sample buses are given for any stop. */
    reply: (endpoint: string, url: URL): Response | Promise<Response> =>
      new Response(endpoint === "v3/BusArrival" ? file("bus-arrival-83139.json").replace('"83139"', `"${url.searchParams.get("BusStopCode")}"`)
        : file(endpoint === "PCDRealTime" ? "crowd-bpl.json" : "train-alerts-nel.json")),
  };
  const logged: unknown[] = [];
  /** What Cloudflare is asked to finish after the answer. */
  const kept: Promise<unknown>[] = [];
  const app = createApp({
    now: () => state.now,
    log: (entry) => logged.push(entry),
    fetch: async (input, init = {}) => {
      const url = new URL(String(input));
      state.calls.push({ url, init });
      return state.reply(url.pathname.replace("/ltaodataservice/", ""), url);
    },
  });
  const text = async (stations: string, address = "192.0.2.1") =>
    (await app(new Request(`https://worker.example/v1/departures?stations=${stations}`, { headers: { "CF-Connecting-IP": address } }), { PATH_LIVE: "on", ...env }, (work) => kept.push(work))).text();
  const results = async (...args: Parameters<typeof text>) => (JSON.parse(await text(...args)) as DeparturesResponse).results;
  const outcome = async (...args: Parameters<typeof text>) => (await results(...args)).map((r) => (r.status === "error" ? r.error : r.status));
  return { state, logged, kept, text, results, outcome };
}

test("gives live buses, with the names of where they go", async () => {
  const { state, results } = setup();
  const [stop] = await results("sgbus:83139");
  assert.equal(stop?.status, "ok");
  assert.ok(stop?.status === "ok" && stop.departures.length > 0);
  // 77009 in the reply.
  assert.equal(stop.departures.find(({ route }) => route === "15")!.destination, "Pasir Ris Int");
  assert.equal(state.calls[0]!.url.search, "?BusStopCode=83139");
});

test("gives a train station's lines and alerts", async () => {
  const { results } = setup();
  const [station] = await results("sgrail:NS24");
  assert.ok(station?.status === "info");
  assert.match(station.lines.find((line) => line.route === "NEL")!.alert!, /signal fault/);
});

test("without a key, known stops are not configured, and PATH does not notice", async () => {
  for (const env of [{}, { LTA_ACCOUNT_KEY: "" }, { LTA_ACCOUNT_KEY: " " }]) {
    const { state, outcome } = setup(env);
    assert.deepEqual(await outcome("sgbus:83139,sgrail:NS24,sgbus:00000"), ["not_configured", "not_configured", "unknown_station"]);
    assert.equal(state.calls.length, 0);
    await outcome("sgbus:83139,path:NWK");
    assert.deepEqual(state.calls.map(({ url }) => url.hostname), ["www.panynj.gov"]);
  }
});

test("a stop or station that is not in LTA's lists never reaches LTA", async () => {
  const { state, outcome } = setup();
  const bad = ["sgbus:00000", "sgbus:8313", "sgbus:831390", "sgrail:NS99", "sgrail:toString", "sgrail:ns24"];
  assert.deepEqual(await outcome(bad.join()), bad.map(() => "unknown_station"));
  assert.equal(state.calls.length, 0);
});

test("the key is sent only in a header, without following redirects, and never shown", async () => {
  for (const reply of [
    () => new Response(null, { status: 401 }),
    () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/" } }),
    () => new Response(`{"Services":"${KEY}"}`),
    () => new Response(`{"value":[{"${KEY}":1}]}`),
    () => Promise.reject(new Error(KEY)),
  ]) {
    const { state, text, logged } = setup();
    state.reply = reply;
    const answer = await text("sgbus:83139,sgrail:NS24");
    assert.ok(!answer.includes("made-up-key") && !JSON.stringify(logged).includes("made-up-key"));
    assert.ok(logged.length > 0 && state.calls.length > 1);
    for (const { url, init } of state.calls) {
      assert.equal(url.origin, "https://datamall2.mytransport.sg");
      assert.ok(!url.href.includes("made-up-key"));
      assert.deepEqual([new Headers(init.headers).get("AccountKey"), init.redirect], [KEY, "manual"]);
    }
  }
});

test("a key that cannot be sent is logged as such", async () => {
  const { state, outcome, logged } = setup({ LTA_ACCOUNT_KEY: "two\nlines" });
  assert.deepEqual(await outcome("sgbus:83139"), ["upstream_unavailable"]);
  assert.deepEqual([logged, state.calls.length], [[{ system: "sgbus", status: "malformed_key" }], 0]);
});

test("an error with status 200 is unavailable, not a stop without buses, and does not replace a good reply", async () => {
  const bodies = [
    "<html>Service unavailable</html>", "", "[]", "null", "{}", '{"fault":{"faultstring":"Quota exceeded"}}', '{"odata.error":{"message":{"value":"busy"}}}',
    file("bus-arrival-83139.json").slice(0, 500), '{"value":"busy"}',
    // Another stop's buses, a list that is not one, and an error next to the stop's code.
    '{"BusStopCode":"75009","Services":[]}', '{"BusStopCode":"83139","Services":{}}', '{"BusStopCode":"83139","error":"busy"}',
    '{"BusStopCode":"75009"}', '{"error":{"Services":[]}}',
  ];
  for (const body of bodies) {
    const { state, outcome, results, logged } = setup();
    const good = await results("sgbus:83139,sgrail:NS24");
    state.reply = () => new Response(body);
    state.now += 70;
    assert.deepEqual(await results("sgbus:83139,sgrail:NS24"), good, body);
    assert.deepEqual(logged.at(0), { system: "sgbus", status: "unusable" });
    state.now += 400;
    assert.deepEqual(await outcome("sgbus:83139,sgrail:NS24"), ["upstream_unavailable", "upstream_unavailable"], body);
  }
  // The right shape for crowding is wrong for alerts, and the other way round.
  for (const [alerts, crowding, outcomes] of [["[]", "[]", ["info"]], ["{}", "{}", ["upstream_unavailable"]]] as const) {
    const { state, outcome, logged } = setup();
    state.reply = (endpoint) => new Response(`{"value":${endpoint === "PCDRealTime" ? crowding : alerts}}`);
    assert.deepEqual([await outcome("sgrail:NS24"), logged.some((entry) => (entry as { status: unknown }).status === "unusable")], [outcomes, true]);
  }
});

test("a reply with the right shape but unreadable content is logged", async () => {
  const { state, outcome, logged } = setup();
  state.reply = () => new Response('{"BusStopCode":"83139","Services":[{"ServiceNo":"15","NextBus":{"EstimatedArrival":"soon"}}]}');
  assert.deepEqual(await outcome("sgbus:83139"), ["upstream_unavailable"]);
  assert.deepEqual(logged, [{ system: "sgbus", status: "bad_payload" }]);
});

test("a failed call is logged once, by its status", async () => {
  const { state, outcome, logged } = setup();
  state.reply = () => new Response(null, { status: 401 });
  assert.deepEqual(await outcome("sgbus:83139"), ["upstream_unavailable"]);
  assert.deepEqual(logged, [{ system: "sgbus", status: 401 }]);
});

test("a stop without services is an answer", async () => {
  const { state, outcome } = setup();
  // The stop's code may be missing next to a normal list, and may be a number.
  for (const body of ['{"BusStopCode":"83139","Services":[]}', '{"Services":[]}', '{"BusStopCode":83139,"Services":[]}', '{"Services":[],"BusStopCode":"83139"}', '{"odata.metadata":"x","BusStopCode":"83139"}']) {
    state.reply = () => new Response(body);
    state.now += 200;
    assert.deepEqual(await outcome("sgbus:83139"), ["ok"], body);
  }
});

test("reuses buses for 20 seconds, alerts for a minute and crowding for five", async () => {
  const { state, results } = setup();
  const after = async (seconds: number) => {
    state.now = BUS_NOW + seconds;
    state.calls = [];
    // Bukit Panjang has one LRT line and one MRT line.
    await results("sgbus:83139,sgrail:DT1");
    return [...new Set(state.calls.map(({ url }) => url.pathname.split("/").at(-1)))].sort();
  };
  assert.deepEqual(await after(0), ["BusArrival", "PCDRealTime", "TrainServiceAlerts"]);
  assert.deepEqual(await after(19), []);
  assert.deepEqual(await after(20), ["BusArrival"]);
  assert.deepEqual(await after(60), ["BusArrival", "TrainServiceAlerts"]);
  assert.deepEqual(await after(299), ["BusArrival", "TrainServiceAlerts"]);
  assert.deepEqual(await after(300), ["PCDRealTime"]);
});

test("one client cannot take all of the bus calls", async () => {
  const { state, outcome } = setup();
  const { stations } = JSON.parse(readFileSync(new URL("../../singapore/data/stations-sg.json", import.meta.url), "utf8")) as { stations: Station[] };
  const stops = stations.filter(({ system }) => system === "sgbus").map(({ id }) => id);
  for (let i = 0; i < 300; i += 6) await outcome(stops.slice(i, i + 6).join());
  assert.equal(state.calls.length, 120);
  // Nor can all clients together make more than 600 a minute.
  for (let i = 300; i < 1500; i += 6) await outcome(stops.slice(i, i + 6).join(), `192.0.2.${Math.floor(i / 60)}`);
  assert.equal(state.calls.length, 600);
});

test("trains cause at most 72 calls a minute, all of which are allowed", async () => {
  const { state, outcome, logged } = setup();
  state.reply = () => new Response(null, { status: 500 });
  // Together these are on every line. A failed call is repeated after 10 seconds.
  for (let i = 0; i < 12; i++, state.now += 5) await outcome("sgrail:NS27,sgrail:EW2,sgrail:NE16,sgrail:NS4,sgrail:CG1,sgrail:NE17");
  assert.equal(new Set(state.calls.map(({ url }) => url.href)).size, 12);
  assert.equal(state.calls.length, 72);
  assert.deepEqual(new Set(logged.map((entry) => (entry as { status: unknown }).status)), new Set([500]));
});

test("a wrong key or a long pause stops all calls to LTA for five minutes, and no longer", async () => {
  for (const [status, headers] of [[401, {}], [429, { "Retry-After": "86400" }]] as const) {
    const { state, outcome } = setup();
    const replies = state.reply;
    state.reply = () => new Response(null, { status, headers });
    await outcome("sgbus:83139");
    state.reply = replies;
    assert.deepEqual([await outcome("sgbus:75009,sgrail:NS24"), state.calls.length], [["upstream_unavailable", "upstream_unavailable"], 1]);
    state.now += 299;
    assert.deepEqual([await outcome("sgbus:83139"), state.calls.length], [["upstream_unavailable"], 1]);
    state.now += 1;
    assert.deepEqual(await outcome("sgbus:83139,sgrail:NS24"), ["ok", "info"]);
  }
});

test("one bus stop that hangs does not hold up the others for more than about four seconds", async () => {
  const { state, outcome, logged } = setup();
  const replies = state.reply;
  let first = true;
  state.reply = (endpoint, url) => {
    if (!first) return replies(endpoint, url);
    first = false;
    const { signal } = state.calls[0]!.init;
    return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
  };
  const started = performance.now();
  assert.deepEqual(await outcome("sgbus:75009,sgbus:83139"), ["upstream_unavailable", "ok"]);
  const waited = performance.now() - started;
  assert.ok(waited > 3_500 && waited < 4_900, `${waited}`);
  assert.deepEqual(logged, [{ system: "sgbus", status: "timeout" }]);
});

test("slow crowding does not hold up the alerts, and is there the next time", async () => {
  const { state, results, logged, kept } = setup(undefined, Date.parse("2026-12-28T08:45:00+08:00") / 1000);
  const replies = state.reply;
  let finish = () => {};
  const slow = new Promise<void>((resolve) => (finish = resolve));
  state.reply = async (endpoint, url) => { if (endpoint === "PCDRealTime") await slow; return replies(endpoint, url); };
  const crowded = async () => { const [r] = await results("sgrail:BP7"); return r?.status === "info" ? r.lines.some((line) => line.crowding) : r?.status; };
  assert.equal(await crowded(), false);
  let isFinished = false;
  const rest = Promise.all(kept).then(() => (isFinished = true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(isFinished, false);
  finish();
  await rest;
  assert.deepEqual(logged, []);
  assert.equal(await crowded(), true);
});
