/**
 * Live feeds as they are kept inside a shared object: one copy for all riders, fetched by one request at a time. Do not use these
 * in an ordinary Worker instance, where a request may not wait for another one's promise.
 */
import { withLimit } from "./limit.ts";
import type { ProviderContext } from "@train-time/shared";
import { checkFresh } from "./fresh.ts";
import { readGtfsRealtime, type LiveFeed, type LiveTrip } from "./feeds.ts";

/** Why the Worker did not make a call. Nothing was sent then. */
const REFUSALS = ["client_share", "daily_limit", "not_counted"] as const;
type Refusal = (typeof REFUSALS)[number];

/** An HTTP status, or a fixed word. Never an address, which can hold a key. */
export type Problem = number | "network_error" | "too_large" | "unreadable" | "unusable" | "quota" | "store_failed" | "not_stored" | "no_store" | Refusal;
export type OnProblem = (problem: Problem) => void;

/** The Worker's SharedStore. */
export interface SharedStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  /** Counts one use, and says whether it was within `max` for the UTC hour, given as "2026122717". */
  reserve(kind: string, period: string, max: number): Promise<boolean>;
}

/** The largest reply that is read, unless the system needs more. */
export const MAX_BYTES = 1024 * 1024;

class Failed extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(String(problem));
    this.problem = problem;
  }
}
const problemOf = (error: unknown, otherwise: Problem) => (error instanceof Failed ? error.problem : otherwise);

/** The Worker's own `fetch` ends large replies with an error that has this `reason`. */
const isTooLarge = (error: unknown) => typeof error === "object" && error !== null && (error as { reason?: unknown }).reason === "too_large";

/** The Worker's own `fetch` may refuse a call before it is sent. Its error is known by its name, as it comes from another package. */
const refusalOf = (error: unknown): Refusal | undefined => (error instanceof Error && error.name === "CallRefused"
  ? REFUSALS.find((r) => r === (error as { reason?: unknown }).reason) ?? "not_counted" : undefined);
const isRefusal = (error: unknown) => error instanceof Failed && REFUSALS.some((r) => r === error.problem);

/** Fetches and reads a GTFS-realtime feed. Rejects with Failed. `onReply` sees every reply first. */
async function fetchFeed(url: string, ctx: ProviderContext, { timeoutMs, maxAge, maxBytes = MAX_BYTES, wanted, onReply }: {
  timeoutMs: number; maxAge: number; maxBytes?: number; wanted?: (route: string) => boolean; onReply?: (response: Response) => Promise<void>;
}): Promise<LiveFeed> {
  const { fetch, now } = ctx; // called unbound: Workers refuse it as a method of another object
  let response: Response;
  let bytes: Uint8Array;
  try {
    // An address can hold a key, which a redirect could pass on.
    [response, bytes] = await withLimit(timeoutMs, async (signal) => {
      const reply = await fetch(url, { signal, redirect: "manual" });
      return [reply, new Uint8Array(await reply.arrayBuffer())];
    });
  } catch (error) {
    throw new Failed(refusalOf(error) ?? (isTooLarge(error) ? "too_large" : "network_error"));
  }
  await onReply?.(response);
  if (response.status !== 200) throw new Failed(response.status);
  if (bytes.length > maxBytes) throw new Failed("too_large");
  let feed: LiveFeed;
  try {
    feed = readGtfsRealtime(bytes, wanted);
  } catch {
    throw new Failed("unreadable");
  }
  try {
    return checkFresh(feed, now, maxAge);
  } catch {
    throw new Failed("unusable"); // old, frozen or impossible
  }
}

function within<T>(work: Promise<T>, ms: number, orUntil?: Promise<void>): Promise<T | void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  return Promise.race([work, late, ...(orUntil ? [orUntil] : [])]).finally(() => clearTimeout(timer));
}

