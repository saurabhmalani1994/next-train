import assert from "node:assert/strict";
import test from "node:test";
import { BUSIEST, createDemand, hourly, plan } from "../src/budget.ts";
import { httpTimetable, STATION_CODES } from "../src/index.ts";
import { createNjtLiveProvider } from "../src/live.ts";
import { createRailData } from "../src/rail-data.ts";
import { at, ctx, loader, NEWARK, NY, ok, station } from "./helpers.ts";
import { EVENING, EVERY, H, HOBOKEN, item, memory, MIDNIGHT, NOON, server, setup, sources, split, TIMETABLE, TOMORROW } from "./live-helpers.ts";

/** A stored record with nothing spent. */
const usage = (over: Record<string, unknown> = {}) => ({
  version: 4, savedAt: 0, day: "20260105", letGo: 0, loginFailures: 0, nextLoginAt: 0, tokenAt: 0, tokenDead: false,
  refusedBy: [], blamed: [], failures: 0, lastFailureAt: 0, blocks: 0, pausedUntil: 0, tryAt: 0, aside: {}, worked: {}, ...over,
});

const never = () => new Promise<never>(() => {});
const hungBody = (count: () => void) => (async (url: string, init: RequestInit) => {
  if (url.endsWith("getToken")) return Response.json({ UserToken: "t" });
  void init.signal; // read when it is sent
  count();
  return new Response(new ReadableStream({ pull: never }));
}) as typeof fetch;

test("token: renewed before a day is up", async () => {
  const { get, log } = setup(() => [TOMORROW]);
  await get(NOON); await get(NOON + 22 * H); await get(NOON + 23 * H + 1);
  assert.deepEqual(log.tokens, ["token-1", "token-1", "token-2"]);
});

test("token: a failed renewal still uses the old one while it lasts, and is not repeated at once", async () => {
  const { get, log } = setup(() => [TOMORROW], {}, (n) => (n === 1 ? { UserToken: "token-1" } : 500));
  await get(NOON);
  assert.deepEqual(sources(await get(NOON + 23.5 * H)), ["live"]);
  assert.equal(log.logins, 2);
  await get(NOON + 23.9 * H);
  assert.equal(log.logins, 2);
  assert.deepEqual(sources(await get(NOON + 24.2 * H)), ["scheduled"]);
});

test("token: replaced when two stations refuse it, or one keeps on while nothing else works", async () => {
  const two = setup((_, n) => (n === 2 || n === 3 ? { errorMessage: "Invalid token." } : [EVENING]));
  await two.get(NOON);
  await two.get(NOON + 2 * H); await two.get(NOON + 2 * H + 1, NEWARK);
  assert.deepEqual(sources(await two.get(NOON + 2 * H + 61)), ["live"]);
  assert.deepEqual(two.log.tokens, ["token-1", "token-1", "token-1", "token-2"]);

  const one = setup((_, n) => (n === 2 || n === 3 ? 401 : [EVENING]));
  await one.get(NOON);
  for (let t = 2 * H; t < 2 * H + 300; t += 30) await one.get(NOON + t);
  assert.equal(one.log.tokens.at(-1), "token-2");
});

test("quota: checked again after a login, since others may have spent it meanwhile", async () => {
  const { log, fetch } = server(() => [TOMORROW]);
  const slow = (async (url: string, init: RequestInit) => {
    if (url.endsWith("getToken")) await new Promise((done) => setTimeout(done, 10));
    return fetch(url, init);
  }) as typeof globalThis.fetch;
  // At the last second of the day, one of two requests has been released.
  const api = createRailData({ username: "rider", password: "secret", dailyCalls: 2, store: memory({}, slow) });
  const results = await Promise.allSettled(["NY", "NP", "HB"].map((code) => api.call("getTrainSchedule19Rec", code, { station: code }, ctx(MIDNIGHT + 86_399, slow), (x) => x)));
  assert.deepEqual([log.boards, results.filter((r) => r.status === "fulfilled").length], [1, 1]);
});

test("a refusal by the server pauses every station, for up to an hour, and outlives a restart", async () => {
  for (const [reply, first] of [[429, 900], [{ errorMessage: "Daily usage limit reached" }, 900], [403, 3600]] as const) {
    const store = memory();
    const start = setup((_, n) => (n <= 2 ? [EVENING] : reply), { store });
    await start.p.departures([NY, NEWARK], ctx(NOON - 600, start.fetch));
    await start.get(NOON);
    const { p, get, log, fetch } = setup(() => reply, { store });
    // Newark's last answer was good, so it is tried after a minute, in case the refusal was only New York's.
    await get(NOON + 59, NEWARK);
    assert.equal(log.boards, 0);
    await get(NOON + 60, NEWARK);
    assert.equal(log.boards, 1);
    await get(NOON + 180, NEWARK);
    await p.departures([HOBOKEN], ctx(NOON + 60 + first - 1, fetch));
    assert.equal(log.boards, 1, "two stations were refused, so it is meant for the key");
    await p.departures([HOBOKEN], ctx(NOON + 60 + first, fetch));
    assert.equal(log.boards, 2);
  }
});

test("refreshes slow down as more stations are watched, and no live board is older than two minutes", async () => {
  const perStation = async (stations: number) => {
    const { p, log, fetch } = setup(() => [EVENING]);
    for (let t = 0; t < H; t += 30) {
      for (let i = 0; i < stations; i += 6) {
        for (const r of await p.departures(EVERY.slice(i, Math.min(i + 6, stations)), ctx(NOON + t, fetch, `c${i}`))) {
          if (sources(ok(r).departures)[0] === "live") assert.ok(NOON + t - ok(r).feedUpdatedAt <= 120);
        }
      }
    }
    return log.boards / stations;
  };
  assert.equal(await perStation(2), 60);
  assert.ok(await perStation(50) < 50);
});

test("stations nobody asks for any more stop counting", async () => {
  const { p, log, fetch, get } = setup(() => [EVENING], { dailyCalls: 5_000 });
  for (let i = 0; i < 160; i += 6) await p.departures(EVERY.slice(i, i + 6), ctx(NOON, fetch, `c${i}`));
  const start = log.boards;
  for (let t = 1200; t < 1200 + H; t += 30) await get(NOON + t);
  assert.equal(log.boards - start, 60);
});

test("one request refreshes at most three boards that could wait", async () => {
  const { p, log, fetch } = setup(() => [EVENING]);
  const six = EVERY.slice(0, 6);
  const total: number[] = [];
  for (const t of [0, 60, 65, 70]) { await p.departures(six, ctx(NOON + t, fetch)); total.push(log.boards); }
  assert.deepEqual(total, [6, 9, 12, 12]);
});

