import assert from "node:assert/strict";
import { test } from "node:test";
import { createUpstream, limitedFetch, type Pause, type UpstreamOptions } from "../src/upstream.ts";

const URL_A = "https://upstream.example/a";
const URL_B = "https://upstream.example/b";

function setup(options: Partial<UpstreamOptions> = {}) {
  const state = { now: 1_800_000_000, reply: (_url: string, _init: RequestInit): Response | Promise<Response> => new Response("one") };
  const sent: { url: string; init: RequestInit }[] = [];
  const failures: (number | string)[] = [];
  const forClient = createUpstream({
    fetch: async (url, init = {}) => (sent.push({ url: String(url), init }), state.reply(String(url), init)),
    now: () => state.now, cacheSeconds: 30, maxCallsPerMinute: 1000, maxCallsPerClient: 1000, timeoutMs: 1000, maxPauseSeconds: 300,
    onFailure: (status) => failures.push(status),
    ...options,
  });
  const upstream = forClient("client");
  const read = async (url = URL_A, client = "client") => {
    const response = await forClient(client)(url);
    return response.ok ? response.text() : response.status;
  };
  return { state, sent, failures, forClient, upstream, read };
}

test("a burst on an empty cache makes one call, and all get its answer", async () => {
  const { state, sent, read } = setup();
  state.reply = async () => (await new Promise((r) => setTimeout(r, 20)), new Response("one"));
  assert.deepEqual(new Set(await Promise.all(Array.from({ length: 100 }, () => read()))), new Set(["one"]));
  assert.equal(sent.length, 1);
});

test("while one request refreshes, others get the previous reply with its real age", async () => {
  const { state, sent, upstream, read } = setup();
  await read();
  const before = new Date(state.now * 1000).toUTCString();
  state.now += 30;
  let finish = (_: Response) => {};
  state.reply = () => new Promise((resolve) => (finish = resolve));
  const refresh = read();
  const other = await upstream(URL_A);
  assert.deepEqual([await other.text(), other.headers.get("Date")], ["one", before]);
  finish(new Response("two"));
  assert.equal(await refresh, "two");
  assert.equal(await read(), "two");
  assert.equal(sent.length, 2);
});

test("while one request refreshes, others wait instead of getting a reply that is too old", async () => {
  const { state, read } = setup();
  await read();
  state.now += 121;
  let finish = (_: Response) => {};
  state.reply = () => new Promise((resolve) => (finish = resolve));
  const both = Promise.all([read(), read()]);
  finish(new Response("two"));
  assert.deepEqual(await both, ["two", "two"]);
});

test("keeps upstream's own Date and Age on a cached reply", async () => {
  const { state, upstream, read } = setup();
  const Date_ = "Fri, 15 Jan 2027 07:59:00 GMT";
  state.reply = () => new Response("one", { headers: { Date: Date_, Age: "13" } });
  await read();
  state.now += 20;
  const again = (await upstream(URL_A)).headers;
  assert.deepEqual([again.get("Date"), again.get("Age")], [Date_, "13"]);
});

test("can keep some URLs longer than others", async () => {
  const { state, sent, read } = setup({ cacheSeconds: (url) => (url === URL_A ? 20 : 600) });
  const readAt = async (seconds: number) => {
    state.now = 1_800_000_000 + seconds;
    await read(URL_A);
    await read(URL_B);
    return sent.map((s) => s.url.at(-1)).join("");
  };
  assert.equal(await readAt(0), "ab");
  assert.equal(await readAt(19), "ab");
  assert.equal(await readAt(20), "aba");
  assert.equal(await readAt(599), "abaa");
  assert.equal(await readAt(600), "abaab");
});

test("takes over a refresh whose request was cancelled", async () => {
  const { state, sent, read } = setup();
  state.reply = () => new Promise(() => {});
  void read();
  state.reply = () => new Response("two");
  state.now += 3;
  assert.equal(await read(), "two");
  assert.equal(sent.length, 2);
});

