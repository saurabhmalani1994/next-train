import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { DeparturesResponse, StationResult, System } from "@train-time/shared";
import { createApp, type AppOptions } from "../src/app.ts";
import { clientKey, networkKey } from "../src/clients.ts";
import worker from "../src/index.ts";
import { createSystems, type Env, type WorkerSystem } from "../src/systems.ts";

const FEED = readFileSync(new URL("../../providers/test/fixtures/ridepath.json", import.meta.url), "utf8");
const ORIGIN = "https://app.example";

function setup(options: Partial<AppOptions> = {}, env: Partial<Env> = {}) {
  const state = { now: Date.parse("2026-12-27T21:42:34Z") / 1000 + 0.5, calls: 0, reply: (): Response | Promise<Response> => new Response(FEED) };
  const logged: unknown[] = [];
  const handle = createApp({ fetch: async () => (state.calls++, state.reply()), now: () => state.now, log: (entry) => logged.push(entry), ...options });
  const get = (path: string, init?: RequestInit) => handle(new Request(`https://worker.example${path}`, init), { ALLOWED_ORIGINS: ORIGIN, PATH_LIVE: "on", ...env });
  const results = async (stations: string) => ((await (await get(`/v1/departures?stations=${stations}`)).json()) as DeparturesResponse).results;
  return { state, get, results, logged };
}

/** A made-up system whose provider makes one call per stop, with a key. */
function perStop(system: System, extra: Partial<WorkerSystem> = {}): WorkerSystem {
  return {
    system, cacheSeconds: 30, maxCallsPerMinute: 1000, maxCallsPerClient: 1000, maxPauseSeconds: 300, deadlineMs: 1000,
    station: (id) => ({ id, system, name: "x", lat: 0, lon: 0, routes: [] }),
    provider: {
      system,
      departures: (stops, { fetch, now }) => Promise.all(stops.map(async ({ id: stationId }): Promise<StationResult> => {
        const response = await fetch(`https://upstream.example/${stationId.split(":")[1]}`, { headers: { AccountKey: "k" } });
        return response.ok ? { stationId, status: "ok", feedUpdatedAt: now, departures: [] } : { stationId, status: "error", error: "upstream_unavailable" };
      })),
    },
    ...extra,
  };
}
const outcome = (results: StationResult[]) => results.map((r) => (r.status === "error" ? r.error : r.status));

test("returns one result per requested station, in order, repeats included", async () => {
  const { get, state } = setup();
  const response = await get("/v1/departures?stations=path:33S,path:NWK,path:33S");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type")!, /json/);
  const body = (await response.json()) as DeparturesResponse;
  assert.equal(body.generatedAt, Math.floor(state.now));
  assert.deepEqual(body.results.map((r) => [r.stationId, r.status]), [["path:33S", "ok"], ["path:NWK", "ok"], ["path:33S", "ok"]]);
});

test("accepts encoded commas and colons", async () => {
  assert.equal((await setup().results("path%3ANWK%2Cpath%3AHOB")).length, 2);
});

test("marks bad IDs unknown without losing the good ones or calling upstream for them", async () => {
  const { results, state } = setup();
  const bad = ["nonsense", "path:", "path:nwk", "subway:127", "path:__proto__"];
  assert.deepEqual(await results(bad.join()), bad.map((stationId) => ({ stationId, status: "error", error: "unknown_station" })));
  assert.equal(state.calls, 0);
  assert.deepEqual((await results("path:XXX,path:NWK")).map((r) => r.status), ["error", "ok"]);
});

test("rejects missing, empty and too many stations", async () => {
  const { get, state } = setup();
  const error = async (query: string) => {
    const response = await get(`/v1/departures${query}`);
    return [response.status, ((await response.json()) as { error: string }).error];
  };
  for (const query of ["", "?stations=", "?stations=path:NWK,", "?stations=,"]) assert.deepEqual(await error(query), [400, "missing_stations"]);
  const many = (n: number) => `?stations=${Array(n).fill("path:NWK").join()}`;
  assert.deepEqual(await error(many(7)), [400, "too_many_stations"]);
  assert.deepEqual(await error(`?stations=${"x".repeat(301)}`), [400, "too_many_stations"]);
  assert.equal(state.calls, 0);
  assert.equal((await get(`/v1/departures${many(6)}`)).status, 200);
});