test("store: unreadable or unwritable stops live calls instead of losing count", async () => {
  const fail = async () => { throw new Error("disk"); };
  for (const store of [{ ...memory(), get: fail }, { ...memory(), put: fail }]) {
    const { get, log, problems } = setup(() => [item()], { store });
    assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
    assert.deepEqual([log.boards, log.logins, problems], [0, 0, ["store_failed"]]);
  }
});

test("store: a cancellation that cannot be saved is reported and kept in memory, and calls go on", async () => {
  const store = memory();
  const { put } = store;
  store.put = async (key, value) => { if (key === "gone") throw new Error("too large"); await put(key, value); };
  const { get, problems, log } = setup((_, n) => (n === 1 ? [item({ STATUS: "CANCELLED" }), item({ TRAIN_ID: "32", LINECODE: "NC" })] : 500), { store });
  await get(NOON);
  assert.ok(problems.includes("store_failed"));
  assert.deepEqual(split(await get(NOON + 200)).cancelled, [1800]);
  assert.equal(log.boards, 2);
});

test("deadline: hung storage, feed, body or timetable never holds up an answer", async () => {
  const make = (more: object) => createNjtLiveProvider({
    username: "rider", password: "secret", load: loader(TIMETABLE).load, deadlineMs: 100, timeoutMs: 5000, ...more,
  });
  const working = server(() => [item()]).fetch;
  for (const [store, fetch] of [
    [{ ...memory({}, working), get: never, put: never }, working], [{ ...memory({}, working), put: never }, working],
    [memory({}, working), never as typeof globalThis.fetch], [memory({}, working), hungBody(() => {})],
  ] as const) {
    const started = performance.now();
    assert.deepEqual(sources(ok((await make({ store }).departures([NY, NEWARK], ctx(NOON, fetch)))[0]).departures), ["scheduled"]);
    assert.ok(performance.now() - started < 400);
  }
  assert.equal((await make({ load: never, store: memory({}, working) }).departures([NY], ctx(NOON, never as typeof fetch)))[0].status, "error");
});

test("a hanging body times out by itself, so the next refresh can start", async () => {
  let calls = 0;
  const p = createNjtLiveProvider({ username: "a", password: "b", load: loader(TIMETABLE).load, store: memory({}, hungBody(() => {})), timeoutMs: 20 });
  await p.departures([NY], ctx(NOON, hungBody(() => calls++)));
  await p.departures([NY], ctx(NOON + 61, hungBody(() => calls++)));
  assert.equal(calls, 2);
});

test("an oversized reply is not read to the end", async () => {
  let sent = 0;
  const endless = (async (url: string) => (url.endsWith("getToken") ? Response.json({ UserToken: "t" })
    : new Response(new ReadableStream({ pull(c) { sent += 65_536; c.enqueue(new Uint8Array(65_536)); } })))) as typeof fetch;
  const p = createNjtLiveProvider({ username: "a", password: "b", load: loader(TIMETABLE).load, store: memory({}, endless) });
  assert.deepEqual(sources(ok((await p.departures([NY], ctx(NOON, endless)))[0]).departures), ["scheduled"]);
  assert.ok(sent < 1_000_000, String(sent));
});

test("settings that would remove a limit are refused", () => {
  for (const more of [{ dailyCalls: NaN }, { dailyCalls: Infinity }, { dailyCalls: 0 }, { dailyCalls: 40_001 }, { dailyCalls: "9" }, { dailyLogins: NaN },
    { dailyLogins: 11 }, { timeoutMs: NaN }, { deadlineMs: Infinity }, { baseUrl: "http://example.com" }]) {
    assert.throws(() => setup(() => [], more as object), RangeError, JSON.stringify(more));
  }
});

test("clock: nonsense times and boards from the future are not used", async () => {
  const { p, get, log, fetch } = setup(() => [item({ SCHED_DEP_DATE: "05-Jan-2026 02:00:00 PM" })]);
  for (const now of [NaN, 0, -1, 1e12]) assert.equal(JSON.stringify(await p.departures([NY], ctx(now, fetch))).includes("live"), false);
  assert.equal(log.logins, 0);
  await get(NOON + H);
  await get(NOON);
  assert.equal(log.boards, 2);
});

test("a saved board that arrives late does not replace a newer one", async () => {
  const store = memory();
  await setup(() => [TOMORROW], { store }).get(NOON - 100);
  const { get } = store;
  store.get = async (key) => { if (key.startsWith("board:")) await new Promise((done) => setTimeout(done, 80)); return get(key); };
  const { get: ask, log } = setup(() => [TOMORROW], { store, deadlineMs: 100 });
  assert.deepEqual(sources(await ask(NOON)), ["live"]);
  await new Promise((done) => setTimeout(done, 100));
  await ask(NOON + 30);
  assert.equal(log.boards, 1);
});

test("cancellations are saved when boards arrive together and storage takes a while", async () => {
  for (const delay of [0, 5]) {
    const store = memory();
    const { put } = store;
    store.put = async (key, value) => { await new Promise((done) => setTimeout(done, delay)); await put(key, value); };
    const { p, fetch } = setup((code) => [item({ TRAIN_ID: code === "NY" ? "31" : "32", STATUS: "CANCELLED" })], { store });
    // Not the first call, which waits for the login.
    await p.departures([HOBOKEN], ctx(NOON - 300, fetch));
    await p.departures([NY, NEWARK], ctx(NOON, fetch));
    const saved = (store.data.gone as { cancelled: object }[]).flatMap((g) => Object.keys(g.cancelled));
    assert.deepEqual(saved.sort(), ["HB", "NP", "NY"], String(delay));
  }
});

test("time spent on slow storage is taken off the wait for live times", async () => {
  const store = memory();
  const { get } = store;
  store.get = async (key) => { if (key.startsWith("board:")) await new Promise((done) => setTimeout(done, 750)); return get(key); };
  // The feed never answers. Live times get 1.8 s in all; if the storage's time came on top it would be 2.55 s.
  const { p } = setup(() => [TOMORROW], { store, deadlineMs: 3_000 });
  const started = performance.now();
  await p.departures([NY], ctx(NOON, never as typeof globalThis.fetch));
  const took = performance.now() - started;
  assert.ok(took > 1_500 && took < 2_400, `${took} ms`);
});