test("reuses the previous reply during a failure, but not for long", async () => {
  const { state, read, failures } = setup();
  await read();
  state.reply = () => new Response("", { status: 500 });
  state.now += 120;
  assert.equal(await read(), "one");
  state.now += 10;
  assert.equal(await read(), 500);
  assert.deepEqual(failures, [500, 500]);
});

test("one failing URL does not hold back another", async () => {
  const { state, read } = setup();
  state.reply = (url) => new Response("x", { status: url === URL_A ? 500 : 200 });
  assert.deepEqual([await read(URL_A), await read(URL_B)], [500, "x"]);
});

test("a 429 stops the whole system for as long as Retry-After says, up to a limit", async () => {
  for (const [header, seconds] of [
    ["200", 200], [null, 60], ["nonsense", 60], ["3600", 300], [new Date((1_800_000_000 + 200) * 1000).toUTCString(), 200],
  ] as const) {
    const { state, sent, read } = setup();
    state.reply = () => new Response("", { status: 429, headers: header ? { "Retry-After": header } : {} });
    await read(URL_A);
    state.reply = () => new Response("ok");
    state.now += seconds - 1;
    assert.equal(await read(URL_B), 503, String(header));
    assert.equal(sent.length, 1);
    state.now += 11;
    assert.equal(await read(URL_B), "ok", String(header));
  }
});

test("a later 429 does not shorten the pause", async () => {
  const { state, upstream, read } = setup();
  // Both calls are on their way before either is answered.
  const replies = ["300", "1"];
  state.reply = () => new Response("", { status: 429, headers: { "Retry-After": replies.shift()! } });
  await Promise.all([1, 2].map(() => upstream(URL_A, { method: "POST", body: "x" })));
  state.reply = () => new Response("ok");
  state.now += 299;
  assert.equal(await read(URL_B), 503);
});

test("any other failure with Retry-After holds back only its own URL, up to a limit", async () => {
  const { state, sent, read } = setup();
  state.reply = (url) => (url === URL_A ? new Response("", { status: 503, headers: { "Retry-After": "3600" } }) : new Response("ok"));
  assert.deepEqual([await read(URL_A), await read(URL_B)], [503, "ok"]);
  state.now += 299;
  assert.equal(await read(URL_A), 503);
  assert.equal(sent.length, 2);
  state.reply = () => new Response("back");
  state.now += 1;
  assert.equal(await read(URL_A), "back");
});

test("has a budget for every kind of call, renewed each minute", async () => {
  const { state, sent, upstream, read, failures } = setup({ maxCallsPerMinute: 3 });
  for (let i = 0; i < 10; i++) await read(`${URL_A}${i}`);
  assert.equal((await upstream(URL_A, { method: "POST", body: "x" })).status, 503);
  assert.equal(sent.length, 3);
  assert.ok(failures.includes("over_budget"));
  state.now += 60;
  assert.equal(await read(URL_B), "one");
});

test("does not cache a POST, and passes its answer through", async () => {
  const { state, sent, upstream } = setup();
  state.reply = () => Response.json({ errorMessage: "Invalid token." }, { status: 401 });
  for (let i = 0; i < 2; i++) {
    const response = await upstream(URL_A, { method: "POST", body: "x" });
    assert.deepEqual([response.status, await response.json()], [401, { errorMessage: "Invalid token." }]);
  }
  assert.equal(sent.length, 2);
});

test("gives up on an upstream that hangs, before or during the body", async () => {
  const onAbort = (init: RequestInit, then: () => void) => init.signal!.addEventListener("abort", then);
  const hangs: ((url: string, init: RequestInit) => Response | Promise<Response>)[] = [
    (_, init) => new Promise((__, reject) => onAbort(init, () => reject(init.signal!.reason))),
    (_, init) => new Response(new ReadableStream({ start: (c) => onAbort(init, () => c.error(init.signal!.reason)) })),
  ];
  for (const hang of hangs) {
    const { state, read, failures } = setup({ timeoutMs: 30 });
    state.reply = hang;
    // Keeps the test running: Node does not wait for the timeout alone.
    const keepAlive = setTimeout(() => {}, 1000);
    assert.equal(await read(), 503);
    clearTimeout(keepAlive);
    assert.deepEqual(failures, ["timeout"]);
  }
});

