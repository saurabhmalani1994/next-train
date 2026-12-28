import assert from "node:assert/strict";
import { test } from "node:test";
import type { Departure, Provider } from "@train-time/shared";
import { createBartProvider } from "../src/bart.ts";
import { createProvider, createTimetableProvider, LIVE_READ_MS, timetableAnswer } from "../src/providers.ts";
import { firstOfEach, httpTimetable, MAX_DEPARTURES, result, rowsBetween, type LoadTimetable, type StationTimetable, type TimetableIndex } from "../src/timetable.ts";
import { ask, context, departures, load, madeUpFeed, pacific, replies, SAMPLE_TIME, show, station } from "./helpers.ts";
import { loadMuni } from "./made-up-muni.ts";

/** A made-up system: one stop, a train at 05:00 and one at 25:10, every day from 13 to 15 March 2027. */
const index: TimetableIndex = {
  version: 1, system: "bart", build: "b1", generatedAt: "2027-03-01T00:00:00Z", firstDate: "20270313", lastDate: "20270315", maxMinutes: 1510,
  routes: [{ name: "Red", color: "FF0000", textColor: "FFFFFF" }], destinations: ["Richmond", "Millbrae"], directions: ["Northbound"],
  dates: { 20270313: [0], 20270314: [0], 20270315: [0] }, origins: ["X-1"], terminals: [], ends: {}, stations: ["X"], names: {},
};
const file: StationTimetable = {
  version: 1, build: "b1", stationId: "bart:X", stops: [["X-1", "1"], ["X-2", ""]],
  groups: [[0, 0, 0, 0, 0, 0], [0, 1, -1, 1, 1, 0]], services: { 0: [[0, [300, 1210], [100, 5]], [1, [600], [200]]] },
};
const made = (i: unknown = index, s: unknown = file): LoadTimetable => async (path) =>
  (path === "bart/index.json" ? i : path === "bart/stations/X.json" ? s : undefined);
const provider = (l: LoadTimetable, system: "bart" | "muni" | "caltrain" = "bart") => createTimetableProvider(system, { load: l });
const answer = (l: LoadTimetable, now: number) => ask(provider(l), "bart:X", context(now));

test("lists the coming departures of a real station, all as scheduled", async () => {
  const result = await ask(provider(load), "bart:RICH", context(SAMPLE_TIME));
  assert.deepEqual(show(departures(result)).slice(0, 3), [
    "14:44:00 Orange Berryessa (Platform 2) scheduled", "14:51:00 Red Millbrae (Platform 2) scheduled", "15:04:00 Orange Berryessa (Platform 2) scheduled",
  ]);
  assert.ok(departures(result).every((d) => d.source === "scheduled" && !d.overdue));
  assert.equal(departures(result)[0]!.color, "FF9933");
  assert.equal(departures(result)[0]!.textColor, "000000");
});

test("trips after midnight belong to the day before, and trips that end here are left out", async () => {
  const result = await answer(made(), pacific("2027-03-14T00:30:00"));
  // 14 March: clocks go from 02:00 to 03:00. The 05:00 train still leaves at 05:00 on the clock.
  assert.deepEqual(show(departures(result)), ["01:10:00", "05:00:00", "01:10:00"].map((t) => `${t} Red Richmond (Platform 1) scheduled`));
  const late = departures(await answer(made(), pacific("2027-03-14T22:00:00", -7)));
  assert.equal(show(late)[0], "01:10:00 Red Richmond (Platform 1) scheduled");
  assert.equal(late[0]!.departsAt, pacific("2027-03-15T01:10:00", -7));
});

test("a departure stays listed in its own second and is gone in the next", async () => {
  const time = pacific("2027-03-13T05:00:00");
  assert.equal(departures(await answer(made(), time))[0]!.departsAt, time);
  assert.notEqual(departures(await answer(made(), time + 1))[0]!.departsAt, time);
});

test("coveredUntil is given once the next 24 hours reach the end of the timetable", async () => {
  const end = pacific("2027-03-16T00:00:00", -7);
  const early = await answer(made(), end - 86_400);
  assert.ok(early.status === "ok" && !("coveredUntil" in early));
  const late = await answer(made(), end - 86_399);
  assert.ok(late.status === "ok" && late.coveredUntil === end);
});

test("an ended timetable gives the last night's trains, then an error, never an empty list", async () => {
  const night = await answer(made(), pacific("2027-03-16T01:00:00", -7));
  assert.deepEqual(show(departures(night)), ["01:10:00 Red Richmond (Platform 1) scheduled"]);
  assert.deepEqual(await answer(made(), pacific("2027-03-16T01:11:00", -7)), { stationId: "bart:X", status: "error", error: "upstream_unavailable" });
  assert.equal((await answer(made(), pacific("2027-03-12T12:00:00"))).status, "error");
});

