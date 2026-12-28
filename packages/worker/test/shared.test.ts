import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeparturesResponse, Provider, Station, StationId, StationResult } from "@train-time/shared";
import { createApp } from "../src/app.ts";
import { clientKey } from "../src/clients.ts";
import { createSharedObject, sharedProvider, type CreateShared, type ObjectNamespace, type ObjectStorage, type SharedSettings, type SharedStore } from "../src/shared.ts";

const NOW = Date.parse("2026-12-27T21:42:34Z") / 1000;
const clock = { now: NOW + 0.5 };
const njt = (create: CreateShared, limits: Partial<SharedSettings> = {}) =>
  ({ njt: { create, maxDailyCalls: 30_000, maxDailyCallsPerClient: 1000, timeZone: "America/New_York", ...limits } });

/** Imitates Cloudflare: one object per name, however many Worker instances ask. */
function objects(systems: Parameters<typeof createSharedObject>[0], upstream: typeof fetch = async () => new Response(), stored = new Map<string, unknown>()): ObjectNamespace {
  const SharedSystem = createSharedObject(systems, upstream, () => clock.now);
  const running = new Map<unknown, InstanceType<typeof SharedSystem>>();
  return {
    idFromName: (name) => name,
    get(id) {
      // Slow enough that requests which do not wait for each other would read the same number.
      const pause = () => new Promise((resolve) => setTimeout(resolve, 1));
      const storage = {
        get: async (key: string) => (await pause(), structuredClone(stored.get(key))),
        put: async (key: string, value: unknown) => (await pause(), void stored.set(key, value)),
      };
      const object = running.get(id) ?? new SharedSystem({ storage }, {});
      running.set(id, object);
      return { fetch: (url, init) => object.fetch(new Request(url, init)) };
    },
  };
}

/** A new app each time stands for a new Worker instance. */
async function ask(namespace: ObjectNamespace, address = "192.0.2.1", stations = "njt:1,njt:2") {
  const app = createApp({
    fetch: async () => { throw new Error("not from here"); },
    log: () => {},
    systems: (_env, { client }) => [{
      system: "njt", cacheSeconds: 30, maxCallsPerMinute: 10, maxCallsPerClient: 10, maxPauseSeconds: 300, deadlineMs: 5000,
      station: (id) => ({ id, system: "njt", name: `Stop ${id}`, lat: 0, lon: 0, routes: [] }),
      provider: sharedProvider("njt", namespace, client),
    }],
  });
  const response = await app(new Request(`https://worker.example/v1/departures?stations=${stations}`, { headers: { "CF-Connecting-IP": address } }), {});
  return ((await response.json()) as DeparturesResponse).results;
}

test("all instances share one provider, which keeps its state", async () => {
  let created = 0;
  let logins = 0;
  const create: CreateShared = (_env, storage) => {
    created++;
    let login: Promise<void> | undefined;
    const provider: Provider = {
      system: "njt",
      async departures(stations, ctx) {
        // Waiting on another request's work is allowed here, unlike in an ordinary instance.
        await (login ??= ctx.fetch("https://upstream.example/login", { method: "POST" }).then(() => storage.put("logins", ++logins)));
        assert.equal(await storage.get("logins"), 1);
        return stations.map(({ id }) => ({
          stationId: id, status: "ok", feedUpdatedAt: ctx.now,
          departures: [{ route: "NEC", destination: ctx.stationName(id)!, departsAt: NOW + 60, source: "live" }],
        }));
      },
    };
    return provider;
  };
  const namespace = objects(njt(create));
  const answers = await Promise.all(Array.from({ length: 10 }, () => ask(namespace)));
  assert.deepEqual([created, logins], [1, 1]);
  assert.deepEqual(answers[9]!.map((r) => r.status === "ok" && [r.stationId, r.feedUpdatedAt, r.departures[0]?.destination]), [
    ["njt:1", NOW, "Stop njt:1"], ["njt:2", NOW, "Stop njt:2"],
  ]);
});

test("a system without a provider in the object, or whose object fails, is unavailable", async () => {
  const unavailable = ["njt:1", "njt:2"].map((stationId) => ({ stationId, status: "error", error: "upstream_unavailable" }));
  assert.deepEqual(await ask(objects({})), unavailable);
  const broken: ObjectNamespace = { idFromName: (name) => name, get: () => ({ fetch: () => Promise.reject(new Error("over the free limit")) }) };
  assert.deepEqual(await ask(broken), unavailable);
});