test("asks upstream at most once per 20 seconds", async () => {
  const { results, state } = setup();
  const first = await results("path:NWK");
  state.now += 19;
  assert.deepEqual(await results("path:NWK"), first);
  assert.equal((await results("path:HOB"))[0]?.status, "ok");
  assert.equal(state.calls, 1);
  state.now += 1;
  await results("path:NWK");
  assert.equal(state.calls, 2);
});

test("PATH is called at most 10 times a minute, whatever happens", async () => {
  // Nothing causes that many now, so this looks at the limit itself.
  const path = createSystems({ PATH_LIVE: "on" }, { client: "", report: () => {} }).find(({ system }) => system === "path")!;
  assert.equal(path.maxCallsPerClient, 10);
  const { state, get, logged } = setup({ systems: () => [{ ...path, maxCallsPerClient: 100, provider: { system: "path", departures: async (_, { fetch }) => (await fetch(`https://path.example/${state.calls}`), []) } }] });
  for (let i = 0; i < 15; i++) await get("/v1/departures?stations=path:NWK");
  assert.equal(state.calls, 10);
  assert.ok(logged.length > 0);
});

test("remembers a failure for 10 seconds, then tries again", async () => {
  const { results, state, logged } = setup();
  state.reply = () => new Response("down", { status: 503 });
  for (let i = 0; i < 50; i++) assert.deepEqual(outcome(await results("path:NWK")), ["upstream_unavailable"]);
  assert.equal(state.calls, 1);
  assert.deepEqual(logged, [{ system: "path", status: 503 }]);
  state.now += 10;
  state.reply = () => new Response(FEED);
  assert.deepEqual(outcome(await results("path:NWK")), ["ok"]);
});

test("does not cache an error page sent as a success", async () => {
  for (const page of ["<html>Maintenance</html>", "{}", '{"results":[]}', ""]) {
    const { results, state, logged } = setup();
    state.reply = () => new Response(page);
    assert.deepEqual(outcome(await results("path:NWK")), ["upstream_unavailable"], page);
    state.reply = () => new Response(FEED);
    state.now += 10;
    assert.deepEqual(outcome(await results("path:NWK")), ["ok"], page);
    assert.deepEqual(logged, [{ system: "path", status: "unusable" }]);
  }
});

test("a broken, hanging or unconfigured system does not affect the others", async () => {
  const { results, logged } = setup({
    systems: (env, request) => [
      ...createSystems(env, request).filter(({ system }) => system === "path"),
      perStop("njt", { provider: { system: "njt", departures: () => { throw new Error("bug"); } } }),
      perStop("sgrail", { deadlineMs: 50, provider: { system: "sgrail", departures: () => new Promise(() => {}) } }),
      // No key set, so no provider.
      perStop("sgbus", { provider: undefined }),
    ],
  });
  const started = performance.now();
  assert.deepEqual(outcome(await results("njt:1,sgrail:1,sgbus:1,path:NWK")), ["upstream_unavailable", "upstream_unavailable", "not_configured", "ok"]);
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(logged, [{ system: "njt", status: "provider_error" }, { system: "sgrail", status: "deadline" }]);
});

test("PATH is fetched only if PATH_LIVE is exactly on", async () => {
  for (const PATH_LIVE of [undefined, "", "off", "On", "true"]) {
    const { results, state, logged } = setup({}, { PATH_LIVE });
    assert.deepEqual([outcome(await results("path:NWK,path:XXX")), state.calls, logged], [["not_configured", "unknown_station"], 0, []], PATH_LIVE);
  }
});

