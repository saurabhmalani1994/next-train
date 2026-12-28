import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createNjtTimetableProvider, httpTimetable, njtLine, riderName, STATION_CODES, type LoadTimetable } from "../src/index.ts";
import type { Station } from "@train-time/shared";
import { BUSIEST } from "../src/budget.ts";
import { choose } from "../src/timetable.ts";
import { nextDepartures } from "@train-time/data/njt";
import { at, ctx, files, loader, NEWARK, NY, ok, station } from "./helpers.ts";
import { GENERATED, MADE_UP } from "./made-up.ts";
import { matchCodes } from "../src/match-codes.ts";

const H = 3600;
const provider = (from: Record<string, unknown>) => createNjtTimetableProvider({ load: loader(from).load });
const unavailable = (r: unknown) => assert.deepEqual(r, { stationId: "njt:105", status: "error", error: "upstream_unavailable" });

test("a whole timetable: scheduled, badged, in order, dated by the timetable", async () => {
  const whole = provider(MADE_UP);
  const now = at("2026-12-28T17:00:00-05:00");
  const r = ok((await whole.departures([NY], ctx(now)))[0]);
  assert.equal(r.feedUpdatedAt, Math.floor(at(GENERATED)));
  for (const [i, d] of r.departures.entries()) {
    assert.equal(d.source, "scheduled");
    assert.ok(njtLine(d.route), d.route);
    assert.ok(d.departsAt >= (r.departures[i - 1]?.departsAt ?? now));
    assert.doesNotMatch(d.destination, /^\d+$/);
  }
});

test("a day with two services has the trains of both", async () => {
  const { services } = MADE_UP["stations/105.json"];
  assert.deepEqual(MADE_UP["index.json"].dates["20261228"], [1, 2]);
  const only = services[2].map((row: number[]) => row[0]).filter((t: number) => t > 17 * H && t < 19 * H && !services[1].some((row: number[]) => row[0] === t));
  const r = ok((await provider(MADE_UP).departures([NY], ctx(at("2026-12-28T17:00:00-05:00"))))[0]);
  const times = r.departures.map((d) => d.departsAt - at("2026-12-28T00:00:00-05:00"));
  assert.ok(only.length > 10);
  assert.deepEqual(only.filter((t: number) => !times.includes(t)), []);
});

test("holiday: Christmas Day runs a different service from the day before", async () => {
  const whole = provider(MADE_UP);
  const times = async (day: string) => {
    const start = at(`2026-12-${day}T06:00:00-05:00`);
    return ok((await whole.departures([NY], ctx(start)))[0]).departures.map((d) => d.departsAt - start);
  };
  assert.notDeepEqual(await times("24"), await times("25"));
});

test("a train at 25:10 belongs to yesterday's service and shows after midnight", async () => {
  const p = provider(files({ 105: [[25 * H + 600, 1, 1, "0007"]] }, ["20260105", "20260106"]));
  const r = ok((await p.departures([NY], ctx(at("2026-01-06T00:30:00-05:00"))))[0]);
  assert.deepEqual(r.departures, [{ route: "NJCL", destination: "Long Branch", departsAt: at("2026-01-06T01:10:00-05:00"), source: "scheduled" }]);
});

test("daylight saving: times count from noon minus 12 hours on both change days", async () => {
  const spring = provider(files({ 105: [[5 * H, 0, 0, "1"]] }, ["20260307", "20260308", "20260309"]));
  assert.equal(ok((await spring.departures([NY], ctx(at("2026-03-08T00:30:00-05:00"))))[0]).departures[0].departsAt, at("2026-03-08T05:00:00-04:00"));
  const autumn = provider(files({ 105: [[5 * H, 0, 0, "1"]] }, ["20261031", "20261101", "20261102"]));
  assert.equal(ok((await autumn.departures([NY], ctx(at("2026-11-01T00:30:00-04:00"))))[0]).departures[0].departsAt, at("2026-11-01T05:00:00-05:00"));
});