test("reserve never gives out more than the allowance, whatever happens at once", async () => {
  let made = 0;
  let day = "20261227";
  // Every request tries to log in by itself, which is the worst a provider could do.
  const create: CreateShared = (_env, store) => ({
    system: "njt",
    async departures(stations, ctx) {
      const isAllowed = await store.reserve("login", day, 4);
      if (isAllowed) await ctx.fetch("https://upstream.example/login", { method: "POST" });
      await store.reserve("call", day, 1000);
      return stations.map(({ id }) => ({ stationId: id, status: "ok", feedUpdatedAt: isAllowed ? 1 : 0, departures: [] }));
    },
  });
  const stored = new Map<string, unknown>();
  const upstream = async () => (made++, new Response());
  const first = objects(njt(create), upstream, stored);
  const answers = await Promise.all(Array.from({ length: 50 }, () => ask(first)));
  assert.equal(made, 4);
  assert.equal(answers.filter(([r]) => r?.status === "ok" && r.feedUpdatedAt === 1).length, 4);
  // Kinds are counted apart.
  assert.deepEqual(stored.get("reserved:call:day"), { period: day, used: 50 });
  // A restarted object remembers.
  await ask(objects(njt(create), upstream, stored));
  assert.equal(made, 4);
  day = "20261228";
  await ask(first);
  assert.equal(made, 5);
  // A clock that jumps back gets nothing.
  day = "20261227";
  await ask(first);
  assert.equal(made, 5);
});

/** The store that a provider gets, on top of this storage. */
async function storeOn(storage: ObjectStorage, upstream: typeof fetch = async () => new Response()): Promise<SharedStore> {
  let store: SharedStore | undefined;
  const create: CreateShared = (_env, s) => ((store = s), { system: "njt", departures: async () => [] });
  const Shared = createSharedObject(njt(create), upstream, () => clock.now);
  await new Shared({ storage }, {}).fetch(new Request("https://object/njt", { method: "POST", body: '{"client":"a","stations":[]}' }));
  return store!;
}
/**
 * With a secret that is always the same. Two clients can get the same number, and then share one share. That is accepted, but with a
 * random secret it would make a test fail about once in a thousand runs.
 */
function memory(saved = new Map<string, unknown>()) {
  if (!saved.has("client secret")) saved.set("client secret", "a".repeat(32));
  const storage = { get: async (key: string) => saved.get(key), put: async (key: string, value: unknown) => void saved.set(key, value) };
  return { saved, storage };
}

test("reserve refuses when it cannot save, and works again afterwards", async () => {
  let isBroken = true;
  const { saved, storage } = memory();
  const store = await storeOn({ ...storage, put: async (key, value) => { if (isBroken) throw new Error("full"); saved.set(key, value); } });
  await assert.rejects(store.reserve("login", "20261227", 1), { message: "full" });
  isBroken = false;
  assert.deepEqual([await store.reserve("login", "20261227", 1), await store.reserve("login", "20261227", 1)], [true, false]);
  // Hourly, across midnight, and apart from the daily one.
  const allowed = [];
  for (const hour of ["2026122723", "2026122723", "2026122800", "2026122723"]) allowed.push(await store.reserve("login", hour, 1));
  assert.deepEqual(allowed, [true, false, true, false]);
});

test("reserve refuses a wrong limit or period, and saves nothing for it", async () => {
  const { saved, storage } = memory();
  const store = await storeOn(storage);
  for (const max of [NaN, undefined, Infinity, -1, 1.5, "4"]) await assert.rejects(store.reserve("login", "20261227", max as number), RangeError, `${max}`);
  // It is 21:42 UTC on the 27th. Where the day begins earlier it can already be the 28th, but nowhere the 29th.
  for (const period of ["", "2026", "202612271", "202612272100", "2026-12-27", "20261327", "2026122725", "20261229", "2026122822", "20251227", "20261225"]) {
    await assert.rejects(store.reserve("login", period, 4), RangeError, period);
  }
  assert.deepEqual([...saved.keys()].filter((key) => key !== "client secret"), []);
  assert.equal(await store.reserve("none", "20261227", 0), false);
  for (const period of ["20261226", "20261227", "20261228", "2026122821"]) assert.equal(await store.reserve("login", period, 4), true, period);
});

test("reserve treats a damaged count as used up, until the next period", async () => {
  for (const damaged of [{}, { period: "20261227", used: NaN }, { period: "20261227", used: "1" }, { used: 1 }]) {
    const store = await storeOn(memory(new Map([["reserved:login:day", damaged]])).storage);
    assert.deepEqual([await store.reserve("login", "20261227", 4), await store.reserve("login", "20261227", 4), await store.reserve("login", "20261228", 4)], [false, false, true]);
  }
});

