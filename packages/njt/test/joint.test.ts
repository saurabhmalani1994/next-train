/**
 * This provider in the Worker as it is published, from a rider's request to the answer. Only NJ Transit, the timetable's files and
 * Cloudflare's storage are pretended. The Worker's own tests cover ordinary answers, failures and simultaneous riders.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { DeparturesResponse } from "@train-time/shared";
import { createApp } from "../../worker/src/app.ts";
import { createSharedObject, SHARED, type SharedSettings } from "../../worker/src/shared.ts";
import { hourly } from "../src/budget.ts";
import { files } from "./helpers.ts";
import { EVENING, EVERY, H, item, MIDNIGHT, NOON, server, soon, TIMETABLE, TOMORROW, type Reply } from "./live-helpers.ts";

const FILES = "https://app.example/njt/";

function setup(reply: (code: string, n: number) => Reply, limits: Partial<SharedSettings> = {}, files: Record<string, unknown> = TIMETABLE) {
  const state = { now: NOON, isStorageDown: false, isFull: false };
  const api = server(reply);
  const saved = new Map<string, unknown>();
  const writes: string[] = [];
  const logged: unknown[] = [];
  const upstream = (async (input: string, init: RequestInit) => {
    if (!String(input).startsWith(FILES)) return api.fetch(input, init);
    const file = files[String(input).slice(FILES.length).split("?")[0]];
    return file ? Response.json(file) : new Response(null, { status: 404 });
  }) as typeof fetch;
  const secrets = { NJT_USERNAME: "rider", NJT_PASSWORD: "secret", TIMETABLE_URL: FILES.slice(0, -1) };
  const check = () => { if (state.isStorageDown) throw new Error("storage is down"); };
  const storage = {
    get: async (key: string) => { check(); return structuredClone(saved.get(key)); },
    put: async (key: string, value: unknown) => { check(); if (state.isFull) throw new Error("no more writes today"); writes.push(key); saved.set(key, structuredClone(value)); },
  };
  /** Everything in memory is lost, in the object and in the ordinary instance. */
  const start = () => {
    const now = () => state.now;
    const log = (entry: unknown) => void logged.push(entry);
    const object = new (createSharedObject({ njt: { ...SHARED.njt!, ...limits } }, upstream, now, log))({ storage }, secrets);
    const get = () => ({ fetch: (url: string, init: RequestInit) => object.fetch(new Request(url, init)) });
    const app = createApp({ now, log, fetch: () => assert.fail("only the object may call NJ Transit") });
    return (request: Request) => app(request, { ...secrets, SHARED_SYSTEM: { idFromName: () => 0, get } });
  };
  let worker = start();
  const askAll = async (now: number, ids: string[], address = "192.0.2.1") => {
    state.now = now;
    const stations = ids.map((id) => `njt:${id}`).join();
    const response = await worker(new Request(`https://worker.example/v1/departures?stations=${stations}`, { headers: { "CF-Connecting-IP": address } }));
    return ((await response.json()) as DeparturesResponse).results.map((result) => {
      assert.equal(result.status, "ok");
      return result.status === "ok" ? result.departures : [];
    });
  };
  const ask = async (now: number, id = "105", address?: string) => (await askAll(now, [id], address))[0];
  return { ...api, state, saved, writes, logged, ask, askAll, restart: () => { worker = start(); } };
}
/** A timetable for every station, for when live times fail. */
const EVERYWHERE = files(Object.fromEntries(EVERY.map((s) => [s.id.slice(4), [[20 * H, 0, 0, "0033"]]])), ["20260104", "20260105", "20260106"]);
const isLive = (list: { source: string }[]) => list.some((d) => d.source === "live");

test("a restart keeps the login, the counts and the cancelled trains", async () => {
  const api = { failing: false };
  const { ask, restart, log, saved } = setup(() => (api.failing ? 500 : [item({ STATUS: "CANCELLED" })]));
  assert.deepEqual((await ask(NOON)).filter((d) => d.cancelled).map((d) => d.departsAt - NOON), [1800]);
  const counted = (saved.get("calls") as { used: number }).used;
  api.failing = true;
  restart();
  const list = await ask(NOON + 300);
  assert.equal(isLive(list), false);
  assert.deepEqual(list.filter((d) => d.cancelled).map((d) => d.departsAt - NOON), [1800]);
  assert.equal(log.logins, 1);
  assert.ok((saved.get("calls") as { used: number }).used > counted);
});