test("not started, mismatched or damaged timetables are errors, never empty", async () => {
  const dates = ["20260105", "20260106"];
  const good = files({ 105: [[5 * H, 0, 0, "1"]] }, dates);
  const now = at("2026-01-05T03:00:00-05:00");
  unavailable((await provider(good).departures([NY], ctx(at("2026-01-04T12:00:00-05:00"))))[0]);
  // A day missing inside the range.
  unavailable((await provider(files({ 105: [] }, dates, { dates: {} })).departures([NY], ctx(now)))[0]);
  const other = good["stations/105.json"] as object;
  for (const bad of [{ ...other, build: "b" }, { ...other, stationId: "njt:1" }, { ...other, services: { 1: [[1, 99, 0, "1"]] } }, "<html>", null, new Error("down")]) {
    unavailable((await provider({ ...good, "stations/105.json": bad }).departures([NY], ctx(now)))[0]);
  }
  for (const bad of [undefined, null, {}, [], new Error("down")]) {
    unavailable((await provider({ ...good, "index.json": bad }).departures([NY], ctx(now)))[0]);
  }
});

test("near the end of the timetable the result says so, and never just reads as no trains", async () => {
  const p = provider(files({ 105: [[5 * H, 0, 0, "1"], [25 * H, 0, 0, "2"]], 107: [[5 * H, 0, 0, "1"]] }, ["20260105", "20260106"]));
  const end = at("2026-01-07T00:00:00-05:00");
  const get = async (iso: string, s = NY) => (await p.departures([s], ctx(at(iso))))[0];
  assert.equal("coveredUntil" in await get("2026-01-05T23:00:00-05:00"), false);
  const last = ok(await get("2026-01-06T23:00:00-05:00"));
  assert.deepEqual([last.coveredUntil, last.departures.map((d) => d.departsAt)], [end, [end + H]]);
  // The last day's own after-midnight train still shows on the next date, then nothing is known.
  assert.equal(ok(await get("2026-01-07T00:30:00-05:00")).departures.length, 1);
  // Over: said as such, not as a failing feed or as no trains.
  for (const iso of ["2026-01-07T01:30:00-05:00", "2026-01-07T12:00:00-05:00", "2026-03-01T12:00:00-05:00"]) {
    const over = ok(await get(iso));
    assert.deepEqual([over.coveredUntil, over.departures], [end, []], iso);
  }
  const none = ok(await get("2026-01-06T23:00:00-05:00", NEWARK));
  assert.deepEqual([none.coveredUntil, none.departures], [end, []]);
});

test("a timetable that ended on 1 May, from 2 May on", async () => {
  const whole = provider(MADE_UP);
  const end = at("2027-05-02T00:00:00-04:00");
  for (const iso of ["2027-05-02T00:10:00-04:00", "2027-05-02T09:00:00-04:00", "2027-06-02T09:00:00-04:00"]) {
    const r = ok((await whole.departures([NY], ctx(at(iso))))[0]);
    assert.equal(r.coveredUntil, end);
    assert.ok(r.departures.every((d) => d.departsAt < at("2027-05-02T04:00:00-04:00")));
    if (iso > "2027-05-02T04") assert.deepEqual(r.departures, []);
  }
});

test("rush hour: every train for two hours, and the next three of each line and destination", async () => {
  const whole = provider(MADE_UP);
  const index = MADE_UP["index.json"];
  const now = at("2027-01-04T17:30:00-05:00");
  for (const id of ["105", "107", "38174", "38187"]) {
    const r = ok((await whole.departures([station(id)], ctx(now)))[0]);
    const all = nextDepartures(index, MADE_UP[`stations/${id}.json`], now, { limit: Infinity }).departures
      .map((d) => ({ at: d.departsAt, key: `${njtLine(d.route)!.badge}|${riderName(d.destination)}` }));
    const got = r.departures.map((d) => ({ at: d.departsAt, key: `${d.route}|${d.destination}` }));
    const early = (list: typeof all) => list.filter((d) => d.at <= now + 2 * H).map((d) => `${d.at}|${d.key}`).sort();
    assert.ok(early(got).length > 10, id);
    assert.deepEqual(early(got), [...new Set(early(all))], id);
    for (const key of new Set(all.map((d) => d.key))) {
      const times = (list: typeof all) => [...new Set(list.filter((d) => d.key === key).map((d) => d.at))].slice(0, 3);
      assert.deepEqual(times(got), times(all), `${id} ${key}`);
    }
    assert.equal("coveredUntil" in r, false);
    assert.ok(got.length <= 100);
  }
});

