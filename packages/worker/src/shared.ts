/**
 * Runs a provider in one Durable Object, for a system whose key has limits that all riders share.
 * Ordinary Worker instances each have their own memory, so they cannot count together or share a login.
 *
 * Each system has its own object, except that systems with the same `keyName` share one. One is created on first use, so unused systems
 * cost nothing.
 */
import {
  createBartProvider, createCaltrainProvider, createMuniProvider, httpTimetable as bayAreaTimetable, MUNI_MAX_BYTES, type HeldOnly, type KeyPause,
} from "@train-time/bayarea/live";
import { httpTimetable } from "@train-time/njt";
import { createNjtLiveProvider } from "@train-time/njt/live";
import type { Provider, ProviderContext, Region, Station, StationResult, System } from "@train-time/shared";
import type { Env } from "./systems.ts";
import { networkKey } from "./clients.ts";
import { createReport, warn } from "./log.ts";
import { limitedFetch } from "./upstream.ts";

/** The parts of Cloudflare's types used here. */
export interface ObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string, init: RequestInit): Promise<Response> };
}
export interface ObjectStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

export interface SharedStore extends ObjectStorage {
  /**
   * Counts one use of an allowance other than calls, such as logins, and says whether it was still within `max` for this `period`.
   * A period is a day ("20261227") or an hour ("2026122717"), in the zone where the allowance resets. The two are counted apart.
   * A use is saved before this resolves, so neither simultaneous requests nor a restart can go over.
   * Rejects if it cannot be saved or an argument is wrong: do not go ahead then.
   */
  reserve(kind: string, period: string, max: number): Promise<boolean>;
  /**
   * The calls that the key has made today, for a provider that spreads them over the day. After a restart it can be up to twice as many,
   * never fewer, as they are saved ahead. Rejects if storage cannot be read.
   */
  callsToday(): Promise<number>;
  /**
   * For logins only, after `reserve` allowed one. It counts for the key like `ctx.fetch`, but not for the rider: a login serves
   * everyone, and a rider without calls left must not use one up without making it.
   */
  loginFetch: typeof fetch;
  /**
   * Not counted: only for downloading files that are not the operator's, such as the app's own timetable. Never send a key with it.
   * Requests for a file that is already being downloaded share that download, which ends after 15 seconds or 1 MiB.
   */
  plainFetch: typeof fetch;
  /** Only with a `keyName`: a time until which no system with this key may call, in Unix seconds, or 0. Setting an earlier one changes nothing. */
  keyPause?: KeyPause;
}

/**
 * Builds a provider inside its object. Called once, so it may keep state and share work between requests.
 * `report` logs what went wrong. Never give it a key, a URL or a reply.
 */
export type CreateShared = (env: Env, store: SharedStore, report: (status: string) => void) => Provider;

export interface SharedSettings {
  create: CreateShared;
  /**
   * For systems that use the same key: a name for it. They then run in one object and share `store.keyPause`. Everything else is kept apart,
   * also the counts, so their limits together must stay below the operator's.
   */
  keyName?: string;
  /** Calls a day with the key, for everyone. Stay below the operator's limit, as calls near midnight can count for either day. */
  maxDailyCalls: number;
  /** The part of those that one client may cause. With "all", clients are not counted, which saves a write for each call. */
  maxDailyCallsPerClient: number | "all";
  /** The largest reply that is read, if not 1 MiB. For a larger one `ctx.fetch` rejects with the reason "too_large". At most 8 MiB. */
  maxReplyBytes?: number;
  /** Where the key's day starts at midnight, such as "America/New_York". */
  timeZone: string;
}

/**
 * Why `ctx.fetch` did not make a call. Nothing was sent, so this is not a failure of the operator: a provider must not cache it,
 * count it or pause for it. After "client_share", other riders can still make the same call.
 * Providers in other packages recognise it by its name.
 */