test("NJ Transit stays off without the login, the timetable address and the object", async () => {
  const all = { NJT_USERNAME: "u", NJT_PASSWORD: "p", TIMETABLE_URL: "https://app.example/njt", SHARED_SYSTEM: { idFromName: () => 0, get: () => assert.fail("off") } };
  for (const missing of [Object.keys(all), ...Object.keys(all).map((key) => [key])]) {
    const { results, state } = setup({}, { ...all, ...Object.fromEntries(missing.map((key) => [key, undefined])) });
    assert.deepEqual(outcome(await results("njt:105,njt:0,njt:toString,path:NWK")), ["not_configured", "unknown_station", "unknown_station", "ok"], missing.join());
    assert.equal(state.calls, 1);
  }
  assert.ok(createSystems(all, { client: "", report: () => {} }).find(({ system }) => system === "njt")?.provider);
});

test("keeps each system's cache apart, even for the same URL", async () => {
  const { results, state } = setup({ systems: () => [perStop("sgbus", { cacheSeconds: 10 }), perStop("njt", { cacheSeconds: 60 })] });
  await results("sgbus:1,njt:1");
  assert.equal(state.calls, 2);
  state.now += 10;
  await results("sgbus:1,njt:1");
  assert.equal(state.calls, 3);
});

test("does not spend more than a system's budget however many stops are asked for", async () => {
  const { get, state } = setup({ systems: () => [perStop("sgbus", { maxCallsPerMinute: 50 })] });
  for (let i = 0; i < 834; i++) {
    const ids = [0, 1, 2, 3, 4, 5].map((k) => `sgbus:${i * 6 + k}`).join();
    // A different client each time, so only the budget is at work.
    await get(`/v1/departures?stations=${ids}`, { headers: { "CF-Connecting-IP": `10.0.${i >> 8}.${i & 255}` } });
  }
  assert.equal(state.calls, 50);
});

test("one client asking for many stops leaves most of the budget to others", async () => {
  const { get, state } = setup({ systems: () => [perStop("sgbus", { maxCallsPerMinute: 50, maxCallsPerClient: 12 })] });
  const ask = async (ip: string, from: number) => {
    const ids = Array.from({ length: 6 }, (_, k) => `sgbus:${from + k}`).join();
    const response = await get(`/v1/departures?stations=${ids}`, { headers: { "CF-Connecting-IP": ip } });
    return outcome(((await response.json()) as DeparturesResponse).results).filter((s) => s === "ok").length;
  };
  for (let i = 0; i < 40; i++) await ask("192.0.2.1", i * 6);
  assert.equal(state.calls, 12);
  assert.equal(await ask("192.0.2.2", 1000), 6);
  // Replies already in the cache cost nothing, whoever asks.
  assert.equal(await ask("192.0.2.1", 1000), 6);
});

test("made-up stop codes never reach upstream", async () => {
  const known = perStop("sgbus");
  const { get, results, state } = setup({ systems: () => [{ ...known, station: (id) => (id === "sgbus:83139" ? known.station(id) : undefined) }] });
  for (let i = 0; i < 1000; i++) await get(`/v1/departures?stations=sgbus:${10000 + i}`, { headers: { "CF-Connecting-IP": `10.0.${i >> 8}.${i & 255}` } });
  assert.equal(state.calls, 0);
  assert.deepEqual(outcome(await results("sgbus:83139,sgbus:99999")), ["ok", "unknown_station"]);
  assert.equal(state.calls, 1);
});