test("a day whose calls are used up ends at midnight in New York, also across a restart", async () => {
  const { ask, restart, log } = setup(() => [EVENING, TOMORROW], { maxDailyCalls: 4, maxDailyCallsPerClient: 4 });
  const evening = MIDNIGHT + 22 * 3600;
  // One login and three boards.
  const answers: boolean[] = [];
  for (let i = 0; i < 6; i++) answers.push(isLive(await ask(evening + i * 130)));
  assert.deepEqual(answers, [true, true, true, false, false, false]);
  restart();
  assert.equal(isLive(await ask(MIDNIGHT + 86_390)), false);
  assert.deepEqual([log.logins, log.boards], [1, 3]);
  assert.equal(isLive(await ask(MIDNIGHT + 86_401 + 60)), true);
  assert.deepEqual([log.logins, log.boards], [1, 4]);
});

test("a rider without calls left gets the timetable, or a board that another rider's call brought", async () => {
  const { ask } = setup(() => [EVENING], { maxDailyCallsPerClient: 2 });
  const greedy: boolean[] = [];
  for (let i = 0; i < 4; i++) greedy.push(isLive(await ask(NOON + i * 130)));
  assert.deepEqual(greedy, [true, true, false, false]);
  assert.equal(isLive(await ask(NOON + 391, "105", "198.51.100.1")), true);
  assert.equal(isLive(await ask(NOON + 400)), true);
});

test("while storage is down riders get the timetable and nothing is sent; live times return soon after", async () => {
  const { ask, state, log } = setup(() => [EVENING]);
  state.isStorageDown = true;
  assert.equal(isLive(await ask(NOON)), false);
  assert.deepEqual([log.logins, log.boards], [0, 0]);
  state.isStorageDown = false;
  assert.equal(isLive(await ask(NOON + 61)), true);
  assert.deepEqual([log.logins, log.boards], [1, 1]);
});

test("past the free plan's writes riders get the timetable, nothing is sent, and live times return by themselves", async () => {
  const { ask, restart, state, log, logged } = setup(() => [EVENING, TOMORROW]);
  assert.equal(isLive(await ask(NOON)), true);
  state.isFull = true;
  for (let t = 300; t < 3_600; t += 300) { restart(); assert.equal(isLive(await ask(NOON + t)), false, String(t)); }
  assert.deepEqual([log.logins, log.boards], [1, 1]);
  assert.ok(logged.some((entry) => (entry as { status: string }).status === "store_failed"));
  state.isFull = false;
  restart();
  assert.equal(isLive(await ask(NOON + 3_600)), true);
});

test("no timer is left running after an answer, as that would keep the object active and use up its daily time", async (t) => {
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
  const { ask, restart } = setup((_, n) => (n === 2 ? 500 : [EVENING]));
  for (const [at, live] of [[0, true], [130, false], [160, true]] as const) {
    restart();
    assert.equal(isLive(await ask(NOON + at)), live);
    assert.equal(pending.size, 0);
  }
});

test("a wrong timetable address is logged once, and riders keep the live trains", async () => {
  const { ask, logged } = setup(() => [EVENING], {}, {});
  assert.equal(isLive(await ask(NOON)), true);
  assert.equal(isLive(await ask(NOON + 20, "107")), true);
  assert.deepEqual(logged, [{ system: "njt", status: "timetable_failed" }]);
});

/*
 * Cloudflare drops an object after ten quiet seconds. The app asks every 30, so with few riders every request meets a new one, which knows only what
 * was saved.
 */
test("asleep before every request: a rider's whole day stays live, with two logins and few writes", async () => {
  let now = MIDNIGHT;
  const { ask, restart, log, saved, writes, logged } = setup(() => soon(now));
  // Every ten minutes, twice, 30 seconds apart.
  for (let i = 0; i < 288; i++) {
    now = MIDNIGHT + (i >> 1) * 600 + (i & 1) * 30;
    restart();
    assert.equal(isLive(await ask(now)), true, String(i));
  }
  // The second of each two gets the saved board.
  assert.deepEqual([log.boards, log.logins], [144, 2]); // the token is renewed after 23 hours
  assert.equal((saved.get("calls") as { used: number }).used, 146);
  // Two to count each call, one for its board, and about one save of the rest every ten minutes.
  assert.ok(writes.length < 144 * 3 + 200, String(writes.length));
  assert.deepEqual(logged, []);
});