test("a problem callback that throws changes nothing", async () => {
  const { get, log } = setup(() => 500, { onProblem: () => { throw new Error("log"); } });
  assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
  await get(NOON + 20);
  assert.equal(log.boards, 1);
});

test("logins: refusals may not use the last one of the day; expiry may", async () => {
  const day = { "reserved:login:20260105": 3 };
  const { get, log } = setup(() => 401, { store: memory({ ...day, usage: usage({ token: "old", tokenAt: NOON - H }) }) });
  for (let t = 0; t < H; t += 30) await get(NOON + t, t % 60 ? NEWARK : NY);
  assert.equal(log.logins, 0);
  const expired = setup(() => [item()], { store: memory({ ...day, usage: usage({ token: "old", tokenAt: NOON - 25 * H }) }) });
  await expired.get(NOON);
  assert.equal(expired.log.logins, 1);
});

test("logins: the wait that a failed login asked for survives a restart", async () => {
  const store = memory();
  await setup(() => [], { store }, () => new Response("", { status: 503, headers: { "retry-after": "7200" } })).get(NOON);
  const { get, log } = setup(() => [item()], { store });
  await get(NOON + 7100);
  assert.equal(log.logins, 0);
  await get(NOON + 7201);
  assert.equal(log.logins, 1);
});

test("a token that another provider has saved is used instead of logging in again", async () => {
  const store = memory();
  // Both have read the store before either has a token, so only a second look can find it.
  let up = false;
  const [a, b] = [0, 1].map(() => setup(() => [item()], { store }, () => (up ? { Authenticated: "True", UserToken: "token-9" } : 500)));
  await a.get(NOON); await b.get(NOON);
  up = true;
  await a.get(NOON + 7201);
  assert.deepEqual(a.log.tokens, ["token-9"]);
  const before = b.log.logins;
  await b.get(NOON + 7230);
  assert.deepEqual([b.log.logins, b.log.tokens], [before, ["token-9"]]);
});

test("many providers on one store, all starting at once, stay within the login limit together", async () => {
  const store = memory();
  const many = Array.from({ length: 12 }, () => setup(() => [TOMORROW], { store }));
  for (let t = 0; t < 12 * H; t += 600) await Promise.all(many.map((m) => m.p.departures([NY, NEWARK], ctx(NOON + t, m.fetch))));
  const logins = many.reduce((sum, m) => sum + m.log.logins, 0);
  assert.ok(logins <= 4, String(logins));
});

test("a store that refuses, lies about type or cannot count stops the call", async () => {
  for (const reserve of [async () => false, async () => { throw new Error("disk"); }, async () => undefined as unknown as boolean]) {
    const { get, log } = setup(() => [item()], { store: { ...memory(), reserve } });
    assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
    assert.deepEqual([log.logins, log.boards], [0, 0]);
  }
  const old = setup(() => [item()], { store: { get: async () => undefined, put: async () => {} } as never });
  assert.deepEqual([sources(await old.get(NOON)), old.problems], [["scheduled"], ["no_store"]]);
});

test("quota: the default is 30,000, released through the day", async () => {
  assert.ok(plan(30_000, 0, MIDNIGHT).bank >= 100);
  assert.ok(plan(30_000, 0, MIDNIGHT + 86_399).bank > 29_900);
  for (let t = 0; t < 86_400; t += 600) assert.equal(plan(30_000, 30_000, MIDNIGHT + t).bank, 0);
  const asked: [string, number][] = [];
  const store = memory();
  const { reserve } = store;
  store.reserve = async (kind, day, max) => { asked.push([kind, max]); return reserve(kind, day, max); };
  await setup(() => [TOMORROW], { store }).get(MIDNIGHT + 86_399);
  assert.deepEqual(asked, [["login", 4]]);
});

test("one station's Retry-After pauses that station only; three failures in a row pause all, for an hour at most", async () => {
  const day = { status: 503, headers: { "retry-after": "86400" } };
  const one = setup((code) => (code === "NP" ? new Response("", day) : [EVENING]));
  await one.get(NOON, NEWARK);
  assert.deepEqual(sources(await one.get(NOON + 1)), ["live"]);
  await one.get(NOON + 10 * H, NEWARK);
  assert.equal(one.log.boards, 2);

  for (const value of ["86400", new Date((NOON + 86_400) * 1000).toUTCString()]) {
    let down = false; // the three have worked before
    const all = setup(() => (down ? new Response("", { status: 503, headers: { "retry-after": value } }) : [EVENING]));
    await all.p.departures(EVERY.slice(0, 3), ctx(NOON - 600, all.fetch));
    all.log.boards = 0;
    down = true;
    for (let i = 0; i < 3; i++) await all.p.departures([EVERY[i]], ctx(NOON + i, all.fetch));
    await all.p.departures([EVERY[3]], ctx(NOON + 3500, all.fetch));
    assert.equal(all.log.boards, 3);
    // Then one request tries, not all six.
    await all.p.departures(EVERY.slice(3, 9), ctx(NOON + 3700, all.fetch));
    assert.equal(all.log.boards, 4);
  }
});

test("of two pauses the later one holds", async () => {
  const { p, log, fetch } = setup((code, n) => (n <= 3 ? [EVENING] : code === "NY" ? 403 : 429));
  await p.departures([NEWARK, NY, HOBOKEN], ctx(NOON - 600, fetch));
  await p.departures([NEWARK], ctx(NOON, fetch));
  await p.departures([NY], ctx(NOON + 60, fetch)); // an hour, because of the 403
  await p.departures([HOBOKEN], ctx(NOON + 120, fetch)); // half an hour
  assert.equal(log.boards, 6);
  await p.departures([station("148")], ctx(NOON + 3600, fetch));
  assert.equal(log.boards, 6);
});

test("a storage call that hangs once does not block live data afterwards", async () => {
  for (const method of ["get", "put", "reserve"] as const) {
    const store = memory();
    const real = store[method] as (...args: unknown[]) => Promise<unknown>;
    let hung = false;
    Object.assign(store, { [method]: (...args: unknown[]) => (hung ? real(...args) : ((hung = true), never())) });
    const { p, fetch } = setup(() => [EVENING], { store, deadlineMs: 3000 });
    await p.departures([NY], ctx(NOON, fetch));
    await new Promise((done) => setTimeout(done, 300));
    assert.deepEqual(sources(ok((await p.departures([NY], ctx(NOON + 3600, fetch)))[0]).departures), ["live"], method);
  }
});