test("limits each client, and counts one IPv6 network as one client", async () => {
  const { get, state } = setup();
  const ask = async (ip: string) => (await get("/v1/departures?stations=path:NWK", { headers: { "CF-Connecting-IP": ip, Origin: ORIGIN } }));
  for (let i = 0; i < 120; i++) assert.equal((await ask("192.0.2.1")).status, 200);
  const refused = await ask("192.0.2.1");
  assert.deepEqual([refused.status, await refused.json(), refused.headers.get("Retry-After")], [429, { error: "rate_limited" }, "60"]);
  assert.equal(refused.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal((await ask("192.0.2.2")).status, 200);
  for (let i = 0; i < 120; i++) await ask(`2001:db8:0:1::${i.toString(16)}`);
  assert.equal((await ask("2001:db8:0:1:ffff:1:2:3")).status, 429);
  assert.equal((await ask("2001:db8:0:2::1")).status, 200);
  state.now += 60;
  assert.equal((await ask("192.0.2.1")).status, 200);
});

test("where riders share a key, one IPv6 /48 counts as one client", async () => {
  const network = (address: string) => networkKey(clientKey(address));
  assert.equal(network("2001:db8:1:2::3"), network("2001:db8:1:ffff::1"));
  assert.notEqual(network("2001:db8:1:2::3"), network("2001:db8:2:2::3"));
  assert.deepEqual(["192.0.2.1", "::ffff:192.0.2.1", ""].map(network), ["192.0.2.1", "::ffff:192.0.2.1", ""]);
  for (const [keyName, second] of [["k", "upstream_unavailable"], [undefined, "ok"]] as const) {
    const { get } = setup({ systems: () => [perStop("sgbus", { maxCallsPerClient: 1, ...(keyName && { keyName }) })] });
    const ask = async (stop: string, address: string) =>
      outcome(((await (await get(`/v1/departures?stations=${stop}`, { headers: { "CF-Connecting-IP": address } })).json()) as DeparturesResponse).results);
    assert.deepEqual([await ask("sgbus:1", "2001:db8:1:2::3"), await ask("sgbus:2", "2001:db8:1:3::3")], [["ok"], [second]]);
  }
});

test("also asks Cloudflare's limiter, and carries on without it if it fails", { timeout: 3000 }, async () => {
  const keys: string[] = [];
  const status = async (limit: () => Promise<{ success: boolean }>) => {
    const { get, state } = setup({}, { CLIENT_LIMITER: { limit: ({ key }) => (keys.push(key), limit()) } });
    const response = await get("/v1/departures?stations=path:NWK", { headers: { "CF-Connecting-IP": "192.0.2.1" } });
    return [response.status, state.calls];
  };
  assert.deepEqual(await status(async () => ({ success: false })), [429, 0]);
  assert.deepEqual(await status(async () => ({ success: true })), [200, 1]);
  assert.deepEqual(await status(() => Promise.reject(new Error("down"))), [200, 1]);
  assert.deepEqual(new Set(keys), new Set(["192.0.2.1"]));
  const started = performance.now();
  assert.deepEqual(await status(() => new Promise(() => {})), [200, 1]);
  assert.ok(performance.now() - started < 1000);
});

test("refuses requests that another page makes without saying who it is", async () => {
  // As sent by Chromium for fetch, no-cors fetch, images, frames, links and typed addresses.
  const { get, state } = setup();
  const status = async (mode: string, site: string, path = "/v1/departures?stations=path:NWK") =>
    (await get(path, { headers: { "Sec-Fetch-Mode": mode, "Sec-Fetch-Site": site } })).status;
  assert.deepEqual([await status("no-cors", "cross-site"), await status("navigate", "cross-site")], [403, 403]);
  assert.equal(state.calls, 0);
  assert.deepEqual([await status("cors", "cross-site"), await status("navigate", "none"), await status("navigate", "cross-site", "/health")], [200, 200, 200]);
});

test("a refresh goes on after its client has gone", { timeout: 3000 }, async () => {
  const kept: Promise<unknown>[] = [];
  let finish = (_: Response) => {};
  const app = createApp({ fetch: () => new Promise((resolve) => (finish = resolve)), now: () => Date.parse("2026-12-27T21:42:34Z") / 1000, log: () => {} });
  const request = () => new Request("https://worker.example/v1/departures?stations=path:NWK");
  const env = { PATH_LIVE: "on" };
  const answer = app(request(), env, (work) => kept.push(work));
  for (let i = 0; i < 100 && !kept.length; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(kept.length > 0);
  finish(new Response(FEED));
  // What Cloudflare waits for ends only once the reply is in the cache.
  await Promise.all(kept);
  assert.deepEqual(await (await app(request(), env)).json(), await (await answer).json());
});

test("logs each kind of failure at most once a minute", async () => {
  const { state, results, logged } = setup();
  const kinds = async () => (await results("path:NWK"), logged.map((entry) => (entry as { status: unknown }).status));
  state.reply = () => new Response(null, { status: 500 });
  assert.deepEqual(await kinds(), [500]);
  state.now += 30;
  assert.deepEqual(await kinds(), [500]);
  assert.equal(state.calls, 2);
  state.reply = () => new Response(null, { status: 502 });
  state.now += 29;
  assert.deepEqual(await kinds(), [500, 502]);
  state.reply = () => new Response(null, { status: 500 });
  state.now += 31;
  assert.deepEqual(await kinds(), [500, 502, 500]);
});

test("the deployed entry point gives the app Cloudflare's waitUntil", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(FEED));
  const kept: Promise<unknown>[] = [];
  const context = { waitUntil(this: unknown, work: Promise<unknown>) { assert.equal(this, context); kept.push(work); } };
  const response = await worker.fetch(new Request("https://worker.example/v1/departures?stations=path:NWK"), { PATH_LIVE: "on" }, context);
  assert.equal(response.status, 200);
  assert.ok(kept.length > 0);
});