export class CallRefused extends Error {
  override readonly name = "CallRefused";
  readonly reason: "client_share" | "daily_limit" | "not_counted";
  constructor(reason: CallRefused["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

/** Ends each upstream call made inside an object, in case the provider sets no limit itself. */
const CALL_TIMEOUT_MS = 6_000;
const FILE_TIMEOUT_MS = 15_000;
/** The largest timetable file is 10 KB. Each rider who waits for one gets a copy. */
const MAX_FILE_BYTES = 1024 * 1024;
/** So that one storage call that hangs cannot hold up all later ones. */
const STORAGE_TIMEOUT_MS = 2_000;
const DAY_SECONDS = 86_400;
/** A pause further ahead than this was written by a wrong clock. */
const MAX_KEY_PAUSE_SECONDS = 3_600;
/**
 * Calls are saved ahead in blocks, because the free plan allows 100,000 writes a day. The rest of a block is lost when the object restarts,
 * which it does after every quiet spell, so blocks start at one (see createCounter) and stay smaller for a small allowance.
 */
const blockOf = (calls: number) => Math.min(10, Math.max(1, Math.floor(calls)));

/**
 * A client's first call of the day is saved until the key has made this many. After that it no longer is, as a crowd of clients with one
 * call each would cost a write each. A client that is saved already goes on being counted in full.
 */
const FIRST_CALLS_SAVED = 10_000;

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

function withTimeLimits(storage: ObjectStorage): ObjectStorage {
  const limited = async <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("storage timeout")), STORAGE_TIMEOUT_MS); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  };
  return { get: (key) => limited(storage.get(key)), put: (key, value) => limited(storage.put(key, value)) };
}

/** For systems that share an object, so that they cannot read or overwrite what another one saved. */
const withPrefix = (storage: ObjectStorage, prefix: string): ObjectStorage =>
  ({ get: (key) => storage.get(`${prefix}:${key}`), put: (key, value) => storage.put(`${prefix}:${key}`, value) });

/** Memory decides, as all systems with the key are in one object. Storage is read once, for a pause that a restart would forget. */
function createKeyPause(storage: ObjectStorage, now: () => number): KeyPause {
  let until = 0;
  let loading: Promise<void> | undefined;
  /** Never shortens a pause. */
  const extend = (time: unknown) => {
    if (until > now() + MAX_KEY_PAUSE_SECONDS) until = 0;
    if (Number.isFinite(time) && (time as number) <= now() + MAX_KEY_PAUSE_SECONDS) until = Math.max(until, time as number);
  };
  const load = () => (loading ??= storage.get("key pause").then(extend).catch((error) => { loading = undefined; throw error; }));
  return {
    async get() {
      await load();
      return until;
    },
    async set(time) {
      extend(time); // at once, for a request that is about to be made
      await load();
      await storage.put("key pause", until);
    },
  };
}

/** Inside an object, one request may wait for the work of another. So many riders at once after a start cost one download of each file. */
function shareDownloads(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  const limited = limitedFetch(fetch, FILE_TIMEOUT_MS, MAX_FILE_BYTES);
  const running = new Map<string, Promise<{ status: number; body: ArrayBuffer }>>();
  return async (input, { signal, ...init } = {}) => {
    signal?.throwIfAborted();
    const { url, method } = new Request(input, init);
    if (method !== "GET") throw new TypeError("only for downloads");
    let download = running.get(url);
    if (!download) {
      // Without the caller's signal, as others may come to wait for it too.
      download = limited(url, init)
        .then(async (response) => ({ status: response.status, body: await response.arrayBuffer() }))
        .finally(() => running.delete(url));
      running.set(url, download);
    }
    const { status, body } = await untilAborted(download, signal);
    return new Response(body.byteLength ? body : null, { status });
  };
}

/** A caller that gives up stops waiting, without ending the work for others. */
async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal!.reason);
    signal?.addEventListener("abort", stop, { once: true });
  });
  return Promise.race([work, aborted]).finally(() => signal?.removeEventListener("abort", stop));
}

