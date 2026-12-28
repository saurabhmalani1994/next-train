/**
 * The real entries for BART, Muni and Caltrain, from the address to the answer, with pretend operators. BART's feed is a real one; Muni's
 * timetable and all of 511.org's replies are MADE UP.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeparturesResponse } from "@train-time/shared";
import { fixture, load, madeUpFeed, SAMPLE_TIME as T, type MadeUpTrip } from "../../bayarea/test/helpers.ts";
import { loadMuni } from "../../bayarea/test/made-up-muni.ts";
import { createApp } from "../src/app.ts";
import { createSharedObject, SHARED, sharedProvider, type ObjectStorage } from "../src/shared.ts";
import type { Env } from "../src/systems.ts";

const FILES = "https://app.example/bayarea/";
const SECRETS = { API_511_KEY: "made-up-key", MUNI_LIVE: "on", BAYAREA_TIMETABLE_URL: "https://app.example/bayarea" };
const EMBARCADERO = "bart:EMBR", HARBOR = "muni:1001", PALO_ALTO = "caltrain:palo_alto";

const muniTrip: MadeUpTrip = { id: "1", route: "K", calls: [{ stop: "11002", departure: T + 900 }, { stop: "11008", departure: T + 1900 }] };
const caltrainTrip: MadeUpTrip = { id: "626", route: "Local Weekend", direction: 1, calls: [{ stop: "70172", arrival: T + 900, departure: T + 960 }, { stop: "70262", arrival: T + 3000 }] };
/** Files already read, as some tests ask for them a thousand times. */
const PUBLISHED = new Map<string, string | undefined>();
type Agency = "BART" | "SF" | "CT";

function setup(secrets: Partial<Env> = SECRETS) {
  const state = {
    now: T + 0.5,
    reply: (agency: Agency): Response | Promise<Response> => new Response(agency === "BART" ? new Uint8Array(fixture("bart-tripupdate.pb")) : madeUpFeed(Math.floor(state.now), [agency === "SF" ? muniTrip : caltrainTrip])),
  };
  const calls: [agency: Agency, at: number][] = [];
  const files: string[] = [];
  const logged: { system: string; status: unknown }[] = [];
  const saved = new Map<string, Map<string, unknown>>();
  let writes = 0;
  const upstream: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.href.startsWith(FILES)) {
      const path = url.pathname.slice("/bayarea/".length);
      files.push(path);
      if (!PUBLISHED.has(path)) PUBLISHED.set(path, JSON.stringify(await (path.startsWith("muni/") ? loadMuni : load)(path, undefined!, { reload: false })));
      const file = PUBLISHED.get(path);
      return file ? new Response(file) : new Response(null, { status: 404 });
    }
    const agency = url.host === "api.bart.gov" ? "BART" : url.searchParams.get("agency") as Agency;
    if (agency !== "BART") assert.deepEqual([url.host, url.searchParams.get("api_key")], ["api.511.org", "made-up-key"]);
    calls.push([agency, Math.floor(state.now)]);
    return state.reply(agency);
  };
  const SharedSystem = createSharedObject(SHARED, upstream, () => state.now, (entry) => logged.push(entry));
  let running = new Map<string, InstanceType<typeof SharedSystem>>();
  const SHARED_SYSTEM: Env["SHARED_SYSTEM"] = {
    idFromName: (name) => name,
    get(id) {
      const name = id as string;
      const kept = saved.get(name) ?? new Map<string, unknown>();
      saved.set(name, kept);
      const storage = { get: async (key: string) => structuredClone(kept.get(key)), put: async (key: string, value: unknown) => { writes++; kept.set(key, structuredClone(value)); } };
      const object = running.get(name) ?? new SharedSystem({ storage }, secrets);
      running.set(name, object);
      return { fetch: (url, init) => object.fetch(new Request(url, init)) };
    },
  };
  const env: Env = { ...secrets, SHARED_SYSTEM };
  const app = createApp({ now: () => state.now, log: (entry) => logged.push(entry), fetch: () => assert.fail("only the objects call the agencies") });
  /** One request for each system, as the app does. */
  const ask = async (stations: string, address?: string) => {
    const ids = stations.split(",");
    const systems = [...new Set(ids.map((id) => id.split(":")[0]))];
    const answers = new Map(await Promise.all(systems.map(async (system) => {
      const own = ids.filter((id) => id.split(":")[0] === system);
      const results = await askTogether(own.join(), address);
      return own.map((id, i) => [id, results[i]!] as const);
    })).then((lists) => lists.flat()));
    return ids.map((id) => answers.get(id)!);
  };
  const askTogether = async (stations: string, address = "192.0.2.1") => {
    const response = await app(new Request(`https://worker.example/v1/departures?stations=${stations}`, { headers: { "CF-Connecting-IP": address } }), env);
    const text = await response.text();
    assert.ok(!text.includes("made-up-key"));
    if (calls.length < 10) assert.ok(!JSON.stringify([logged, [...saved].map(([name, kept]) => [name, ...kept])]).includes("made-up-key"));
    // For each station, whether it has live times, or what is wrong.
    return (JSON.parse(text) as DeparturesResponse).results.map((r) => (r.status === "ok" ? (r.departures.some((d) => d.source === "live") ? "live" : "scheduled") : r.status === "error" ? r.error : r.status));
  };
  const madeBy = (agency: Agency) => calls.filter(([a]) => a === agency).map(([, at]) => at);
  return { state, calls, files, logged, saved, ask, askTogether, madeBy, writes: () => writes, restart: () => { running = new Map(); } };
}

