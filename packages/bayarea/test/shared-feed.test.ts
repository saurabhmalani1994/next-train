/** The rules for the one 511.org key that all riders share. Every reply here is MADE UP. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBartProvider } from "../src/bart.ts";
import { CALTRAIN_INTERVAL, createCaltrainProvider } from "../src/caltrain.ts";
import { createMuniProvider, MUNI_INTERVAL, MUNI_MAX_BYTES } from "../src/muni.ts";
import { MAX_BYTES, openFeed, type KeyedState, type KeyPause, type SharedStore } from "../src/shared-feed.ts";
import { httpTimetable } from "../src/timetable.ts";
import { ask, context, departures, fixture, load as loadReal, madeUpFeed, SAMPLE_TIME as T, type MadeUpTrip } from "./helpers.ts";
import { loadMuni } from "./made-up-muni.ts";
import { memoryStore } from "./memory-store.ts";

const KEY = "made-up-key/&=";
type Fetch = typeof globalThis.fetch;
const SYSTEMS = [
  { name: "muni" as const, agency: "SF", station: "muni:1001", interval: MUNI_INTERVAL, perHour: 30, maxBytes: MUNI_MAX_BYTES, create: (o: object) => createMuniProvider({ load: loadMuni, ...o }),
    trip: { id: "1", route: "K", calls: [{ stop: "11002", departure: T + 900 }, { stop: "11008", departure: T + 1900 }] } satisfies MadeUpTrip },
  { name: "caltrain" as const, agency: "CT", station: "caltrain:palo_alto", interval: CALTRAIN_INTERVAL, perHour: 20, maxBytes: MAX_BYTES, create: (o: object) => createCaltrainProvider({ load: loadReal, ...o }),
    trip: { id: "626", route: "Local", direction: 1, calls: [{ stop: "70172", arrival: T + 900, departure: T + 960 }, { stop: "70262", arrival: T + 3000 }] } satisfies MadeUpTrip },
];

for (const s of SYSTEMS) {
  const setup = (reply: () => Response | Promise<Response>, options: { state?: unknown; store?: SharedStore; key?: string; deadlineMs?: number; keyPause?: KeyPause} = {}) => {
    const urls: string[] = [];
    const problems: unknown[] = [];
    const store = options.store ?? memoryStore({ [s.name]: options.state });
    const provider = s.create({ key: options.key ?? KEY, store, deadlineMs: options.deadlineMs, keyPause: options.keyPause, onProblem: (p: unknown) => problems.push(p) });
    const fetch = (async (url: string) => { urls.push(url); return reply(); }) as unknown as Fetch;
    return { urls, problems, store, isLive: async (now: number) => departures(await ask(provider, s.station, context(now, fetch))).some((d) => d.source === "live") };
  };
  const good = (at = T) => new Response(madeUpFeed(at, [s.trip]));
  const saved = (store: SharedStore) => store.get(s.name) as Promise<KeyedState | undefined>;

  test(`${s.name}: one request serves all riders until the interval has passed, also after a restart`, async () => {
    const first = setup(good);
    assert.ok((await Promise.all(Array.from({ length: 20 }, () => first.isLive(T)))).every(Boolean));
    for (let t = 0; t < s.interval; t += 7) await first.isLive(T + t);
    assert.equal(first.urls.length, 1);
    const second = setup(good, { state: await saved(first.store) });
    assert.ok(await second.isLive(T + s.interval - 1)); // from the store
    assert.equal(second.urls.length, 0);
    await second.isLive(T + s.interval);
    assert.equal(second.urls.length, 1);
  });

  test(`${s.name}: in any 60 minutes there are few enough requests, with restarts, crowds and a clock that jumps`, async () => {
    // Repeatable pseudo-random numbers.
    let seed = 7;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const store = memoryStore();
    const sent: number[] = [];
    let real = T;
    let error = 0;
    /** When the clock jumped ahead. */
    const jumps: number[] = [];
    const start = () => s.create({ key: KEY, store });
    let provider = start();
    const fetch = (async () => { sent.push(real); return random() < 0.3 ? new Response("", { status: 500 }) : good(real + error); }) as unknown as Fetch;
    for (let i = 0; i < 6000; i++) {
      real += Math.floor(random() * 12);
      // By up to two hours.
      const jump = random() < 0.008 ? Math.floor((random() - 0.5) * 14_400) : 0;
      error += jump;
      if (jump > 0) jumps.push(real);
      if (random() < 0.02) provider = start();
      await Promise.all(Array.from({ length: random() < 0.1 ? 5 : 1 }, () => ask(provider, s.station, context(real + error, fetch))));
    }
    assert.ok(sent.length > 100, String(sent.length));
    // Requests are too close only where the clock jumped ahead between them. In any hour, each jump brings at most one more.
    const jumped = (from: number, to: number) => jumps.filter((t) => t > from && t <= to).length;
    assert.ok(jumps.length > 10);
    sent.forEach((t, i) => assert.ok(i === 0 || t - sent[i - 1]! >= s.interval || jumped(sent[i - 1]!, t), `${t - (sent[i - 1] ?? 0)} s apart`));
    sent.forEach((t, i) => assert.ok(sent.slice(i).filter((u) => u < t + 3600).length <= 3600 / s.interval + 1 + jumped(t, t + 3599)));
  });

  test(`${s.name}: each request is written down and counted first, and not made if that fails`, async () => {
    const store = memoryStore();
    let atRequest: unknown;
    const first = setup(() => { atRequest = [store.data.get(s.name), [...store.reserved]]; return good(); }, { store });
    await first.isLive(T);
    assert.deepEqual(atRequest, [{ askedAt: T, pausedUntil: 0 }, [[s.name, "2026122722", s.perHour]]]); // the hour in UTC
    for (const [broken, problem] of [[{ put: async () => { throw new Error(); } }, "store_failed"], [{ get: async () => { throw new Error(); } }, "store_failed"],
      [{ reserve: async () => { throw new Error(); } }, "store_failed"], [{ reserve: async () => false }, "quota"]] as [Partial<SharedStore>, string][]) {
      const bad = setup(good, { store: { ...memoryStore(), ...broken } });
      assert.equal(await bad.isLive(T), false);
      assert.deepEqual([bad.urls.length, bad.problems], [0, [problem]]);
    }
  });

  test(`${s.name}: failures count as requests, are reported, and give the timetable`, async () => {
    const tooLarge = Object.assign(new Error("too_large"), { reason: "too_large" });
    const cases: [() => Response, number | string][] = [
      [() => new Response("no", { status: 500 }), 500], [() => new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } }), 302],
      [() => new Response("<html>"), "unreadable"], [() => { throw new Error("down"); }, "network_error"], [() => { throw tooLarge; }, "too_large"],
      [() => new Response(new Uint8Array(s.maxBytes + 1)), "too_large"], [() => new Response(new Uint8Array(s.maxBytes)), "unreadable"], [() => good(T - 1000), "unusable"], [() => good(T + 301), "unusable"],
    ];
    for (const [reply, problem] of cases) {
      const { urls, problems, isLive } = setup(reply);
      assert.equal(await isLive(T), false, String(problem));
      await isLive(T + 60);
      assert.deepEqual([urls.length, problems], [1, [problem]]);
    }
  });

  test(`${s.name}: a call that the Worker refuses is logged as such, and the next try waits, as it costs writes`, async () => {
    const { isLive, urls, problems } = setup(() => { throw refused("daily_limit"); });
    await isLive(T);
    await isLive(T + s.interval - 1);
    assert.deepEqual([urls.length, problems], [1, ["daily_limit"]]);
  });

  test(`${s.name}: a rider who may cause no call gets what is held, and leaves the next request to others`, async () => {
    const provider = (options: object) => s.create({ key: KEY, ...options });
    let calls = 0;
    const fetch = (async () => { calls++; return good(); }) as unknown as Fetch;
    const isLive = async (p: ReturnType<typeof provider>, now: number, more: object = {}) => departures(await ask(p, s.station, { ...context(now, fetch), ...more })).some((d) => d.source === "live");
    const store = memoryStore();
    const first = provider({ store });
    assert.deepEqual([await isLive(first, T, { heldOnly: true }), calls, store.data.size], [false, 0, 0]);
    assert.deepEqual([await isLive(first, T + 1), calls], [true, 1]);
    // Also right after a restart, from storage.
    assert.deepEqual([await isLive(provider({ store }), T + 2, { heldOnly: true }), calls], [true, 1]);
    // If only this rider is refused at the last moment, the next one may ask at once.
    const { problems, ...other } = setup(() => { if (calls++ === 1) throw refused("client_share"); return good(); });
    assert.deepEqual([await other.isLive(T), await other.isLive(T + 1), problems], [false, true, ["client_share"]]);
  });

  test(`${s.name}: after 'too many requests' it waits as long as told, up to an hour, also after a restart`, async () => {
    for (const [after, seconds] of [["1200", 1200], [undefined, 900], ["999999", 3600]] as const) {
      const first = setup(() => new Response("", { status: 429, headers: after ? { "Retry-After": after } : {} }));
      await first.isLive(T);
      const second = setup(good, { state: await saved(first.store) });
      await second.isLive(T + seconds - 1);
      assert.equal(second.urls.length, 0, after);
      await second.isLive(T + seconds);
      assert.equal(second.urls.length, 1, after);
    }
  });

  test(`${s.name}: each time the clock jumps ahead, one request comes early and no more`, async () => {
    const { isLive, urls } = setup(good);
    const counts: number[] = [];
    for (const later of [0, 5_000, 5_001, 5_000 + s.interval - 1, 9_000, 9_001]) {
      await isLive(T + later);
      counts.push(urls.length);
    }
    assert.deepEqual(counts, [1, 2, 2, 2, 3, 3]);
  });

  test(`${s.name}: storage that never answers stops one request, not all later ones, and is reported`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
    for (const part of ["get", "put", "reserve", "pause"]) {
      let hangs = true;
      const once = <A extends unknown[], R>(name: string, work: (...a: A) => Promise<R>) => (...a: A) => (hangs && part === name ? new Promise<R>(() => {}) : work(...a));
      const real = memoryStore();
      const store = { get: once("get", real.get), put: once("put", real.put), reserve: once("reserve", real.reserve) };
      const { isLive, urls, problems } = setup(good, { store, keyPause: { get: once("pause", async () => 0), set: async () => {} } });
      const first = isLive(T);
      await settle();
      t.mock.timers.tick(1_999);
      await settle();
      assert.deepEqual(problems, []);
      t.mock.timers.tick(1);
      await settle();
      assert.deepEqual(problems, ["store_failed"], part);
      t.mock.timers.tick(4_000);
      assert.equal(await first, false, part);
      assert.deepEqual([urls.length, problems], [0, ["store_failed"]], part);
      hangs = false;
      await isLive(T + s.interval);
      assert.equal(urls.length, 1, part);
    }
  });

  test(`${s.name}: after 'too many requests', a pause that cannot be passed on is reported, and requests go on later`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
    let status = 429;
    const { isLive, urls, problems } = setup(() => (status === 429 ? new Response("", { status }) : good()), { keyPause: { get: async () => 0, set: () => new Promise(() => {}) } });
    const first = isLive(T);
    await settle();
    t.mock.timers.tick(2_000);
    await settle();
    t.mock.timers.tick(4_000);
    await first;
    assert.deepEqual(problems, ["store_failed", 429]);
    status = 200;
    await isLive(T + 900);
    assert.equal(urls.length, 2);
  });

  test(`${s.name}: 'too many requests' for one system stops the other too, as they share the key`, async () => {
    let until = 0;
    const keyPause: KeyPause = { get: async () => until, set: async (t) => { until = t; } };
    const refused = setup(() => new Response("", { status: 429, headers: { "Retry-After": "1200" } }), { keyPause });
    await refused.isLive(T);
    assert.equal(until, T + 1200);
    const other = setup(good, { keyPause });
    await other.isLive(T + 1199);
    assert.equal(other.urls.length, 0);
    await other.isLive(T + 1200);
    assert.equal(other.urls.length, 1);
    // One from a wrong clock is not obeyed for days, and if it cannot be read, there is no request.
    until = T + 1e6;
    const wrong = setup(good, { keyPause });
    await wrong.isLive(T);
    assert.equal(wrong.urls.length, 1);
    const broken = setup(good, { keyPause: { ...keyPause, get: async () => { throw new Error(); } } });
    await broken.isLive(T);
    assert.deepEqual([broken.urls.length, broken.problems], [0, ["store_failed"]]);
  });

  test(`${s.name}: a damaged state is not trusted, and one from the future does not stop requests for good`, async () => {
    for (const state of ["x", 5, { askedAt: "1" }, { askedAt: null, pausedUntil: 0 }, { askedAt: T + 1e6, pausedUntil: T + 1e6 }]) {
      const { isLive, urls } = setup(() => good(T + 3600), { state });
      await isLive(T);
      assert.equal(urls.length, 0, JSON.stringify(state)); // the last request may have been just now
      await isLive(T + 3600);
      assert.equal(urls.length, 1, JSON.stringify(state));
    }
    for (const trips of ["x", [5], [["K", 0, "1"]], [{ id: 1 }], [{ id: "1", calls: [{}] }]]) {
      assert.equal(await setup(good, { state: { askedAt: T, pausedUntil: 0, timestamp: T, trips } }).isLive(T), false, JSON.stringify(trips));
    }
  });

  test(`${s.name}: a feed too large for the store is used, and does not stop later requests`, async () => {
    const store = memoryStore();
    const put = store.put;
    store.put = async (key, value) => { if (JSON.stringify(value).length > 128 * 1024) throw new Error("too large"); return put(key, value); };
    const many = Array.from({ length: 600 }, (_, i): MadeUpTrip => ({ id: String(5000 + i), route: s.trip.route, calls: Array.from({ length: 40 }, (_, j) => ({ stop: String(19_000 + j), departure: T + 5000 + j })) }));
    const { isLive, urls, problems } = setup(() => new Response(madeUpFeed(T, [...many, s.trip])), { store });
    assert.ok(await isLive(T));
    assert.ok(await isLive(T + s.interval));
    assert.equal(urls.length, 2);
    assert.ok(problems.length > 0 && problems.every((p) => p === "not_stored"));
    assert.deepEqual(Object.keys((await saved(store))!).sort(), ["askedAt", "pausedUntil"]);
  });

  test(`${s.name}: the key goes to 511.org only, without spaces around it, and into no report, state or answer`, async () => {
    const seen: string[] = [];
    const requests: unknown[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      const { host, protocol, searchParams } = new URL(url);
      requests.push([protocol, host, searchParams.get("api_key"), searchParams.get("agency"), init.redirect]);
      throw new Error(`failed: ${url}`);
    }) as unknown as Fetch;
    const store = memoryStore();
    const provider = s.create({ key: ` ${KEY}\n`, store, onProblem: (p: unknown) => seen.push(String(p)) });
    seen.push(JSON.stringify(await ask(provider, s.station, context(T, fetch))), JSON.stringify([...store.data]), JSON.stringify(store.reserved));
    assert.deepEqual(requests, [["https:", "api.511.org", KEY, s.agency, "manual"]]);
    assert.equal(seen.length, 4);
    assert.ok(seen.every((x) => !x.includes("made-up-key")));
  });

  test(`${s.name}: without a key or a store there is no request, only the timetable`, async () => {
    for (const key of ["", " "]) {
      const { urls, isLive, problems } = setup(good, { key });
      assert.equal(await isLive(T), false);
      assert.deepEqual([urls, problems], [[], []]);
    }
    const problems: unknown[] = [];
    const provider = s.create({ key: KEY, onProblem: (p: unknown) => problems.push(p) });
    assert.equal((await ask(provider, s.station, context(T))).status, "ok"); // the test's fetch throws
    assert.deepEqual(problems, ["no_store"]);
  });

  test(`${s.name}: a slow reply does not hold riders up, and serves the next one`, async () => {
    let answer: (r: Response) => void = () => {};
    const { isLive, urls } = setup(() => new Promise<Response>((resolve) => { answer = resolve; }), { deadlineMs: 50 });
    assert.equal(await isLive(T), false);
    answer(good());
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(await isLive(T + 1));
    assert.equal(urls.length, 1);
  });

  test(`${s.name}: old live data is not shown as live`, async () => {
    const maxAge = s.name === "muni" ? 360 : 480;
    let up = true;
    const { isLive } = setup(() => (up ? new Response(madeUpFeed(T, [{ ...s.trip, calls: s.trip.calls.map((c) => ({ ...c, departure: T + 1200 })) }])) : new Response("", { status: 503 })));
    await isLive(T);
    up = false;
    assert.ok(await isLive(T + maxAge));
    assert.equal(await isLive(T + maxAge + 1), false);
  });
}