test("storage that hangs once does not block later uses", async (t) => {
  for (const method of ["get", "put"] as const) {
    let isHanging = false;
    const { storage } = memory();
    const store = await storeOn({ ...storage, [method]: (...args: [string, unknown]) => (isHanging ? new Promise(() => {}) : storage[method](...args)) });
    isHanging = true;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const waiting = Promise.allSettled([1, 2].map(() => store.reserve("login", "20261227", 4)));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    t.mock.timers.tick(2_000);
    // Together, not one after the other.
    assert.deepEqual((await waiting).map((r) => r.status === "rejected" && r.reason.message), ["storage timeout", "storage timeout"], method);
    isHanging = false;
    assert.equal(await store.reserve("login", "20261227", 4), true, method);
    t.mock.timers.reset();
  }
});

test("a write that lands late does not undo a count", async () => {
  const { saved, storage } = memory();
  const store = await storeOn(storage);
  assert.equal(await store.reserve("login", "20261227", 2), true);
  const late = saved.get("reserved:login:day");
  assert.equal(await store.reserve("login", "20261227", 2), true);
  saved.set("reserved:login:day", late);
  assert.equal(await store.reserve("login", "20261227", 2), false);
});

test("simultaneous uses read storage once, and write once for each that is allowed", async () => {
  const { storage } = memory();
  const log: string[] = [];
  const pause = () => new Promise((resolve) => setTimeout(resolve, 1 + Math.random() * 3));
  const store = await storeOn({
    get: async (key) => { if (key.startsWith("reserved")) log.push("get"); await pause(); return storage.get(key); },
    put: async (key, value) => { if (key.startsWith("reserved")) log.push("put"); await pause(); return storage.put(key, value); },
  });
  const allowed = await times(20, () => store.reserve("login", "20261227", 4));
  assert.equal(allowed.filter(Boolean).length, 4);
  assert.deepEqual(log, ["get", "put", "put", "put", "put"]);
});

test("a provider learns a client's number, but nobody passes on or saves an address", async () => {
  const { saved, storage } = memory();
  const bodies: string[] = [];
  const seen: (string | undefined)[] = [];
  const create: CreateShared = () => ({ system: "njt", departures: async (_, ctx) => (seen.push(ctx.client), []) });
  let isBroken = true;
  const Shared = createSharedObject(njt(create), async () => new Response(), () => clock.now);
  const start = () => {
    const object = new Shared({ storage: { ...storage, get: async (key) => { if (isBroken) throw new Error("down"); return storage.get(key); } } }, {});
    return async (address: string) => {
      const namespace: ObjectNamespace = { idFromName: (name) => name, get: () => ({ fetch: (url, init) => (bodies.push(String(init.body)), object.fetch(new Request(url, init))) }) };
      await sharedProvider("njt", namespace, clientKey(address)).departures([], undefined!);
      return seen.at(-1);
    };
  };
  const ask = start();
  // Without storage the provider is still asked, as it may hold the board. The next request tries again.
  assert.equal(await ask("192.0.2.1"), undefined);
  isBroken = false;
  const number = await ask("192.0.2.1");
  assert.match(number!, /^\d{1,5}$/);
  assert.equal(await start()("192.0.2.1"), number);
  const [one, same, other] = [await ask("2001:db8:1:2::3"), await ask("2001:db8:1:9::4"), await ask("2001:db8:2:2::3")];
  assert.equal(one, same);
  // Each is equal by chance once in 65,536.
  assert.ok(one !== other && one !== number);
  assert.equal(seen.length, 6);
  for (const text of [...bodies, JSON.stringify([...saved])]) assert.doesNotMatch(text, /192\.0|2001:db8/);
});

test("calls are saved ahead by no more than the object has made since it started, and by ten at most", async () => {
  const { saved, storage } = memory();
  const { start } = caller({}, storage);
  const used = () => [...saved].filter(([key]) => key === "calls" || key.startsWith("client:")).map(([, value]) => (value as { used: number }).used);
  const ask = start();
  const seen = [];
  for (let i = 0; i < 40; i++) { await ask("a"); seen.push(used()); }
  const expected = [1, 2, 4, 4, 8, 8, 8, 8, 16, 16, 16, 16, 16, 16, 16, 16, ...Array(10).fill(26), ...Array(10).fill(36), ...Array(4).fill(46)];
  assert.deepEqual(seen, expected.map((n) => [n, n]));
  // After a restart it starts at one again.
  await start()("a");
  assert.deepEqual(used(), [47, 47]);
});