test("a missing date is an error, not a day without trains", () => {
  const { 20270314: _, ...dates } = index.dates;
  const now = pacific("2027-03-13T12:00:00");
  assert.throws(() => rowsBetween({ ...index, dates }, file, now, now + 86_400), /20270314/);
});

test("the timetable's age is when it was built, never later than now", async () => {
  const now = pacific("2027-03-13T12:00:00");
  const result = await answer(made(), now);
  assert.ok(result.status === "ok" && result.feedUpdatedAt === Date.parse(index.generatedAt) / 1000);
  const future = await answer(made({ ...index, generatedAt: "2028-01-01T00:00:00Z" }), now);
  assert.ok(future.status === "ok" && future.feedUpdatedAt === now);
});

test("unknown stations and strange IDs are unknown_station, and do not load other files", async () => {
  const asked: string[] = [];
  const p = provider(async (path, ctx, o) => { asked.push(path); return made()(path, ctx, o); });
  const ids = ["bart:NOPE", "muni:X", "bart:../index", "bart:"];
  const now = pacific("2027-03-13T12:00:00");
  for (const id of ids) assert.deepEqual(await ask(p, id, context(now)), { stationId: id, status: "error", error: "unknown_station" });
  assert.deepEqual([...new Set(asked)].sort(), ["bart/index.json"]);
});

test("a station that is listed, but whose file is missing, is unavailable, and not unknown", async () => {
  const p = provider(async (path) => (path === "bart/index.json" ? index : undefined));
  assert.deepEqual(await ask(p, "bart:X", context(pacific("2027-03-13T12:00:00"))), { stationId: "bart:X", status: "error", error: "upstream_unavailable" });
  // Missing only in a cache, just after publishing.
  const q = provider(async (path, ctx, o) => (path === "bart/index.json" || o.reload ? made()(path, ctx, o) : undefined));
  assert.equal((await ask(q, "bart:X", context(pacific("2027-03-13T12:00:00")))).status, "ok");
});

test("a damaged file or one from another build is refused", async () => {
  const now = pacific("2027-03-13T12:00:00");
  const bad: [unknown, unknown][] = [
    [index, { ...file, build: "b2" }], [index, { ...file, stationId: "bart:Y" }], [index, { ...file, groups: [[9, 0, 0, 0, 0, 0]] }],
    [index, { ...file, groups: [[0, 9, 0, 0, 0, 0]] }], [index, { ...file, groups: [[0, 0, 9, 0, 0, 0]] }], [index, { ...file, groups: [[0, 0, 0, 9, 0, 0]] }], [index, { ...file, groups: [[0, 0, 0, 0, 0, 9]] }],
    [index, { ...file, services: { 0: [[7, [1]]] } }], [index, { ...file, services: { 0: [[0, ["5"]]] } }],
    [index, { ...file, services: { 0: [[0, [1, 2], [1]]] } }], [index, "<html>"],
    [{ ...index, system: "muni" }, file], [{ ...index, version: 2 }, file], [{ ...index, maxMinutes: 1e9 }, file], ["<html>", file], [null, file],
  ];
  for (const [i, s] of bad) assert.equal((await answer(made(i, s), now)).status, "error", JSON.stringify([i, s]).slice(-200));
  assert.equal((await answer(made(), now)).status, "ok");
});

test("after a new build was published, old copies are dropped and fetched past the caches", async () => {
  const now = pacific("2027-03-13T12:00:00");
  let current = "b1";
  const reloads: boolean[] = [];
  // A cache that still gives the old index until asked to go past it.
  const p = provider(async (path, ctx, options) => {
    reloads.push(options.reload);
    const x = await made()(path, ctx, options);
    return x && { ...x, build: path.endsWith("index.json") && !options.reload ? "b1" : current };
  });
  assert.equal((await ask(p, "bart:X", context(now))).status, "ok");
  assert.ok(reloads.every((r) => !r));
  current = "b2";
  assert.equal((await ask(p, "bart:X", context(now + 3700))).status, "ok");
  assert.ok(reloads.includes(true));
});

test("a station file older than the new index is fetched again at once, without going past the caches", async () => {
  const now = pacific("2027-03-13T12:00:00");
  let current = "b1";
  const reloads: boolean[] = [];
  const p = provider(async (path, ctx, options) => {
    reloads.push(options.reload);
    return { ...(await made()(path, ctx, options)) as object, build: current };
  });
  await ask(p, "bart:NOPE", context(now)); // reads the index only
  reloads.length = 0;
  await ask(p, "bart:X", context(now + 1800));
  current = "b2";
  assert.equal((await ask(p, "bart:X", context(now + 3600))).status, "ok"); // the index is an hour old, the station half an hour
  assert.deepEqual(reloads, [false, false, false]);
});

