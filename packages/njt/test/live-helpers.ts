import assert from "node:assert/strict";
import { createNjtLiveProvider, type LiveStore, type NjtLiveOptions } from "../src/live.ts";
import { STATION_CODES } from "../src/station-codes.ts";
import { newYorkDate } from "../src/time.ts";
import { at, ctx, files, loader, NY, ok, station } from "./helpers.ts";

export const H = 3600;
export const NOON = at("2026-01-05T12:00:00-05:00");
export const TIMETABLE = files({
  105: [[12.5 * H, 0, 0, "0031"], [13 * H, 1, 1, "0032"], [14 * H, 0, 0, "0033"]],
  107: [[12.75 * H, 0, 0, "0031"], [13.25 * H, 1, 1, "0032"]],
}, ["20260104", "20260105", "20260106", "20260107"]);

/** A synthetic row in the shape of the official schema. No real answer was available without a key. */
export const item = (over: Record<string, unknown> = {}) => ({
  SCHED_DEP_DATE: "05-Jan-2026 12:30:00 PM", DESTINATION: "New York -SEC &#9992", TRACK: "4", LINE: "Northeast Corridor",
  TRAIN_ID: "31", STATUS: " ", SEC_LATE: "0", LINECODE: "NE", LINEABBREVIATION: "NEC", INLINEMSG: "", STOPS: null, ...over,
});

export type Reply = object | string | number | Error;
/** `setup` puts its own API here. */
const unset = (async () => { throw new Error("no loginFetch given"); }) as typeof fetch;
/**
 * Pretend durable storage. `data` outlives a provider, as storage outlives a sleeping Durable Object. `setup` counts the calls in it.
 */
export function memory(data: Record<string, any> = {}, loginFetch: typeof fetch = unset): LiveStore & { data: Record<string, any> } {
  return { data, loginFetch, callsToday: async () => (data.calls?.day === data.today ? data.calls?.used : 0) ?? 0, get: async (key) => structuredClone(data[key]), put: async (key, value) => { data[key] = structuredClone(value); },
    reserve: async (kind, day, max) => {
      const used = data[`reserved:${kind}:${day}`] ?? 0;
      if (used >= max) return false;
      data[`reserved:${kind}:${day}`] = used + 1;
      return true;
    } };
}
/** A pretend API. `reply` answers board requests; a number is an HTTP status. */
export function server(reply: (code: string, n: number) => Reply, login: (n: number) => Reply = (n) => ({ Authenticated: "True", UserToken: `token-${n}` })) {
  const log = { boards: 0, logins: 0, tokens: [] as string[] };
  const fake = (async (url: string, init: RequestInit) => {
    const form = init.body as FormData;
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.doesNotMatch(url, /token-|secret|\?/);
    let r: Reply;
    if (url.endsWith("/getToken")) {
      assert.deepEqual([form.get("username"), form.get("password")], ["rider", "secret"]);
      r = login(++log.logins);
    } else {
      assert.match(url, /^https:\/\/raildata\.njtransit\.com\/api\/TrainData\/getTrainSchedule19Rec$/);
      log.tokens.push(String(form.get("token")));
      r = reply(String(form.get("station")), ++log.boards);
    }
    if (r instanceof Error) throw r;
    if (r instanceof Response) return r;
    if (typeof r === "number") return new Response("", { status: r });
    if (typeof r === "string") return new Response(r);
    return Response.json(Array.isArray(r) ? { STATION_2CHAR: form.get("station"), STATIONNAME: "x", STATIONMSGS: [], ITEMS: r } : r);
  }) as typeof fetch;
  return { log, fetch: fake };
}

export function setup(reply: (code: string, n: number) => Reply, more: Partial<NjtLiveOptions> = {}, login?: (n: number) => Reply) {
  const api = server(reply, login);
  const { fetch } = api;
  api.fetch = ((...args) => {
    data.calls = { day: data.today, used: (data.calls?.day === data.today ? data.calls.used : 0) + 1 };
    return fetch(...args);
  }) as typeof globalThis.fetch;
  const problems: string[] = [];
  const store = "store" in more ? more.store : memory();
  // A store can be shared by two setups, each with its own API.
  const own = store && Object.create(store, { loginFetch: { get: () => (store.loginFetch === unset ? api.fetch : store.loginFetch) } });
  const live = createNjtLiveProvider({
    username: "rider", password: "secret", load: loader(TIMETABLE).load, onProblem: (x) => problems.push(x), ...more, store: own,
  });
  const data: Record<string, any> = (store as Partial<ReturnType<typeof memory>> | undefined)?.data ?? {};
  const p = { ...live, departures: (...[stations, context]: Parameters<typeof live.departures>) => {
    if (context.now > 0 && context.now < 4e9) data.today = newYorkDate(context.now);
    return live.departures(stations, context);
  } };
  const get = async (now: number, s = NY, client?: string) => ok((await p.departures([s], ctx(now, api.fetch, client)))[0]).departures;
  return { ...api, p, get, problems };
}
/** "live" if any departure is, since the timetable carries on from the last live one. */
export const sources = (list: { source: string }[]) => (list.some((d) => d.source === "live") ? ["live"] : list.length > 0 ? ["scheduled"] : []);
export const liveOnly = <T extends { source: string }>(list: T[]) => list.filter((d) => d.source === "live");

/** Departure times that run, and those marked cancelled, as seconds after noon. */
export const split = (list: { departsAt: number; cancelled?: true }[]) => ({
  runs: list.filter((d) => !d.cancelled).map((d) => d.departsAt - NOON),
  cancelled: list.filter((d) => d.cancelled).map((d) => d.departsAt - NOON),
});

export const EVERY = Object.keys(STATION_CODES).map((id) => station(id));

export const MIDNIGHT = at("2026-01-05T00:00:00-05:00");
export const EVENING = item({ SCHED_DEP_DATE: "05-Jan-2026 11:30:00 PM" });
export const TOMORROW = item({ SCHED_DEP_DATE: "06-Jan-2026 12:30:00 PM" });
export const HOBOKEN = station("63");

// Made once, as it is slow to make.
const FEED_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true,
});
/** A board whose one train leaves in half an hour. */
export const soon = (now: number) => {
  const p = Object.fromEntries(FEED_TIME.formatToParts((now + 1800) * 1000).map((x) => [x.type, x.value]));
  return [item({ SCHED_DEP_DATE: `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}:${p.second} ${p.dayPeriod}` })];
};