test("hides the details of an unexpected error", async () => {
  const { get } = setup({ systems: () => { throw new Error("secret detail"); } });
  const response = await get("/v1/departures?stations=path:NWK", { headers: { Origin: ORIGIN } });
  assert.deepEqual([response.status, await response.json()], [500, { error: "internal_error" }]);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
});

test("tells browsers not to store or reinterpret any answer", async () => {
  const { get } = setup();
  for (const path of ["/v1/departures?stations=path:NWK", "/v1/departures", "/health", "/nowhere"]) {
    const { headers } = await get(path);
    assert.deepEqual([headers.get("Cache-Control"), headers.get("X-Content-Type-Options")], ["no-store", "nosniff"], path);
  }
});

test("allows only configured origins, on errors too", async () => {
  const header = async (allowed: string, origin: string, path = "/v1/departures?stations=path:NWK") => {
    const response = await setup({}, { ALLOWED_ORIGINS: allowed }).get(path, { headers: { Origin: origin } });
    assert.equal(response.headers.get("Vary"), "Origin");
    return response.headers.get("Access-Control-Allow-Origin");
  };
  assert.equal(await header(`https://other.example, ${ORIGIN}/`, ORIGIN), ORIGIN);
  assert.equal(await header(ORIGIN, ORIGIN, "/v1/departures"), ORIGIN);
  assert.equal(await header(ORIGIN, "https://evil.example"), null);
  assert.equal(await header(ORIGIN, `${ORIGIN}.evil.example`), null);
  assert.equal(await header("", ORIGIN), null);
  assert.equal(await header("*", ORIGIN), "*");
  assert.equal(await header("https://APP.Example", ORIGIN), ORIGIN);
});

test("refuses another website before calling upstream, but allows clients that send no origin", async () => {
  const { get, state } = setup();
  for (const method of ["GET", "OPTIONS"]) {
    for (const Origin of ["https://evil.example", "null"]) assert.equal((await get("/v1/departures?stations=path:NWK", { method, headers: { Origin } })).status, 403);
  }
  assert.equal(state.calls, 0);
  assert.equal((await get("/v1/departures?stations=path:NWK")).status, 200);
});

test("answers preflight without calling upstream", async () => {
  const { get, state } = setup();
  const response = await get("/v1/departures?stations=path:NWK", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET" } });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.match(response.headers.get("Access-Control-Allow-Methods")!, /GET/);
  assert.equal(state.calls, 0);
});

test("has a health check, and refuses other paths and methods", async () => {
  const { get, state } = setup();
  const health = await get("/health");
  assert.deepEqual([health.status, await health.json()], [200, { status: "ok" }]);
  assert.equal((await get("/")).status, 404);
  assert.equal((await get("/v1/departures?stations=path:NWK", { method: "POST" })).status, 405);
  assert.equal(state.calls, 0);
});
