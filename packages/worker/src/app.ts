import { RELAY_PATH } from "@train-time/providers/relay";
import {
  MAX_STATIONS_PER_REQUEST,
  SYSTEM_REGION,
  type DeparturesResponse,
  type ProviderContext,
  type Station,
  type StationId,
  type StationResult,
  type System,
} from "@train-time/shared";
import { BOARD_PATH, isDirection, makeBoard } from "./board.ts";
import { clientKey, createClientLimiter, createRefusals, networkKey } from "./clients.ts";
import { createHeldFeeds } from "./held-feeds.ts";
import { createReport, warn, type Log } from "./log.ts";
import { readFeedRequest, relayFeeds, SUBWAY_REUSE_SECONDS, subwayFeeds } from "./subway.ts";
import { askForBoard } from "./shared.ts";
import { createSystems, type Env, type RequestContext, type UpstreamSettings, type WorkerSystem } from "./systems.ts";
import { createUpstream, type Pause } from "./upstream.ts";

/** Far longer than six real IDs; stops oversized input early. */
const MAX_QUERY_LENGTH = 300;
/**
 * Per client address, which phones on one mobile network can share. The app asks every 30 s, once for each system: 6 a minute at a place
 * with three. So this serves 20 riders.
 */
const MAX_REQUESTS_PER_MINUTE = 120;
/**
 * The part of those that may be for subway feeds. A reply is up to 376 KB and stays in memory until it is read, so a client that does not read
 * could use up an instance's 128 MB. A rider needs 2 to 4 a minute, so this serves ten.
 */
const MAX_SUBWAY_REQUESTS_PER_MINUTE = 40;
/**
 * Widgets and followed stations must not use up what the app needs, so they have smaller limits of their own. A followed station asks twice a minute, a widget
 * 48 times a day. Each answer takes one object call, and up to three more in the Bay Area, of the 100,000 a day that Cloudflare allows.
 */
const MAX_BOARDS_PER_MINUTE = 30;
/** For each region, in the memory of its object. That is lost when it sleeps, but an object that is asked often enough to reach these does not sleep. */
const MAX_BOARDS_PER_CLIENT_AND_DAY = 1_000;
const MAX_BOARDS_PER_DAY = 10_000;
const DAY_SECONDS = 86_400;
/** Boards that one region's object works on at once. More are told to try again, so that slow operators cannot pile up requests in its 128 MB. */
const MAX_BOARDS_AT_ONCE = 50;
const REFUSED_SECONDS = 3_600;
/** Longer than any system's deadline. */
const BOARD_DEADLINE_MS = 9_000;
const CLOUDFLARE_LIMITER_MS = 200;

/** Cloudflare's way to let work go on after the response, or after the client has gone. */
type WaitUntil = (work: Promise<unknown>) => void;

export interface AppOptions {
  fetch: typeof fetch;
  /** Unix seconds. */
  now?: () => number;
  systems?: (env: Env, request: RequestContext) => WorkerSystem[];
  /** Told of each kind of failure at most once a minute. */
  log?: Log;
}