type Outcome = "called" | "client_share" | "daily_limit" | "not_counted";
/** An object whose provider makes one call per request, of the kind that the request's station names. */
function caller(limits: Partial<SharedSettings>, storage: ObjectStorage = memory().storage) {
  const state = { calls: 0, onCall: () => {} };
  const create: CreateShared = (_env, store) => ({
    system: "njt",
    async departures(stations, ctx) {
      const send = stations[0]?.id === "njt:login" ? store.loginFetch : ctx.fetch;
      const outcome = await send("https://upstream.example/board").then(() => "called", (error) => (error.name === "CallRefused" ? error.reason : `${error}`));
      return [{ stationId: outcome, status: "error", error: "upstream_unavailable" }];
    },
  });
  /** A new object on the same storage, as after a restart. */
  const start = () => {
    const Shared = createSharedObject(njt(create, limits), async () => (state.calls++, state.onCall(), new Response()), () => clock.now);
    const object = new Shared({ storage }, {});
    const namespace: ObjectNamespace = { idFromName: (name) => name, get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }) };
    return async (client: string, id: StationId = "njt:1") => {
      const [result] = await sharedProvider("njt", namespace, client).departures([{ id } as Station], undefined!);
      return result!.stationId as string as Outcome;
    };
  };
  return { state, start };
}
const times = <T>(n: number, work: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => work(i)));
const count = (outcomes: Outcome[], wanted: Outcome) => outcomes.filter((outcome) => outcome === wanted).length;

test("one client cannot use up the day's calls, even with many requests at once or across restarts", async () => {
  const { saved, storage } = memory();
  const { state, start } = caller({ maxDailyCalls: 300, maxDailyCallsPerClient: 30 }, storage);
  let ask = start();
  const outcomes = await times(200, () => ask("192.0.2.1"));
  assert.deepEqual([count(outcomes, "called"), count(outcomes, "client_share"), state.calls], [30, 170, 30]);
  ask = start();
  assert.equal(count(await times(50, () => ask("192.0.2.1")), "client_share"), 50);
  // Refusals took nothing from the key, so others still get their trains.
  assert.equal(count(await times(270, (i) => ask(`198.51.100.${i % 27}`)), "called"), 270);
  assert.equal(await ask("203.0.113.1"), "daily_limit");
  assert.equal(state.calls, 300);
  assert.ok(!/192\.0|198\.51/.test(JSON.stringify([...saved])));
});

test("restarts at most double the count, and never allow a call that is not saved", async () => {
  for (const callsEach of [1, 2, 3, 5]) {
    const { saved, storage } = memory();
    const { state, start } = caller({ maxDailyCalls: 120, maxDailyCallsPerClient: 45 }, storage);
    const used = (prefix: string) => [...saved].filter(([key]) => key.startsWith(prefix)).reduce((sum, [, value]) => sum + (value as { used: number }).used, 0);
    // Looked at when each call is made, so this holds too if the object dies right after it.
    state.onCall = () => {
      assert.ok(used("calls") >= state.calls && used("client:") >= state.calls, "a call that is not saved");
      assert.ok(used("calls") <= Math.max(1, 2 * state.calls), `${used("calls")} saved for ${state.calls}`);
    };
    const outcomes: Record<string, number> = {};
    for (const client of ["a", "b", "c", "d", "e", "f"]) {
      let made = 0;
      for (let i = 0; i < 50; i++) {
        const ask = start();
        for (let k = 0; k < callsEach; k++) {
          const outcome = await ask(client);
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
          if (outcome === "called") made++;
        }
      }
      assert.ok(made <= 45, `${made}`);
      if (client === "a") assert.ok(made >= 22, `${made}`);
    }
    assert.ok(state.calls >= 60 && state.calls <= 120, `${state.calls}`);
    if (callsEach === 1) assert.equal(state.calls, 120);
    assert.ok(outcomes.client_share! > 0 && outcomes.daily_limit! > 0 && !outcomes.not_counted);
  }
});

test("callsToday is the key's count, never too low after a restart, and starts again at midnight", async () => {
  const { storage } = memory();
  let time = NOW;
  let calls = 0;
  const start = () => {
    let store!: SharedStore;
    const Shared = createSharedObject(njt((_env, given) => ((store = given), {
      system: "njt",
      async departures(_stations, ctx) { await ctx.fetch("https://upstream.example/board"); return []; },
    })), async () => (calls++, new Response()), () => time);
    const object = new Shared({ storage }, {});
    const ask = () => object.fetch(new Request("https://object/njt", { method: "POST", body: JSON.stringify({ client: "a", stations: [] }) }));
    return { ask, count: () => store.callsToday() };
  };
  const first = start();
  for (let i = 0; i < 5; i++) await first.ask();
  assert.equal(await first.count(), 5);
  const second = start();
  await second.ask();
  assert.deepEqual([calls, await second.count()], [6, 9]); // eight were saved
  time += 86_400;
  assert.equal(await second.count(), 0);
  const broken = await storeOn({ ...storage, get: async () => { throw new Error("down"); } });
  await assert.rejects(broken.callsToday());
});

test("small allowances an hour, as for 511.org, are given out in full, across restarts", async () => {
  for (const max of [20, 30]) {
    const { storage } = memory();
    let allowed = 0;
    for (let i = 0; i < 50; i++) {
      const store = await storeOn(storage);
      for (const isAllowed of await times(3, () => store.reserve("muni", "2026122721", max))) if (isAllowed) allowed++;
    }
    assert.equal(allowed, max);
  }
});