test("riders get live trains of all three, for one call to each agency", async () => {
  const { ask, calls, files, logged, saved } = setup();
  const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => ask([EMBARCADERO, HARBOR, PALO_ALTO].join(), `192.0.2.${i}`)));
  assert.deepEqual(answers, Array(40).fill(["live", "live", "live"]));
  assert.deepEqual(calls.map(([agency]) => agency).sort(), ["BART", "CT", "SF"]);
  assert.deepEqual([...files].sort(), ["bart/index.json", "bart/stations/EMBR.json", "caltrain/index.json", "caltrain/stations/palo_alto.json", "muni/index.json", "muni/stations/1001.json"]);
  assert.deepEqual([[...saved.keys()].sort(), logged], [["bart", "key:511"], []]);
});

test("one request makes at most one call to an object: for the first system that needs one", async () => {
  const { askTogether, calls, saved } = setup();
  assert.deepEqual(await askTogether([HARBOR, EMBARCADERO, PALO_ALTO, HARBOR].join()), ["live", "upstream_unavailable", "upstream_unavailable", "live"]);
  assert.deepEqual([calls.map(([agency]) => agency), [...saved.keys()]], [["SF"], ["key:511"]]);
  // Neither an unknown station nor a system that is off takes the place.
  const off = setup({ ...SECRETS, API_511_KEY: undefined });
  assert.deepEqual(await off.askTogether(["bart:NOPE", HARBOR, EMBARCADERO].join()), ["unknown_station", "not_configured", "live"]);
});

test("a system without its settings is off, and the others still work", async () => {
  const all = [EMBARCADERO, HARBOR, PALO_ALTO].join();
  for (const API_511_KEY of [undefined, "", " "]) {
    const { ask, madeBy } = setup({ ...SECRETS, API_511_KEY });
    assert.deepEqual(await ask(all), ["live", "not_configured", "not_configured"]);
    assert.deepEqual([madeBy("SF"), madeBy("CT")], [[], []]);
  }
  for (const MUNI_LIVE of [undefined, "", "off", "On"]) {
    const { ask, madeBy } = setup({ ...SECRETS, MUNI_LIVE });
    assert.deepEqual([await ask(all), madeBy("SF")], [["live", "not_configured", "live"], []]);
  }
  const { ask, calls } = setup({ ...SECRETS, BAYAREA_TIMETABLE_URL: undefined });
  assert.deepEqual([await ask(all), calls], [Array(3).fill("not_configured"), []]);
});

test("made-up station IDs cause no download of a file and are unknown", async () => {
  const { ask, files, calls } = setup();
  assert.deepEqual(await ask("bart:NOPE,bart:palo_alto,caltrain:EMBR,muni:123456,muni:../x,muni:"), Array(6).fill("unknown_station"));
  assert.deepEqual([files, calls], [[], []]);
  // Muni's list is known only inside the object.
  assert.deepEqual(await ask("muni:77777,muni:1001"), ["unknown_station", "live"]);
  assert.deepEqual([...files].sort(), ["muni/index.json", "muni/stations/1001.json"]);
});