const refused = (reason: string) => Object.assign(new Error(reason), { name: "CallRefused", reason });

test("a call that the Worker refuses is no failure of BART: the next rider may try at once, and the log says why", async () => {
  const problems: unknown[] = [];
  let error: Error | undefined = refused("not_counted");
  let calls = 0;
  const fetch = (async () => { calls++; if (error) throw error; return new Response(madeUpFeed(T, [])); }) as unknown as Fetch;
  const current = openFeed({ name: "open", url: "https://example.test/", maxAge: 100, reuseSeconds: 30, deadlineMs: 1000, onProblem: (p) => problems.push(p) });
  for (const reason of ["not_counted", "daily_limit", "client_share", "something new"]) {
    error = refused(reason);
    assert.equal(await current(context(T, fetch)), undefined);
  }
  error = undefined;
  assert.ok(await current(context(T, fetch)));
  assert.deepEqual([calls, problems], [5, ["not_counted", "daily_limit", "client_share", "not_counted"]]);
  // A real failure holds the next call back.
  error = new Error("down");
  for (const later of [30, 31]) await current(context(T + later, fetch));
  assert.deepEqual([calls, problems.at(-1)], [6, "network_error"]);
});

test("BART's last reply and its time outlast the object's sleep (made up)", async () => {
  const store = memoryStore();
  const problems: unknown[] = [];
  let calls = 0;
  let up = true;
  let broken: "get" | "put" | undefined;
  const fetch = (async () => { calls++; return up ? new Response(madeUpFeed(T, [{ id: "a", calls: [{ stop: "M16-1", departure: T + 900 }] }])) : new Response("", { status: 500 }); }) as unknown as Fetch;
  const wake = (kept: Pick<SharedStore, "get" | "put"> = store) => openFeed({ name: "bart", url: "https://example.test/", maxAge: 100, reuseSeconds: 30, deadlineMs: 1000, onProblem: (p) => problems.push(p), store: {
    get: (key) => (broken === "get" ? Promise.reject(new Error()) : kept.get(key)), put: (key, value) => (broken === "put" ? Promise.reject(new Error()) : kept.put(key, value)),
  } });
  const tripsAt = async (later: number, feed = wake()) => (await feed(context(T + later, fetch)))?.trips.length;
  assert.deepEqual([await tripsAt(0), await tripsAt(11), await tripsAt(29), calls], [1, 1, 1, 1]);
  // Also a failed call is remembered, and does not replace the last good reply.
  up = false;
  assert.deepEqual([await tripsAt(30), await tripsAt(59), calls, problems.splice(0)], [1, 1, 2, [500]]);
  assert.deepEqual([await tripsAt(101), calls, problems.splice(0)], [undefined, 3, [500]]);
  // If storage fails there are still live times.
  up = true;
  broken = "get";
  assert.deepEqual([await tripsAt(90), calls, problems.splice(0)], [1, 4, ["store_failed"]]);
  broken = "put";
  assert.deepEqual([await tripsAt(150 - 60), problems.splice(0)], [1, []]); // saved by the one before
  assert.deepEqual([await tripsAt(60), calls, problems.splice(0)], [1, 5, ["not_stored"]]);
  broken = undefined;
  // Something else in storage is not taken for a feed.
  for (const bad of ["x", null, { askedAt: "1" }, { askedAt: T, feed: 5 }, { askedAt: T, feed: { timestamp: T, trips: [{ id: 1 }] } }, { askedAt: T, feed: { timestamp: "1", trips: [] } }, { askedAt: T, feed: { timestamp: String(T), trips: [] } },
    { askedAt: T, feed: { timestamp: T, trips: [{ id: "a", calls: [["M16-1", "1", 2, 0]] }] } }, { askedAt: T, feed: { timestamp: T, trips: [{ id: "a", calls: [null] }] } }]) {
    const other = memoryStore({ bart: bad });
    assert.equal(await tripsAt(40, wake(other)), 1, JSON.stringify(bad));
    assert.equal(await tripsAt(10, wake(memoryStore({ bart: bad }))), (bad as { askedAt?: unknown } | null)?.askedAt === T ? undefined : 1, JSON.stringify(bad));
  }
});