test("stops reading a body over 1 MiB", async () => {
  const { state, read, failures } = setup();
  let sentChunks = 0;
  state.reply = () => new Response(new ReadableStream({ pull: (c) => (++sentChunks > 40 ? c.close() : c.enqueue(new Uint8Array(65536))) }));
  assert.equal(await read(), 503);
  assert.ok(sentChunks < 25);
  assert.deepEqual(failures, ["too_large"]);
  state.now += 10;
  state.reply = () => new Response("x".repeat(1024 * 1024));
  assert.equal(((await read()) as string).length, 1024 * 1024);
});

test("a system can allow larger replies", async () => {
  const size = 1024 * 1024 + 1;
  const { state, read, failures } = setup({ maxReplyBytes: size });
  state.reply = () => new Response("x".repeat(size));
  assert.equal(String(await read()).length, size);
  state.reply = () => new Response("x".repeat(size + 1));
  assert.equal(await read(URL_B), 503);
  assert.deepEqual(failures, ["too_large"]);
  const limited = limitedFetch(async () => new Response("x".repeat(20)), 1000, 19);
  await assert.rejects(limited(URL_A), { reason: "too_large" });
  // More than the cache can hold would be fetched for every rider.
  for (const wrong of [NaN, 0, -1, 1.5, Infinity, 4 * 1024 * 1024 + 1]) assert.throws(() => setup({ maxReplyBytes: wrong }), RangeError, `${wrong}`);
  for (const wrong of [NaN, Infinity, 8 * 1024 * 1024 + 1]) assert.throws(() => limitedFetch(fetch, 1000, wrong), RangeError, `${wrong}`);
  setup({ maxReplyBytes: 4 * 1024 * 1024 });
  limitedFetch(fetch, 1000, 8 * 1024 * 1024);
});

test("does not follow a redirect when a key could go with it", async () => {
  const { state, sent, upstream, failures } = setup();
  await upstream(URL_A);
  await upstream(URL_B, { headers: { AccountKey: "k" } });
  await upstream(URL_B, { method: "POST", body: "token=k" });
  assert.deepEqual(sent.map((s) => s.init.redirect), [undefined, "manual", "manual"]);
  state.reply = () => new Response(null, { status: 302, headers: { Location: "https://other.example" } });
  assert.equal((await upstream(`${URL_B}2`, { headers: { AccountKey: "k" } })).status, 503);
  assert.deepEqual(failures, [302]);
});

test("drops the oldest reply when the cache holds too much or too many", async () => {
  for (const [size, fits] of [[1024 * 1024, 8], [1, 1000]] as const) {
    const { state, sent, read } = setup({ maxCallsPerMinute: Infinity, maxCallsPerClient: Infinity });
    state.reply = () => new Response("x".repeat(size));
    for (let i = 0; i <= fits; i++) await read(`${URL_A}${i}`);
    await read(`${URL_A}1`);
    assert.equal(sent.length, fits + 1);
    await read(`${URL_A}0`);
    assert.equal(sent.length, fits + 2);
  }
});

test("a refused call leaves nothing behind", async () => {
  const { state, sent, read, failures } = setup({ maxCallsPerMinute: 2 });
  await read(URL_A);
  await read(URL_B);
  // Far more refusals than the cache has room for.
  for (let i = 0; i < 1500; i++) assert.equal(await read(`${URL_B}${i}`), 503);
  assert.deepEqual([await read(URL_A), sent.length, failures[0]], ["one", 2, "over_budget"]);
  // It works as soon as the budget renews, without the wait that follows a failure.
  state.now += 59;
  assert.equal(await read(`${URL_B}7`), 503);
  state.now += 1;
  assert.equal(await read(`${URL_B}7`), "one");
});