test("when the timetable has ended, a newer one is looked for past the caches", async () => {
  const newer = { ...index, dates: { ...index.dates, 20270316: [0] }, lastDate: "20270316" };
  const p = provider(async (path, ctx, options) => made(options.reload ? newer : index)(path, ctx, options));
  assert.equal(show(departures(await ask(p, "bart:X", context(pacific("2027-03-16T00:30:00", -7)))))[1], "05:00:00 Red Richmond (Platform 1) scheduled");
});

test("files are kept for an hour, and a failed refresh keeps the old copy", async () => {
  const now = pacific("2027-03-13T12:00:00");
  let loads = 0;
  let broken = false;
  const p = provider(async (path, ctx, o) => {
    loads++;
    if (broken) throw new Error("offline");
    return made()(path, ctx, o);
  });
  for (let i = 0; i < 5; i++) await ask(p, "bart:X", context(now + i * 60));
  assert.equal(loads, 2);
  broken = true;
  assert.equal((await ask(p, "bart:X", context(now + 7200))).status, "ok");
  assert.equal(loads, 4);
});

test("a timetable that stays damaged is fetched past the caches at most every 5 minutes", async () => {
  const now = pacific("2027-03-13T12:00:00");
  let reloads = 0;
  const p = provider(async (_, __, { reload }) => { reloads += reload ? 1 : 0; return "<html>"; });
  for (let i = 0; i < 10; i++) await ask(p, "bart:X", context(now + i));
  assert.equal(reloads, 1);
  await ask(p, "bart:X", context(now + 300));
  assert.equal(reloads, 2);
});

test("on New Year's Eve Caltrain's list is marked incomplete, for the trains after the fireworks", async () => {
  const eve = { ...index, system: "caltrain", firstDate: "20261230", lastDate: "20270102", dates: { 20261230: [0], 20261231: [0], 20270101: [0], 20270102: [0] } };
  const files: LoadTimetable = async (path) => (path.endsWith("index.json") ? eve : { ...file, stationId: "caltrain:X" });
  const at = async (time: string) => {
    const result = await ask(provider(files, "caltrain"), "caltrain:X", context(pacific(time)));
    return result.status === "ok" && result.incomplete === true;
  };
  assert.deepEqual(await Promise.all(["2026-12-31T11:59:59", "2026-12-31T12:00:00", "2027-01-01T03:59:59", "2027-01-01T04:00:00"].map(at)), [false, true, true, false]);
  const bart: LoadTimetable = async (path) => (path.endsWith("index.json") ? { ...eve, system: "bart" } : file);
  const other = await ask(provider(bart), "bart:X", context(pacific("2026-12-31T12:00:00")));
  assert.ok(other.status === "ok" && !other.incomplete);
});

test("one bad station does not hide the others", async () => {
  const p = provider(async (path, ctx, o) => (path.endsWith("Y.json") ? "broken" : made()(path, ctx, o)));
  const results = await p.departures(["bart:Y", "bart:X"].map((id) => ({ id, system: "bart", name: id, lat: 0, lon: 0, routes: [] }) as never), context(pacific("2027-03-13T12:00:00")));
  assert.deepEqual(results.map((r) => [r.stationId, r.status]), [["bart:Y", "error"], ["bart:X", "ok"]]);
});

test("files are read over HTTP with an unbound fetch; 404 means there is no such file", async () => {
  const seen: [string, string | undefined][] = [];
  const fetch = function (this: unknown, url: string, init: RequestInit) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    seen.push([url, init.cache]);
    return Promise.resolve(Response.json({ ok: 1 }));
  } as unknown as typeof globalThis.fetch;
  const http = httpTimetable("https://example.test/t//");
  assert.deepEqual(await http("bart/index.json", context(5, fetch), { reload: false }), { ok: 1 });
  await http("bart/index.json", context(5, fetch), { reload: true });
  assert.deepEqual(seen, [["https://example.test/t/bart/index.json", undefined], ["https://example.test/t/bart/index.json?fresh=5", "no-store"]]);
  // With its own fetch, the context's is not used.
  assert.deepEqual(await httpTimetable("https://example.test/t", 1000, fetch)("a", context(5), { reload: false }), { ok: 1 });
  assert.equal(await http("x", context(5, replies("", { status: 404 })), { reload: false }), undefined);
  await assert.rejects(http("x", context(5, replies("", { status: 500 })), { reload: false }), /500/);
});

