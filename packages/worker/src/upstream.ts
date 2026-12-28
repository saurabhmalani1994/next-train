/**
 * The only way out to a system's upstream: a `fetch` for its provider with a cache and limits.
 *
 * State lives in this running instance. Cloudflare may run several, so limits here are per instance.
 * (Its Cache API does nothing on *.workers.dev addresses.) A Worker may not wait on another
 * request's fetch, so requests share finished bodies and a "refreshing until" time, never promises.
 */
import { createClientLimiter } from "./clients.ts";

export interface UpstreamOptions {
  fetch: typeof fetch;
  /** Unix seconds. */
  now: () => number;
  /** How long a reply is reused without asking again, or a function giving that for a URL. */
  cacheSeconds: number | ((url: string) => number);
  /** Upstream calls allowed per minute, of any kind. */
  maxCallsPerMinute: number;
  /** The part of those that one client may cause. */
  maxCallsPerClient: number;
  timeoutMs: number;
  /** The longest Retry-After that is obeyed, so that one odd reply cannot switch a system off for hours. */
  maxPauseSeconds: number;
  /** Whether a 200 body is a real answer. One that is not counts as a failure. */
  isUsable?: (body: Uint8Array, url: string) => boolean;
  /** For a system with a key: a pause that all systems with the same key share. A refused key then pauses them too. */
  keyPause?: Pause;
  /** The largest reply that is read, if not 1 MiB, and at most 4 MiB. A larger one fails as "too_large". */
  maxReplyBytes?: number;
  /** Told of each failed call: an HTTP status, or a short reason. Never the URL, headers or body. */
  onFailure: (status: number | string) => void;
}

/** No calls are made until this time, in Unix seconds. */
export interface Pause { until: number }

/** A failed URL is left alone this long, or longer if upstream sends Retry-After, up to maxPauseSeconds. */
const FAILURE_SECONDS = 10;
const RATE_LIMITED_SECONDS = 60;
/** A refused key stays refused until the owner replaces it, which starts new instances. */
const KEY_REFUSED_SECONDS = 300;
/** While upstream is failing or being refreshed, a reply is reused for this much longer. */
const EXTRA_SECONDS = 90;
/** For one reply. PATH is 10 KB; this leaves ample room for a station board or a bus stop. */
const MAX_REPLY_BYTES = 1024 * 1024;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
/** So that one reply can neither push all others out of the cache nor be too large to be kept. */
const MAX_CACHED_REPLY_BYTES = MAX_CACHE_BYTES / 2;
/** For one that is not cached. An instance has 128 MB for everything. */
const MAX_LARGE_REPLY_BYTES = 8 * 1024 * 1024;
/** A reply this new is used even if the caller asks for a newer one, so that nobody can cause a call for each request. */
const MIN_AGE_SECONDS = 2;
const MAX_ENTRIES = 1000;
const WAIT_MS = 50;

interface Entry {
  body?: Uint8Array<ArrayBuffer>;
  /** Date and Age are kept as received, so providers can tell a cached reply's real age. */
  headers: Record<string, string>;
  at: number;
  refreshingUntil: number;
  retryAt: number;
  failure: number;
}

/** Throws for a limit that would mean none, such as NaN. */
function checkReplyLimit(bytes: number | undefined, most: number) {
  if (bytes !== undefined && !(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= most)) throw new RangeError("bad maxReplyBytes");
}

/** Why a call got no usable reply. Providers may rely on `reason`, such as "too_large", "timeout" or "network_error". */
class CallFailed extends Error {
  readonly reason: number | string;
  constructor(reason: number | string) {
    super(String(reason));
    this.reason = reason;
  }
}

/**
 * `fetch` for a provider, with a time limit, a size limit, and no redirect that could carry a key to another host.
 * Rejects with CallFailed. Resolves for any HTTP status, with the body already read.
 */