test("'too many requests' for Muni or Caltrain stops both until the pause is over, also after a restart", async () => {
  for (const [first, second, other] of [[HARBOR, PALO_ALTO, "CT"], [PALO_ALTO, HARBOR, "SF"]] as const) {
    const { state, ask, calls, madeBy, logged, restart } = setup();
    const good = state.reply;
    state.reply = (agency) => (agency === "BART" ? good(agency) : new Response(null, { status: 429, headers: { "Retry-After": "1800" } }));
    assert.deepEqual([await ask(first), logged], [["scheduled"], [{ system: first.split(":")[0], status: "429" }]]);
    state.reply = good;
    for (const later of [1, 400, 1799]) {
      state.now = T + later + 0.5;
      if (later === 400) restart();
      assert.deepEqual(await ask([first, second].join()), ["scheduled", "scheduled"]);
    }
    assert.equal(calls.length, 1);
    assert.deepEqual(await ask(EMBARCADERO).then(() => madeBy("BART").length), 1);
    state.now = T + 1800.5;
    await ask([first, second].join());
    assert.deepEqual(madeBy(other), [T + 1800]);
  }
});

test("a pause of the key is never shortened, and one from a wrong clock does not last", async () => {
  const { state, ask, madeBy, saved } = setup();
  // Neither reply comes before both are asked. Otherwise the first one's pause would rightly stop the other.
  let isAsked = () => {};
  const bothAsked = new Promise<void>((resolve) => { isAsked = resolve; });
  state.reply = async () => {
    if (madeBy("SF").length && madeBy("CT").length) isAsked();
    await bothAsked;
    return new Response(null, { status: 429, headers: { "Retry-After": "1200" } });
  };
  await Promise.all([ask(HARBOR), ask(PALO_ALTO)]);
  assert.equal(saved.get("key:511")!.get("key pause"), T + 1200);
  // As if another reply, sent earlier, came in now with a shorter pause.
  const kept = saved.get("key:511")!;
  const storage: ObjectStorage = { get: async (key) => kept.get(key), put: async (key, value) => void kept.set(key, value) };
  const { store } = await objectStore(() => state.now, storage);
  await store.keyPause!.set(T + 100);
  assert.deepEqual([await store.keyPause!.get(), saved.get("key:511")!.get("key pause")], [T + 1200, T + 1200]);
  await store.keyPause!.set(T + 3000);
  await store.keyPause!.set(T + 50);
  assert.equal(await store.keyPause!.get(), T + 3000);
  // The clock goes back two hours: that pause is now too far ahead to be right, and must not hide a new one.
  state.now = T - 7200;
  await store.keyPause!.set(T - 7000);
  assert.equal(await store.keyPause!.get(), T - 7000);
  state.now = T + 0.5;
  saved.get("key:511")!.set("key pause", T + 1e6);
  const later = await objectStore(() => state.now, storage);
  assert.equal(await later.store.keyPause!.get(), 0);
  await later.store.keyPause!.set(T + 60);
  assert.equal(await later.store.keyPause!.get(), T + 60);
  assert.deepEqual([madeBy("SF").length, madeBy("CT").length], [1, 1]);
});

test("a pause is kept in memory if storage fails, and storage is tried again", async () => {
  const kept = new Map<string, unknown>();
  let fails = false;
  const { store } = await objectStore(() => T, { get: async (key) => (fails ? Promise.reject(new Error("down")) : kept.get(key)), put: async (key, value) => void kept.set(key, value) });
  fails = true;
  await assert.rejects(store.keyPause!.set(T + 60));
  await assert.rejects(store.keyPause!.get());
  fails = false;
  assert.equal(await store.keyPause!.get(), T + 60);
});

test("one rider may cause all calls that a provider makes in a day, also on one with restarts", () => {
  for (const [system, seconds] of [["bart", 30], ["muni", 120], ["caltrain", 180]] as const) {
    const { maxDailyCalls, maxDailyCallsPerClient } = SHARED[system]!;
    // The day on which the clocks go back has 25 hours, and restarts can double what is counted.
    assert.ok(maxDailyCallsPerClient === "all" && maxDailyCalls > (2 * 25 * 3600) / seconds, system);
  }
});

