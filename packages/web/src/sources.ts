/** Where departures come from. One DepartureSource per system; a missing one is "not connected". */
import { IGNORE_SECONDS } from "./clock.ts";
import {
  MAX_STATIONS_PER_REQUEST,
  type DeparturesResponse,
  type Provider,
  type Station, type StationId,
  type StationResult,
  type System,
} from "@train-time/shared";

export interface DepartureSource {
  /**
   * One result per station, in order. Upstream trouble for a station is an error result;
   * rejects with SourceError when nothing could be asked at all.
   */
  departures(stations: readonly Station[]): Promise<SourceResponse>;
  /** The part of this source that answers from the phone, for topping a list up without the network. */
  local?: DepartureSource;
}

export interface SourceResponse extends DeparturesResponse {
  /** Stations answered from a timetable on the phone, which knows of no delays or cancellations. */
  timetableOnly?: ReadonlySet<Station["id"]>;
  /** Looks wider, for trains rerouted here, reusing what this answer already loaded. */
  more?: () => Promise<SourceResponse>;
  /** The server could not answer and something on the phone did: ask it less often. */
  failed?: boolean;
  /** Unix seconds: when a server of ours received the oldest of the files behind this answer. */
  receivedAt?: number;
  /** The answer waited in a cache on its way, so nothing in it says what time it is now. */
  untimed?: boolean;
  /** Seconds a server asked us to wait (a 429 with Retry-After). */
  retryAfter?: number;
  /** A slower, better answer still on its way; undefined if it comes to nothing. */
  later?: Promise<SourceResponse | undefined>;
}

/**
 * A timetable that has run out fails where it has no trains left, which would read as an operator not answering.
 * `until` is when it ran out, once its index has been read.
 */
export function sayingEnded(local: DepartureSource, until: () => number | undefined, now: () => number): DepartureSource {
  return {
    async departures(stations) {
      const response = await local.departures(stations);
      const end = until();
      if (end === undefined || now() < end) return response;
      return {
        ...response,
        results: response.results.map((r) =>
          r.status === "error" && r.error === "upstream_unavailable" ? { stationId: r.stationId, status: "ok", feedUpdatedAt: end, departures: [], coveredUntil: end } : r,
        ),
      };
    },
  };
}

/** A source that is made anew when `version` changes, so that nothing it read before is mixed with what it reads now. */
export function renewed(version: () => number, make: () => DepartureSource): DepartureSource {
  let made = version();
  let source = make();
  return {
    departures(stations) {
      if (made !== version()) {
        made = version();
        source = make();
      }
      return source.departures(stations);
    },
  };
}

/** Answers from a timetable on the phone. */
export function timetableSource(local: DepartureSource): DepartureSource {
  const source: DepartureSource = {
    async departures(stations) {
      const response = await local.departures(stations);
      return { ...response, timetableOnly: new Set(stations.map((s) => s.id)) };
    },
  };
  source.local = source;
  return source;
}

/**
 * Asks `first`; whatever it cannot answer comes from the timetable on the phone. If it is slow, the
 * timetable is shown meanwhile and its answer follows as `later`.
 */