const STORE_MS = 2_000;
/** Rejects if storage does not answer. Otherwise one lost answer would stop all requests, and nobody would be told. */
function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Storage does not answer")), STORE_MS); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Runs `refresh` for one rider at a time. The others wait for the same one. A slow one goes on for the next rider. The whole answer
 * takes about `deadlineMs`, and does not wait after `late`.
 */
function oneAtATime(refresh: (ctx: ProviderContext) => Promise<void>, deadlineMs: number) {
  let running: Promise<void> | undefined;
  return async (ctx: ProviderContext, late?: Promise<void>) => {
    running ??= refresh(ctx).finally(() => { running = undefined; });
    await within(running, deadlineMs * 0.6, late);
  };
}

/**
 * What the Worker adds to the context of a rider who may cause no call now, such as a widget when only the app's part of the day is left. Such a rider gets
 * what is held, and leaves the next request to others.
 */
export interface HeldOnly { heldOnly?: true }

/** The current feed, or undefined when there is none that is fresh enough. It waits for a new one until `late` resolves, at most. */
export type CurrentFeed<T> = (ctx: ProviderContext & HeldOnly, late?: Promise<void>) => Promise<T | undefined>;

const isWithin = (timestamp: number, now: number, maxAge: number) => Math.abs(now - timestamp) <= maxAge;

export interface OpenFeedOptions { url: string; maxAge: number; reuseSeconds: number; deadlineMs: number; onProblem?: OnProblem;
  /** Where the last reply and its time are kept while the object sleeps, and under which name. */
  store?: Pick<SharedStore, "get" | "put">;
  name: string;
}

/** Whether something read from storage is a trip as `readGtfsRealtime` gives it. */
export function isTrip(x: unknown): x is LiveTrip {
  const t = x as LiveTrip;
  return typeof t === "object" && t !== null && typeof t.id === "string" && Array.isArray(t.calls)
    && t.calls.every((c) => typeof c?.stop === "string" && Number.isFinite(c.arrival) && Number.isFinite(c.departure));
}

/** A trip in less than half the space: on a weekday the whole of BART would otherwise come close to MAX_STORED. */
const shorten = ({ calls, ...trip }: LiveTrip) => ({
  ...trip, calls: calls.map((c) => [c.stop, c.arrival, c.departure, c.skipped ? 1 : 0, ...(c.delay === undefined ? [] : [c.delay])]),
});

/** Throws, or gives something that is no trip, if `x` is not one shortened. */
function restore(x: unknown): LiveTrip {
  const { calls, ...trip } = x as ReturnType<typeof shorten>;
  return { ...trip, calls: calls.map((c) => {
    const [stop, arrival, departure, skipped, delay] = c as [string, number, number, number, number?];
    return { stop, arrival, departure, ...(delay !== undefined && { delay }), skipped: skipped === 1 };
  }) };
}

/**
 * A feed without a key. Its object sleeps after seconds without riders, so the last reply is stored: the next rider gets it if it is recent. Each
 * call costs one write, after the reply. If storage fails, only that is lost.
 */
export function openFeed({ url, maxAge, reuseSeconds, deadlineMs, onProblem, store, name }: OpenFeedOptions): CurrentFeed<LiveFeed> {
  let feed: LiveFeed | undefined;
  let askedAt = -Infinity;
  let isRead = !store;

  async function wake() {
    isRead = true;
    const saved = (await inTime(store!.get(name)).catch(() => onProblem?.("store_failed"))) as { askedAt?: unknown; feed?: { timestamp?: unknown; trips?: unknown } } | null | undefined;
    if (Number.isFinite(saved?.askedAt)) askedAt = saved!.askedAt as number;
    try {
      const trips = (saved?.feed?.trips as unknown[]).map(restore);
      if (Number.isFinite(saved!.feed!.timestamp) && trips.every(isTrip)) feed = { timestamp: saved!.feed!.timestamp as number, trips };
    } catch {
      // None, or damaged: the next call brings another.
    }
  }

  async function save() {
    const short = feed && { timestamp: feed.timestamp, trips: feed.trips.map(shorten) };
    const fits = JSON.stringify(short ?? null).length <= MAX_STORED;
    await inTime(store!.put(name, { askedAt, ...(short && fits && { feed: short }) })).catch(() => onProblem?.("not_stored"));
    if (!fits) onProblem?.("not_stored");
  }

  const refresh = oneAtATime(async (ctx) => {
    if (!isRead) await wake();
    if (Math.abs(ctx.now - askedAt) < reuseSeconds) return;
    const before = askedAt;
    askedAt = ctx.now;
    try {
      feed = await fetchFeed(url, ctx, { timeoutMs: deadlineMs, maxAge });
    } catch (error) {
      onProblem?.(problemOf(error, "network_error"));
      if (isRefusal(error)) {
        // Nothing was sent, so the next rider may try.
        askedAt = before;
        return;
      }
    }
    if (store) await save();
  }, deadlineMs);
  return async (ctx, late) => {
    await refresh(ctx, late);
    return feed && isWithin(feed.timestamp, ctx.now, maxAge) ? feed : undefined;
  };
}

