/** NJ Transit RailData API: login, request budget and answers. One instance must serve every rider (see README). */
import type { ProviderContext } from "@train-time/shared";
import { hourly, plan, type Plan } from "./budget.ts";
import { newYorkDate } from "./time.ts";
import { isObject } from "./timetable.ts";

/** One run of a train that the feed said is not coming. */
export interface GoneTrain {
  train: string;
  /** Scheduled time at the first station that reported it. */
  at: number;
  route: string;
  destination: string;
  /** Scheduled time at each station that reported it cancelled, by code. */
  cancelled: Record<string, number>;
  /** Codes of the stations it has left. */
  departed: string[];
  /** When each station whose last report was that it runs said so, by code. */
  running: Record<string, number>;
  /** When each station in `cancelled` last said so. Repeats alone are saved every few minutes, so after a restart this can be that much too old. */
  repeated: Record<string, number>;
  /** When a station last took the cancellation back, unless one has newly reported it since. */
  withdrawnAt?: number;
}

/** Saved as "usage". Holds the token, so keep it private. */
interface Usage {
  version: 4;
  savedAt: number;
  /** New York date that letGo and blamed belong to. */
  day: string;
  /** Calls left over from quiet hours, which nobody may make any more. Saved a little ahead. */
  letGo: number;
  /** Logins that failed in a row. */
  loginFailures: number;
  nextLoginAt: number;
  token?: string;
  tokenAt: number;
  /** Enough stations refused the token to believe it no longer works. */
  tokenDead: boolean;
  /** Stations that refused the token since it last worked. */
  refusedBy: string[];
  /** Stations that already caused a login today, and may not cause another until they work. */
  blamed: string[];
  /** Failures in a row, over all stations. */
  failures: number;
  lastFailureAt: number;
  /** Times in a row that the server told us to stop (403 or 429). */
  blocks: number;
  pausedUntil: number;
  /** Until then not even a station whose last answer was good is tried. */
  tryAt: number;
  /** Failing stations, left alone for a while. */
  aside: Record<string, { failures: number; until: number }>;
  /** When each station last worked. */
  worked: Record<string, number>;
}

/** Shared by everyone who uses the key. The Worker's `SharedStore` fits. */
export interface LiveStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  /**
   * Counts one login for `day` (YYYYMMDD, New York) if fewer than `max` are counted, and says whether it did.
   * Must be atomic and saved before it resolves: this alone keeps the login limit.
   */
  reserve(kind: "login", day: string, max: number): Promise<boolean>;
  /**
   * How many calls the key has made today (New York), or somewhat more. Saved before each call, so a restart forgets none. Asked once,
   * at the start: from then on this provider counts its own.
   */
  callsToday(): Promise<number>;
  /** Used for logins, because `ctx.fetch` counts each call for the rider and a login serves everyone. */
  loginFetch: typeof fetch;
}

export type Problem = "login_failed" | "login_limit" | "quota_spent" | "quota_refused" | "forbidden" | "token_refused"
  | "http_error" | "network_error" | "too_slow" | "malformed" | "paused" | "station_aside" | "no_store" | "store_failed"
  | "bad_clock" | "client_share" | "timetable_failed";

export class RailDataError extends Error {
  readonly problem: Problem;
  /** Seconds the server asked us to wait. */
  readonly retryAfter: number;
  /** Never sent, so it says nothing about the feed. */
  refused = false;
  constructor(problem: Problem, retryAfter = 0) {
    super(problem);
    this.problem = problem;
    this.retryAfter = retryAfter;
  }
}

export interface RailDataOptions {
  username: string;
  password: string;
  store: LiveStore;
  /** Default: production. */
  baseUrl?: string;
  /** Requests a day, below NJ Transit's 40,000. */
  dailyCalls?: number;
  /** Logins a day. The official document says 10, one client library says 5. The last is kept for expiry. */
  dailyLogins?: number;
  timeoutMs?: number;
}