test("on a day with over 10,000 calls, a new client's first call is no longer saved, but known clients are", async () => {
  const saved = new Map<string, unknown>([["calls", { period: "20261227", used: 9_997 }]]);
  const { storage } = memory(saved);
  const ask = caller({}, storage).start();
  const clients = () => [...saved].filter(([key]) => key.startsWith("client:")).map(([, value]) => (value as { used: number }).used);
  for (const client of ["a", "b", "c"]) await ask(client);
  assert.deepEqual(clients(), [1, 1, 1]);
  for (const client of ["d", "e", "f"]) await ask(client);
  assert.deepEqual(clients(), [1, 1, 1]);
  await ask("d");
  assert.deepEqual(clients(), [1, 1, 1, 2]);
  const again = caller({}, storage).start();
  await again("x");
  await again("a");
  assert.deepEqual(clients(), [2, 1, 1, 2]);
});

test("once the day is used up, requests write nothing, even right after a restart", async () => {
  const { storage } = memory();
  let writes = 0;
  const { start } = caller({ maxDailyCalls: 3 }, { get: storage.get, put: async (key, value) => { writes++; await storage.put(key, value); } });
  const ask = start();
  for (let i = 0; i < 3; i++) assert.equal(await ask("a"), "called");
  writes = 0;
  for (let i = 0; i < 5; i++) {
    const again = start();
    assert.deepEqual(await Promise.all(["a", "b", "c", "a"].map((client) => again(client))), Array(4).fill("daily_limit"));
  }
  assert.equal(writes, 0);
});

test("a login counts for the key but not for the rider", async () => {
  const ask = caller({ maxDailyCalls: 5, maxDailyCallsPerClient: 1 }).start();
  assert.deepEqual([await ask("a"), await ask("a"), await ask("a", "njt:login"), await ask("a", "njt:login")], ["called", "client_share", "called", "called"]);
  assert.deepEqual([await ask("b"), await ask("c"), await ask("d"), await ask("d", "njt:login")], ["called", "called", "daily_limit", "daily_limit"]);
});

test("a file that is not the operator's can be read without counting it", async () => {
  const sent: string[] = [];
  const create: CreateShared = (_env, { plainFetch }) => ({
    system: "njt",
    async departures(_, ctx) {
      for (const name of ["one", "two"]) assert.equal(await (await plainFetch(`https://app.example/${name}`)).text(), "file");
      await assert.rejects(ctx.fetch("https://upstream.example/board"), { reason: "daily_limit" });
      return [];
    },
  });
  await ask(objects(njt(create, { maxDailyCalls: 0 }), async (input) => (sent.push(String(input)), new Response("file"))));
  assert.deepEqual(sent, ["https://app.example/one", "https://app.example/two"]);
});

test("downloads of one file at the same time are shared, but not with someone who has given up", async () => {
  let store: SharedStore | undefined;
  const sent: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  let reply = () => {};
  const Shared = createSharedObject(njt((_env, s) => ((store = s), { system: "njt", departures: async () => [] })), (input, init) =>
    new Promise((resolve, reject) => {
      sent.push(String(input));
      signals.push(init?.signal);
      reply = () => (sent.length < 3 ? resolve(new Response(`copy ${sent.length}`, { status: sent.length === 1 ? 200 : 404 })) : reject(new Error("down")));
    }), () => NOW);
  await new Shared({ storage: memory().storage }, {}).fetch(new Request("https://object/njt", { method: "POST", body: '{"client":"a","stations":[]}' }));
  const { plainFetch } = store!;
  const url = "https://app.example/index.json";
  const caller = new AbortController();
  const gaveUp = plainFetch(url, { signal: caller.signal });
  const others = times(5, () => plainFetch(url));
  caller.abort(new Error("enough"));
  await assert.rejects(gaveUp, { message: "enough" });
  assert.equal(signals[0]?.aborted, false);
  // One that has given up before starts nothing.
  await assert.rejects(plainFetch("https://app.example/other.json", { signal: caller.signal }), { message: "enough" });
  reply();
  assert.deepEqual(await Promise.all((await others).map((response) => response.text())), Array(5).fill("copy 1"));
  assert.equal(sent.length, 1);
  // Only while it is under way: a later one is a new download, with its own status.
  const next = plainFetch(url);
  await new Promise((resolve) => setImmediate(resolve));
  reply();
  assert.deepEqual([(await next).status, sent.length], [404, 2]);
  const failed = plainFetch(url);
  await new Promise((resolve) => setImmediate(resolve));
  reply();
  await assert.rejects(failed, { reason: "network_error" });
  await assert.rejects(plainFetch(url, { method: "POST" }), TypeError);
  assert.equal(sent.length, 3);
});