test("every train of two hours, then three for each line, destination and direction, not counting cancelled ones", () => {
  const d = (departsAt: number, more: Partial<Departure> = {}): Departure => ({ route: "Red", destination: "A", departsAt, source: "live", ...more });
  const later = [d(9), d(1), d(2), d(3, { cancelled: true }), d(4), d(5), d(6), d(7, { destination: "B" }), d(8, { route: "Blue" })];
  assert.deepEqual(firstOfEach([...later], -7200).map((x) => x.departsAt), [1, 2, 3, 4, 7, 8]);
  assert.deepEqual(firstOfEach([...later], -7195).map((x) => x.departsAt), [1, 2, 3, 4, 5, 7, 8]); // up to 5 is within two hours
});

test("reading all files has one time limit, and stations read by then are answered (made up)", async () => {
  // One station's file never comes.
  const asked: string[] = [];
  const load = httpTimetable("https://example.test", 5_000, (async (url: string, { signal }: RequestInit) => {
    asked.push(url.split("/").at(-1)!);
    if (url.includes("index")) await new Promise((resolve) => setTimeout(resolve, 20));
    if (url.includes("Y.json")) await new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
    return Response.json(url.includes("index") ? { ...index, stations: ["X", "Y"] } : file);
  }) as unknown as typeof fetch);
  const stations = ["bart:X", "bart:Y"].map((id) => station(id));
  const started = performance.now();
  const results = await createProvider("bart", load, async () => timetableAnswer, 500).departures(stations, context(pacific("2027-03-13T12:00:00")));
  const took = performance.now() - started;
  assert.deepEqual(results.map((r) => (r.status === "error" ? r.error : r.status)), ["ok", "upstream_unavailable"]);
  // More than 5 s without it.
  assert.ok(took < 4_000, String(took));
  assert.ok(LIVE_READ_MS < 8_000); // the Worker's limit
});

test("the wait for live times ends 6 seconds after the request began, also if the timetable was slow (made up)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  const now = pacific("2027-03-13T04:00:00");
  let isSlow = true;
  let sent = now;
  // The first download of the index hangs until its limit, and the second takes 2.3 s. BART's feed never comes.
  const create = () => createBartProvider({ load: async (path, ctx, o) => {
    if (isSlow && path.endsWith("index.json")) {
      await new Promise<void>((resolve) => { setTimeout(resolve, o.reload ? 2_300 : 2_500); });
      if (!o.reload) throw new Error("took too long");
    }
    return made({ ...index, ends: { "X-9": 0 } })(path, ctx, o);
  } });
  const fetch = (async () => (isSlow ? new Promise(() => {})
    : new Response(madeUpFeed(sent, [{ id: "1", calls: [{ stop: "X-1", departure: sent + 600, delay: 60 }, { stop: "X-9", departure: sent + 900 }] }])))) as unknown as typeof globalThis.fetch;
  /** The sources, and how long the answer took. */
  async function timed(p: Provider, later: number, steps: number[]) {
    sent = now + later;
    let sources: string | undefined;
    void ask(p, "bart:X", context(sent, fetch)).then((r) => { sources = r.status === "ok" ? r.departures.map((d) => d.source).join() : r.status; });
    let took = 0;
    await settle();
    for (const ms of steps) {
      if (sources !== undefined) break;
      t.mock.timers.tick(ms);
      took += ms;
      await settle();
    }
    return [sources?.split(",")[0], took];
  }
  assert.deepEqual(await timed(create(), 0, [2_500, 2_300, 1_199, 1, 1_000, 1_400]), ["scheduled", 6_000]);
  // With an index that is held, and a reply that is recent enough.
  const p = create();
  isSlow = false;
  assert.deepEqual([await timed(p, 0, []), await timed(p, 3_590, [])], [["live", 0], ["live", 0]]);
  isSlow = true;
  assert.deepEqual(await timed(p, 3_630, [2_500, 3_499, 1, 100]), ["live", 6_000]);
});