test("BART's reply is stored in less than half its size, and comes back the same", async () => {
  const store = memoryStore();
  const wake = () => openFeed({ name: "bart", url: "https://example.test/", maxAge: 100, reuseSeconds: 30, deadlineMs: 1000, store });
  const both = async (reply: Uint8Array<ArrayBuffer>) => {
    store.data.clear();
    const fetched = await wake()(context(T, (async () => new Response(reply)) as unknown as Fetch));
    const kept = await wake()(context(T + 1, (async () => assert.fail("asked again")) as unknown as Fetch));
    assert.ok(fetched?.trips.length);
    assert.deepEqual(kept, fetched);
    return JSON.stringify(store.data.get("bart")).length / JSON.stringify(fetched).length;
  };
  assert.ok(await both(fixture("bart-tripupdate.pb")) < 0.5);
  // Made up: everything that a trip can have.
  await both(madeUpFeed(T, [
    { id: "a", route: "1", direction: 0, date: "20261227", calls: [{ stop: "M16-1", arrival: T, departure: T + 1, delay: 0 }, { stop: "M20-1", skipped: true }, { stop: "M30-1", arrival: T + 9, delay: -60 }] },
    { id: "b", relationship: 3, calls: [] },
  ]));
});

test("a reply too large to store is used, but not kept (made up)", async () => {
  const problems: unknown[] = [];
  const store = memoryStore();
  const trips = Array.from({ length: 200 }, (_, i): MadeUpTrip => ({ id: `${i}`, calls: Array.from({ length: 40 }, () => ({ stop: "M16-1", departure: T + 900 })) }));
  const feed = openFeed({ name: "bart", url: "https://example.test/", maxAge: 100, reuseSeconds: 30, deadlineMs: 1000, store, onProblem: (p) => problems.push(p) });
  assert.equal((await feed(context(T, (async () => new Response(madeUpFeed(T, trips))) as unknown as Fetch)))?.trips.length, 200);
  assert.deepEqual([store.data.get("bart"), problems], [{ askedAt: T }, ["not_stored"]]);
});