test("store: a damaged or foreign record is replaced, and the store's counts still hold", async () => {
  for (const bad of ["junk", [], { version: 1 }, { version: 4 }, usage({ letGo: -5 }), usage({ aside: { NY: 1 } }), usage({ token: 7 })]) {
    const { get, log } = setup(() => [TOMORROW], { store: memory({ usage: bad }) });
    assert.deepEqual(sources(await get(NOON)), ["live"], JSON.stringify(bad));
    assert.equal(log.logins, 1);
    const spent = setup(() => [TOMORROW], { store: memory({ usage: bad, "reserved:login:20260105": 4 }) });
    await spent.get(NOON);
    assert.equal(spent.log.logins, 0);
  }
});

test("store: remembered trains are pruned by age and capped in total", async () => {
  const store = memory();
  const { get } = setup((_, n) => Array.from({ length: 100 }, (_, i) => item({ TRAIN_ID: `${n * 100 + i}ABCDEFGH`, STATUS: "CANCELLED" })), { store });
  for (let i = 0; i < 30; i++) await get(NOON + i, EVERY[i], `c${i}`);
  await get(NOON + 100, EVERY[30], "last");
  const size = JSON.stringify(store.data.gone).length;
  assert.ok(size <= 100_000 && size > 80_000, String(size));
  const next = setup(() => [item({ TRAIN_ID: "7", STATUS: "CANCELLED", SCHED_DEP_DATE: "05-Jan-2026 08:00:00 PM" })], { store });
  await next.get(NOON + 7 * H);
  assert.deepEqual(store.data.gone.map((g: { train: string }) => g.train), ["7"]);
});

test("a train number that is too long is ignored", async () => {
  const store = memory();
  await setup(() => [item({ TRAIN_ID: "1234567890123", STATUS: "CANCELLED" }), item({ TRAIN_ID: "7", LINECODE: "NC" })], { store }).get(NOON);
  assert.equal(store.data.gone, undefined);
});

test("clock: a saved day far ahead does not end live data, and slipping back a day keeps the count", async () => {
  const far = setup(() => [TOMORROW], { store: memory({ usage: usage({ day: "20990101", letGo: 30_000, pausedUntil: 4e9, nextLoginAt: 4e9 }) }) });
  await far.get(NOON);
  assert.deepEqual(sources(await far.get(NOON + H + 1)), ["live"]);
  const back = setup(() => [item()], { store: memory({ usage: usage({ day: "20260106", letGo: 30_000 }) }) });
  await back.get(MIDNIGHT + 86_000);
  assert.equal(back.log.logins, 0);
});

test("a login that fails or hangs is forgotten: later riders are served and a new one is tried", async () => {
  for (const first of [() => new Promise<Response>(() => {}), async () => { throw new Error("reset"); }, async () => new Response("<html>")]) {
    const { fetch, log } = server(() => [EVENING]);
    let logins = 0;
    const broken = ((url: string, init: RequestInit) => (url.endsWith("getToken") && logins++ === 0 ? (void init.signal, first()) : fetch(url, init))) as typeof globalThis.fetch;
    const p = createNjtLiveProvider({ username: "rider", password: "secret", load: loader(TIMETABLE).load, store: memory({}, broken), deadlineMs: 200, timeoutMs: 30 });
    const ask = async (now: number) => sources(ok((await p.departures([NY], ctx(now, broken)))[0]).departures);
    assert.deepEqual(await ask(NOON), ["scheduled"]);
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(await ask(NOON + 1801), ["live"]);
    assert.equal(log.logins, 1);
  }
});

test("logins are reserved first and use the store's own fetch; boards use the rider's", async () => {
  const order: string[] = [];
  const store = memory();
  const { reserve } = store;
  store.reserve = async (kind, day, max) => { order.push(`reserve ${kind} ${day}`); return reserve(kind, day, max); };
  const { p, fetch } = setup(() => [EVENING], { store });
  const by = (who: string) => (async (url: string, init: RequestInit) => { order.push(`${who} ${url.split("/").pop()}`); return fetch(url, init); }) as typeof globalThis.fetch;
  store.loginFetch = by("store");
  await p.departures([NY], ctx(NOON, by("rider")));
  await p.departures([NY], ctx(NOON + 60, by("rider")));
  assert.deepEqual(order, ["reserve login 20260105", "store getToken", "rider getTrainSchedule19Rec", "rider getTrainSchedule19Rec"]);
});

test("every request, the timetable's too, goes through ctx.fetch", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("the global fetch was used"); };
  try {
    const api = server(() => [item()]);
    const urls: string[] = [];
    const all = (async (url: string, init: RequestInit) => {
      urls.push(url);
      return url.startsWith("https://app.example/njt/") ? Response.json(TIMETABLE[url.slice("https://app.example/njt/".length)]) : api.fetch(url, init);
    }) as typeof fetch;
    const p = createNjtLiveProvider({ username: "rider", password: "secret", load: httpTimetable("https://app.example/njt"), store: memory({}, all) });
    const list = ok((await p.departures([NY], ctx(NOON, all)))[0]).departures;
    assert.deepEqual([...new Set(list.map((d) => d.source))].sort(), ["live", "scheduled"]);
    assert.equal(urls.length, 4);
  } finally {
    globalThis.fetch = real;
  }
});

test("several slow calls together still fit the deadline", async () => {
  const quick = server(() => [item()]);
  const slow = (async (url: string, init: RequestInit) => {
    await new Promise((done) => setTimeout(done, 60)); // each is well under its own limit
    return quick.fetch(url, init);
  }) as typeof fetch;
  const load = async (path: string) => { await new Promise((done) => setTimeout(done, 60)); return structuredClone(TIMETABLE[path]); };
  const p = createNjtLiveProvider({ username: "rider", password: "secret", load, store: memory({}, slow), deadlineMs: 150, timeoutMs: 100 });
  const started = performance.now();
  await p.departures([NY, NEWARK], ctx(NOON, slow));
  assert.ok(performance.now() - started < 300);
});