export function withTimetableFallback(first: DepartureSource, local: DepartureSource, slowMs = 2500): DepartureSource {
  const timetable = timetableSource(local);
  /** The server has no access to this operator: not an outage, so it is not asked again this visit. */
  let unconfigured = false;

  async function fill(stations: readonly Station[], response: SourceResponse | undefined, failure: unknown): Promise<SourceResponse> {
    unconfigured ||= !!response?.results.length && response.results.every((r) => r.status === "error" && r.error === "not_configured");
    const answered = new Map(response?.results.filter((r) => r.status !== "error").map((r) => [r.stationId, r]));
    const missing = stations.filter((s) => !answered.has(s.id));
    if (!missing.length) return response!;
    const backup = await timetable.departures(missing);
    const found = new Map(backup.results.map((r) => [r.stationId, r]));
    const results = stations.map((s) => answered.get(s.id) ?? found.get(s.id)!);
    // Neither could answer: report why the first one could not.
    if (failure && results.every((r) => r.status === "error")) throw failure;
    // The timetable answering does not mean the server did.
    const failed = !unconfigured && !answered.size;
    const retryAfter = failure instanceof SourceError ? failure.retryAfter : response?.retryAfter;
    return {
      generatedAt: response?.generatedAt ?? backup.generatedAt,
      results,
      timetableOnly: new Set(missing.map((s) => s.id)),
      ...(failed && { failed }),
      ...(retryAfter !== undefined && { retryAfter }),
    };
  }

  return {
    local: timetable,
    async departures(stations) {
      if (unconfigured) return timetable.departures(stations);
      const asked = first.departures(stations).then(
        (response) => ({ response, failure: undefined as unknown }),
        (failure: unknown) => ({ response: undefined, failure }),
      );
      let stop = () => {};
      const patience = new Promise<undefined>((resolve) => {
        const timer = setTimeout(resolve, slowMs);
        stop = () => clearTimeout(timer);
      });
      const soon = await Promise.race([asked, patience]);
      stop();
      if (soon) return fill(stations, soon.response, soon.failure);
      const meanwhile = await timetable.departures(stations).catch(() => undefined);
      if (!meanwhile?.results.some((r) => r.status === "ok")) {
        const { response, failure } = await asked;
        return fill(stations, response, failure);
      }
      return {
        ...meanwhile,
        later: asked.then(({ response, failure }) => fill(stations, response, failure).catch(() => undefined)),
      };
    },
  };
}

export type Sources = Partial<Record<System, DepartureSource>>;

export type SourceErrorKind = "offline" | "timeout" | "unreachable" | "clock";

export class SourceError extends Error {
  kind: SourceErrorKind;
  retryAfter?: number;
  constructor(kind: SourceErrorKind, message: string = kind) {
    super(message);
    this.name = "SourceError";
    this.kind = kind;
  }
}

/** How long a 429 asks us to stay away. */
const askedWait = (response: Response): number | undefined =>
  response.status === 429 ? Number(response.headers.get("retry-after")) || undefined : undefined;

/** The phone and the site further apart than this may explain feeds that all look wrong. */
const CLOCK_DOUBT_SECONDS = 120;