test("also 511.org is waited for until 6 seconds after the request began, at most", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  for (const s of SYSTEMS) {
    const files = s.name === "muni" ? loadMuni : loadReal;
    const provider = s.create({ key: KEY, store: memoryStore(), load: (async (path, ctx, o) => {
      if (path.endsWith("index.json")) await new Promise<void>((resolve) => { setTimeout(resolve, 4_800); });
      return files(path, ctx, o);
    }) as typeof loadReal });
    let status: string | undefined;
    void ask(provider, s.station, context(T, (async () => new Promise(() => {})) as unknown as Fetch)).then((r) => { status = r.status; });
    const seen = [];
    for (const ms of [4_800, 1_199, 1]) {
      await settle();
      t.mock.timers.tick(ms);
      await settle();
      seen.push(status);
    }
    assert.deepEqual(seen, [undefined, undefined, "ok"], s.name);
  }
});

test("a request that hangs is given up on, so that a later rider's can be made (made up)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  const problems: unknown[] = [];
  let calls = 0;
  const hanging = (async (_: string, { signal }: RequestInit) => { calls++; return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))); }) as unknown as Fetch;
  const feed = openFeed({ name: "bart", url: "https://example.test/", maxAge: 100, reuseSeconds: 30, deadlineMs: 6_000, onProblem: (p) => problems.push(p) });
  void feed(context(T, hanging));
  await settle();
  t.mock.timers.tick(5_999);
  await settle();
  void feed(context(T + 31, hanging)); // joins the first
  await settle();
  assert.deepEqual([calls, problems], [1, []]);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(problems, ["network_error"]);
  void feed(context(T + 32, hanging));
  await settle();
  assert.equal(calls, 2);
});