test("expired token, refused login, an error with status 200 and a spent quota never read as no trains", async () => {
  const down = async () => { throw new Error("down"); };
  const cases: [string, Parameters<typeof setup>[0], object, Parameters<typeof setup>[2]][] = [
    ["expired token", () => ({ errorMessage: "Invalid token." }), { store: memory({ usage: usage({ token: "old", tokenAt: NOON - 20 * H }) }) }, undefined],
    ["refused login", () => [item()], {}, () => ({ Authenticated: "False", UserToken: null })],
    ["error with status 200", () => ({ errorMessage: "Something is wrong" }), {}, undefined],
    ["empty answer", () => "", {}, undefined],
    ["spent by our count", () => [item()], { store: memory({ usage: usage({ letGo: 40_000 }) }) }, undefined],
    ["spent by theirs", () => ({ errorMessage: "Daily usage limit reached" }), {}, undefined],
  ];
  for (const [name, reply, more, login] of cases) {
    const list = await setup(reply, more, login).get(NOON);
    assert.deepEqual([sources(list), list.length > 0], [["scheduled"], true], name);
    const { p, fetch } = setup(reply, { ...more, load: down }, login);
    assert.deepEqual(await p.departures([NY], ctx(NOON, fetch)), [{ stationId: "njt:105", status: "error", error: "upstream_unavailable" }], name);
  }
});

test("storage that hangs or fails before the first login costs half a minute, and no login if it was not counted", async () => {
  for (const method of ["put", "reserve"] as const) {
    const store = memory();
    const real = store[method] as (...args: unknown[]) => Promise<unknown>;
    let first = true;
    Object.assign(store, { [method]: (...args: unknown[]) => (first ? ((first = false), Promise.reject(new Error("disk"))) : real(...args)) });
    const { get, log } = setup(() => [item()], { store });
    assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
    assert.deepEqual([log.logins, store.data["reserved:login:20260105"]], [0, undefined]);
    assert.deepEqual(sources(await get(NOON + 29)), ["scheduled"]);
    assert.deepEqual(sources(await get(NOON + 31)), ["live"]);
    assert.equal(log.logins, 1);
  }
});

test("logins: one station that keeps refusing the token causes one login a day", async () => {
  const { p, log, fetch } = setup((code) => (code === "NP" || code === "HB" ? 401 : [TOMORROW]));
  for (let t = 0; t < 8 * H; t += 60) await p.departures([NEWARK, HOBOKEN], ctx(NOON + t, fetch));
  assert.equal(log.logins, 2);
});

test("the requests released by each hour are never exceeded, whoever asks", async () => {
  const { p, log, fetch } = setup(() => [TOMORROW], { dailyCalls: 1000 });
  let before = 0;
  for (let hour = 0; hour < 24; hour++) {
    for (let s = 0; s < H; s += 40) {
      const i = (s / 40) % 27;
      await p.departures(EVERY.slice(i * 6, i * 6 + 6), ctx(MIDNIGHT + hour * H + s, fetch, `c${hour} ${s}`));
    }
    assert.ok(log.boards <= plan(1000, 0, MIDNIGHT + (hour + 1) * H - 1).bank, `${log.boards} by hour ${hour + 1}`);
    before = log.boards;
  }
  assert.ok(before > 700, String(before));
});

test("ranking: the busiest stations first, then by how many clients ask; one client counts once in five minutes", () => {
  const d = createDemand();
  for (let i = 0; i < 5; i++) d.add("AB", NOON + i, "same");
  for (const c of ["x", "y"]) d.add("LB", NOON, c);
  d.add("NY", NOON, "x");
  assert.deepEqual(["NY", "LB", "AB"].map((c) => d.rank(c, NOON)), [0, 1, 2]);
  for (let i = 0; i < 20; i++) d.add(`Z${i}`, NOON, "greedy");
  assert.deepEqual([d.wanted("Z11"), d.wanted("Z12"), d.active()], [true, false, 15]);
  d.add("Z12", NOON + 300, "greedy");
  assert.ok(d.wanted("Z12"));
});

test("a redirect is refused, not followed", async () => {
  const { get, log, problems } = setup(() => new Response(null, { status: 302, headers: { location: "https://example.com/" } }));
  assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
  assert.deepEqual([log.boards, problems], [1, ["http_error"]]);
  // The pretend server checks that every request asks for redirects not to be followed.
});

test("the client is never saved", async () => {
  const store = memory();
  await setup(() => [item({ STATUS: "CANCELLED" })], { store }).get(NOON, NY, "client-name");
  assert.doesNotMatch(JSON.stringify(store.data), /client-name/);
});

test("boards read together are saved together, so none of their cancellations is lost when the object sleeps", async () => {
  const api = server((code) => [item({ TRAIN_ID: `9${code.charCodeAt(0)}${code.charCodeAt(1)}`, STATUS: "CANCELLED" })]);
  let n = 0;
  const staggered = (async (url: string, init: RequestInit) => {
    if (!url.endsWith("getToken")) await new Promise((done) => setTimeout(done, 5 * n++));
    return api.fetch(url, init);
  }) as typeof fetch;
  const store = memory({}, staggered);
  const p = createNjtLiveProvider({ username: "rider", password: "secret", load: loader(TIMETABLE).load, store });
  await p.departures(EVERY.slice(0, 6), ctx(NOON, staggered));
  assert.equal(store.data.gone.length, 6);
});

test("in a pause, a station whose last answer was good does not wait for one that is failing", async () => {
  const [a, b, c, weak] = EVERY.slice(0, 4);
  const { p, fetch } = setup((code, n) => (code === "NY" || n <= 4 ? [TOMORROW] : 500));
  await p.departures([NY, a, b, c], ctx(NOON, fetch));
  for (const [i, s] of [a, b, c].entries()) await p.departures([s], ctx(NOON + 200 + i, fetch));
  const live = async (t: number) => sources(ok((await p.departures([NY], ctx(NOON + t, fetch)))[0]).departures)[0] === "live";
  assert.ok(!await live(261)); // all wait for a minute
  let release = () => {};
  const slow = (async () => { await new Promise<void>((done) => { release = done; }); return new Response("", { status: 500 }); }) as unknown as typeof globalThis.fetch;
  const waiting = p.departures([weak], ctx(NOON + 262, slow));
  await new Promise((done) => setTimeout(done, 5));
  assert.ok(await live(262));
  release();
  await waiting;
});

test("a station that answers 403 before it has ever worked is left alone for an hour", async () => {
  const { get, log } = setup((code) => (code === "NP" ? 403 : [TOMORROW]));
  for (let t = 0; t < H; t += 60) await get(NOON + t, NEWARK);
  assert.equal(log.boards, 1);
});