/** Runs a browser-side Provider (the subway) as a source, with a time limit. */
export function providerSource(
  provider: Provider,
  options: {
    stationName: (id: Station["id"]) => string | undefined;
    fetch?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
    /** Live feeds must not be cached; a timetable may be. */
    cache?: RequestCache;
    /** Offer a second, wider look for rerouted trains (SourceResponse.more). */
    reroutes?: boolean;
    /** The time by another source, asked for only when every station failed. */
    otherTime?: () => Promise<number | undefined>;
    /** How our own server last did, where the files come through it. */
    server?: () => { down: boolean; held: boolean };
  },
): DepartureSource {
  const { timeoutMs = 10_000, now = () => Math.floor(Date.now() / 1000) } = options;
  const base = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  /** Stations that have had an answer: what is asked for them again is a refresh, not a first load. */
  const answered = new Set<StationId>();
  return {
    async departures(stations) {
      // Feeds already read for this answer are not downloaded again by the wider look.
      const loadedFeeds = new Map<string, Promise<Response>>();
      let shift = 0;
      let retryAfter: number | undefined;
      /** The relay dates each feed with when it got it. The earliest, so lateness is never overstated. */
      let receivedAt: number | undefined;
      /** A request took too long: nothing more is asked, and that is what gets reported. */
      let hung = false;
      const ask = async (allFeeds: boolean): Promise<SourceResponse> => {
        const signal = AbortSignal.timeout(timeoutMs);
        const limited: typeof fetch = async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          let response = loadedFeeds.get(url);
          if (!response) {
            // After a request that hung, or past the time limit, nothing new is asked of the server.
            if (hung) throw new SourceError("timeout");
            signal.throwIfAborted();
            response = base(input, { cache: options.cache ?? "no-store", ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
            loadedFeeds.set(url, response);
            response.catch(() => loadedFeeds.delete(url));
          }
          // A copy each time, so a feed can be read again.
          const reply = await response.catch((error) => {
            hung ||= (error as { name?: string } | null)?.name === "TimeoutError";
            throw error;
          });
          retryAfter = askedWait(reply) ?? retryAfter;
          const dated = reply.ok ? Date.parse(reply.headers?.get("date") ?? "") / 1000 : NaN;
          if (Number.isFinite(dated)) receivedAt = Math.min(receivedAt ?? dated, dated);
          return reply.clone();
        };
        const at = now() + shift;
        const work = provider.departures(stations, { fetch: limited, now: at, stationName: options.stationName, ...(allFeeds && { allFeeds }) });
        // A provider might swallow the abort, or hang somewhere other than fetch.
        const limit = new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(new SourceError("timeout")), { once: true }),
        );
        try {
          const results = await Promise.race([work, limit]);
          return { generatedAt: at, results, ...(retryAfter !== undefined && { retryAfter }), ...(receivedAt !== undefined && { receivedAt }), ...(options.server?.().held && { untimed: true }) };
        } catch (error) {
          throw error instanceof SourceError ? error : new SourceError(signal.aborted ? "timeout" : "unreachable", String(error));
        }
      };
      // A refresh asks for everything at once, so that the server is asked once. The wider look is started first,
      // and the usual one reads the same downloads. A first load asks for the usual lines alone, to be quick.
      let wider = options.reroutes && stations.every((s) => answered.has(s.id)) ? ask(true) : undefined;
      wider?.catch(() => {});
      let first = await ask(false);
      const failed = () => first.results.length > 0 && first.results.every((r) => r.status === "error" && r.error === "upstream_unavailable");
      /** Our server's failure is not the agency's. */
      const checkServer = () => {
        if (failed() && hung) throw new SourceError("timeout");
        if (!failed() || !options.server?.().down) return;
        const error = new SourceError("unreachable", "no answer from the server");
        error.retryAfter = retryAfter;
        throw error;
      };
      checkServer();
      if (options.otherTime && failed()) {
        // Feeds can all look wrong because this phone's clock is: ask again by the other time.
        const other = await options.otherTime();
        if (other !== undefined && Math.abs(other - now()) > CLOCK_DOUBT_SECONDS) {
          shift = other - now();
          // Looked at again, by the new time.
          wider = undefined;
          first = await ask(false);
          // Neither time fits, so this says nothing about the agency.
          if (failed()) throw new SourceError("clock");
        }
      }
      for (const r of first.results) if (r.status !== "error") answered.add(r.stationId);
      return options.reroutes ? { ...first, more: () => wider ?? ask(true) } : first;
    },
  };
}

const MAX_AGE_SECONDS = 5;