/** Muni and Caltrain use the same key. When 511.org says that one made too many requests, the other must stop too. Unix seconds, or 0. */
export interface KeyPause {
  get(): Promise<number>;
  set(until: number): Promise<void>;
}

export interface KeyedFeedOptions<T> {
  /** 511.org's code for the operator. */
  agency: "SF" | "CT";
  key: string;
  store: SharedStore;
  keyPause?: KeyPause;
  /** Name for the stored state and the count. */
  name: string;
  /** Seconds between requests, and the most in one clock hour. */
  interval: number;
  maxPerHour: number;
  maxAge: number;
  maxBytes?: number;
  deadlineMs: number;
  onProblem?: OnProblem;
  wanted?: (route: string) => boolean;
  /** What to keep of the feed, as JSON. */
  pack(feed: LiveFeed): T[];
  isPacked(trip: unknown): trip is T;
}

/** Kept in the object's storage. Holds no key. */
export interface KeyedState {
  /** Written before each request, so that a restart cannot forget one. */
  askedAt: number;
  pausedUntil: number;
  timestamp?: number;
  trips?: unknown[];
}

const RATE_LIMITED_SECONDS = 900;
const MAX_PAUSE = 3600;
/** One value in an object's storage may be limited to 128 KiB. */
const MAX_STORED = 120_000;

/**
 * A feed from 511.org. All riders share one key with 60 requests an hour, counted over any 60 minutes, so requests keep `interval`
 * apart. The only measure of time is the system clock: on Cloudflare performance.now() follows it. If the clock goes back, a whole interval
 * passes first. Each time it jumps ahead, one request can come early. Muni and Caltrain both see each jump, so there is
 * room for 4 in an hour.
 */