test("a file over 1 MiB is not read to its end", async () => {
  const mebibyte = new Uint8Array(1024 * 1024);
  const read = async (size: number) => {
    let parts = 0;
    const store = await storeOn(memory().storage, async () => new Response(new ReadableStream({ pull(c) { if (parts++ < size) c.enqueue(mebibyte); else c.close(); } })));
    const outcome = await store.plainFetch("https://app.example/file").then(async (r) => (await r.arrayBuffer()).byteLength / mebibyte.length, (error) => error.reason);
    return [outcome, parts <= 4];
  };
  assert.deepEqual([await read(1), await read(60)], [[1, true], ["too_large", true]]);
});

test("a caller that has already given up uses no call", async () => {
  const outcomes: string[] = [];
  let sent = 0;
  const create: CreateShared = () => ({
    system: "njt",
    async departures(_, ctx) {
      const gaveUp = AbortSignal.abort(new Error("enough"));
      for (const signal of [gaveUp, gaveUp, undefined, gaveUp, undefined]) await ctx.fetch("https://upstream.example/", { signal }).then(() => outcomes.push("called"), (error) => outcomes.push(error.message));
      return [];
    },
  });
  await ask(objects(njt(create, { maxDailyCalls: 1 }), async () => (sent++, new Response())));
  assert.deepEqual([outcomes, sent], [["enough", "enough", "called", "enough", "daily_limit"], 1]);
});

test("nothing of a call's settings is read before it is counted, and never if it is refused", async () => {
  // NJ Transit's provider starts its time limit when its signal is first read.
  const order: string[] = [];
  const { storage } = memory();
  const noted: ObjectStorage = { get: (key) => (order.push("storage"), storage.get(key)), put: (key, value) => (order.push("storage"), storage.put(key, value)) };
  const settings = () => new Proxy({ method: "POST", signal: new AbortController().signal }, {
    get: (target, name) => (order.push("read"), Reflect.get(target, name)),
    ownKeys: (target) => (order.push("read"), Reflect.ownKeys(target)),
  });
  const create: CreateShared = (_env, store) => ({
    system: "njt",
    async departures(_, ctx) {
      for (const send of [ctx.fetch, store.loginFetch]) await send("https://upstream.example/", settings()).catch(() => {});
      return [];
    },
  });
  const run = async (maxDailyCalls: number) => {
    order.length = 0;
    const Shared = createSharedObject(njt(create, { maxDailyCalls }), async () => (order.push("sent"), new Response()), () => clock.now);
    await new Shared({ storage: noted }, {}).fetch(new Request("https://object/njt", { method: "POST", body: '{"client":"a","stations":[]}' }));
    return order.join(" ").replace(/(\b\w+)( \1)+/g, "$1");
  };
  // The login needs a write of its own here, as so small an allowance is saved one by one.
  assert.equal(await run(20), "storage read sent storage read sent");
  assert.doesNotMatch(await run(0), /read|sent/);
});

test("shares and the key's calls start again at midnight in the key's time zone", async (t) => {
  t.after(() => (clock.now = NOW + 0.5));
  const ask = caller({ maxDailyCalls: 2, maxDailyCallsPerClient: 1 }).start();
  const at = async (time: string, client: string) => ((clock.now = Date.parse(time) / 1000), ask(client));
  assert.deepEqual([await at("2026-12-27T21:00:00Z", "a"), await at("2026-12-28T04:59:59Z", "a"), await at("2026-12-28T04:59:59Z", "b"), await at("2026-12-28T04:59:59Z", "c")],
    ["called", "client_share", "called", "daily_limit"]);
  assert.deepEqual([await at("2026-12-28T05:00:00Z", "a"), await at("2026-12-28T05:00:00Z", "a"), await at("2026-12-28T05:00:00Z", "b")], ["called", "client_share", "called"]);
  // A clock that slips back gets nothing more: it counts for the later day.
  assert.equal(await at("2026-12-28T04:00:00Z", "d"), "daily_limit");
});

test("a call that waits for storage over midnight counts for the new day", async (t) => {
  t.after(() => (clock.now = NOW + 0.5));
  const { saved, storage } = memory();
  const waiting: (() => void)[] = [];
  const slow = { ...storage, get: async (key: string) => { if (key.startsWith("client:")) await new Promise<void>((resolve) => waiting.push(resolve)); return storage.get(key); } };
  const ask = caller({ maxDailyCalls: 2, maxDailyCallsPerClient: 2 }, slow).start();
  const untilWaiting = async (n: number) => { while (waiting.length < n) await new Promise((resolve) => setImmediate(resolve)); };
  clock.now = Date.parse("2026-12-28T04:59:59Z") / 1000;
  const late = ask("a");
  await untilWaiting(1);
  clock.now += 1;
  const first = ask("b");
  await untilWaiting(2);
  waiting[1]!();
  assert.equal(await first, "called");
  waiting[0]!();
  assert.equal(await late, "called");
  assert.deepEqual(saved.get("calls"), { period: "20261228", used: 2 });
  assert.equal(await ask("b"), "daily_limit");
});