function createService({
  fetch,
  now = () => Date.now() / 1000,
  systems = createSystems,
  log = warn,
}: AppOptions) {
  const report = createReport(log, now);
  const withinLimit = createClientLimiter(MAX_REQUESTS_PER_MINUTE, now);
  const withinSubwayLimit = createClientLimiter(MAX_SUBWAY_REQUESTS_PER_MINUTE, now);
  const withinBoardLimit = createClientLimiter(MAX_BOARDS_PER_MINUTE, now);
  const withinBoardShare = createClientLimiter(MAX_BOARDS_PER_CLIENT_AND_DAY, now, DAY_SECONDS);
  const withinBoardDay = createClientLimiter(MAX_BOARDS_PER_DAY, now, DAY_SECONDS);
  const refusals = createRefusals(now);
  const heldFeeds = createHeldFeeds(now, SUBWAY_REUSE_SECONDS);
  let boardsInWork = 0;
  /** Kept between requests, one per system. */
  const upstreams = new Map<System, ReturnType<typeof createUpstream>>();
  /** One for each key, however many systems use it. */
  const pauses = new Map<string, Pause>();
  function pauseOf(keyName: string): Pause {
    const pause = pauses.get(keyName) ?? { until: 0 };
    pauses.set(keyName, pause);
    return pause;
  }
  function upstreamFor({ system, deadlineMs, keyName, ...settings }: UpstreamSettings) {
    let upstream = upstreams.get(system);
    if (!upstream) {
      upstream = createUpstream({
        ...settings, fetch, now,
        ...(keyName !== undefined && { keyPause: pauseOf(keyName) }),
        // Leaves the provider time to answer before its deadline.
        timeoutMs: deadlineMs * 0.8,
        onFailure: (status) => report(system, status),
      });
      upstreams.set(system, upstream);
    }
    return upstream;
  }

  /** What a request for stations is about, or a refusal. */
  function readStations(url: URL, env: Env, request: RequestContext) {
    const query = url.searchParams.get("stations") ?? "";
    const ids = query.split(",") as StationId[];
    if (!query || ids.includes("" as StationId)) return json({ error: "missing_stations" }, 400);
    if (ids.length > MAX_STATIONS_PER_REQUEST || query.length > MAX_QUERY_LENGTH) return json({ error: "too_many_stations" }, 400);

    const available = systems(env, request);
    const lookUp = (id: StationId) => available.find((s) => id.startsWith(`${s.system}:`))?.station(id);
    const stations = new Map<string, Station>();
    for (const id of ids) {
      const station = lookUp(id);
      if (station) stations.set(id, station);
    }

    const missing = (stationId: StationId) => {
      const system = stations.get(stationId)?.system;
      if (!system) return "unknown_station";
      return available.find((entry) => entry.system === system)?.provider ? "upstream_unavailable" : "not_configured";
    };
    return { ids, available, stations, lookUp, missing };
  }
  type Asked = Exclude<ReturnType<typeof readStations>, Response>;

  /** Asks the systems of these stations. What did not answer is left out. */
  async function askSystems({ available, stations, lookUp }: Asked, client: string, waitUntil: WaitUntil, mayAsk: (entry: WorkerSystem) => boolean) {
    const ctx: Omit<ProviderContext, "fetch"> = { now: Math.floor(now()), stationName: (id) => lookUp(id)?.name };
    const found = new Map<string, StationResult>();
    await Promise.all(
      available.map(async (entry) => {
        const { system, provider, deadlineMs } = entry;
        const own = [...stations.values()].filter((s) => s.system === system);
        if (!own.length || !provider || !mayAsk(entry)) return;
        // Neither a slow provider nor one that throws may affect the other systems.
        try {
          const caller = entry.keyName === undefined ? client : networkKey(client);
          const work = provider.departures(own, { ...ctx, fetch: upstreamFor(entry)(caller, waitUntil) });
          // Others may be waiting for this refresh, so it goes on if this client disconnects.
          waitUntil(work.catch(() => {}));
          const results = await withDeadline(work, deadlineMs);
          if (!results) report(system, "deadline");
          for (const result of results ?? []) found.set(result.stationId, result);
        } catch {
          report(system, "provider_error");
        }
      }),
    );

    return { found, at: ctx.now };
  }

  async function departures(url: URL, env: Env, client: string, waitUntil: WaitUntil): Promise<Response> {
    const asked = readStations(url, env, { client, report });
    if (asked instanceof Response) return asked;
    const { ids, available, stations, missing } = asked;
    // The free plan allows as many object calls a day as requests, so no request may cause more than one. The app asks for each system by itself.
    const objectSystem = [...stations.values()].map((s) => available.find((entry) => entry.system === s.system)).find((entry) => entry?.usesObject && entry.provider)?.system;
    const { found, at } = await askSystems(asked, client, waitUntil, (entry) => !entry.usesObject || entry.system === objectSystem);
    const body: DeparturesResponse = {
      generatedAt: at,
      results: ids.map((stationId) => found.get(stationId) ?? { stationId, status: "error", error: missing(stationId) }),
    };
    return json(body);
  }

  /** Runs in the region's object: making a board takes several times the CPU time that a request to the Worker has. `client` is the object's name for it. */
  async function answerBoard(url: URL, env: Env, client: string, waitUntil: WaitUntil = () => {}): Promise<Response> {
    if (boardsInWork >= MAX_BOARDS_AT_ONCE) return json({ error: "busy" }, 503);
    // `who` tells the instance for whom to remember it.
    const who = !withinBoardShare(client) ? "client" : !withinBoardDay("all") ? "all" : undefined;
    if (who) return json({ error: "rate_limited", who }, 429, { "Retry-After": String(REFUSED_SECONDS) });
    boardsInWork++;
    try {
      return await makeAnswer(url, env, client, waitUntil);
    } finally {
      boardsInWork--;
    }
  }

  async function makeAnswer(url: URL, env: Env, client: string, waitUntil: WaitUntil): Promise<Response> {
    const direction = url.searchParams.get("direction") ?? undefined;
    /** When this object got the oldest copy of a subway feed that the answer is made from. */
    let subwayAt = Infinity;
    const loadFeed = heldFeeds((address, newerThan) => upstreamFor(subwayFeeds)(client, waitUntil, newerThan)(address), (at) => { subwayAt = Math.min(at, subwayAt); });
    const asked = readStations(url, env, { client, report, forWidget: true, loadFeed });
    if (asked instanceof Response) return asked;
    const { found } = await askSystems(asked, client, waitUntil, () => true);
    const stations = [...new Set(asked.ids)].map((id) => {
      const system = id.split(":")[0] as System;
      const station = asked.stations.get(id) ?? { id, system, name: "", lat: 0, lon: 0, routes: [] };
      const entry = asked.available.find((e) => e.system === system);
      return {
        station,
        result: found.get(id) ?? { stationId: id, status: "error" as const, error: asked.missing(id) },
        ...(entry?.timetableOnly && { timetableOnly: true }),
        ...(system === "subway" && subwayAt < Infinity && { receivedAt: subwayAt }),
      };
    });
    // The time is read last, as slow feeds take seconds and the phone corrects its clock with it.
    return json(makeBoard(stations, Math.floor(now()), direction));
  }

  async function subway(url: URL, client: string, waitUntil: WaitUntil): Promise<Response> {
    const asked = readFeedRequest(url.searchParams);
    if (!asked) return json({ error: "bad_feeds" }, 400);
    const packed = await relayFeeds(asked.names, upstreamFor(subwayFeeds)(client, waitUntil, asked.newerThan), now);
    // Cloudflare compresses this type on the way to the phone, which makes it about five times smaller.
    return new Response(packed, { headers: { ...SAFE_HEADERS, "Content-Type": "application/x-protobuf" } });
  }

  /** Passes the question on to the object of the stations' region. If that fails, the phone keeps the times it has. */
  async function board(url: URL, env: Env, client: string): Promise<Response> {
    if (env.BOARDS !== "on") return json({ error: "switched_off" }, 503, { "Retry-After": "3600" });
    const query = url.searchParams.get("stations") ?? "";
    const ids = query.split(",");
    const direction = url.searchParams.get("direction");
    if (!query || ids.includes("")) return json({ error: "missing_stations" }, 400);
    if (ids.length > MAX_STATIONS_PER_REQUEST || query.length > MAX_QUERY_LENGTH) return json({ error: "too_many_stations" }, 400);
    const regions = new Set(ids.map((id) => {
      const system = id.split(":")[0]!;
      return Object.hasOwn(SYSTEM_REGION, system) ? SYSTEM_REGION[system as System] : undefined;
    }));
    const [region] = regions;
    if (regions.size !== 1 || !region) return json({ error: "not_one_place" }, 400);
    if (direction !== null && !isDirection(direction)) return json({ error: "bad_direction" }, 400);
    // An object call for each refusal would use up what the app needs.
    const clientName = `${region} ${networkKey(client)}`;
    const refusedFor = Math.max(refusals.left(region), refusals.left(clientName));
    if (refusedFor) return json({ error: "rate_limited" }, 429, { "Retry-After": String(refusedFor) });
    const work = env.SHARED_SYSTEM && askForBoard(env.SHARED_SYSTEM, region, new URLSearchParams({ stations: query, ...(direction && { direction }) }), client);
    const answer = await withDeadline(work ?? Promise.resolve(undefined), BOARD_DEADLINE_MS).catch(() => undefined);
    if (answer?.status === 200) return new Response(answer.body, { headers: { ...SAFE_HEADERS, "Content-Type": "application/json" } });
    if (answer?.status === 429) {
      const { who } = (await answer.json().catch(() => ({}))) as { who?: string };
      const seconds = Number(answer.headers.get("Retry-After")) || REFUSED_SECONDS;
      refusals.add(who === "all" ? region : clientName, seconds);
      return json({ error: "rate_limited" }, 429, { "Retry-After": String(seconds) });
    }
    report("board", answer?.status ?? "no_answer");
    return json({ error: "try_again" }, 503, { "Retry-After": "30" });
  }

  async function isWithinLimits(key: string, env: Env): Promise<boolean> {
    if (!withinLimit(key)) return false;
    if (!env.CLIENT_LIMITER) return true;
    // If Cloudflare's own limiter fails or is slow, the one above still applies.
    const answer = await withDeadline(env.CLIENT_LIMITER.limit({ key }).catch(() => undefined), CLOUDFLARE_LIMITER_MS);
    return answer?.success ?? true;
  }

  async function route(request: Request, env: Env, waitUntil: WaitUntil): Promise<Response> {
    const url = new URL(request.url);
    const isHealth = url.pathname === "/health";
    if (!isHealth && url.pathname !== "/v1/departures" && url.pathname !== RELAY_PATH && url.pathname !== BOARD_PATH) return json({ error: "not_found" }, 404);
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" },
      });
    }
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { Allow: "GET, OPTIONS" });
    if (isHealth) return json({ status: "ok" });
    if (isEmbedded(request)) return json({ error: "not_a_cors_request" }, 403);
    const isSubway = url.pathname === RELAY_PATH;
    const client = clientKey(request.headers.get("CF-Connecting-IP") ?? "");
    if ((isSubway && !withinSubwayLimit(client)) || !(await isWithinLimits(client, env))) return json({ error: "rate_limited" }, 429, { "Retry-After": "60" });
    if (isSubway) return subway(url, client, waitUntil);
    if (url.pathname !== BOARD_PATH) return departures(url, env, client, waitUntil);
    return withinBoardLimit(client) ? board(url, env, client) : json({ error: "rate_limited" }, 429, { "Retry-After": "60" });
  }

  async function handle(request: Request, env: Env, waitUntil: WaitUntil = () => {}): Promise<Response> {
    const origin = request.headers.get("Origin");
    const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim().replace(/\/$/, "").toLowerCase());
    const isAllowed = origin !== null && (allowed.includes("*") || allowed.includes(origin.toLowerCase()));
    // Only browsers send an Origin. Other clients, such as an Android widget, do not and are let in.
    const response = origin !== null && !isAllowed
      ? json({ error: "origin_not_allowed" }, 403)
      : await route(request, env, waitUntil).catch(() => json({ error: "internal_error" }, 500));
    response.headers.set("Vary", "Origin");
    if (isAllowed) {
      response.headers.set("Access-Control-Allow-Origin", allowed.includes("*") ? "*" : origin);
      response.headers.set("Access-Control-Expose-Headers", "Retry-After, Age");
    }
    return response;
  }
  return { handle, answerBoard };
}

export const createApp = (options: AppOptions) => createService(options).handle;
/** What a region's object answers boards with. */
export const createBoards = (options: AppOptions) => createService(options).answerBoard;

/**
 * Browsers send no Origin for an image, script, frame, link or no-cors request made by another page, but they do say what it is.
 * An address typed into the browser is let in, and so is anything that is not a browser.
 */
function isEmbedded({ headers }: Request): boolean {
  const mode = headers.get("Sec-Fetch-Mode");
  return mode !== null && mode !== "cors" && headers.get("Sec-Fetch-Site") !== "none";
}

/** Resolves to undefined if `work` takes longer than `ms`. */
async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const SAFE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...SAFE_HEADERS, ...headers } });
}