export function keyedFeed<T>(o: KeyedFeedOptions<T>): CurrentFeed<{ timestamp: number; trips: T[] }> {
  let state: KeyedState | undefined;

  function readState(x: unknown): KeyedState | undefined {
    const s = x as Partial<KeyedState> | null | undefined;
    if (typeof s !== "object" || s === null || !Number.isFinite(s.askedAt) || !Number.isFinite(s.pausedUntil)) return undefined;
    const good = Number.isFinite(s.timestamp) && Array.isArray(s.trips) && s.trips.every(o.isPacked);
    return { askedAt: s.askedAt!, pausedUntil: s.pausedUntil!, ...(good && { timestamp: s.timestamp, trips: s.trips }) };
  }

  /** Without the trips if they are too large, since a write that fails would stop all requests. */
  async function save({ trips, timestamp, ...rest }: KeyedState): Promise<void> {
    const whole = { ...rest, timestamp, trips };
    const fits = JSON.stringify(whole).length <= MAX_STORED;
    await inTime(o.store.put(o.name, trips && fits ? whole : rest));
    if (trips && !fits) o.onProblem?.("not_stored");
  }

  let loading: Promise<KeyedState> | undefined;
  /** The state, read from storage after a restart. */
  async function load(now: number): Promise<KeyedState> {
    if (state) return state;
    loading ??= inTime(o.store.get(o.name))
      // Damaged: the last request may have been just now.
      .then((saved) => (state ??= readState(saved) ?? { askedAt: saved === undefined ? -o.interval : now, pausedUntil: 0 }))
      .finally(() => { loading = undefined; });
    return loading;
  }

  async function refresh(ctx: ProviderContext): Promise<void> {
    const { now } = ctx;
    let before: number;
    try {
      state = await load(now);
      if (now < state.askedAt) {
        // The clock went back. How long ago the last request was is not known.
        state = { ...state, askedAt: now, pausedUntil: Math.min(state.pausedUntil, now + MAX_PAUSE) };
        await save(state);
      }
      if (now - state.askedAt < o.interval || now < state.pausedUntil) return;
      const keyPausedUntil = o.keyPause ? await inTime(o.keyPause.get()) : 0;
      // One further ahead was written by a wrong clock.
      if (now < keyPausedUntil && keyPausedUntil - now <= MAX_PAUSE) return;
      before = state.askedAt;
      state = { ...state, askedAt: now };
      await save(state); // if this or the count fails, there is no request
      const hour = new Date(now * 1000).toISOString().slice(0, 13).replace(/[-T]/g, "");
      if (!(await inTime(o.store.reserve(o.name, hour, o.maxPerHour)))) {
        o.onProblem?.("quota");
        return;
      }
    } catch {
      o.onProblem?.("store_failed");
      return;
    }
    try {
      const url = `https://api.511.org/transit/tripupdates?api_key=${encodeURIComponent(o.key)}&agency=${o.agency}`;
      const feed = await fetchFeed(url, ctx, {
        timeoutMs: o.deadlineMs, maxAge: o.maxAge, maxBytes: o.maxBytes, wanted: o.wanted,
        async onReply(response) {
          if (response.status !== 429) return;
          const asked = Number(response.headers.get("Retry-After"));
          const pausedUntil = now + Math.min(MAX_PAUSE, asked > 0 ? asked : RATE_LIMITED_SECONDS);
          state = { ...state!, pausedUntil };
          await Promise.all([save(state), o.keyPause && inTime(o.keyPause.set(pausedUntil))]).catch(() => o.onProblem?.("store_failed"));
        },
      });
      state = { ...state, timestamp: feed.timestamp, trips: o.pack(feed) };
    } catch (error) {
      const problem = problemOf(error, "network_error");
      o.onProblem?.(problem);
      // Only this rider was refused and nothing was sent, so the next one may try. After any other refusal that waits for the interval too, as each try costs writes.
      if (problem === "client_share") state = { ...state, askedAt: before };
      return;
    }
    await save(state).catch(() => o.onProblem?.("not_stored"));
  }

  const run = oneAtATime(refresh, o.deadlineMs);
  return async (ctx, late) => {
    if (ctx.heldOnly) await within(load(ctx.now).then(() => {}, () => o.onProblem?.("store_failed")), o.deadlineMs * 0.6, late);
    else await run(ctx, late);
    const { timestamp, trips } = state ?? {};
    return timestamp !== undefined && trips && isWithin(timestamp, ctx.now, o.maxAge) ? { timestamp, trips: trips as T[] } : undefined;
  };
}

export interface KeyedOptions {
  /** Without a key and a store, answers come from the timetable. */
  key?: string;
  store?: SharedStore;
  keyPause?: KeyPause;
  /** An answer is given within about this time. Default 6 s. */
  deadlineMs?: number;
  onProblem?: OnProblem;
}

/** The key and store to use, or undefined. Counting in memory only would forget requests at each restart, so a key needs a store. */
export function access({ key, store, keyPause, onProblem }: KeyedOptions) {
  const trimmed = key?.trim();
  if (trimmed && !store) onProblem?.("no_store");
  return trimmed && store ? { key: trimmed, store, keyPause } : undefined;
}