/** The store that a system with a key name gets, on these saved values. */
async function objectStore(now: () => number, storage: ObjectStorage) {
  let store: Parameters<NonNullable<typeof SHARED.muni>["create"]>[1] | undefined;
  const systems = { muni: { ...SHARED.muni!, create: (_env: Env, given: typeof store) => ((store = given), { system: "muni" as const, departures: async () => [] }) } };
  const SharedSystem = createSharedObject(systems as typeof SHARED, async () => new Response(), now, () => {});
  await new SharedSystem({ storage }, {})
    .fetch(new Request("https://object/muni", { method: "POST", body: JSON.stringify({ client: "a", stations: [] }) }));
  return { store: store! };
}

test("NJ Transit and BART have objects of their own, and their stored values keep their names", async () => {
  const { ask, saved } = setup();
  await ask(EMBARCADERO);
  assert.ok(saved.get("bart")!.has("calls"));
  const names: unknown[] = [];
  const namespace = { idFromName: (name: string) => void names.push(name), get: () => ({ fetch: async () => Response.json([]) }) };
  for (const system of ["njt", "bart", "muni", "caltrain"] as const) await sharedProvider(system, namespace, "a").departures([], undefined!);
  assert.deepEqual(names, ["njt", "bart", "key:511", "key:511"]);
});

test("Muni and Caltrain keep their counts and what they save apart", async () => {
  const { ask, saved, state } = setup();
  for (const later of [0, 200]) {
    state.now = T + later + 0.5;
    await ask([HARBOR, PALO_ALTO].join());
  }
  const kept = saved.get("key:511")!;
  const names = (system: string) => [...kept.keys()].filter((key) => key.startsWith(`${system}:`)).map((key) => key.slice(system.length + 1)).sort();
  assert.deepEqual(names("muni"), ["calls", "client secret", "muni", "reserved:muni:hour"]);
  assert.deepEqual(names("caltrain"), ["calls", "caltrain", "client secret", "reserved:caltrain:hour"]);
  assert.equal(kept.size, 8);
  assert.notEqual(kept.get("muni:client secret"), kept.get("caltrain:client secret"));
});

test("a Muni reply may have 6 MiB, one of the others 1 MiB", async () => {
  const MIB = 1024 * 1024;
  for (const [station, size, status] of [[HARBOR, 6 * MIB, "unreadable"], [HARBOR, 6 * MIB + 1, "too_large"], [PALO_ALTO, MIB, "unreadable"], [PALO_ALTO, MIB + 1, "too_large"], [EMBARCADERO, MIB + 1, "too_large"]] as const) {
    const { state, ask, logged } = setup();
    state.reply = () => new Response(new Uint8Array(size));
    assert.deepEqual([await ask(station), logged], [["scheduled"], [{ system: station.split(":")[0], status }]], `${station} ${size}`);
  }
});

test("one address keeps live times all day, though the objects restart after every quiet spell", async () => {
  const { state, ask, logged, restart } = setup();
  const visit = async (at: number) => {
    state.now = at;
    // Trains on their way, whenever it is.
    state.reply = (agency) => new Response(madeUpFeed(Math.floor(at), agency === "BART" ? [{ id: "9", calls: [{ stop: "M16-1", departure: at + 300, delay: 60 }, { stop: "M80-1", departure: at + 1200 }] }]
      : agency === "SF" ? [{ id: "1", route: "K", calls: [{ stop: "11099", departure: at - 60 }, { stop: "11002", departure: at + 100 }, { stop: "11008", departure: at + 900 }] }]
        : [{ id: "x", route: "Local", direction: 1, calls: [{ stop: "70172", arrival: at + 60, departure: at + 100 }, { stop: "70262", departure: at + 900 }] }]));
    return ask([EMBARCADERO, HARBOR, PALO_ALTO].join());
  };
  const six = Date.parse("2026-12-27T06:00:00-08:00") / 1000;
  for (let t = 0; t <= 150; t += 30) await visit(six + t);
  for (let t = six + 600; t < six + 18 * 3600; t += 1200) {
    restart();
    assert.deepEqual(await visit(t), ["live", "live", "live"], new Date(t * 1000).toISOString());
  }
  assert.deepEqual(logged, []);
});