/**
 * The Worker counts every call and may refuse one before it is sent. Its error is known by its name, as it comes from another
 * package. `reason`: "client_share" (this rider's part is used up), "daily_limit" (everyone's), "not_counted" (storage failed).
 */
function refusal(error: unknown): RailDataError | undefined {
  if (!(error instanceof Error) || error.name !== "CallRefused") return undefined;
  const { reason } = error as { reason?: unknown };
  const known = new RailDataError(reason === "client_share" ? "client_share" : reason === "daily_limit" ? "quota_spent" : "store_failed");
  known.refused = true;
  return known;
}

const CALL_LIMIT = 40_000;
const LOGIN_LIMIT = 10;
/** A board is about 20 KB. */
const MAX_REPLY = 256_000;

async function readText(response: Response): Promise<string> {
  const decoder = new TextDecoder();
  let size = 0, out = "";
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > MAX_REPLY) {
      reader.cancel().catch(() => {});
      throw new Error("too large");
    }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

/** Retry-After as seconds, whether given as a number or a date. At most a day. */
function retryAfter(response: Response, now: number): number {
  const value = response.headers.get("retry-after")?.trim() ?? "";
  const seconds = /^\d+$/.test(value) ? Number(value) : Date.parse(value) / 1000 - now;
  return seconds > 0 ? Math.min(seconds, 86_400) : 0;
}

const DAY = 86_400;
const TOKEN_RENEW = 23 * 3600;
const TOKEN_LIFE = 24 * 3600;
/** Four attempts then span more than eight hours. */
/** Wait after the storage failed before a login was sent. */
const STORE_RETRY = 30;
const LOGIN_BACKOFF = [1800, 2 * 3600, 6 * 3600];
const STORE_TIMEOUT = 2_000;
/** Well over a bad day's cancellations, and under the 128 KB that a Durable Object value may have. */
const MAX_GONE_BYTES = 100_000;
/** A pause shared by all stations ends within this, and then one request tries again. */
const MOST_PAUSE = 3600;
/** After the server says that a limit is reached, unless it asks for longer. */
const QUOTA_PAUSE = 900;
/** In a pause, stations whose last answer was good are still tried once each, this far apart. */
const TRY_AGAIN = 60;
/** For counting a call before it is sent: up to three storage calls of two seconds each. */
const COUNT_LIMIT = 8_000;

/** `first`, then doubling up to `most`. */
const growing = (first: number, times: number, most: number) => Math.min(most, first * 2 ** Math.min(times, 20));

/** Rejects as `problem` after `ms`; the work itself carries on. */
export function within<T>(work: Promise<T>, ms: number, problem: Problem): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RailDataError(problem)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function wholeNumber(name: string, value: number, least: number, most: number): number {
  if (!Number.isInteger(value) || value < least || value > most) throw new RangeError(`${name} must be a whole number from ${least} to ${most}`);
  return value;
}

/**
 * Cloudflare's free plan allows 100,000 stored rows a day for the whole account. So the remembered trains are saved at most
 * once a minute, and the rest, unless it matters at once, every ten minutes.
 */
const SAVE_SECONDS = 60;
const SAVE_REST = 600;
/**
 * The object can fall asleep after seconds, and would then offer the calls again that it had let go. So these are saved before the next call,
 * with this part of a normal hour's calls on top, which makes about ten saves an hour enough. A restart costs those extra calls, but only once.
 */
const LET_GO_AHEAD = 1 / 10;
/** Failures and recoveries can take turns all day. A pause is saved at once all the same. */
const SAVE_SOON = 10;
/** Repeated reports count for ten minutes, so while there are any, they are saved this often. */
const SAVE_REPEATS = 300;
/** Boards are saved until the key has made this many calls in a day. With more, the object is mostly awake, and each costs a write. */
const BOARDS_SAVED = 10_000;
/** The app asks every 30 seconds, so a station that failed once is tried again the next time. */
const FIRST_ASIDE = 25;
/** Trains are remembered until this long after their time. */
const GONE_SECONDS = 6 * 3600;
/** A station worked lately if that was within this long of the newest success anywhere, so an outage does not end it. */
const LATELY = 3600;

