import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RELAY_FEEDS, unpackFeeds } from "@train-time/providers/relay";
import { feed } from "../../providers/test/feeds.ts";
import { createApp } from "../src/app.ts";
import { isWholeFeed, relayFeeds } from "../src/subway.ts";

const NOW = 1_800_000_000;
const ALL = [...RELAY_FEEDS.keys()].join();
const ORIGIN = "https://app.example";

function setup() {
  const state = { now: NOW + 0.5, calls: [] as string[], inits: [] as RequestInit[], reply: (name: string): Response | Promise<Response> => new Response(feed(NOW, [{ route: name, stops: [["A01N", NOW]] }])) };
  const logged: unknown[] = [];
  const app = createApp({
    now: () => state.now,
    log: (entry) => logged.push(entry),
    fetch: async (input, init = {}) => {
      const name = String(input).split("nyct%2Fgtfs")[1]!.slice(1) || "main";
      state.calls.push(name);
      state.inits.push(init);
      return state.reply(name);
    },
  });
  const get = (query: string, headers: Record<string, string> = {}, path = "/v1/subway-feeds") => app(new Request(`https://w.example${path}${query}`, { headers: { "CF-Connecting-IP": "192.0.2.1", ...headers } }), { ALLOWED_ORIGINS: ORIGIN });
  const feeds = async (query: string, headers?: Record<string, string>) => {
    const response = await get(query, headers);
    assert.equal(response.status, 200);
    return unpackFeeds(new Uint8Array(await response.arrayBuffer()));
  };
  return { state, logged, get, feeds };
}

test("passes on the feeds asked for, unread, with when they came", async () => {
  const { state, get, feeds } = setup();
  const reply = await feeds("?feeds=ace,g");
  assert.deepEqual(reply, { generatedAt: NOW, feeds: ["ace", "g"].map((name) => ({ name, receivedAt: NOW * 1000 + 500, body: feed(NOW, [{ route: name, stops: [["A01N", NOW]] }]) })) });
  const { headers } = await get("?feeds=g", { Origin: ORIGIN });
  assert.deepEqual(["Content-Type", "Cache-Control", "X-Content-Type-Options", "Access-Control-Allow-Origin", "Access-Control-Expose-Headers"].map((name) => headers.get(name)),
    ["application/x-protobuf", "no-store", "nosniff", ORIGIN, "Retry-After, Age"]);
  assert.equal((await feeds(`?feeds=${ALL}`)).feeds.length, 8);
  assert.deepEqual(state.calls.sort(), ALL.split(","));
});

test("the reply has the time at which it is written, and each feed the time at which it came", async () => {
  const { state, feeds } = setup();
  const good = state.reply;
  state.reply = (name) => ((state.now += 3), good(name));
  const first = await feeds("?feeds=g");
  assert.deepEqual([first.generatedAt, first.feeds[0]!.receivedAt], [NOW + 3, NOW * 1000 + 3500]);
  state.now += 10;
  const shared = await feeds("?feeds=g");
  assert.deepEqual([shared.generatedAt, shared.feeds[0]!.receivedAt], [NOW + 13, NOW * 1000 + 3500]);
});