test("a list too long to send is cut, and says from when", async () => {
  const rows = Array.from({ length: 119 }, (_, i) => [8 * H + i * 60, 0, 0, String(i + 1)] as [number, number, number, string]);
  const r = ok((await provider(files({ 105: rows }, ["20260104", "20260105", "20260106"])).departures([NY], ctx(at("2026-01-05T08:00:00-05:00"))))[0]);
  assert.equal(r.departures.length, 100);
  assert.equal(r.coveredUntil, r.departures[99].departsAt);
});

test("cancelled trains do not count towards the three", () => {
  const train = (minutes: number, cancelled?: true) => ({ route: "NEC", destination: "X", departsAt: minutes * 60, source: "scheduled" as const, ...(cancelled ? { cancelled } : {}) });
  const list = [train(200, true), train(210), train(220, true), train(230), train(240), train(250), train(260, true)];
  assert.deepEqual(choose(list, 0).departures, list.slice(0, 5));
});

test("a train listed under two numbers shows once (3805 and 7805 on 28 December)", async () => {
  const whole = provider(MADE_UP);
  const r = ok((await whole.departures([NY], ctx(at("2026-12-28T01:15:00-05:00"))))[0]);
  assert.equal(r.departures.filter((d) => d.departsAt === at("2026-12-28T01:22:00-05:00")).length, 1);
});

test("short place names are spelled out", () => {
  assert.equal(riderName("MSU"), "Montclair State University");
  assert.equal(riderName("constructor"), "constructor");
});

test("a covered day without trains is an honest empty list", async () => {
  const p = provider(files({ 105: [] }, ["20260105", "20260106"]));
  const r = ok((await p.departures([NY], ctx(at("2026-01-05T04:00:00-05:00"))))[0]);
  assert.deepEqual([r.departures, "coveredUntil" in r], [[], false]);
});

test("one result per station in order; unknown stations do not spoil the rest", async () => {
  const { load, calls } = loader(files({ 105: [[5 * H, 0, 0, "1"]], 107: [[6 * H, 0, 0, "1"]] }, ["20260105", "20260106"]));
  const p = createNjtTimetableProvider({ load });
  const list = [NEWARK, station("999"), station("../index"), NY, NY];
  const results = await p.departures(list, ctx(at("2026-01-05T03:00:00-05:00")));
  assert.deepEqual(results.map((r) => r.stationId), list.map((s) => s.id));
  assert.deepEqual(results.map((r) => (r.status === "error" ? r.error : r.status)), ["ok", "unknown_station", "unknown_station", "ok", "ok"]);
  assert.equal(calls.filter((c) => c.path === "index.json").length, 1);
  assert.ok(!calls.some((c) => c.path.includes("..") || c.path.includes("999")), "made-up IDs download nothing");
});

test("a new timetable is picked up, and a mismatch between cached files heals itself", async () => {
  const from = files({ 105: [[5 * H, 0, 0, "1"]], 107: [[5 * H, 0, 0, "1"]] }, ["20260105", "20260106"]);
  const { load, calls } = loader(from);
  const p = createNjtTimetableProvider({ load });
  const now = at("2026-01-05T03:00:00-05:00");
  await p.departures([NY], ctx(now));
  const next = files({ 105: [[6 * H, 0, 0, "1"]], 107: [[6 * H, 0, 0, "1"]] }, ["20260105", "20260106"], { build: "b" });
  for (const [path, value] of Object.entries(next)) from[path] = { ...(value as object), build: "b" };
  // Newark is new to the cache, so it meets the old index.
  assert.equal(ok((await p.departures([NEWARK], ctx(now + 60)))[0]).departures[0].departsAt, at("2026-01-05T06:00:00-05:00"));
  assert.equal(ok((await p.departures([NY], ctx(now + 120)))[0]).departures[0].departsAt, at("2026-01-05T06:00:00-05:00"));
  assert.ok(calls.some((c) => c.reload));
});