test("a refused refresh still gives the previous reply, but not for long", async () => {
  const { state, read } = setup({ maxCallsPerClient: 1, cacheSeconds: 1 });
  await read(URL_A);
  state.now += 40;
  assert.equal(await read(URL_A), "one");
  const old = setup({ maxCallsPerMinute: 1, cacheSeconds: 1 });
  await old.read(URL_A);
  old.state.now += 92;
  await old.read(URL_B);
  assert.equal(await old.read(URL_A), 503);
});

test("one client's share does not limit another", async () => {
  const { read } = setup({ maxCallsPerClient: 1 });
  assert.deepEqual([await read(URL_A, "x"), await read(URL_B, "x"), await read(URL_B, "y")], ["one", 503, "one"]);
});

test("makes room by forgetting failures before replies", async () => {
  const { state, sent, read } = setup({ maxCallsPerMinute: Infinity, maxCallsPerClient: Infinity });
  await read(URL_A);
  state.reply = () => new Response("", { status: 500 });
  for (let i = 0; i < 1000; i++) await read(`${URL_B}${i}`);
  assert.equal(await read(URL_A), "one");
  assert.equal(sent.length, 1001);
});

test("does not forget a URL that is being fetched", async () => {
  const { state, sent, read } = setup({ maxCallsPerMinute: Infinity, maxCallsPerClient: Infinity });
  let finish = (_: Response) => {};
  state.reply = () => new Promise((resolve) => (finish = resolve));
  const first = read(URL_A);
  state.reply = () => new Response("two");
  for (let i = 0; i < 1001; i++) await read(`${URL_B}${i}`);
  const second = read(URL_A);
  finish(new Response("one"));
  assert.deepEqual([await first, await second], ["one", "one"]);
  assert.equal(sent.filter(({ url }) => url === URL_A).length, 1);
});

test("does not wait for another request's fetch longer than a call may take", { timeout: 3000 }, async () => {
  const { state, read } = setup({ timeoutMs: 100 });
  state.reply = () => new Promise(() => {});
  void read();
  const started = performance.now();
  assert.equal(await read(), 503);
  const waited = performance.now() - started;
  assert.ok(waited >= 90 && waited < 900, `${waited}`);
});

test("a caller that gives up stops waiting, but the call goes on for others and is no failure", async () => {
  const { state, sent, failures, forClient, upstream, read } = setup();
  let finish = (_: Response) => {};
  // Like the real fetch, it fails if the signal that it was given aborts.
  state.reply = (_, { signal }) => new Promise((resolve, reject) => {
    finish = resolve;
    signal!.addEventListener("abort", () => reject(signal!.reason));
  });
  const kept: Promise<unknown>[] = [];
  const caller = new AbortController();
  const first = forClient("a", (work) => kept.push(work))(URL_A, { signal: caller.signal });
  const other = read();
  const started = performance.now();
  assert.equal((await upstream(URL_A, { signal: AbortSignal.timeout(60) })).status, 503);
  caller.abort();
  assert.equal((await first).status, 503);
  assert.ok(performance.now() - started < 700);
  assert.equal(kept.length, 1);
  finish(new Response("one"));
  await kept[0];
  assert.deepEqual([await other, await read(), sent.length, failures], ["one", "one", 1, []]);
  // Its next refresh is slow too, but this time there is something to show.
  state.now += 30;
  assert.equal(await (await upstream(URL_A, { signal: AbortSignal.abort() })).text(), "one");
  finish(new Response("two"));
});