test("stations that stopped working hours ago no longer pause the others, but in an outage of everything they do", async () => {
  const [a, b, c] = EVERY.slice(0, 3);
  let broken = false;
  const { p, get, log, fetch } = setup((code) => (broken && code !== "NY" ? 500 : [TOMORROW]));
  await p.departures([a, b, c], ctx(NOON, fetch));
  broken = true;
  await get(NOON + 2 * H);
  for (const [i, s] of [a, b, c].entries()) await p.departures([s], ctx(NOON + 2 * H + 150 + i, fetch));
  assert.deepEqual(sources(await get(NOON + 2 * H + 170)), ["live"]);
  assert.equal(log.boards, 8);

  const all = setup((_, n) => (n <= 3 ? [TOMORROW] : 500));
  await all.p.departures([a, b, c], ctx(NOON, all.fetch));
  for (const [i, s] of [a, b, c].entries()) await all.p.departures([s], ctx(NOON + 2 * H + i, all.fetch));
  await all.get(NOON + 2 * H + 10);
  assert.equal(all.log.boards, 6);
});

/** As the Worker's: the error comes from another package, so only its name and reason can be relied on. */
const refuse = (reason: string) => (async () => { throw Object.assign(new Error(reason), { name: "CallRefused", reason }); }) as unknown as typeof fetch;

test("a rider without calls left harms nobody: not the station, not the pause, not those waiting for the same board", async () => {
  const store = memory();
  const { p, log, fetch, problems } = setup(() => [EVENING], { store });
  const ask = async (t: number, by: typeof fetch) => sources(ok((await p.departures([NY], ctx(NOON + t, by)))[0]).departures);
  assert.deepEqual(await ask(0, fetch), ["live"]);
  const slowRefusal = (async () => { await new Promise((done) => setTimeout(done, 10)); return refuse("client_share")("x"); }) as unknown as typeof fetch;
  for (let t = 200; t < 1000; t += 200) {
    // The refused one asks first; the others wait for its board, and one of them then gets it for all.
    const answers = await Promise.all([ask(t, slowRefusal), ask(t, slowRefusal), ask(t, fetch), ask(t, fetch)]);
    assert.deepEqual(answers.slice(2), [["live"], ["live"]]);
    // It is given a board that someone else has fetched.
    assert.deepEqual(await ask(t + 60, refuse("client_share")), ["live"]);
  }
  assert.equal(log.boards, 5);
  assert.deepEqual([...new Set(problems)], ["client_share"]);
  assert.deepEqual(await ask(2000, refuse("client_share")), ["scheduled"]);
  assert.deepEqual([store.data.usage.failures, store.data.usage.aside], [0, {}]);
});

test("the day's calls used up, or calls that cannot be counted: the timetable, without a failure", async () => {
  for (const [reason, problem] of [["daily_limit", "quota_spent"], ["not_counted", "store_failed"]]) {
    const { p, fetch, problems } = setup(() => [EVENING]);
    await p.departures([NEWARK], ctx(NOON, fetch));
    for (const t of [10, 20, 30, 40]) assert.deepEqual(sources(ok((await p.departures([NY], ctx(NOON + t, refuse(reason))))[0]).departures), ["scheduled"]);
    assert.deepEqual([...new Set(problems)], [problem]);
    if (reason === "not_counted") assert.deepEqual(sources(ok((await p.departures([NY], ctx(NOON + 50, fetch)))[0]).departures), ["live"]);
  }
});

test("a refused login is no failed login", async () => {
  const store = memory();
  store.loginFetch = refuse("daily_limit");
  const { get, log } = setup(() => [EVENING], { store });
  assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
  assert.deepEqual([log.logins, store.data.usage.loginFailures], [0, 0]);
});

test("after a quiet day no hour gets more than about twice its share, and one UTC day stays below 50,000 writes", async () => {
  const store = memory({}, (async () => Response.json({ UserToken: "t" })) as typeof fetch);
  let writes = 0;
  const { put } = store;
  store.put = async (key, value) => { writes++; await put(key, value); };
  const { log, fetch } = server(() => []);
  const api = createRailData({ username: "rider", password: "secret", store });
  // From 19:00 in New York, which is midnight in UTC, everything that may be spent is spent.
  let calls = 0, inHour = 0;
  await api.call("x", "NY", { station: "NY" }, ctx(MIDNIGHT, async (url, init) => String(url).endsWith("getToken") ? Response.json({ UserToken: "t" }) : Response.json({})), (x) => x);
  writes = 0;
  const quick = (async (url: string) => {
    if (url.endsWith("getToken")) return Response.json({ UserToken: "t" });
    calls++;
    return new Response("[]");
  }) as unknown as typeof fetch;
  for (let t = 19 * H; t < 43 * H; t += 60) {
    if (t % H === 0) inHour = calls;
    const now = MIDNIGHT + t;
    for (let { bank } = await api.plan("NY", now); bank > 0; bank--) await api.call("x", "NY", {}, ctx(now, quick), () => []).catch(() => {});
    assert.ok(calls - inHour <= 2.1 * hourly(30_000, now) + 130, `${calls - inHour} at ${t / H}`);
  }
  assert.ok(calls > 30_000 && calls < 40_000, String(calls));
  // The Worker saves its count for every tenth call.
  assert.ok(writes + calls / 10 < 10_000, `${writes} writes, ${calls} calls`);
  assert.equal(log.logins, 0);
});

test("a limit message counts only if it says so", async () => {
  for (const [errorMessage, problem] of [["Daily usage limit reached", "quota_refused"], ["You have exceeded the limit", "quota_refused"], ["Limited service today", "malformed"], ["No limit set", "malformed"]]) {
    const { get, problems } = setup(() => ({ errorMessage }));
    await get(NOON);
    assert.deepEqual(problems, [problem], errorMessage);
  }
});

test("live stays off without the store's own fetch for logins", async () => {
  const { get, log, problems } = setup(() => [item()], { store: { ...memory(), loginFetch: undefined } as never });
  assert.deepEqual([sources(await get(NOON)), log.logins, log.boards, problems], [["scheduled"], 0, 0, ["no_store"]]);
});

test("one station alone pauses the others for a minute at most", async () => {
  const [a, other] = EVERY.slice(0, 2);
  // Its answers in turn, and how long after the last one a station that never worked is asked, and whether it is tried.
  for (const [answers, wait, tried] of [[[500, 500, 500], 1, true], [[500, 429], 1, true], [[403], 59, false], [[403], 61, true], [[429], 61, true]] as const) {
    let n = 0;
    const { p, log, fetch } = setup((code) => (code === "NY" || n === 0 ? [TOMORROW] : code === STATION_CODES[a.id.slice(4)] ? answers[n - 1] : 500));
    await p.departures([a], ctx(NOON, fetch));
    let t = 0;
    for (n = 1; n <= answers.length; n++) await p.departures([a], ctx(NOON + (t += 200 * n), fetch));
    const before = log.boards;
    assert.equal(before, 1 + answers.length);
    await p.departures([other], ctx(NOON + t + wait, fetch));
    assert.equal(log.boards - before, tried ? 1 : 0, `${answers} ${wait}`);
  }
});