test("without an index no live times are asked for, and it is not looked for again for a minute (made up)", async () => {
  const now = pacific("2027-03-13T12:00:00");
  let isPublished = false;
  const asked: string[] = [];
  let live = 0;
  const p = createProvider("bart", async (path) => { asked.push(path); return isPublished ? made()(path, context(now), { reload: false }) : undefined; }, async () => { live++; return timetableAnswer; });
  const at = async (later: number) => { const r = await ask(p, "bart:X", context(now + later)); return r.status === "error" ? r.error : r.status; };
  assert.deepEqual([await at(0), asked.length, live], ["upstream_unavailable", 2, 0]); // the second goes past caches
  isPublished = true;
  assert.deepEqual([await at(59), asked.length, live], ["upstream_unavailable", 2, 0]);
  assert.deepEqual([await at(60), live], ["ok", 1]);
  assert.deepEqual([await at(61), live], ["ok", 2]);
  // Missing only in a cache: the second try finds it, so the next rider need not wait a minute.
  const r = provider(async (path, ctx, o) => (o.reload ? made()(path, ctx, o) : undefined));
  assert.equal((await ask(r, "bart:X", context(now))).status, "ok");
  assert.equal((await ask(r, "bart:X", context(now + 1))).status, "ok");
  // While files are being published, the copy held is used, and the next rider looks for a new one.
  let isMissing = false;
  let looked = 0;
  const s = provider(async (path, ctx, o) => { looked++; return isMissing ? undefined : made()(path, ctx, o); });
  assert.equal((await ask(s, "bart:X", context(now))).status, "ok");
  isMissing = true;
  for (const later of [4_000, 4_001]) {
    looked = 0;
    assert.deepEqual([(await ask(s, "bart:X", context(now + later))).status, looked], ["ok", 2]);
  }
  // One that cannot be reached for a moment is not missing.
  let isDown = true;
  const q = provider(async (path, ctx, o) => { if (isDown) throw new Error("down"); return made()(path, ctx, o); });
  assert.equal((await ask(q, "bart:X", context(now))).status, "error");
  isDown = false;
  assert.equal((await ask(q, "bart:X", context(now + 1))).status, "ok");
});

test("a download ends with the limit for all files (made up)", async () => {
  const signals: AbortSignal[] = [];
  const fetch = (async (_: string, { signal }: RequestInit) => { signals.push(signal!); return Response.json({}); }) as unknown as typeof globalThis.fetch;
  const limit = new AbortController();
  await httpTimetable("https://example.test")("a", context(5, fetch), { reload: false, signal: limit.signal });
  assert.equal(signals[0]!.aborted, false);
  limit.abort();
  assert.equal(signals[0]!.aborted, true);
  await assert.rejects(httpTimetable("https://example.test")("a", context(5, fetch), { reload: false, signal: limit.signal }));
  assert.equal(signals.length, 1);
  // Each file also has a limit of its own.
  const hanging = (async (_: string, { signal }: RequestInit) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)))) as unknown as typeof globalThis.fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    httpTimetable("https://example.test", 20)("a", context(5, hanging), { reload: false, signal: new AbortController().signal }).catch((error) => error.name),
    new Promise((resolve) => { timer = setTimeout(() => resolve("hangs"), 5_000); }),
  ]);
  clearTimeout(timer);
  assert.equal(outcome, "TimeoutError");
  // The provider hands it to every download.
  const given: unknown[] = [];
  await ask(provider(async (path, ctx, o) => { given.push(o.signal); return made()(path, ctx, o); }), "bart:X", context(pacific("2027-03-13T12:00:00")));
  assert.ok(given.length === 2 && given[0] instanceof AbortSignal && given[0] === given[1]);
});

test("an answer has a limit, and says so when it is cut", () => {
  const data = { index, station: file };
  const now = pacific("2027-03-13T12:00:00");
  const made = (n: number) => Array.from({ length: n }, (_, i): Departure => ({ route: "Red", destination: String(i), departsAt: now + n - i, source: "live" }));
  const at = (n: number) => {
    const r = result("bart:X", data, now, made(n), { at: now, incomplete: false });
    return r.status === "ok" && [r.departures.length, r.departures[0]!.departsAt - now, r.incomplete];
  };
  assert.deepEqual([at(MAX_DEPARTURES), at(MAX_DEPARTURES + 1)], [[MAX_DEPARTURES, 1, undefined], [MAX_DEPARTURES, 1, true]]);
});

test("Muni: directions and lines come from the timetable (made up)", async () => {
  const at = async (id: string) => departures(await ask(provider(loadMuni, "muni"), `muni:${id}`, context(SAMPLE_TIME)));
  assert.deepEqual(show(await at("1001")).slice(0, 3), [
    "14:36:00 K Balboa Park (Outbound) scheduled", "14:39:00 N Caltrain/Ballpark (Inbound) scheduled",
    "14:44:00 M Balboa Park via College (Outbound) scheduled",
  ]);
  const t = (await at("1030")).map((x) => `${x.route} ${x.destination} ${x.direction}`);
  assert.deepEqual([...new Set(t)].sort(), ["T Lantern Hill Northbound", "T Sunny Hill Southbound"]);
});