test("BART is asked every 30 seconds at most, though the object sleeps before each request", async () => {
  // One rider who asks every 30 seconds, and riders 11 to 15 seconds apart.
  for (const [gaps, hours] of [[[30], 0.6], [[11, 13, 15, 12, 14], 0.2]] as const) {
    const { state, ask, madeBy, logged, restart, writes, saved } = setup();
    const start = Date.parse("2026-12-27T00:00:00-08:00") / 1000;
    let end = 0;
    for (let t = 0, i = 0; t < hours * 3600; t += gaps[i++ % gaps.length]!) {
      state.now = start + t;
      state.reply = () => new Response(madeUpFeed(state.now, [{ id: "9", calls: [{ stop: "M16-1", departure: state.now + 600, delay: 60 }, { stop: "M80-1", departure: state.now + 1500 }] }]));
      restart();
      assert.deepEqual(await ask(EMBARCADERO), ["live"], String(t));
      end = t;
    }
    const at = madeBy("BART");
    assert.ok(at.every((time, i) => i === 0 || time - at[i - 1]! >= 30));
    assert.ok(at.length >= end / 45 && writes() <= 2 * at.length + 1, `${at.length} calls, ${writes()} writes`);
    // None is counted that was not made, so the daily limit has room for a whole day, see above.
    assert.deepEqual(saved.get("bart")!.get("calls"), { period: "20261227", used: at.length });
    assert.deepEqual(logged, []);
  }
});

test("while Muni's files are not published, 511.org is not asked for Muni", async () => {
  const { state, ask, madeBy, files } = setup({ ...SECRETS, BAYAREA_TIMETABLE_URL: "https://app.example/bayarea/empty" });
  for (const later of [0, 20, 40]) {
    state.now = T + later + 0.5;
    assert.deepEqual(await ask(HARBOR), ["upstream_unavailable"]);
  }
  assert.deepEqual([madeBy("SF"), files.length], [[], 2]);
});

test("storage that hangs is given up on after 2 seconds, for whatever a system saves", async (t) => {
  let hangs = false;
  const wait = <T,>(value: T) => (hangs ? new Promise<T>(() => {}) : Promise.resolve(value));
  const { store } = await objectStore(() => T, { get: () => wait(undefined), put: () => wait(undefined) });
  hangs = true;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  for (const work of [() => store.get("a"), () => store.put("a", 1), () => store.keyPause!.get(), () => store.reserve("a", "2026122722", 1)]) {
    let outcome = "waiting";
    work().then(() => { outcome = "done"; }, () => { outcome = "given up"; });
    await settle();
    t.mock.timers.tick(1_999);
    await settle();
    assert.equal(outcome, "waiting");
    t.mock.timers.tick(1);
    await settle();
    assert.equal(outcome, "given up");
  }
});

test("riders keep within 511.org's hour, the daily limits and the free plan's writes", async () => {
  for (const sleeps of [false, true]) {
    const { state, ask, madeBy, logged, writes, restart } = setup();
    state.reply = () => new Response(madeUpFeed(Math.floor(state.now), []));
    // An hour, from midnight in San Francisco.
    const start = Date.parse("2026-12-27T00:00:00-08:00") / 1000;
    for (let t = 0; t < 3_600; t += 30) {
      state.now = start + t;
      // The worst that quiet spells can do: each request finds the objects gone.
      if (sleeps) restart();
      await ask([EMBARCADERO, HARBOR, PALO_ALTO].join(), `192.0.${t % 7}.${t % 251}`);
    }
    assert.deepEqual([madeBy("BART").length, madeBy("SF").length, madeBy("CT").length], [120, 30, 20]);
    const keyed = [...madeBy("SF"), ...madeBy("CT")].sort((a, b) => a - b);
    assert.ok(Math.max(...keyed.map((from) => keyed.filter((at) => at >= from && at < from + 3600).length)) <= 52);
    assert.deepEqual(logged, []);
    // One for each call, one more for each of BART's, and three more for each of 511.org's.
    assert.ok(writes() <= 2 * madeBy("BART").length + 4 * keyed.length + 3, String(writes()));
  }
});