/** Client for GET /v1/departures on the Worker. Sends station ids only. */
export function workerSource(
  baseUrl: string,
  options: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    /** Told the Worker's time, one of the sources that can confirm a wrong phone clock. */
    onTime?: (generatedAt: number) => void;
  } = {},
): DepartureSource {
  const { timeoutMs = 10_000 } = options;
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/v1/departures`;

  async function request(ids: string[]): Promise<DeparturesResponse> {
    const signal = AbortSignal.timeout(timeoutMs);
    let body: unknown;
    let held = 0;
    const sent = performance.now();
    let took = 0;
    try {
      const response = await doFetch(`${endpoint}?stations=${ids.map(encodeURIComponent).join(",")}`, {
        signal,
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) {
        const error = new SourceError("unreachable", `HTTP ${response.status}`);
        error.retryAfter = askedWait(response);
        throw error;
      }
      held = Number(response.headers?.get("age") ?? 0);
      took = performance.now() - sent;
      body = await response.json();
    } catch (error) {
      if (error instanceof SourceError) throw error;
      throw new SourceError(signal.aborted ? "timeout" : "unreachable", String(error));
    }
    const read = readResponse(body);
    if (!read) throw new SourceError("unreachable", "unexpected response");
    // An answer that waited in a cache, or was long on its way, says nothing about the time now.
    if (!(held > MAX_AGE_SECONDS) && took <= IGNORE_SECONDS * 1000) options.onTime?.(read.generatedAt);
    return read;
  }

  return {
    async departures(stations) {
      const ids = stations.map((s) => s.id);
      const chunks: (typeof ids)[] = [];
      for (let i = 0; i < ids.length; i += MAX_STATIONS_PER_REQUEST) chunks.push(ids.slice(i, i + MAX_STATIONS_PER_REQUEST));
      const responses = await Promise.all(chunks.map(request));
      const found = new Map(responses.flatMap((r) => r.results).map((r) => [r.stationId, r]));
      return {
        generatedAt: Math.min(...responses.map((r) => r.generatedAt)),
        results: ids.map((id): StationResult => found.get(id) ?? { stationId: id, status: "error", error: "upstream_unavailable" }),
      };
    },
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Guards the UI against a wrong or half-written response. */
const text = (v: unknown, max = 300): v is string => typeof v === "string" && v.length <= max;
const maybeText = (v: unknown, max?: number) => v === undefined || text(v, max);
/** Unix seconds within a plausible span, so no date or age can overflow. */
const time = (v: unknown): v is number => typeof v === "number" && v > 1e9 && v < 4e9;
const flag = (v: unknown) => v === undefined || typeof v === "boolean";
const oneOf = (v: unknown, ...allowed: string[]) => v === undefined || allowed.includes(v as string);

const isDeparture = (d: unknown): boolean =>
  isObject(d) &&
  text(d.route, 80) &&
  text(d.destination) &&
  maybeText(d.direction) &&
  maybeText(d.track, 40) &&
  maybeText(d.color, 20) &&
  maybeText(d.textColor, 20) &&
  oneOf(d.load, "seats", "standing", "limited") &&
  (d.cancelled === undefined || d.cancelled === true) &&
  (d.overdue === undefined || d.overdue === true) &&
  time(d.departsAt) &&
  (d.source === "live" || d.source === "scheduled");

const isLine = (l: unknown): boolean =>
  isObject(l) &&
  text(l.route, 80) &&
  maybeText(l.color, 20) &&
  maybeText(l.textColor, 20) &&
  maybeText(l.frequency) &&
  maybeText(l.alert, 20_000) &&
  oneOf(l.alertStatus, "disrupted", "recovered") &&
  oneOf(l.crowding, "low", "moderate", "high");

/** Every field the app draws or calculates with, for replies and for saved data alike. */
export function isStationResult(r: unknown): r is StationResult {
  if (!isObject(r) || !text(r.stationId, 80)) return false;
  if (r.status === "error") return text(r.error);
  if (r.status === "info") return flag(r.alertsUnavailable) && time(r.updatedAt) && Array.isArray(r.lines) && r.lines.every(isLine);
  return (
    r.status === "ok" &&
    time(r.feedUpdatedAt) &&
    flag(r.incomplete) &&
    (r.missingRoutes === undefined || (Array.isArray(r.missingRoutes) && r.missingRoutes.every((m) => text(m, 80)))) &&
    (r.coveredUntil === undefined || time(r.coveredUntil)) &&
    Array.isArray(r.departures) &&
    r.departures.every(isDeparture)
  );
}

/** A reply that makes no sense for one station is a failure for that station only. */
function readResponse(body: unknown): DeparturesResponse | undefined {
  if (!isObject(body) || !time(body.generatedAt) || !Array.isArray(body.results)) return undefined;
  const results = body.results.flatMap((r): StationResult[] =>
    isStationResult(r) ? [r] : isObject(r) && text(r.stationId, 80) ? [{ stationId: r.stationId as Station["id"], status: "error", error: "upstream_unavailable" }] : [],
  );
  return { generatedAt: body.generatedAt, results };
}