test("a caller with a copy can ask for a newer one", async () => {
  const { state, sent, forClient, read } = setup();
  const newer = async (than: number) => {
    const response = await forClient("client", undefined, than)(URL_A);
    return [await response.text(), Number(response.headers.get("Received-At")) / 1000 - state.now, sent.length];
  };
  state.now += 0.1234;
  await read();
  const got = Number((await forClient("client")(URL_A)).headers.get("Received-At")) / 1000;
  state.reply = () => new Response("two");
  // One that was made just now is not made again, even for a caller that asks for the future.
  state.now += 1;
  assert.deepEqual((await newer(Infinity)).filter((_, i) => i !== 1), ["one", 1]);
  state.now += 1;
  const answer = await newer(got);
  assert.ok(answer[0] === "two" && Math.abs(answer[1] as number) < 0.01 && answer[2] === 2);
  // Another phone with the first copy gets the second, without a call.
  state.now += 10;
  assert.deepEqual([(await newer(got))[0], sent.length], ["two", 2]);
  // If no newer one is to be had, the old one is better than nothing.
  state.reply = () => new Response(null, { status: 500 });
  assert.equal((await newer(state.now))[0], "two");
  assert.deepEqual([(await newer(state.now))[0], sent.length], ["two", 3]);
});

test("a refused key pauses all systems that use it, but a system without a key only fails", async () => {
  for (const status of [401, 403]) {
    const keyPause: Pause = { until: 0 };
    const [bus, train, other] = [setup({ keyPause }), setup({ keyPause }), setup()];
    bus.state.reply = other.state.reply = () => new Response(null, { status });
    assert.deepEqual([await bus.read(), await other.read()], [status, status]);
    assert.deepEqual([await bus.read(URL_B), await train.read(), await other.read(URL_B)], [503, 503, status]);
    assert.deepEqual([bus.sent.length, train.sent.length, other.sent.length], [1, 0, 2]);
    // One log line, not one for each call that was not made.
    assert.deepEqual([bus.failures, train.failures], [[status], []]);
    train.state.now += 299;
    assert.equal(await train.read(), 503);
    train.state.now += 1;
    assert.equal(await train.read(), "one");
  }
});

test("no call leaves its timer running, however it ends, as that would keep a shared object active", async (t) => {
  const pending = new Set<unknown>();
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  t.mock.method(globalThis, "setTimeout", ((work: () => void, ms: number) => {
    const timer = set(() => { pending.delete(timer); work(); }, ms);
    pending.add(timer);
    return timer;
  }) as typeof setTimeout);
  t.mock.method(globalThis, "clearTimeout", ((timer: NodeJS.Timeout) => { pending.delete(timer); clear(timer); }) as typeof clearTimeout);
  t.mock.method(AbortSignal, "timeout", () => assert.fail("it cannot be cancelled"));
  const replies: [string, () => Response | Promise<Response>][] = [
    ["ok", () => new Response("one")], ["status 500", () => new Response("down", { status: 500 })],
    ["network error", () => Promise.reject(new Error("reset"))], ["too large", () => new Response("x".repeat(200))],
  ];
  for (const [name, reply] of replies) {
    const limited = limitedFetch(async () => { assert.equal(pending.size, 1); return reply(); }, 5_000, 100);
    await limited(URL_A).catch(() => {});
    assert.equal(pending.size, 0, name);
  }
});

test("limitedFetch has the same time, size and redirect limits", async () => {
  const sent: RequestInit[] = [];
  let reply = (_: RequestInit): Response | Promise<Response> => new Response("one", { status: 429, headers: { "Retry-After": "5" } });
  const limited = limitedFetch(async (_, init = {}) => (sent.push(init), reply(init)), 30);
  const response = await limited(URL_A, { method: "POST", body: "token=k" });
  assert.deepEqual([response.status, await response.text(), response.headers.get("Retry-After"), sent[0]!.redirect], [429, "one", "5", "manual"]);
  reply = () => new Response("x".repeat(1024 * 1024 + 1));
  await assert.rejects(limited(URL_A), { message: "too_large" });
  reply = (init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
  const keepAlive = setTimeout(() => {}, 1000);
  await assert.rejects(limited(URL_A), { message: "timeout" });
  clearTimeout(keepAlive);
});