test("a refusal at midnight that is still about the day before does not end the new day", async () => {
  const { p, fetch } = setup(() => [{ ...TOMORROW, SCHED_DEP_DATE: "06-Jan-2026 01:30:00 AM" }]);
  await p.departures([NEWARK], ctx(MIDNIGHT + 86_300, fetch));
  assert.deepEqual(sources(ok((await p.departures([NY], ctx(MIDNIGHT + 86_401, refuse("daily_limit"))))[0]).departures), ["scheduled"]);
  assert.deepEqual(sources(ok((await p.departures([NY], ctx(MIDNIGHT + 86_460, fetch)))[0]).departures), ["live"]);
});

test("a login that could not be counted for the key is tried again after half a minute, and uses up no login", async () => {
  const store = memory();
  const { get, fetch, log } = setup(() => [item()], { store });
  store.loginFetch = refuse("not_counted");
  for (let t = 0; t < 600; t += 31) await get(NOON + t);
  assert.deepEqual([log.logins, store.data["reserved:login:20260105"]], [0, 1]);
  store.loginFetch = fetch;
  assert.deepEqual(sources(await get(NOON + 651)), ["live"]);
  assert.equal(store.data["reserved:login:20260105"], 1);
});

test("a call that is counted too late is not sent any more, and leaves no timer", async (t) => {
  const real = globalThis.setTimeout;
  const started: number[] = [];
  // The limit for counting, shortened.
  t.mock.method(globalThis, "setTimeout", ((work: () => void, ms: number) => (started.push(ms), real(work, ms === 8_000 ? 20 : ms))) as typeof setTimeout);
  let isLate = false, aborted: boolean | undefined;
  const { p, fetch, log } = setup(() => [TOMORROW]);
  const slow = (async (url: string, init: RequestInit) => {
    await new Promise((done) => real(done, 60));
    started.length = 0;
    aborted = init.signal!.aborted;
    isLate = true;
    return fetch(url, init);
  }) as typeof globalThis.fetch;
  assert.deepEqual(sources(ok((await p.departures([NY], ctx(NOON, slow)))[0]).departures), ["scheduled"]);
  while (!isLate) await new Promise((done) => real(done, 5));
  assert.deepEqual([aborted, started, log.logins], [true, [], 1]);
});

test("slow counting before a call is sent is not the feed's fault; a slow feed is", async (t) => {
  for (const isSent of [false, true]) {
    const store = memory();
    const { p, fetch, problems } = setup(() => [EVENING], { store, timeoutMs: 50, deadlineMs: 400 });
    await p.departures([NEWARK], ctx(NOON, fetch));
    const slow = (async (url: string, init: RequestInit) => {
      if (!isSent) await new Promise((done) => setTimeout(done, 100));
      void init.signal;
      if (isSent) await new Promise((done) => setTimeout(done, 100));
      return fetch(url, init);
    }) as typeof globalThis.fetch;
    const list = ok((await p.departures([NY], ctx(NOON + 5, slow)))[0]).departures;
    assert.deepEqual([sources(list), problems], isSent ? [["scheduled"], ["network_error"]] : [["live"], []]);
  }
  // Counting that never ends is given up without blaming the station.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = memory();
  const { p, fetch } = setup(() => [EVENING], { store, deadlineMs: 60_000 });
  await p.departures([NEWARK], ctx(NOON, fetch));
  const waiting = p.departures([NY], ctx(NOON + 5, never as typeof globalThis.fetch));
  for (let i = 0; i < 50; i++) await Promise.resolve();
  t.mock.timers.tick(8_000);
  assert.deepEqual(sources(ok((await waiting)[0]).departures), ["scheduled"]);
  const [again] = await p.departures([NY], ctx(NOON + 6, fetch));
  assert.deepEqual(sources(ok(again).departures), ["live"]);
});

test("riders waiting for a board whose call could not be counted get it themselves", async () => {
  const { p, fetch } = setup(() => [EVENING]);
  const slowly = (async () => { await new Promise((done) => setTimeout(done, 10)); return refuse("not_counted")("x"); }) as unknown as typeof globalThis.fetch;
  await p.departures([NEWARK], ctx(NOON, fetch));
  const [first, second] = await Promise.all([slowly, fetch].map(async (by) => sources(ok((await p.departures([NY], ctx(NOON + 5, by)))[0]).departures)));
  assert.deepEqual([first, second], [["scheduled"], ["live"]]);
});

test("extra stations of one client are only fetched from calls that would be left over", async () => {
  // At this size there are never enough calls for twelve stations.
  const { p, fetch } = setup((code) => { asked.add(code); return [TOMORROW]; }, { dailyCalls: 2_000 });
  const asked = new Set<string>();
  for (let s = 0; s < H; s++) await p.departures([EVERY[s % 60]], ctx(NOON + s, fetch, "greedy"));
  const extra = EVERY.slice(12, 60).map((s) => STATION_CODES[s.id.slice(4)]).filter((code) => !BUSIEST.has(code));
  assert.ok(asked.size > 5);
  const wanted = asked.size - extra.filter((code) => asked.has(code)).length;
  assert.ok(extra.filter((code) => asked.has(code)).length <= wanted, [...asked].join());
});

test("writes stay few when every second answer is a refused token", async () => {
  const store = memory();
  let writes = 0;
  const { put } = store;
  store.put = async (key, value) => { if (!key.startsWith("board:")) writes++; await put(key, value); };
  const { p, log, fetch } = setup((_, n) => (n % 2 ? [TOMORROW] : 401), { store });
  for (let t = 0; t < H; t += 1) await p.departures([EVERY[t % 100]], ctx(NOON + 5 * H + t, fetch, `c${t % 10}`));
  assert.ok(log.boards > 300, String(log.boards));
  assert.ok(writes <= 3600 / 10 + 60, `${writes} for ${log.boards} calls`);
});