test("accepts only known feeds, sorted and without repeats, and refuses before calling the MTA", async () => {
  const { state, get } = setup();
  for (const query of ["", "?feeds=", "?feeds=x", "?feeds=g,ace", "?feeds=g,g", "?feeds=g,", "?feeds=-g", "?feeds=../x", "?feeds=g&after=x", "?feeds=g&after=-1", "?feeds=g&after="]) {
    const response = await get(query);
    assert.deepEqual([response.status, await response.json()], [400, { error: "bad_feeds" }], query);
  }
  assert.equal((await get("?feeds=g", { Origin: "https://evil.example" })).status, 403);
  assert.equal((await get("?feeds=g", { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal(state.calls.length, 0);
});

test("all riders share a copy for 20 seconds", async () => {
  const { state, feeds } = setup();
  for (let i = 0; i < 40; i++) await feeds(`?feeds=${ALL}`, { "CF-Connecting-IP": `192.0.2.${i}` });
  state.now += 19.9;
  await feeds("?feeds=g");
  assert.equal(state.calls.length, 8);
  state.now += 0.1;
  await feeds("?feeds=g");
  assert.equal(state.calls.length, 9);
});

test("a feed that fails, hangs or is an error page does not spoil the others or replace a good copy", async (t) => {
  // The time limit of a call, shortened.
  const real = globalThis.setTimeout;
  const limits: number[] = [];
  t.mock.method(globalThis, "setTimeout", ((work: () => void, ms: number) => (ms === 4_000 ? (limits.push(ms), real(work, 30)) : real(work, ms))) as typeof setTimeout);
  const failures: Record<string, () => Response | Promise<Response>> = {
    500: () => new Response("down", { status: 500 }),
    unusable: () => new Response(feed(NOW, [{ route: "G", stops: [["G22N", NOW]] }]).slice(0, -1)),
    timeout: () => new Promise((_, reject) => { const { signal } = state.inits.at(-1)!; signal!.addEventListener("abort", () => reject(signal!.reason)); }),
  };
  const { state, feeds, logged } = setup();
  const good = state.reply;
  for (const [status, fail] of Object.entries(failures)) {
    state.now += 1000;
    logged.length = 0;
    state.reply = (name) => (name === "g" ? fail() : good(name));
    assert.deepEqual((await feeds("?feeds=ace,g")).feeds.map(({ name, body }) => [name, body !== undefined]), [["ace", true], ["g", false]], status);
    assert.equal(String((logged[0] as { status: unknown }).status), status);
    state.now += 20;
    state.reply = good;
    const { receivedAt } = (await feeds("?feeds=g")).feeds[0]!;
    state.now += 21;
    state.reply = fail;
    assert.equal((await feeds("?feeds=g")).feeds[0]!.receivedAt, receivedAt);
  }
  assert.equal(limits[0], 4_000);
});

test("four riders on one network, who ask every 30 seconds, never run into a limit", async () => {
  const { state, feeds, logged } = setup();
  for (let second = 0; second < 1800; second += 30) {
    for (let rider = 0; rider < 4; rider++) {
      state.now = NOW + second + rider * 7;
      // Each at a place of its own, and one of them with an old copy.
      for (const query of [ALL, ...(rider ? [] : [`main&after=${state.now * 1000 - 1}`])]) assert.ok((await feeds(`?feeds=${query}`)).feeds.every(({ body }) => body));
    }
  }
  assert.deepEqual(logged, []);
});

test("one client may ask 40 times a minute, which leaves it departures and others the subway", async () => {
  const { state, get } = setup();
  const status = async (address: string, times: number) => {
    const all = [];
    for (let i = 0; i < times; i++) all.push((await get("?feeds=g", { "CF-Connecting-IP": address, Origin: ORIGIN })).status);
    return all;
  };
  assert.deepEqual(await status("192.0.2.1", 41), [...Array(40).fill(200), 429]);
  const refused = await get("?feeds=g", { Origin: ORIGIN });
  assert.deepEqual([refused.headers.get("Retry-After"), refused.headers.get("Access-Control-Allow-Origin")], ["60", ORIGIN]);
  assert.deepEqual(await status("192.0.2.2", 1), [200]);
  assert.equal((await get("", {}, "/v1/departures?stations=path:NWK")).status, 200);
  state.now += 60;
  assert.deepEqual(await status("192.0.2.1", 1), [200]);
});

test("one instance makes at most 120 calls a minute, whoever asks", async () => {
  const { state, feeds } = setup();
  for (let i = 0; i < 25; i++) {
    for (const client of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) {
      const reply = await feeds(`?feeds=${ALL}&after=999999999999999`, { "CF-Connecting-IP": client });
      assert.ok(reply.feeds.every(({ body }) => body));
    }
    state.now += 2;
  }
  assert.equal(state.calls.length, 120);
});

test("when the MTA asks to wait, all feeds do, and the copies at hand last through a normal wait", async () => {
  for (const [retryAfter, seconds] of [[undefined, 60], ["20", 20], ["150", 150], ["9999", 180]] as const) {
    const { state, feeds } = setup();
    const good = state.reply;
    await feeds(`?feeds=${ALL}`);
    state.now += 20;
    state.reply = () => new Response(null, { status: 429, headers: retryAfter ? { "Retry-After": retryAfter } : {} });
    await feeds("?feeds=ace");
    state.reply = good;
    state.now += seconds - 0.1;
    const during = await feeds("?feeds=bdfm,g");
    assert.equal(state.calls.length, 9);
    assert.ok(during.feeds.every(({ body }) => (body !== undefined) === (seconds <= 90)), `${retryAfter}`);
    state.now += 0.1;
    assert.ok((await feeds("?feeds=bdfm,g")).feeds.every(({ body }) => body));
    assert.equal(state.calls.length, 11);
  }
});

test("a feed whose request breaks is marked, and the others still come", async () => {
  const fetch = async (input: RequestInfo | URL) => {
    if (String(input).endsWith("-g")) throw new Error("broken");
    return new Response("feed", { headers: { "Received-At": "5" } });
  };
  const { feeds } = unpackFeeds(await relayFeeds(["ace", "g", "l"], fetch, () => NOW));
  assert.deepEqual(feeds.map(({ name, receivedAt }) => [name, receivedAt]), [["ace", 5], ["g", undefined], ["l", 5]]);
});

test("a feed counts only if it arrived whole", () => {
  // Header lengths of one and of two bytes.
  const samples = ["main", "ace", "l"].map((name) => new Uint8Array(readFileSync(new URL(`../../providers/test/fixtures/nyct-${name}.pb`, import.meta.url))));
  for (const whole of [feed(NOW), feed(NOW, [{ route: "G", stops: [["G22N", NOW]] }, { route: "G", stops: [["G22S", NOW]] }]), ...samples]) {
    assert.equal(isWholeFeed(whole), true);
    // Between two entries a cut cannot be seen: that is a shorter feed.
    const ends = new Set<number>();
    for (let n = 0; n < whole.length; n++) if (isWholeFeed(whole.subarray(0, n))) ends.add(n);
    assert.ok(ends.size < 40, `${ends.size} of ${whole.length}`);
    assert.equal(isWholeFeed(new Uint8Array([...whole, 18])), false);
    assert.equal(isWholeFeed(new Uint8Array([...whole, 8, 0])), false);
    assert.equal(isWholeFeed(new Uint8Array([...whole, 2, 0])), false);
    assert.equal(isWholeFeed(new Uint8Array([...whole, 26, 0])), true);
  }
  for (const text of ["", "\n", "<html>down</html>", "\n\nnothing"]) assert.equal(isWholeFeed(new TextEncoder().encode(text)), false, text);
});

test("a phone with an old copy can ask for a newer one, but one client cannot take all of the calls", async () => {
  const { state, feeds } = setup();
  const { receivedAt } = (await feeds("?feeds=main")).feeds[0]!;
  state.now += 3;
  assert.equal((await feeds(`?feeds=main&after=${receivedAt}`)).feeds[0]!.receivedAt, receivedAt! + 3000);
  assert.equal((await feeds(`?feeds=main&after=${receivedAt}`)).feeds[0]!.receivedAt, receivedAt! + 3000);
  assert.equal(state.calls.length, 2);
  for (let i = 0; i < 25; i++) {
    state.now += 2;
    await feeds(`?feeds=${ALL}&after=999999999999999`);
  }
  assert.equal(state.calls.length, 60);
  state.now += 2;
  assert.ok((await feeds(`?feeds=${ALL}`, { "CF-Connecting-IP": "192.0.2.2" })).feeds.every(({ body }) => body));
});