test("files from two builds are both reloaded once, then it is an error", async () => {
  const from = files({ 105: [[5 * H, 0, 0, "1"]] }, ["20260105", "20260106"]);
  from["stations/105.json"] = { ...(from["stations/105.json"] as object), build: "b" };
  const { load, calls } = loader(from);
  unavailable((await createNjtTimetableProvider({ load }).departures([NY], ctx(at("2026-01-05T04:00:00-05:00"))))[0]);
  assert.deepEqual(calls.filter((c) => c.reload).map((c) => c.path), ["index.json", "stations/105.json"]);
});

/** A web server that publishes a new build, file by file, behind an HTTP cache that may hold old copies. */
function publishing(o: { stationsAt: number; indexAt: number; oldDates?: string[]; staleIndex?: boolean; slow?: boolean }) {
  const start = at("2026-01-06T12:00:00-05:00");
  const ids = ["105", "106", "107"];
  const make = (build: string, dates: string[], hour: number) => Object.fromEntries(Object.entries(
    files(Object.fromEntries(ids.map((id) => [id, [[hour * H, 0, 0, "1"]]])), dates, { generatedAt: build === "old" ? "2026-01-01T00:00:00Z" : "2026-01-06T00:00:00Z" }),
  ).map(([path, value]) => [path, { ...(value as object), build }]));
  const days = ["20260105", "20260106", "20260107", "20260108"];
  const old = make("old", o.oldDates ?? days, 20), next = make("new", days, 21);
  const calls: { path: string; reload: boolean }[] = [];
  const p = createNjtTimetableProvider({ load: async (path, { now }, { reload }) => {
    calls.push({ path, reload });
    if (o.slow) await new Promise((done) => setTimeout(done, 5));
    const isNew = now - start >= (path === "index.json" ? o.indexAt : o.stationsAt) && !(o.staleIndex && path === "index.json" && !reload);
    return structuredClone((isNew ? next : old)[path]);
  } });
  /** "old", "new", "ended" or "error", by the hour of the train shown. */
  const ask = async (id: string, seconds: number) => {
    const [r] = await p.departures([station(id)], ctx(start + seconds));
    if (r.status !== "ok") return "error";
    if (r.departures.length === 0) return (r.coveredUntil ?? Infinity) <= start + seconds ? "ended" : "empty";
    return r.departures[0].departsAt === at("2026-01-06T20:00:00-05:00") ? "old" : "new";
  };
  return { ask, calls };
}

test("two hundred simultaneous requests share each reload, and all get the new timetable", async () => {
  const dates = ["20260104", "20260105", "20260106"];
  const build = (name: string) => Object.fromEntries(Object.entries(files({ 105: [[13 * H, 0, 0, "1"]], 107: [[13 * H, 0, 0, "1"]] }, dates))
    .map(([path, value]) => [path, { ...(value as object), build: name }]));
  const [old, fresh] = [build("old"), build("new")];
  const reloads: string[] = [];
  const now = at("2026-01-05T12:00:00-05:00");
  const run = async (load: LoadTimetable, stations: Station[]) => {
    const p = createNjtTimetableProvider({ load });
    return (await Promise.all(Array.from({ length: 200 }, () => p.departures(stations, ctx(now))))).flat();
  };
  const wait = () => new Promise((done) => setTimeout(done, 5));
  // The index is old in the HTTP cache; then so are the station files instead.
  const oldIndex: LoadTimetable = async (path, _, { reload }) => {
    await wait();
    if (reload) reloads.push(path);
    return (path === "index.json" && !reload ? old : fresh)[path];
  };
  const oldFiles: LoadTimetable = async (path, _, { reload }) => {
    await wait();
    if (reload) reloads.push(path);
    return (path !== "index.json" && !reload ? old : fresh)[path];
  };
  assert.ok((await run(oldIndex, [NY, NEWARK])).every((r) => ok(r).departures.length > 0));
  assert.deepEqual(reloads.splice(0), ["index.json"]);
  assert.ok((await run(oldFiles, [NY, NEWARK])).every((r) => ok(r).departures.length > 0));
  assert.deepEqual(reloads.sort(), ["index.json", "stations/105.json", "stations/107.json"]);
});