test("a timetable that cannot be loaded is reported once for each request, with or without live data", async () => {
  const wrongAddress = httpTimetable("https://app.example/typo", 1000, (async () => new Response("", { status: 404 })) as typeof fetch);
  const failures = [wrongAddress, async () => { throw new Error("down"); }, never];
  for (const load of failures) {
    const { p, fetch, problems } = setup(() => [item()], { load, deadlineMs: 100 });
    const results = await p.departures([NY, NEWARK, station("0")], ctx(NOON, fetch));
    assert.deepEqual([results[0].status, problems], ["ok", ["timetable_failed"]]);
  }
  const off = setup(() => [], { load: wrongAddress, username: undefined });
  await off.p.departures([NY, NEWARK], ctx(NOON));
  assert.deepEqual(off.problems, ["timetable_failed"]);
  // An unknown station is no failure of the timetable, nor is a working one.
  const fine = setup(() => [item()]);
  await fine.p.departures([NY, station("0")], ctx(NOON, fine.fetch));
  assert.deepEqual(fine.problems, []);
});

test("calls that were let go are saved before the next call, a tenth of an hour's share ahead, and never offered again", async () => {
  const store = memory();
  const saves: number[] = [];
  const { put } = store;
  // Without saved boards, as after the first 10,000 calls of a day.
  store.put = async (key, value) => { if (key.startsWith("board:")) return; if (key === "usage") saves.push((value as { letGo: number }).letGo); await put(key, value); };
  const normal = Math.ceil(hourly(30_000, NOON));
  // One rider, asleep before every request.
  const ask = (t: number) => setup(() => [TOMORROW], { store }).get(NOON + t);
  await ask(0);
  const released = plan(30_000, 0, NOON).bank;
  assert.equal(saves.at(-1), released - normal + Math.ceil(normal / 10));
  const first = saves.length;
  for (let t = 30, made = 1; t < H; t += 30, made++) {
    await ask(t);
    // What a new object would offer is never more than an hour's share.
    assert.ok(plan(30_000, made + saves.at(-1)!, NOON + t).bank <= normal, String(t));
  }
  // Ten for the pace, and two for the station that worked.
  assert.ok(saves.length - first <= 14, String(saves.length - first));
  assert.ok(saves.every((n, i) => n >= (saves[i - 1] ?? 0)), saves.join());
  // All that a new object offers after a night, an hour's share, can be spent only once.
  let made = 0;
  for (let i = 0; i < 100; i++) {
    const { p, log, fetch } = setup(() => [TOMORROW], { store });
    await Promise.all(EVERY.slice(i % 5 * 30, i % 5 * 30 + 30).map((s, k) => p.departures([s], ctx(NOON + 2 * H + i, fetch, `c${i} ${k}`))));
    made += log.boards;
  }
  assert.ok(made > normal / 2 && made <= normal + 40, `${made} of ${normal}`);
});

test("a night hour's calls stay near its share, asleep after every ninety seconds", async () => {
  const night = memory();
  let calls = 0;
  for (let start = 0; start < H; start += 100) {
    const one = setup(() => [TOMORROW], { store: night });
    for (let t = 0; t < 90; t++) await one.p.departures([EVERY[(start + t) % 150]], ctx(MIDNIGHT + 2 * H + start + t, one.fetch, `c${t}`));
    calls += one.log.boards;
  }
  const share = hourly(30_000, MIDNIGHT + 2.5 * H);
  assert.ok(calls <= 2 * share + 10, `${calls} calls for a share of ${share}`);
});

test("a request from before midnight that is still on its way does not use up the new day", async () => {
  const { p, fetch } = setup(() => [TOMORROW]);
  await p.departures([NEWARK], ctx(MIDNIGHT + 86_300, fetch));
  let refuse = () => {};
  const slow = ((_: string, init: RequestInit) => new Promise((_answer, reject) => {
    void init.signal; // read when it is sent
    refuse = () => reject(Object.assign(new Error("x"), { name: "CallRefused", reason: "client_share" }));
  })) as typeof globalThis.fetch;
  const first = p.departures([NY], ctx(MIDNIGHT + 86_398, slow, "a"));
  // Waits for the same board, and asks for it itself once the first is refused.
  const second = p.departures([NY], ctx(MIDNIGHT + 86_399, fetch, "b"));
  await new Promise((done) => setTimeout(done, 10));
  await p.departures([HOBOKEN], ctx(MIDNIGHT + 86_401, fetch, "c"));
  refuse();
  await Promise.all([first, second]);
  for (const t of [60, 8 * H, 12 * H]) {
    assert.deepEqual(sources(ok((await p.departures([NEWARK], ctx(MIDNIGHT + 86_400 + t, fetch, "d")))[0]).departures), ["live"], String(t));
  }
});

test("without the count of the day's calls there is no live data, and the count starts again at midnight", async () => {
  for (const callsToday of [async () => { throw new Error("down"); }, never, async () => NaN]) {
    const { get, log } = setup(() => [TOMORROW], { store: { ...memory(), callsToday } });
    assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
    assert.deepEqual([log.logins, log.boards], [0, 0]);
  }
  const { callsToday: _, ...without } = memory();
  const { get, problems } = setup(() => [TOMORROW], { store: without as ReturnType<typeof memory> });
  await get(NOON);
  assert.ok(problems.includes("no_store"));

  const store = memory({ today: "20260105", calls: { day: "20260105", used: 30_000 } });
  const spent = setup(() => [TOMORROW], { store });
  assert.deepEqual(sources(await spent.get(MIDNIGHT + 86_000)), ["scheduled"]);
  assert.deepEqual(sources(await spent.get(MIDNIGHT + 86_400 + 60)), ["live"]);
});

test("extra stations leave a quarter of the hour's share untouched", () => {
  const normal = hourly(30_000, NOON);
  const { bank } = plan(30_000, 0, NOON);
  const left = (calls: number) => plan(30_000, bank - Math.floor(calls), NOON);
  assert.equal(left(normal / 4 - 5).hasSpare(1), false);
  assert.equal(left(normal / 4 + 5).hasSpare(1), true);
});

test("a feed too slow for the first rider serves the next round, if its own time limit allows it", async () => {
  // The README's advice for a slow feed, twenty times as fast: 5 s for an answer, riders wait 4.2 s.
  for (const [timeoutMs, expected] of [[275, "live"], [200, "scheduled"]] as const) {
    const { p, fetch } = setup(() => [EVENING], { timeoutMs, deadlineMs: 350 });
    await p.departures([NEWARK], ctx(NOON, fetch));
    const slow = (async (url: string, init: RequestInit) => { void init.signal; await new Promise((done) => setTimeout(done, 240)); return fetch(url, init); }) as typeof globalThis.fetch;
    const first = ok((await p.departures([NY], ctx(NOON + 5, slow)))[0]);
    assert.deepEqual(sources(first.departures), ["scheduled"]);
    await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual(sources(ok((await p.departures([NY], ctx(NOON + 35, slow)))[0]).departures), [expected]);
  }
});