/** Throws unless this is a real day or hour near the present. One far ahead, once saved, would block all periods before it. */
function checkPeriod(period: string, now: number) {
  const [, day, hour = "00"] = /^(\d{8})(\d{2})?$/.exec(period) ?? [];
  const start = day ? Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T${hour}:00:00Z`) / 1000 : NaN;
  if (!(start - now <= DAY_SECONDS && now - start <= 2 * DAY_SECONDS)) throw new RangeError("bad period");
}

interface CounterOptions {
  /** The most uses that are saved at a time. */
  block?: number;
  /** The first uses of a period that are only saved together with the next one. */
  unsaved?: number;
  /** Counts a use for a past period in the present one, instead of refusing it. */
  countsLate?: boolean;
}

/**
 * Counts one allowance per period, and says whether a use is within `max`. Memory decides, as only one object exists for a system;
 * storage is read once per period, for what an earlier run of the object used. So a write that lands late cannot undo a count.
 */
function createCounter(storage: ObjectStorage, key: string, { block = 1, unsaved = 0, countsLate = false }: CounterOptions = {}) {
  let period = "";
  let used = 0;
  /** What storage holds: never less than `used`, apart from the unsaved ones. */
  let saved = 0;
  /** Uses since the object started. */
  let made = 0;
  let pending: Promise<void> | undefined;

  /** The answer, or undefined if storage must be read or written first. */
  function decide(wanted: string, max: number): boolean | undefined {
    if (wanted > period) return undefined;
    // Only forwards: a clock that jumps back must not hand out a second allowance.
    if ((wanted < period && !countsLate) || used >= max) return false;
    if (used + 1 > Math.max(saved, unsaved)) return undefined;
    used++;
    made++;
    return true;
  }

  async function prepare(wanted: string, max: number): Promise<void> {
    if (wanted <= period) {
      // No more ahead than this run has used, so that restarts can at most double the count.
      const next = Math.min(max, used + Math.min(block, Math.max(1, made)));
      await storage.put(key, { period, used: next });
      saved = next;
      return;
    }
    const old = (await storage.get(key)) as { period: string; used: number } | undefined;
    const isDamaged = old != null && !(typeof old.period === "string" && isCount(old.used));
    // How much was used is then unknown. Assume all of it, for this period only.
    if (isDamaged) await storage.put(key, { period: wanted, used: max });
    [period, used] = isDamaged ? [wanted, max] : old && old.period >= wanted ? [old.period, old.used] : [wanted, 0];
    saved = used;
  }

  /** Everyone waits for the same storage call, and if it fails, fails with it. */
  const prepared = (wanted: string, max: number) => (pending ??= prepare(wanted, max).finally(() => (pending = undefined)));
  /** Whether nothing is left. Reads storage if this run has not yet, but never writes a count. */
  async function isUsedUp(wanted: string, max: number): Promise<boolean> {
    while (wanted > period) await prepared(wanted, max);
    return used >= max;
  }
  async function take(wanted: string, max: number): Promise<boolean> {
    for (;;) {
      const answer = decide(wanted, max);
      if (answer !== undefined) return answer;
      await prepared(wanted, max);
    }
  }
  return { take, isUsedUp, used: () => used };
}
type Counter = ReturnType<typeof createCounter>;

const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

/**
 * One of 65,536 numbers for a client. The address cannot be worked out from it, and at most this many entries are ever saved: each is
 * overwritten on a later day. Two clients with the same number share one share, but the secret stops anyone from choosing to.
 */
function createClientNumbers(storage: ObjectStorage) {
  let secret: Promise<string> | undefined;
  async function getSecret(): Promise<string> {
    const old = await storage.get("client secret");
    if (typeof old === "string" && old.length === 32) return old;
    const made = hex(crypto.getRandomValues(new Uint8Array(16)));
    await storage.put("client secret", made);
    return made;
  }
  return async (client: string): Promise<number> => {
    secret ??= getSecret();
    const mixed = await secret.catch((error) => { secret = undefined; throw error; });
    return new DataView(await sha256(`${mixed} ${client}`)).getUint16(0);
  };
}

/** Counts every call before it is made: for the client that causes it, and for the key. */
function createCalls(storage: ObjectStorage, { maxDailyCalls, maxDailyCallsPerClient, timeZone }: SharedSettings, now: () => number) {
  if (!isCount(maxDailyCalls) || !(maxDailyCallsPerClient === "all" || isCount(maxDailyCallsPerClient))) throw new RangeError("bad daily limit");
  const dates = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  // A call that waited for storage over midnight is made on the new day.
  const key = createCounter(storage, "calls", { block: blockOf(maxDailyCalls / 1000), countsLate: true });
  const today = () => dates.format(now() * 1000).replaceAll("-", "");
  const numberOf = createClientNumbers(storage);
  let clientsDay = "";
  let clients = new Map<number, Counter>();

  function shareOf(number: number, day: string): Counter {
    // To free memory: each counter starts again by itself on a new day.
    if (day > clientsDay) [clientsDay, clients] = [day, new Map()];
    let share = clients.get(number);
    if (!share) {
      const unsaved = key.used() < FIRST_CALLS_SAVED ? 0 : 1;
      const block = blockOf(Number(maxDailyCallsPerClient) / 100);
      clients.set(number, (share = createCounter(storage, `client:${number}`, { block, unsaved, countsLate: true })));
    }
    return share;
  }

  /**
   * Whether widgets may still cause calls. The last third of the key's day and the second half of each client's are kept for the app, so a widget is refused first
   * and cannot starve it. Riders then get boards that are already held, or the timetable.
   */
  async function hasForWidgets(client: string | undefined, day: string): Promise<boolean> {
    if (await key.isUsedUp(day, Math.floor(maxDailyCalls * WIDGETS_KEY_SHARE))) return false;
    if (client === undefined || maxDailyCallsPerClient === "all") return true;
    return !(await shareOf(await numberOf(client), day).isUsedUp(day, Math.floor(maxDailyCallsPerClient * WIDGETS_CLIENT_SHARE)));
  }

  /** Resolves if a call may be made now, and rejects with CallRefused if not. */
  async function allow(client?: string, forWidget = false): Promise<void> {
    const day = today();
    const counted = (work: Promise<boolean>) => work.catch(() => { throw new CallRefused("not_counted"); });
    // Without this, refused calls would go on using shares, and saving those costs writes.
    if (await counted(key.isUsedUp(day, maxDailyCalls))) throw new CallRefused("daily_limit");
    // For the providers this is a client without calls left: it says nothing about the operator or about others who wait.
    if (forWidget && !(await counted(hasForWidgets(client, day)))) throw new CallRefused("client_share");
    // The client first, so that one without calls left takes none from the key.
    if (client !== undefined && maxDailyCallsPerClient !== "all"
      && !(await counted(numberOf(client).then((number) => shareOf(number, day).take(day, maxDailyCallsPerClient))))) throw new CallRefused("client_share");
    if (!(await counted(key.take(day, maxDailyCalls)))) throw new CallRefused("daily_limit");
  }
  async function callsToday(): Promise<number> {
    await key.isUsedUp(today(), maxDailyCalls); // reads storage first if needed
    return key.used();
  }
  /** Whether a widget may cause a call now. If that cannot be read, it may not. */
  const mayWidgetCall = (client: string) => hasForWidgets(client, today()).catch(() => false);
  return { allow, numberOf, callsToday, mayWidgetCall };
}

/** Bay Area timetables are read from the app's site, not through ctx.fetch, which would count these files as calls to the agency. */
const bayArea = (env: Env, store: SharedStore) => bayAreaTimetable(env.BAYAREA_TIMETABLE_URL!, 2_500, store.plainFetch);

/** Systems that run in an object. Each is off until createSystems finds all its settings. */
export const SHARED: Partial<Record<System, SharedSettings>> = {
  njt: {
    create: (env, store, report) => createNjtLiveProvider({
      username: env.NJT_USERNAME,
      password: env.NJT_PASSWORD,
      store,
      // Not through ctx.fetch, which would count these files as calls to NJ Transit.
      load: httpTimetable(env.TIMETABLE_URL!, 15_000, store.plainFetch),
      onProblem: (problem) => report(problem),
    }),
    // NJ Transit allows 40,000. This many keep the worst day below the 100,000 writes of the free plan, see the README.
    // The provider spreads the same number over the day (`dailyCalls` in packages/njt/src/rail-data.ts): change both.
    maxDailyCalls: 30_000,
    maxDailyCallsPerClient: 3_000,
    timeZone: "America/New_York",
  },
  /*
   * In the Bay Area one call serves all riders, so clients are not counted: a share would only stop calls that everybody waits for. Each provider
   * keeps its calls apart: 30 s for BART, 120 s for Muni, 180 s for Caltrain. So a day of 25 hours has at most 3,000, 750 and 500. Restarts can
   * double what is counted, so the limits are a little over twice that.
   */
  bart: {
    create: (env, store, report) => createBartProvider({ store, load: bayArea(env, store), onProblem: (problem) => report(String(problem)) }),
    maxDailyCalls: 6_200,
    maxDailyCallsPerClient: "all",
    timeZone: "America/Los_Angeles",
  },
  // 511.org allows 60 calls an hour with a key. The providers make at most 31 and 21 in any 60 minutes.
  muni: {
    keyName: "511",
    create: (env, store, report) => createMuniProvider({
      // Widgets use this object without live times too, so the switch must hold here as well.
      key: env.MUNI_LIVE === "on" ? env.API_511_KEY : undefined, store, keyPause: store.keyPause, load: bayArea(env, store), onProblem: (problem) => report(String(problem)),
    }),
    maxDailyCalls: 1_600,
    maxDailyCallsPerClient: "all",
    maxReplyBytes: MUNI_MAX_BYTES,
    timeZone: "America/Los_Angeles",
  },
  caltrain: {
    keyName: "511",
    create: (env, store, report) => createCaltrainProvider({
      key: env.API_511_KEY, store, keyPause: store.keyPause, load: bayArea(env, store), onProblem: (problem) => report(String(problem)),
    }),
    maxDailyCalls: 1_100,
    maxDailyCallsPerClient: "all",
    timeZone: "America/Los_Angeles",
  },
};

/** How much of a key's and of a client's day widgets may use. See hasForWidgets. */
const WIDGETS_KEY_SHARE = 2 / 3;
const WIDGETS_CLIENT_SHARE = 1 / 2;

/** The name of a system's object. */
const objectName = (system: System, settings: SharedSettings | undefined) => (settings?.keyName ? `key:${settings.keyName}` : system);

/** What objects know a client by: not the address itself, which they do not need. Takes a clientKey. */
const hashOf = async (client: string) => hex(await sha256(networkKey(client)));

/**
 * The provider that passes the question on to the system's object. `client` is a clientKey, or with `forWidget` already its hash, as that is all that the object
 * which makes boards has. So a person's app and widget count as one client.
 */
export function sharedProvider(system: System, namespace: ObjectNamespace, client: string, systems = SHARED, forWidget = false): Provider {
  return {
    system,
    async departures(stations) {
      const object = namespace.get(namespace.idFromName(objectName(system, systems[system])));
      const body = JSON.stringify({ client: forWidget ? client : await hashOf(client), stations, ...(forWidget && { forWidget }) });
      const response = await object.fetch(`https://object/${system}`, { method: "POST", body });
      // An error reply has no list, so this or the caller throws and the system is unavailable.
      return (await response.json()) as StationResult[];
    },
  };
}