const fresh = (): Usage => ({
  version: 4, savedAt: 0, day: "", letGo: 0, loginFailures: 0, nextLoginAt: 0, tokenAt: 0, tokenDead: false,
  refusedBy: [], blamed: [], failures: 0, lastFailureAt: 0, blocks: 0, pausedUntil: 0, tryAt: 0, aside: {}, worked: {},
});

const isStrings = (x: unknown) => Array.isArray(x) && x.every((y) => typeof y === "string");
const isCount = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;

function isUsage(x: unknown): x is Usage {
  return isObject(x) && x.version === 4 && typeof x.day === "string" && /^(\d{8})?$/.test(x.day)
    && ["savedAt", "letGo", "loginFailures", "nextLoginAt", "tokenAt", "failures", "lastFailureAt", "blocks", "pausedUntil", "tryAt"].every((k) => isCount(x[k]))
    && (x.token === undefined || typeof x.token === "string") && typeof x.tokenDead === "boolean"
    && isStrings(x.refusedBy) && isStrings(x.blamed)
    && isObject(x.aside) && Object.values(x.aside).every((a) => isObject(a) && isCount(a.failures) && isCount(a.until))
    && isObject(x.worked) && Object.values(x.worked).every(isCount);
}

const isGone = (x: unknown): x is GoneTrain[] => Array.isArray(x) && x.every((g) =>
  isObject(g) && typeof g.train === "string" && isCount(g.at) && typeof g.route === "string" && typeof g.destination === "string"
  && isObject(g.cancelled) && Object.values(g.cancelled).every(isCount) && isStrings(g.departed)
  && isObject(g.running) && Object.values(g.running).every(isCount)
  && isObject(g.repeated) && Object.values(g.repeated).every(isCount) && (g.withdrawnAt === undefined || isCount(g.withdrawnAt)));

function byTrain(list: GoneTrain[]): Map<string, GoneTrain[]> {
  const map = new Map<string, GoneTrain[]>();
  for (const g of list) map.set(g.train, [...(map.get(g.train) ?? []), g]);
  return map;
}

/** The newest report of each station, by code. */
function newestReports(list: GoneTrain[]): Map<string, number> {
  const newest = new Map<string, number>();
  for (const g of list) for (const [code, at] of [...Object.entries(g.repeated), ...Object.entries(g.running)]) newest.set(code, Math.max(at, newest.get(code) ?? 0));
  return newest;
}

const daysBetween = (a: string, b: string) => {
  const at = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
  return (at(b) - at(a)) / (DAY * 1000);
};