async function limitedCall(
  fetch: typeof globalThis.fetch, timeoutMs: number, maxBytes: number | undefined, input: RequestInfo | URL, init: RequestInit = {},
) {
  // Not AbortSignal.timeout, which cannot be cancelled: a timer that runs on would keep a shared object active.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
  const mayHoldKey = input instanceof Request || init.headers || init.body;
  try {
    const response = await fetch(input, { ...init, signal, ...(mayHoldKey && { redirect: "manual" as const }) });
    return { response, body: await readCapped(response, maxBytes) };
  } catch (error) {
    if (error instanceof CallFailed) throw error;
    throw new CallFailed(timeout.signal.aborted ? "timeout" : "network_error");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The same limits without a cache or budget, for a provider that has its own. `maxReplyBytes` can be up to 8 MiB.
 */
export function limitedFetch(fetch: typeof globalThis.fetch, timeoutMs: number, maxReplyBytes?: number): typeof fetch {
  checkReplyLimit(maxReplyBytes, MAX_LARGE_REPLY_BYTES);
  return async (input, init) => {
    const { response, body } = await limitedCall(fetch, timeoutMs, maxReplyBytes, input, init);
    return passedOn(response, body, Date.now() / 1000);
  };
}

/**
 * Returns the `fetch` to use for a client, which is any string that tells clients apart. `waitUntil` keeps a call going whose caller
 * no longer waits, because others may. `newerThan` asks for a reply received after that time, in Unix seconds, instead of a cached one.
 */
export function createUpstream(options: UpstreamOptions): (client: string, waitUntil?: (work: Promise<unknown>) => void, newerThan?: number) => typeof fetch {
  const { now, cacheSeconds, maxCallsPerMinute, maxCallsPerClient, timeoutMs, maxPauseSeconds, isUsable = () => true } = options;
  checkReplyLimit(options.maxReplyBytes, MAX_CACHED_REPLY_BYTES);
  const withinShare = createClientLimiter(maxCallsPerClient, now);
  const entries = new Map<string, Entry>();
  let windowStart = -Infinity;
  let calls = 0;
  const pause = options.keyPause ?? { until: 0 };

  /** Counts a call about to be made, or says why it may not be. */
  function refusal(client: string): string | undefined {
    if (now() < pause.until) return "paused";
    if (now() - windowStart >= 60) [windowStart, calls] = [now(), 0];
    if (calls >= maxCallsPerMinute) return "over_budget";
    if (!withinShare(client)) return "over_client_share";
    calls++;
    return undefined;
  }

  async function call(input: RequestInfo | URL, init: RequestInit) {
    const result = await limitedCall(options.fetch, timeoutMs, options.maxReplyBytes, input, init);
    const { status } = result.response;
    const isKeyRefused = options.keyPause !== undefined && (status === 401 || status === 403);
    if (status === 429 || isKeyRefused) {
      // This is about the key or address, so it holds for every URL. A later reply never shortens it.
      const seconds = isKeyRefused ? KEY_REFUSED_SECONDS : (retryAfterSeconds(result.response, now()) ?? RATE_LIMITED_SECONDS);
      pause.until = Math.max(pause.until, now() + Math.min(seconds, maxPauseSeconds));
    }
    return result;
  }

  /** Bounds memory: first the entries that only remember a failure, then the oldest replies. */
  function evict() {
    let bytes = 0;
    for (const entry of entries.values()) bytes += entry.body?.length ?? 0;
    for (const hasBody of [false, true]) {
      // A refreshed entry is moved to the end, so the oldest come first.
      for (const [url, entry] of entries) {
        if (bytes <= MAX_CACHE_BYTES && entries.size <= MAX_ENTRIES) return;
        if (now() < entry.refreshingUntil || (entry.body !== undefined) !== hasBody) continue;
        entries.delete(url);
        bytes -= entry.body?.length ?? 0;
      }
    }
  }

  /** The previous reply if it is recent enough, or else an empty one with this status. */
  function previousOr(status: number, entry: Entry | undefined, lifetime: number): Response {
    return entry?.body && now() - entry.at <= lifetime + EXTRA_SECONDS ? cached(entry) : new Response(null, { status });
  }

  async function cachedGet(url: string, { signal, ...init }: RequestInit, client: string, waitUntil: (work: Promise<unknown>) => void, newerThan: number): Promise<Response> {
    const lifetime = typeof cacheSeconds === "number" ? cacheSeconds : cacheSeconds(url);
    for (let waited = 0; ; waited += WAIT_MS) {
      const entry = entries.get(url);
      if (!entry) break;
      const t = now();
      const isUnwanted = entry.at <= newerThan && t - entry.at >= MIN_AGE_SECONDS;
      const reusable = entry.body !== undefined && t - entry.at <= lifetime + EXTRA_SECONDS && !isUnwanted;
      if (reusable && t - entry.at < lifetime) return cached(entry);
      const refreshing = t < entry.refreshingUntil;
      if (!refreshing && t >= entry.retryAt) break;
      if (reusable) return cached(entry);
      // Nothing to show yet: wait for the request that is fetching it.
      if (!refreshing || waited >= timeoutMs || signal?.aborted) return previousOr(entry.failure, entry, lifetime);
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }

    // A refused call leaves no trace, so it cannot push out replies or hold the URL back later.
    const refused = refusal(client);
    const previous = entries.get(url);
    if (refused) {
      if (refused !== "paused") options.onFailure(refused);
      return previousOr(503, previous, lifetime);
    }

    const work = refresh(url, init, lifetime, previous);
    waitUntil(work);
    // The caller's own time limit ends its wait, not the call: others may be waiting, and the reply is worth keeping.
    if (!signal) return work;
    const givenUp = new Promise<Response>((resolve) => {
      const giveUp = () => resolve(previousOr(503, previous, lifetime));
      if (signal.aborted) giveUp();
      else signal.addEventListener("abort", giveUp, { once: true });
    });
    return Promise.race([work, givenUp]);
  }

  /** Makes the call. Never rejects. */
  async function refresh(url: string, init: RequestInit, lifetime: number, previous: Entry | undefined): Promise<Response> {
    const entry: Entry = previous ?? { headers: {}, at: -Infinity, refreshingUntil: 0, retryAt: 0, failure: 503 };
    entries.delete(url);
    entries.set(url, entry);
    // A time, not a flag: Cloudflare can cancel this request before it finishes.
    entry.refreshingUntil = now() + timeoutMs / 1000 + 1;
    let retryAfter = 0;
    try {
      const { response, body } = await call(url, init);
      if (!response.ok) {
        retryAfter = retryAfterSeconds(response, now()) ?? 0;
        throw new CallFailed(response.status);
      }
      if (!isUsable(body, url)) throw new CallFailed("unusable");
      entry.body = body;
      entry.at = now();
      entry.headers = keptHeaders(response, entry.at);
      return cached(entry);
    } catch (error) {
      const reason = error instanceof CallFailed ? error.reason : "error";
      options.onFailure(reason);
      entry.retryAt = now() + Math.max(FAILURE_SECONDS, Math.min(retryAfter, maxPauseSeconds));
      // Statuses below 400, such as an unfollowed redirect, are failures here.
      entry.failure = typeof reason === "number" && reason >= 400 ? reason : 503;
      return previousOr(entry.failure, entry, lifetime);
    } finally {
      entry.refreshingUntil = 0;
      evict();
    }
  }

  return (client, waitUntil = () => {}, newerThan = -Infinity) => async (input, init = {}) => {
    const method = (input instanceof Request ? input.method : init.method) ?? "GET";
    if (method === "GET" && !(input instanceof Request)) return cachedGet(String(input), init, client, waitUntil, newerThan);
    // Not cached, because the answer may depend on the body, but held to the same limits.
    const refused = refusal(client);
    try {
      if (refused) throw new CallFailed(refused);
      const { response, body } = await call(input, init);
      if (!response.ok) options.onFailure(response.status);
      return passedOn(response, body, now());
    } catch (error) {
      const reason = error instanceof CallFailed ? error.reason : "error";
      if (reason !== "paused") options.onFailure(reason);
      return new Response(null, { status: 503 });
    }
  };
}

const passedOn = (response: Response, body: Uint8Array<ArrayBuffer>, at: number) =>
  new Response(body.length ? body : null, { status: response.status, headers: keptHeaders(response, at) });

/** Not all headers: some, such as Content-Encoding, no longer describe a body that has been read. */
function keptHeaders({ headers }: Response, at: number): Record<string, string> {
  const age = headers.get("Age");
  const retryAfter = headers.get("Retry-After");
  return {
    Date: headers.get("Date") ?? new Date(at * 1000).toUTCString(),
    "Content-Type": headers.get("Content-Type") ?? "application/octet-stream",
    ...(age && { Age: age }),
    ...(retryAfter && { "Retry-After": retryAfter }),
  };
}

/** Received-At is when this Worker got it, in Unix milliseconds, rounded up so that asking for a newer one never returns the same. */
const cached = (entry: Entry) => new Response(entry.body!, { headers: { ...entry.headers, "Received-At": String(Math.ceil(entry.at * 1000)) } });

async function readCapped(response: Response, maxBytes = MAX_REPLY_BYTES): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.length;
      if (size > maxBytes) {
        reader.cancel().catch(() => {});
        throw new CallFailed("too_large");
      }
      chunks.push(part.value);
    }
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return body;
}

/** Retry-After is a number of seconds or a date. */
function retryAfterSeconds({ headers }: Response, now: number): number | undefined {
  const value = headers.get("Retry-After");
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value) ? Number(value) : Date.parse(value) / 1000 - now;
  return seconds > 0 ? seconds : undefined;
}