test("no timer is left running after an answer, as that could keep the Worker's object active and use up its daily time", async (t) => {
  const pending = new Set<unknown>();
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  t.mock.method(globalThis, "setTimeout", ((work: () => void, ms: number) => {
    const timer = set(() => { pending.delete(timer); work(); }, ms);
    pending.add(timer);
    return timer;
  }) as typeof setTimeout);
  t.mock.method(globalThis, "clearTimeout", ((timer: NodeJS.Timeout) => { pending.delete(timer); clear(timer); }) as typeof clearTimeout);
  // It cannot be cancelled, so it runs on.
  t.mock.method(AbortSignal, "timeout", () => assert.fail("AbortSignal.timeout"));
  const bart = { name: "bart" as const, station: "bart:EMBR", create: (o: object) => createBartProvider({ load: loadReal, ...o }),
    trip: { id: "9", calls: [{ stop: "M16-1", departure: T + 600, delay: 60 }, { stop: "M80-1", departure: T + 1500 }] } satisfies MadeUpTrip };
  for (const s of [...SYSTEMS, bart]) {
    const files = s.name === "muni" ? loadMuni : loadReal;
    for (const [status, missing, answer] of [[200, "", "live"], [500, "", "scheduled"], [200, "stations/", "upstream_unavailable"], [200, "index", "upstream_unavailable"]] as const) {
      const fetch = (async (url: string) => {
        const path = url.split("/files/")[1]?.split("?")[0];
        if (path === undefined) return status === 200 ? new Response(madeUpFeed(T, [s.trip])) : new Response(null, { status });
        return missing && path.includes(missing) ? new Response(null, { status: 404 }) : Response.json(await files(path, undefined!, { reload: false }));
      }) as unknown as Fetch;
      const provider = s.create({ key: KEY, store: memoryStore(), keyPause: { get: async () => 0, set: async () => {} }, load: httpTimetable("https://example.test/files") });
      const result = await ask(provider, s.station, context(T, fetch));
      assert.equal(result.status === "ok" ? (result.departures.some((d) => d.source === "live") ? "live" : "scheduled") : result.status === "error" && result.error, answer);
      assert.equal(pending.size, 0, `${s.name} ${status} ${missing}`);
    }
  }
});

test("both systems together stay within the key's 60 requests in any 60 minutes", () => {
  assert.ok(3600 / MUNI_INTERVAL + 1 + 3600 / CALTRAIN_INTERVAL + 1 <= 52);
});

test("a feed without a key is fetched by one rider for all, at most every 30 seconds, also while it fails", async () => {
  let calls = 0;
  let up = true;
  const fetch = (async () => { calls++; return up ? new Response(madeUpFeed(T, [])) : new Response("", { status: 500 }); }) as unknown as Fetch;
  const current = openFeed({ name: "open", url: "https://example.test/", maxAge: 100, reuseSeconds: 30, deadlineMs: 1000 });
  await Promise.all([1, 2, 3].map(() => current(context(T, fetch))));
  await current(context(T + 29, fetch));
  assert.equal(calls, 1);
  up = false;
  assert.ok(await current(context(T + 30, fetch))); // the last one is still fresh
  await current(context(T + 59, fetch));
  assert.equal(calls, 2);
  assert.equal(await current(context(T + 101, fetch)), undefined);
});