test("publishing: the index lags the station files by ten seconds, and every station recovers at once afterwards", async () => {
  const { ask } = publishing({ stationsAt: 0, indexAt: 10 });
  assert.equal(await ask("105", 0), "error"); // nothing whole can be had yet
  assert.equal(await ask("107", 20), "new");
  assert.equal(await ask("106", 290), "new");
  assert.equal(await ask("105", 291), "new");
});

test("publishing: no station waits for another's limit, whatever the moment", async () => {
  for (const [stationsAt, indexAt] of [[0, 10], [0, 100], [10, 0], [100, 0]]) {
    const { ask } = publishing({ stationsAt, indexAt });
    const both = Math.max(stationsAt, indexAt);
    for (let t = 0; t < 700; t += 7) {
      const answer = await ask(["105", "107", "106"][(t / 7) % 3], t);
      if (t >= both + 15) assert.equal(answer, "new", `${stationsAt} ${indexAt} at ${t}`);
    }
  }
});

test("publishing: a station already loaded keeps its whole old timetable while the new one is incomplete", async () => {
  const { ask } = publishing({ stationsAt: 60, indexAt: 120 });
  for (const t of [0, 59, 61, 100, 119]) assert.equal(await ask("105", t), "old");
});

test("publishing: after the end, a new timetable is found by a station not asked before", async () => {
  const { ask, calls } = publishing({ stationsAt: 10, indexAt: 10, oldDates: ["20260103", "20260104"] });
  assert.equal(await ask("105", 0), "ended");
  assert.equal(await ask("106", 290), "new");
  assert.equal(await ask("106", 589), "new");
  assert.equal(await ask("105", 590), "new");
  assert.ok(calls.length <= 8, String(calls.length));
});

test("publishing: requests side by side, with the old index in the HTTP cache, all succeed", async () => {
  const { ask } = publishing({ stationsAt: 0, indexAt: 0, staleIndex: true, slow: true });
  assert.deepEqual(await Promise.all(["105", "107", "106"].map((id) => ask(id, 0))), ["new", "new", "new"]);
});

test("after the end, only the index is looked for again, once in five minutes", async () => {
  const { ask, calls } = publishing({ stationsAt: 1e9, indexAt: 1e9, oldDates: ["20260103", "20260104"] });
  for (let t = 0; t < 1500; t += 10) assert.equal(await ask("105", t), "ended");
  assert.deepEqual([calls.filter((c) => c.path === "index.json" && c.reload).length, calls.filter((c) => c.path !== "index.json").length], [5, 1]);
});

test("a mismatch that never heals is not hammered", async () => {
  const { ask, calls } = publishing({ stationsAt: 0, indexAt: 1e9 });
  for (let t = 0; t < 3600; t += 5) await ask("105", t);
  assert.ok(calls.filter((c) => c.reload).length <= 80, String(calls.filter((c) => c.reload).length));
});

test("an expired timetable is not downloaded again on every request", async () => {
  const { load, calls } = loader(files({ 105: [] }, ["20260105"]));
  const p = createNjtTimetableProvider({ load });
  const now = at("2026-02-01T12:00:00-05:00");
  for (let i = 0; i < 20; i++) await p.departures([NY], ctx(now + i));
  assert.ok(calls.length <= 4, String(calls.length));
});

test("httpTimetable: fetch is called unbound, 404 is unknown, other failures are errors", async () => {
  const urls: string[] = [];
  const fake = (status: number) => async function (this: unknown, url: unknown) {
    assert.equal(this, undefined);
    urls.push(String(url));
    return new Response("{}", { status });
  } as typeof fetch;
  const load = httpTimetable("/app/njt");
  assert.deepEqual(await load("index.json", ctx(0, fake(200)), { reload: false }), {});
  assert.equal(await load("stations/1.json", ctx(0, fake(404)), { reload: false }), undefined);
  await assert.rejects(load("index.json", ctx(0, fake(500)), { reload: true }));
  assert.equal(urls[0], "/app/njt/index.json");
  assert.match(urls[2], /^\/app\/njt\/index\.json\?fresh=/);
});