test("no call is made if it cannot be counted, but known clients do not wait for storage that hangs", async (t) => {
  const { storage } = memory();
  let fault: "none" | "error" | "hang" = "none";
  const faulty = async <T>(work: () => Promise<T>): Promise<T> => {
    if (fault === "error") throw new Error("full");
    return fault === "hang" ? new Promise(() => {}) : work();
  };
  const { state, start } = caller({}, { get: (key) => faulty(() => storage.get(key)), put: (key, value) => faulty(() => storage.put(key, value)) });
  const ask = start();
  // Then calls are saved ahead.
  for (let i = 0; i < 5; i++) assert.equal(await ask("a"), "called");
  fault = "error";
  assert.deepEqual([await ask("b"), state.calls], ["not_counted", 5]);
  fault = "hang";
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const unknown = ask("c");
  assert.equal(await ask("a"), "called");
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2_000);
  assert.equal(await unknown, "not_counted");
  t.mock.timers.reset();
  fault = "none";
  assert.deepEqual([await ask("b"), await ask("c"), state.calls], ["called", "called", 8]);
});

test("no call is made if storage cannot be read after a restart", async () => {
  const { storage } = memory();
  const { state, start } = caller({}, { ...storage, get: async () => { throw new Error("down"); } });
  assert.deepEqual([await start()("a"), state.calls], ["not_counted", 0]);
});

test("an entry that cannot be read counts as used up", async () => {
  const { saved, storage } = memory();
  const { start } = caller({}, storage);
  const ask = start();
  await ask("a");
  await ask("a");
  const key = [...saved.keys()].find((k) => k.startsWith("client:"))!;
  saved.set(key, { calls: 1 });
  assert.deepEqual([await start()("a"), await start()("b")], ["client_share", "called"]);
  saved.set("calls", { period: 20261227, used: NaN });
  assert.equal(await start()("b"), "daily_limit");
});

test("the client's number depends on a secret that each object makes once", async () => {
  const numbers = [];
  for (let i = 0; i < 2; i++) {
    const { saved, storage } = memory();
    saved.delete("client secret"); // so that a random one is made
    const { start } = caller({}, storage);
    for (let j = 0; j < 2; j++) { const ask = start(); await ask("192.0.2.1"); await ask("192.0.2.1"); }
    const clients = [...saved.keys()].filter((k) => k.startsWith("client:"));
    assert.equal(clients.length, 1);
    numbers.push(clients[0]);
  }
  // Equal by chance once in 65,536.
  assert.notEqual(numbers[0], numbers[1]);
});

test("wrong limits switch the system off instead of removing them", async () => {
  for (const limits of [{ maxDailyCalls: NaN }, { maxDailyCallsPerClient: undefined }, { maxDailyCalls: 1.5 }, { timeZone: "New York" }]) {
    const { state, start } = caller(limits as Partial<SharedSettings>);
    await assert.rejects(start()("a"));
    assert.equal(state.calls, 0);
  }
});

test("a rider over their share gets boards already held, and spoils nothing for riders who wait for the same one", async () => {
  // What a provider must do with a refusal. NJ Transit's works like this too.
  const boards = new Map<string, number>();
  const running = new Map<string, Promise<number>>();
  let failures = 0;
  const isRefused = (error: unknown, reason: string) => error instanceof Error && error.name === "CallRefused" && (error as { reason?: string }).reason === reason;
  const create: CreateShared = () => ({
    system: "njt",
    departures: (stations, ctx) => Promise.all(stations.map(async ({ id }): Promise<StationResult> => {
      const refresh = async () => {
        await ctx.fetch(`https://upstream.example/${id}`).catch((error) => { if (error.name !== "CallRefused") failures++; throw error; });
        boards.set(id, ctx.now);
        return ctx.now;
      };
      for (;;) {
        const held = boards.get(id);
        if (held) return { stationId: id, status: "ok", feedUpdatedAt: held, departures: [] };
        const others = running.get(id);
        const job = others ?? refresh().finally(() => running.delete(id));
        if (!others) running.set(id, job);
        try {
          await job;
        } catch (error) {
          // Another rider's share says nothing about this one's.
          if (others && isRefused(error, "client_share")) continue;
          return { stationId: id, status: "error", error: "upstream_unavailable" };
        }
      }
    })),
  });
  let calls = 0;
  const namespace = objects(njt(create, { maxDailyCallsPerClient: 1 }), async () => (calls++, new Response()));
  const status = async (address: string, stop: string) => (await ask(namespace, address, stop)).map((r) => r.status).join();
  assert.equal(await status("192.0.2.1", "njt:1"), "ok");
  // This rider asks first and is refused, while two others wait for its call.
  const over = status("192.0.2.1", "njt:2");
  while (!running.has("njt:2")) await new Promise((resolve) => setImmediate(resolve));
  const waiting = [status("192.0.2.2", "njt:2"), status("192.0.2.3", "njt:2")];
  assert.deepEqual([await over, ...(await Promise.all(waiting))], ["error", "ok", "ok"]);
  assert.deepEqual([calls, failures], [2, 0]);
  // Now that it is held, the first rider gets it too.
  assert.equal(await status("192.0.2.1", "njt:1,njt:2"), "ok,ok");
  assert.equal(calls, 2);
});