const BOARDS = "/boards";
/** Has a region's object make a board. It gets only a hash of the client's address. */
export async function askForBoard(namespace: ObjectNamespace, region: Region, query: URLSearchParams, client: string): Promise<Response> {
  const object = namespace.get(namespace.idFromName(`boards:${region}`));
  return object.fetch(`https://object${BOARDS}?${query}`, { method: "POST", body: await hashOf(client) });
}
/** Makes the answerer of boards, with memory of its own. */
export type CreateBoards = () => (url: URL, env: Env, client: string) => Promise<Response>;

export function createSharedObject(systems: typeof SHARED, fetch: typeof globalThis.fetch, now = () => Date.now() / 1000, log = warn, createBoards?: CreateBoards) {
  const report = createReport(log, now);
  function start(system: System, settings: SharedSettings, env: Env, wholeStorage: ObjectStorage, keyPause: KeyPause) {
    const storage = settings.keyName ? withPrefix(wholeStorage, system) : wholeStorage;
    const limited = limitedFetch(fetch, CALL_TIMEOUT_MS, settings.maxReplyBytes);
    const calls = createCalls(storage, settings, now);
    const fetchFor = (client?: string, forWidget = false): typeof globalThis.fetch => async (input, init) => {
      // A caller that has already given up uses no call. Except for this, nothing of `init` may be read before the call is counted: NJ Transit's
      // provider gives a getter for its signal, and starts its time limit when that is first read. So a getter is left alone.
      const signal: unknown = init && Object.getOwnPropertyDescriptor(init, "signal")?.value;
      if (signal instanceof AbortSignal) signal.throwIfAborted();
      await calls.allow(client, forWidget);
      return limited(input, init);
    };
    const counters = new Map<string, Counter>();
    const store: SharedStore = {
      ...storage,
      callsToday: calls.callsToday,
      loginFetch: fetchFor(),
      plainFetch: shareDownloads(fetch),
      ...(settings.keyName && { keyPause }),
      async reserve(kind, period, max) {
        if (!isCount(max)) throw new RangeError("bad max");
        checkPeriod(period, now());
        const key = `reserved:${kind}:${period.length === 8 ? "day" : "hour"}`;
        let counter = counters.get(key);
        if (!counter) counters.set(key, (counter = createCounter(storage, key)));
        return counter.take(period, max);
      },
    };
    return { provider: settings.create(env, store, (status) => report(system, status)), fetchFor, numberOf: calls.numberOf, mayWidgetCall: calls.mayWidgetCall };
  }

  return class SharedSystem {
    readonly #storage: ObjectStorage;
    readonly #env: Env;
    readonly #keyPause: KeyPause;
    readonly #running = new Map<System, ReturnType<typeof start>>();
    #boards: ReturnType<CreateBoards> | undefined;

    constructor(state: { storage: ObjectStorage }, env: Env) {
      this.#storage = withTimeLimits(state.storage);
      this.#keyPause = createKeyPause(this.#storage, now);
      this.#env = env;
    }

    /** Only reachable from this Worker, never from the internet. */
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === BOARDS && createBoards) return (this.#boards ??= createBoards())(url, this.#env, await request.text());
      const system = url.pathname.slice(1) as System;
      const settings = systems[system];
      if (!settings) return new Response(null, { status: 404 });
      let running = this.#running.get(system);
      if (!running) this.#running.set(system, (running = start(system, settings, this.#env, this.#storage, this.#keyPause)));
      const { provider, fetchFor, numberOf, mayWidgetCall } = running;
      const { client, stations, forWidget } = (await request.json()) as { client: string; stations: Station[]; forWidget?: boolean };
      // Left out if the secret cannot be read: boards already held can still be given.
      const number = await numberOf(client).catch(() => undefined);
      const ctx: ProviderContext & HeldOnly = {
        fetch: fetchFor(client, forWidget),
        // Known before a provider notes that it is about to ask. Otherwise it would hold back the app's own requests for a while.
        ...(forWidget && !(await mayWidgetCall(client)) && { heldOnly: true as const }),
        ...(number !== undefined && { client: String(number) }),
        now: Math.floor(now()),
        stationName: (id) => stations.find((station) => station.id === id)?.name,
      };
      return Response.json(await provider.departures(stations, ctx));
    }
  };
}