test("httpTimetable: a download that hangs is given up", async () => {
  const hang = ((_: unknown, init: RequestInit) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise((done) => { timer = setTimeout(() => done("still waiting"), 2000); });
  const load = httpTimetable("/njt", 20)("index.json", ctx(0, hang), { reload: false }).then(() => "loaded", () => "given up");
  assert.equal(await Promise.race([load, wait]), "given up");
  clearTimeout(timer);
});

test("Meadowlands is always incomplete, since its event trains are not in the timetable; others are not", async () => {
  const p = provider(files({ 40570: [], 107: [] }, ["20260104", "20260105", "20260106"]));
  const [meadowlands, newark] = await p.departures([station("40570"), NEWARK], ctx(at("2026-01-05T12:00:00-05:00")));
  assert.deepEqual([ok(meadowlands).incomplete, ok(meadowlands).departures], [true, []]);
  assert.equal("incomplete" in newark, false);
});

test("made-up IDs load nothing, even when the index is down; the index is retried once for everyone", async () => {
  const { load, calls } = loader({ "index.json": new Error("down") });
  const p = createNjtTimetableProvider({ load });
  const now = at("2026-01-05T12:00:00-05:00");
  for (let i = 0; i < 50; i++) await p.departures([station(String(900_000 + i))], ctx(now + i));
  assert.equal(calls.length, 0);
  for (const id of Object.keys(STATION_CODES)) await p.departures([station(id)], ctx(now));
  assert.equal(calls.filter((c) => c.reload).length, 1);
});

test("station codes and lines are pinned: change these only with a source", () => {
  const list = Object.entries(STATION_CODES).map(([id, code]) => `${id}=${code}`).sort().join();
  assert.equal(createHash("sha256").update(list).digest("hex"), "adbfb59bb13ee74ce0756a959646cc90b9edbc0d35934b081d7238d7b742a502");
  // The best known ones in plain sight, since a hash says nothing to a reader.
  assert.deepEqual(["105", "107", "106", "38187", "38174", "63", "148", "83", "10", "40570"].map((id) => STATION_CODES[id]),
    ["NY", "NP", "ND", "SE", "TS", "HB", "TR", "MP", "AC", "XU"]);
  const lines = {
    "ATLC AC": ["ACRL", "Atlantic City Rail Line", "075AAA", "FFFFFF"],
    "BNTN BNTNM MC": ["MOBO", "Montclair-Boonton Line", "E66859", "000000"],
    "MNBN": ["M/B", "Main/Bergen County Line", "FFD411", "000000"],
    "ML": ["MAIN", "Main Line", "FFD411", "000000"],
    "BC": ["BERG", "Bergen County Line", "FFD411", "000000"],
    "MNBNP": ["PJ", "Port Jervis Line", "FFD411", "000000"],
    "MNE ME": ["M&E", "Morris & Essex Line", "08A652", "000000"],
    "MNEG GS": ["GLAD", "Gladstone Branch", "A4C9AA", "000000"],
    "MRL SL": ["MEAD", "Meadowlands Rail Line", "C1AA72", "000000"],
    "NE": ["NEC", "Northeast Corridor", "DD3439", "000000"],
    "NJCLL NC": ["NJCL", "North Jersey Coast Line", "03A3DF", "000000"],
    "PV": ["PASC", "Pascack Valley Line", "94219A", "FFFFFF"],
    "PR": ["PRIN", "Princeton Shuttle", "DD3439", "000000"],
    "RV": ["RARV", "Raritan Valley Line", "F2A537", "000000"],
  };
  for (const [codes, [badge, name, color, textColor]] of Object.entries(lines)) {
    for (const code of [badge, ...codes.split(" ")]) assert.deepEqual(njtLine(code), { badge, name, color, textColor }, code);
  }
});

/** packages/data builds it from the published timetable. It is not needed for the other tests. */
const BUILT = new URL("../../data/dist-built/njt/index.json", import.meta.url);
const needsBuild = { skip: existsSync(BUILT) ? false : "no built timetable" };

test("every route and station in the built timetable has a line and a unique live code", needsBuild, () => {
  const data = (file: string) => JSON.parse(readFileSync(new URL(`../../data/dist-built/${file}`, import.meta.url), "utf8"));
  for (const route of data("njt/index.json").routes) {
    const line = njtLine(route.shortName);
    assert.ok(line, route.shortName);
    assert.deepEqual([line.color, line.textColor], [route.color, route.textColor], route.shortName);
    assert.ok(line.badge.length <= 4);
    assert.equal(njtLine(line.badge), line);
  }
  const ids = data("stations.json").stations.filter((s: { system: string }) => s.system === "njt").map((s: { id: string }) => s.id.slice(4));
  assert.deepEqual(ids.filter((id: string) => !STATION_CODES[id]), []);
  assert.equal(new Set(Object.values(STATION_CODES)).size, Object.keys(STATION_CODES).length);
});

test("the stations given priority are among the busiest of the built timetable", needsBuild, () => {
  const data = (file: string) => JSON.parse(readFileSync(new URL(`../../data/dist-built/njt/${file}`, import.meta.url), "utf8"));
  const day: number[] = Object.values<number[]>(data("index.json").dates).sort((a, b) => b.length - a.length)[0];
  const trains = Object.entries(STATION_CODES).map(([id, code]) => {
    const { services } = data(`stations/${id}.json`);
    return { code, n: day.reduce((sum, service) => sum + (services[service]?.length ?? 0), 0) };
  });
  const top = trains.sort((a, b) => b.n - a.n).slice(0, 20).map((t) => t.code);
  assert.deepEqual([...BUSIEST].filter((code) => !top.includes(code)), []);
});

test("a reload that never ends does not block its station for good", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const from = files({ 105: [[13 * H, 0, 0, "1"]] }, ["20260104", "20260105", "20260106"]);
  let hang = true;
  const p = createNjtTimetableProvider({
    load: async (path, _, { reload }) => (path === "index.json" ? from[path] : reload && hang ? new Promise(() => {}) : hang ? "damaged" : from[path]),
  });
  const now = at("2026-01-05T12:00:00-05:00");
  const first = p.departures([NY], ctx(now));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  t.mock.timers.tick(20_000);
  assert.equal((await first)[0].status, "error");
  hang = false;
  assert.equal(ok((await p.departures([NY], ctx(now + 30)))[0]).departures.length, 1);
});