test("the worst day stays far below the free plan's 100,000 writes", async () => {
  let writes = 0;
  let calls = 0;
  let time = NOW;
  const { storage } = memory();
  const create: CreateShared = () => ({
    system: "njt",
    async departures([stop], ctx) {
      if (stop) await ctx.fetch("https://upstream.example/board").catch(() => {});
      return [];
    },
  });
  const Shared = createSharedObject(njt(create, { maxDailyCalls: 3_000, maxDailyCallsPerClient: 3_600 }), async () => (calls++, new Response()), () => time);
  const object = new Shared({ storage: { ...storage, put: (key, value) => (writes++, storage.put(key, value)) } }, {});
  // Not a real Request, to keep this test fast.
  const send = (client: number, stations: object[]) =>
    object.fetch({ url: "https://object/njt", json: async () => ({ client: `${client}`, stations }) } as unknown as Request);
  // Calls from the first 10,000 of a day, two for each client. They cost the most, as each client's first call is saved.
  // The key's are saved three at a time here, ten with the real limit.
  // A whole day, 30,000 calls, took 25,573 writes with three calls for each client, which was the worst of 1, 2, 3, 5 and 10.
  for (let i = 0; i < 3_000; i += 1000) await times(1000, (j) => send((i + j) >> 1, [{ id: "njt:1" }]));
  assert.equal(calls, 3_000);
  assert.ok(writes > 3_000 && writes < 4_100, `${writes}`);
  // Requests for boards already held cost nothing, however many, and neither do refused calls.
  writes = 0;
  await times(2000, (i) => send(100_000 + i, []));
  for (let i = 0; i < 4; i++) await times(500, (j) => send(200_000 + j, [{ id: "njt:1" }]));
  assert.deepEqual([calls, writes], [3_000, 0]);
  // Nor if the clock slips back over midnight.
  time -= 86_400;
  for (let i = 0; i < 4; i++) await times(500, (j) => send(300_000 + j, [{ id: "njt:1" }]));
  assert.deepEqual([calls, writes], [3_000, 0]);
});

test("an object's system can set its own reply size", async () => {
  const problems: string[] = [];
  const create: CreateShared = () => ({
    system: "njt",
    departures: async (_, ctx) => (await ctx.fetch("https://upstream.example/").then(() => problems.push("none"), (error) => problems.push(error.message)), []),
  });
  for (const maxReplyBytes of [3, 4]) await ask(objects(njt(create, { maxReplyBytes }), async () => new Response("four")));
  assert.deepEqual(problems, ["too_large", "none"]);
});

test("a call from inside an object ends after 6 seconds", async (t) => {
  const limits: number[] = [];
  const real = globalThis.setTimeout;
  // Others, such as storage's, stay as they are.
  t.mock.method(globalThis, "setTimeout", ((work: () => void, ms: number) => (ms === 6_000 ? (limits.push(ms), real(work, 5)) : real(work, ms))) as typeof setTimeout);
  let problem = "";
  const create: CreateShared = () => ({
    system: "njt",
    async departures(_, ctx) {
      await ctx.fetch("https://upstream.example/board").catch((error) => (problem = error.message));
      return [];
    },
  });
  const hanging: typeof fetch = (_, init) => new Promise((__, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
  await ask(objects(njt(create), hanging));
  assert.deepEqual([problem, limits], ["timeout", [6_000]]);
});

test("calls from inside an object do not follow a redirect with a key", async () => {
  const redirects: unknown[] = [];
  const create: CreateShared = () => ({
    system: "njt",
    async departures(_, ctx) {
      await ctx.fetch("https://upstream.example/login", { method: "POST", body: "password=k" });
      return [];
    },
  });
  await ask(objects(njt(create), async (_, init) => (redirects.push(init?.redirect), new Response())));
  assert.deepEqual(redirects, ["manual"]);
});