test("asleep before every request: the pause for the whole key after refusals, and a station's own, are kept", async () => {
  const api = { status: 0 };
  const { ask, restart, log } = setup(() => api.status || [EVENING, TOMORROW], {}, EVERYWHERE);
  const again = (at: number, id: string) => { restart(); return ask(NOON + at, id); };
  for (const [i, id] of ["105", "107", "63"].entries()) assert.equal(isLive(await again(i * 30, id)), true);
  api.status = 403;
  for (const [i, id] of ["105", "107", "63"].entries()) await again(300 + i * 30, id);
  // Two refusals are enough: the third station is not asked for.
  const { boards } = log;
  assert.equal(boards, 5);
  for (let i = 0; i < 60; i++) await again(600 + i * 30, ["105", "107", "63"][i % 3]);
  assert.ok(log.boards - boards <= 3, `${log.boards - boards} more`);
  assert.equal(log.logins, 1);
});

test("asleep before every burst: many riders cannot spend more than the pace releases, and few writes are needed", async () => {
  let now = MIDNIGHT;
  const { ask, restart, log, saved, writes } = setup(() => soon(now), {}, EVERYWHERE);
  // A quiet afternoon, whose calls are let go, and then twelve networks that ask for all stations from 19:00 to 21:00.
  for (let t = 14; t < 19; t++) { restart(); await ask((now = MIDNIGHT + t * H)); }
  const [boards, before] = [log.boards, writes.length];
  let i = 0;
  for (let t = 19 * H; t < 21 * H; t += 12) {
    restart();
    now = MIDNIGHT + t;
    await Promise.all(Array.from({ length: 12 }, () => ask(now, EVERY[i++ % 150].id.slice(4), `192.0.${i % 12}.1`)));
  }
  const made = log.boards - boards;
  // The share of these two hours, and at most one hour's kept from before.
  const share = hourly(30_000, MIDNIGHT + 19.5 * H) + hourly(30_000, MIDNIGHT + 20.5 * H);
  assert.ok(made > share * 0.7 && made <= share + hourly(30_000, MIDNIGHT + 19 * H) + 1, `${made} of ${share}`);
  assert.ok((saved.get("calls") as { used: number }).used >= log.boards);
  assert.ok(writes.length - before < made * 3, `${writes.length - before} writes for ${made} calls`);
});

test("asleep before every request: single failures cost a rider almost no live answers", async () => {
  let now = NOON;
  const { ask, restart, log } = setup((_, n) => (n % 10 === 5 ? 500 : soon(now)));
  let live = 0;
  for (let i = 0; i < 240; i++) {
    restart();
    if (isLive(await ask((now = NOON + i * 30)))) live++;
  }
  assert.ok(log.boards > 100, String(log.boards));
  assert.equal(live, 240);
});

test("asleep before every request: a late train stays listed after one failure", async () => {
  // Due at 11:50, and 20 minutes late.
  const { ask, restart } = setup((_, n) => (n === 2 ? 500 : [item({ TRAIN_ID: "3510", SCHED_DEP_DATE: "05-Jan-2026 11:50:00 AM", SEC_LATE: "1200" })]));
  for (let t = 0; t <= 300; t += 30) {
    restart();
    assert.ok((await ask(NOON + t)).some((d) => d.departsAt === NOON + 600), String(t));
  }
});

test("asleep before every request: one address keeps six stations live for hours, at night too", async () => {
  const six = EVERY.slice(0, 6).map((s) => s.id.slice(4));
  for (const [hour, hours, most] of [[14, 6, 361], [2, 1, 361]] as const) {
    let now = MIDNIGHT;
    const { askAll, restart, log } = setup(() => soon(now), {}, EVERYWHERE);
    let live = 0, asked = 0;
    for (let t = 0; t < hours * H; t += 30) {
      restart();
      now = MIDNIGHT + hour * H + t;
      for (const list of await askAll(now, six)) { asked++; if (isLive(list)) live++; }
    }
    // At this rate 3,000 calls last over eight hours.
    assert.ok(log.boards <= most * hours, `${log.boards} in ${hours} h`);
    assert.ok(live >= asked * (hour === 2 ? 0.7 : 1), `${live} of ${asked} at ${hour}:00`);
  }
});