export function createRailData(options: RailDataOptions) {
  const { username, password, store } = options;
  const base = (options.baseUrl ?? "https://raildata.njtransit.com/api/TrainData").replace(/\/+$/, "");
  if (!base.startsWith("https://")) throw new RangeError("baseUrl must use https");
  const dailyCalls = wholeNumber("dailyCalls", options.dailyCalls ?? 30_000, 1, CALL_LIMIT);
  const dailyLogins = wholeNumber("dailyLogins", options.dailyLogins ?? 4, 1, LOGIN_LIMIT);
  const timeoutMs = wholeNumber("timeoutMs", options.timeoutMs ?? 4_000, 1, 30_000);

  let usage: Usage | undefined;
  /** Made today, as far as known. */
  let calls = 0;
  /** What the store counted before this started, until it is added. */
  let callsBefore: number | undefined;
  let loading: Promise<Usage> | undefined;
  let login: Promise<string> | undefined;
  /** The day of a login that was counted but refused before it was sent. The next one need not be counted. */
  let unsentLogin: string | undefined;
  let inFlight = 0;
  let goodInFlight = 0;
  /** By train number. */
  let gone = new Map<string, GoneTrain[]>();
  let goneChangedAt: number | undefined;
  let goneSavedAt: number | undefined;
  /** The newest report of each station in what is saved. */
  let goneAsOf = new Map<string, number>();

  async function put(key: string, value: unknown) {
    try {
      await within(store.put(key, structuredClone(value)), STORE_TIMEOUT, "store_failed");
    } catch {
      throw new RailDataError("store_failed");
    }
  }
  async function reserveLogin(now: number, max: number): Promise<boolean> {
    try {
      return await within(store.reserve("login", newYorkDate(now), max), STORE_TIMEOUT, "store_failed") === true;
    } catch {
      throw new RailDataError("store_failed");
    }
  }
  let isUsageNew = false;
  /** When failures and recoveries were last saved. */
  let newsSavedAt: number | undefined;
  /** What a restart would find. */
  let letGoSaved = 0;
  let workedSaved: Usage["worked"] = {};
  async function save(s: Usage, now: number) {
    // Noted first, so that calls made together do not all save it.
    if (isUsageNew) newsSavedAt = now;
    isUsageNew = false;
    s.savedAt = now;
    const before = workedSaved;
    workedSaved = { ...s.worked };
    if (s.letGo > letGoSaved) letGoSaved = s.letGo + Math.ceil(hourly(dailyCalls, now) * LET_GO_AHEAD);
    try {
      await put("usage", { ...s, letGo: letGoSaved });
    } catch (error) {
      newsSavedAt = undefined;
      isUsageNew = true;
      letGoSaved = 0;
      s.savedAt = 0;
      workedSaved = before;
      throw error;
    }
  }
  const isNewsDue = (now: number) => isUsageNew && (newsSavedAt === undefined || Math.abs(now - newsSavedAt) >= SAVE_SOON);
  /** Now, or when the last of the calls made together is back, or with a later call if it was saved a moment ago. */
  async function saveSoon(s: Usage, now: number, isUrgent: boolean) {
    isUsageNew = true;
    if (isUrgent) await save(s, now).catch(() => {});
  }

  async function read(): Promise<Usage> {
    const [saved, trains, made] = await within(Promise.all([store.get("usage"), store.get("gone"), store.callsToday()]), STORE_TIMEOUT, "store_failed");
    if (!isCount(made)) throw new RailDataError("store_failed");
    callsBefore = made;
    if (isGone(trains)) {
      gone = byTrain(structuredClone(trains));
      goneAsOf = newestReports(trains);
    }
    // Damaged, or written by another version: start again. The store's own counts are kept apart.
    return isUsage(saved) ? structuredClone(saved) : fresh();
  }

  async function current(now: number): Promise<Usage> {
    if (!(now > 1_700_000_000 && now < 4_100_000_000)) throw new RailDataError("bad_clock");
    const today = newYorkDate(now);
    if (!usage) {
      loading ??= read();
      try {
        usage = await loading;
      } catch {
        throw new RailDataError("store_failed");
      } finally {
        loading = undefined;
      }
    }
    const s = usage;
    // Forwards, unless the saved day is so far ahead that a clock must have been wrong.
    if (today > s.day || daysBetween(today, s.day) > 1) {
      Object.assign(s, { day: today, letGo: 0, blamed: [] });
      calls = 0;
      letGoSaved = 0;
    }
    if (callsBefore !== undefined) {
      calls = callsBefore; // the request that started the reading comes here first, so it is for its day
      letGoSaved = s.letGo;
      workedSaved = { ...s.worked };
      callsBefore = undefined;
    }
    // Calls left over from quiet hours are let go, so that they cannot all be made at once late in the day.
    // Not for a request from before midnight that comes late: by its hour, nearly all of the new day would be let go.
    if (today === s.day) s.letGo = Math.max(s.letGo, plan(dailyCalls, calls, now).bank - Math.ceil(hourly(dailyCalls, now)));
    // No wait is longer than a day; anything beyond came from a wrong clock.
    if (s.pausedUntil > now + DAY) s.pausedUntil = now + 3600;
    if (s.tryAt > now + DAY) s.tryAt = now + TRY_AGAIN;
    if (s.nextLoginAt > now + DAY) s.nextLoginAt = now + 3600;
    for (const a of Object.values(s.aside)) if (a.until > now + DAY) a.until = now + 3600;
    return s;
  }

  /** One POST. The token and password travel in the body only and are never put in an error. */
  async function post(method: string, fields: Record<string, string>, { fetch, now }: Pick<ProviderContext, "fetch" | "now">): Promise<unknown> {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.append(name, value);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let end = (_ms: number, _error: RailDataError) => {};
    const timeout = new Promise<never>((_, reject) => {
      end = (ms, error) => {
        clearTimeout(timer);
        timer = setTimeout(() => { reject(error); abort.abort(); }, ms);
      };
    });
    // The Worker counts the call first, and that can be slow. NJ Transit's time starts when the options are read to send it.
    const uncounted = new RailDataError("store_failed");
    uncounted.refused = true;
    end(COUNT_LIMIT, uncounted);
    let isSent = false;
    const signal = () => {
      if (!isSent) end(timeoutMs, new RailDataError("network_error"));
      isSent = true;
      return abort.signal;
    };
    let response: Response, raw: string;
    try {
      const request = async () => {
        // Never follow a redirect with credentials in the body.
        const answer = await fetch(`${base}/${method}`, {
          method: "POST", body, redirect: "manual", get signal() { return signal(); }, headers: { accept: "application/json" },
        });
        return [answer, await readText(answer)] as const;
      };
      [response, raw] = await Promise.race([request(), timeout]);
    } catch (error) {
      throw error === uncounted ? error : refusal(error) ?? new RailDataError("network_error");
    } finally {
      clearTimeout(timer);
      end = () => {}; // the Worker may still be counting, and would start a new timer when it is done
    }

    let json: unknown;
    try { json = JSON.parse(raw); } catch { /* reported below */ }
    const message = isObject(json) && typeof json.errorMessage === "string" ? json.errorMessage : "";
    const wait = retryAfter(response, now);
    if (response.status === 401 || /invalid token/i.test(message)) throw new RailDataError("token_refused");
    if (response.status === 429 || /\blimit\b.{0,40}\b(reached|exceeded)\b|\b(reached|exceeded)\b.{0,40}\blimit\b/i.test(message)) throw new RailDataError("quota_refused", wait);
    if (response.status === 403) throw new RailDataError("forbidden", wait);
    if (!response.ok) throw new RailDataError("http_error", wait);
    if (json === undefined || message) throw new RailDataError("malformed");
    return json;
  }

  async function logIn(s: Usage, most: number, ctx: ProviderContext): Promise<string> {
    if (ctx.now < s.nextLoginAt) throw new RailDataError("login_limit");
    // Another provider may have logged in already.
    const saved = await within(store.get("usage"), STORE_TIMEOUT, "store_failed").catch(() => { throw new RailDataError("store_failed"); });
    if (isUsage(saved) && saved.token && saved.token !== s.token && saved.tokenAt > s.tokenAt && ctx.now - saved.tokenAt < TOKEN_RENEW) {
      Object.assign(s, { token: saved.token, tokenAt: saved.tokenAt, tokenDead: false, refusedBy: [] });
      return saved.token;
    }
    const before = s.loginFailures;
    s.nextLoginAt = ctx.now + LOGIN_BACKOFF[Math.min(before, LOGIN_BACKOFF.length - 1)];
    s.loginFailures++;
    // Saved before it is counted, so that storage which fails here costs no login, and a short wait is enough.
    try {
      await save(s, ctx.now);
    } catch (error) {
      Object.assign(s, { loginFailures: before, nextLoginAt: ctx.now + STORE_RETRY });
      throw error;
    }
    const today = newYorkDate(ctx.now);
    let counted = unsentLogin === today;
    unsentLogin = undefined;
    try {
      counted ||= await reserveLogin(ctx.now, most);
    } catch (error) {
      if (before === 0) s.nextLoginAt = ctx.now + STORE_RETRY; // it may have been counted, so only the first time
      throw error;
    }
    if (!counted) {
      Object.assign(s, { loginFailures: before, nextLoginAt: ctx.now + LOGIN_BACKOFF[0] });
      throw new RailDataError("login_limit");
    }
    let answer: unknown;
    try {
      answer = await post("getToken", { username, password }, { fetch: store.loginFetch, now: ctx.now });
    } catch (error) {
      if (error instanceof RailDataError && error.refused) {
        unsentLogin = today;
        Object.assign(s, { loginFailures: before, nextLoginAt: ctx.now + (error.problem === "store_failed" ? STORE_RETRY : LOGIN_BACKOFF[0]) });
        await save(s, ctx.now).catch(() => {});
        throw error;
      }
      if (error instanceof RailDataError) s.nextLoginAt = Math.max(s.nextLoginAt, ctx.now + error.retryAfter);
      await save(s, ctx.now).catch(() => {});
      throw new RailDataError("login_failed");
    }
    const token = isObject(answer) && !/^false$/i.test(String(answer.Authenticated)) ? answer.UserToken : undefined;
    if (typeof token !== "string" || !/^\s*[\x21-\x7e]{1,4000}\s*$/.test(token)) throw new RailDataError("login_failed");
    Object.assign(s, {
      token: token.trim(), tokenAt: ctx.now, tokenDead: false, loginFailures: 0, nextLoginAt: ctx.now + LOGIN_BACKOFF[0],
      blamed: [...new Set([...s.blamed, ...s.refusedBy])], refusedBy: [],
    });
    await save(s, ctx.now);
    return token.trim();
  }

  async function getToken(s: Usage, ctx: ProviderContext): Promise<string> {
    const age = ctx.now - s.tokenAt;
    const alive = s.token !== undefined && age > -DAY && age < TOKEN_LIFE; // a clock that slipped back does not end it
    if (s.token && alive && age < TOKEN_RENEW && !s.tokenDead) return s.token;
    try {
      // Refusals may not use the last login of the day: that is kept for when the token expires.
      login ??= logIn(s, alive && s.tokenDead ? dailyLogins - 1 : dailyLogins, ctx);
      return await login;
    } catch (error) {
      if (s.token && alive) return s.token; // no new one to be had, and this one may still work
      throw error;
    } finally {
      login = undefined;
    }
  }

  const workedLately = (s: Usage, code: string) => s.worked[code] !== undefined && s.worked[code] >= Math.max(...Object.values(s.worked)) - LATELY;
  /** Worked lately, and its last answer was good. */
  const isGood = (s: Usage, code: string) => workedLately(s, code) && !s.aside[code];
  /** Trouble that may concern everyone: requests are few until one has worked. */
  const isDoubtful = (s: Usage) => s.failures >= 3 || s.blocks > 0;
  /**
   * A station whose last answer was good may be tried in a pause. It loses that with its first failure, so stations that
   * broke down run out of turns within minutes, however often they are asked for, and the others are heard.
   */
  const isPaused = (s: Usage, code: string, now: number) => now < (isGood(s, code) ? (isDoubtful(s) ? s.tryAt : 0) : s.pausedUntil);

  function failed(s: Usage, code: string, { problem, retryAfter: wait }: RailDataError, token: string, now: number) {
    // Someone could keep live data off for all by asking for stations that do not work. So a station's failures only count
    // for the others if it worked lately, and then twice at most, or once if it says no or while others are being tried.
    const saysNo = problem === "forbidden" || problem === "quota_refused";
    const counts = workedLately(s, code) && (s.aside[code]?.failures ?? 0) < (saysNo || isDoubtful(s) ? 1 : 2);
    const aside = (s.aside[code] ??= { failures: 0, until: 0 });
    const least = problem === "forbidden" ? MOST_PAUSE : problem === "quota_refused" ? QUOTA_PAUSE : 0;
    aside.until = now + Math.max(wait, least, aside.failures === 0 ? FIRST_ASIDE : growing(60, aside.failures - 1, 3600));
    aside.failures++;

    // One station refusing the token proves little. Two do, or one that keeps on while nothing else works.
    if (problem === "token_refused" && token === s.token && !s.blamed.includes(code)) {
      if (s.refusedBy.length > 0) s.tokenDead = true;
      if (!s.refusedBy.includes(code)) s.refusedBy.push(code);
    }

    if (!counts) return;
    // A pause gets longer only if the one before did not help. A station that was tried during it proves nothing new, or the
    // tries of an outage would add up to an hour without live data after its end. Requests that failed together count once.
    const isOver = now >= s.pausedUntil && (s.failures === 0 || now > s.lastFailureAt);
    if (isOver) s.failures++;
    s.lastFailureAt = now;
    let pause = isOver && s.failures >= 3 ? growing(60, s.failures - 3, MOST_PAUSE) : 0;
    // From one station a refusal may be its own trouble, but a second one shows that it is meant for the key.
    if (saysNo && (s.blocks < 2 || isOver)) {
      s.blocks++;
      pause = s.blocks === 1 ? TRY_AGAIN : problem === "forbidden" ? MOST_PAUSE : growing(QUOTA_PAUSE, s.blocks - 2, MOST_PAUSE);
    }
    if (s.failures >= 3 || s.blocks > 1) pause = Math.max(pause, wait); // asked for by NJ Transit
    s.pausedUntil = Math.max(s.pausedUntil, now + Math.min(pause, MOST_PAUSE));
    if (isDoubtful(s)) s.tryAt = now + TRY_AGAIN;
  }

  async function send<T>(s: Usage, token: string, method: string, code: string, fields: Record<string, string>, ctx: ProviderContext, parse: (body: unknown) => T): Promise<T> {
    try {
      const body = await post(method, { token, ...fields }, ctx);
      let result: T;
      try { result = parse(body); } catch { throw new RailDataError("malformed"); }
      // Saved at once only if a restart would otherwise bring back a pause or an unneeded login.
      const wasDoubtful = isDoubtful(s);
      const relief = wasDoubtful || s.failures > 0 || s.aside[code] !== undefined || s.tokenDead || s.refusedBy.length > 0 || s.blamed.includes(code);
      Object.assign(s, { failures: 0, blocks: 0, pausedUntil: 0, blamed: s.blamed.filter((c) => c !== code) });
      if (token === s.token) Object.assign(s, { refusedBy: [], tokenDead: false });
      delete s.aside[code];
      s.worked[code] = ctx.now;
      // Saved now and then too, as the object forgets all else within seconds of quiet: failures only count for stations that worked lately.
      if (relief || !(Math.abs(ctx.now - (workedSaved[code] ?? 0)) < LATELY / 2)) await saveSoon(s, ctx.now, wasDoubtful);
      return result;
    } catch (error) {
      const known = error instanceof RailDataError ? error : new RailDataError("network_error");
      if (known.refused) {
        // Nothing more is concluded from it: at midnight a refusal can still be about the day before.
        calls = Math.max(0, calls - 1);
        throw known;
      }
      failed(s, code, known, token, ctx.now);
      await saveSoon(s, ctx.now, isDoubtful(s));
      throw known;
    }
  }

  return {
    /** What may be spent now. Fails when no call may be made at all. */
    async plan(code: string, now: number): Promise<Plan> {
      const s = await current(now);
      if (isPaused(s, code, now)) throw new RailDataError("paused");
      return plan(dailyCalls, calls + s.letGo, now);
    },

    /** One request for a station, read by `parse`, whose failure counts as the feed's. */
    async call<T>(method: string, code: string, fields: Record<string, string>, ctx: ProviderContext, parse: (body: unknown) => T): Promise<T> {
      const { now } = ctx;
      const s = await current(now);
      const check = () => {
        if (isPaused(s, code, now)) throw new RailDataError("paused");
        // After a pause one request tries first; the others follow once it has worked.
        // One whose last answer was good need not wait for one that is failing.
        if (isDoubtful(s) && (good ? goodInFlight : inFlight) > 1) throw new RailDataError("paused");
        if (now < (s.aside[code]?.until ?? 0)) throw new RailDataError("station_aside");
        if (plan(dailyCalls, calls + s.letGo, now).bank < 1) throw new RailDataError("quota_spent");
      };
      const good = isGood(s, code);
      inFlight++;
      if (good) goodInFlight++;
      try {
        check();
        const token = await getToken(s, ctx);
        check(); // others may have run while this one logged in
        calls++; // before waiting, so that requests made together see each other
        const age = Math.abs(now - s.savedAt);
        if (s.letGo > letGoSaved || age >= SAVE_REST || isNewsDue(now)) await save(s, now);
        return await send(s, token, method, code, fields, ctx, parse);
      } finally {
        inFlight--;
        if (good) goodInFlight--;
        if (inFlight === 0 && isNewsDue(now)) await save(s, now).catch(() => {});
      }
    },

    /** Starts reading what was saved, if that has not happened yet. A failure shows when it is needed. */
    wake: (now: number): Promise<unknown> => current(now).catch(() => {}),

    /** Each station's last answer, as `parse` gave it, for after the object has slept. Usually about 4 KB, and 40 at most, of the 128 KB or more that a value may have. Reading and saving may fail. */
    boards: {
      load: (code: string): Promise<unknown> => within(store.get(`board:${code}`), STORE_TIMEOUT, "store_failed"),
      async save(code: string, board: object) {
        if (calls < BOARDS_SAVED) await put(`board:${code}`, board);
      },
    },

    gone: {
      /** The runs of a train number that were cancelled or have left somewhere. Report a change with `changed`. */
      of: (train: string): readonly GoneTrain[] => gone.get(train) ?? [],
      add: (g: GoneTrain) => void gone.set(g.train, [...(gone.get(g.train) ?? []), g]),
      cancelledAt: (code: string) => [...gone.values()].flat().filter((g) => g.cancelled[code] !== undefined),
      changed(train: string, now: number) {
        const left = gone.get(train)!.filter((g) => Object.keys(g.cancelled).length + g.departed.length > 0);
        if (left.length > 0) gone.set(train, left);
        else gone.delete(train);
        goneChangedAt ??= now;
      },
      /** A report that says nothing new, but is needed after a restart to know that it still holds. */
      repeated(code: string, now: number) {
        if (Math.abs(now - (goneAsOf.get(code) ?? 0)) >= SAVE_REPEATS) goneChangedAt ??= now;
      },
      /** Saves what changed, at most once a minute. `last`: no other board is on its way. */
      async save(now: number, last: boolean) {
        if (goneChangedAt === undefined || (goneSavedAt !== undefined && Math.abs(now - goneSavedAt) < SAVE_SECONDS)) return;
        if (!last && Math.abs(now - goneChangedAt) < SAVE_SECONDS / 2) return;
        const since = goneChangedAt;
        goneChangedAt = undefined;
        goneSavedAt = now;
        let list = [...gone.values()].flat().filter((g) => g.at >= now - GONE_SECONDS).sort((a, b) => a.at - b.at);
        while (JSON.stringify(list).length > MAX_GONE_BYTES) list = list.slice(Math.ceil(list.length / 10));
        gone = byTrain(list);
        goneAsOf = newestReports(list);
        try {
          await put("gone", list);
        } catch (error) {
          goneChangedAt ??= since;
          throw error;
        }
      },
    },
  };
}