test("httpTimetable: its own fetch is used where ctx.fetch counts live calls", async () => {
  const load = httpTimetable("https://app.example/njt", 1000, (async () => Response.json({ a: 1 })) as typeof fetch);
  assert.deepEqual(await load("index.json", ctx(0), { reload: false }), { a: 1 });
});

test("the official station list is matched by name, and what is unclear is left for a person", () => {
  const list = [
    { STATION_2CHAR: "AA", STATIONNAME: "Alder Street" }, { STATION_2CHAR: "BB ", STATIONNAME: "Birch & Elm Terminal" },
    { STATION_2CHAR: "C1", STATIONNAME: "Cedar" }, { STATION_2CHAR: "C2", STATIONNAME: "CEDAR" }, { STATION_2CHAR: "<b>", STATIONNAME: "Fir" }, null,
  ];
  const stations = ["Alder Street", "Birch and Elm", "Cedar", "Fir", "Hazel"].map((name, i) => ({ id: `njt:${i}`, name }));
  assert.deepEqual(matchCodes(list, stations), { codes: { 0: "AA", 1: "BB" }, unmatched: ["njt:2", "njt:3", "njt:4"] });
  assert.deepEqual(matchCodes({ errorMessage: "no" }, stations.slice(0, 1)), { codes: {}, unmatched: ["njt:0"] });
});