test("asleep before every request: a cancellation that a station keeps repeating stays known everywhere", async () => {
  // Newark took it back at once, and New York still says it, for longer than reports count.
  let answer = (_code: string): Reply => [];
  const { ask, restart } = setup((code) => answer(code));
  const cancelled = [item({ STATUS: "CANCELLED" })], runs = [item()];
  const again = (t: number, id: string) => { restart(); return ask(NOON + t, id); };
  answer = () => cancelled;
  await again(0, "107"); await again(5, "105");
  answer = (code) => (code === "NP" ? runs : cancelled);
  await again(60, "107");
  for (let t = 90; t <= 630; t += 30) await again(t, "105");
  // Newark's own last word is over ten minutes old, and its feed is down.
  answer = () => 500;
  const list = await again(670, "107");
  assert.deepEqual(list.filter((d) => d.departsAt === NOON + 2700).map((d) => d.cancelled), [true]);
  assert.equal(isLive(list), false);
});

test("asleep before every request: a train that its station keeps listing is not taken for cancelled when that station's feed fails", async () => {
  let isDown = false;
  const { ask, restart } = setup((code) => (code === "NY" ? [item({ STATUS: "CANCELLED" })] : isDown ? 500 : [item()]));
  const again = (t: number, id: string) => { restart(); return ask(NOON + t, id); };
  await again(0, "105");
  for (let t = 0; t <= 600; t += 30) await again(t, "107");
  isDown = true;
  const list = await again(900, "107");
  assert.equal(isLive(list), false);
  assert.deepEqual(list.filter((d) => d.departsAt === NOON + 2700).map((d) => d.cancelled), [undefined]);
});

test("asleep before every request: each station's repeated reports are saved, also when another station always asks first", async () => {
  let now = NOON, isDown = false;
  // Newark lists train 31 all the time. New York says it is cancelled, and two minutes later another one, which is saved at once.
  const { ask, restart } = setup((code) => (code === "NY"
    ? [item({ STATUS: "CANCELLED" }), item({ TRAIN_ID: "3512", SCHED_DEP_DATE: "05-Jan-2026 12:50:00 PM", STATUS: now >= NOON + 120 ? "CANCELLED" : "" })]
    : isDown ? 500 : [item()]));
  const again = (t: number, id: string) => { restart(); return ask((now = NOON + t), id); };
  for (let t = 0; t <= 900; t += 60) { await again(t, "105"); await again(t + 15, "107"); }
  isDown = true;
  const list = await again(1100, "107");
  assert.equal(isLive(list), false);
  assert.deepEqual(list.filter((d) => d.departsAt === NOON + 2700).map((d) => d.cancelled), [undefined]);
});

test("a saved board that is damaged or old is not used, and none is saved after 10,000 calls in a day", async () => {
  const { ask, restart, saved, writes, log } = setup(() => [EVENING]);
  await ask(NOON);
  assert.equal(writes.filter((key) => key === "board:NY").length, 1);
  assert.ok(JSON.stringify(saved.get("board:NY")).length < 1_000);
  const board = saved.get("board:NY") as { at: number; rows: object[] };
  for (const bad of ["junk", { at: NOON }, { at: "x", rows: [] }, { ...board, rows: [{ ...board.rows[0], route: 7 }] }, { ...board, at: NOON - 200 }]) {
    saved.set("board:NY", bad);
    restart();
    const before = log.boards;
    assert.equal(isLive(await ask(NOON + 30)), true);
    assert.equal(log.boards, before + 1, JSON.stringify(bad));
  }
  saved.set("calls", { period: "20260105", used: 10_000 });
  saved.delete("usage");
  writes.length = 0;
  restart();
  assert.equal(isLive(await ask(NOON + 300)), true);
  assert.ok(writes.includes("calls") && !writes.includes("board:NY"), writes.join());
});
