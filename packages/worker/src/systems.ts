import bartStations from "@train-time/bayarea/bart/stations.json" with { type: "json" };
import caltrainStations from "@train-time/bayarea/caltrain/stations.json" with { type: "json" };
import nyStations from "@train-time/data/stations.json" with { type: "json" };
import { STATION_CODES } from "@train-time/njt";
import { createSubwayProvider, type LoadFeed } from "@train-time/providers/subway";
import { isRidePath, PATH_STATION_NAMES, pathProvider } from "@train-time/providers/path";
import type { Provider, Station, StationId, System } from "@train-time/shared";
import { createSgBusProvider, createSgRailProvider, stationName, type DataMallOptions } from "@train-time/singapore";
import { SHARED, sharedProvider, type ObjectNamespace } from "./shared.ts";
import { subwayFeeds } from "./subway.ts";

/** A system served by the Worker. Each one has its own cache and limits. */
export interface WorkerSystem {
  system: System;
  /** Left out while its key is not set: its stations then answer "not_configured", and other systems still work. */
  provider?: Provider;
  /** Its provider calls a shared object. Cloudflare counts those calls apart, so one request may cause only one: see app.ts. */
  usesObject?: true;
  /** Without its login or key it answers from the timetable, and only for widgets. The app has the timetable itself. */
  timetableOnly?: true;
  /** How long an upstream reply is reused, or a function giving that for a URL. */
  cacheSeconds: number | ((url: string) => number);
  /** Most upstream calls per minute, for each running instance of the Worker. */
  maxCallsPerMinute: number;
  /** The part of those that one client may cause. Only answers not in the cache count. */
  maxCallsPerClient: number;
  /** The largest reply that is read, if not 1 MiB, and at most 4 MiB. */
  maxReplyBytes?: number;
  /** The longest Retry-After from upstream that is obeyed. */
  maxPauseSeconds: number;
  /** Its stations are unavailable if it has not answered by then, so it cannot hold up the others. */
  deadlineMs: number;
  /** Whether a 200 reply is a real answer, so that an error page is not cached. */
  isUsable?: (body: Uint8Array, url: string) => boolean;
  /** A name for the key that this system uses, if any. Systems with the same one are paused together when it is refused or over its limit. */
  keyName?: string;
  /**
   * The station for an ID, or undefined if there is no such station. Nothing is sent upstream for
   * an unknown one, so check against the full list of stops, not just the format.
   */
  station(id: StationId): Station | undefined;
}

/** What is needed to call a system's upstream. */
export type UpstreamSettings = Omit<WorkerSystem, "provider" | "station">;

/** What a system may need to know about the request. */
export interface RequestContext {
  /** Tells clients apart, for sharedProvider. With `forWidget` it is already the hash that askForBoard makes. */
  client: string;
  /** The answer is for a widget or a notification, which have no timetable of their own and no code to read feeds. */
  forWidget?: boolean;
  /** With `forWidget`: where the subway's read feeds come from. */
  loadFeed?: LoadFeed;
  /** Logs what went wrong. Never give it a key, a URL or a reply. */
  report(system: System, status: number | string): void;
}

const text = (body: Uint8Array) => new TextDecoder().decode(body);

const SUBWAY_STATIONS = new Map((nyStations.stations as Station[]).filter(({ system }) => system === "subway").map((station) => [station.id, station]));
/** Only for widgets: the app reads the feeds itself. Reading them takes far more CPU time than a request to the Worker has, so it is done in an object. */
const subway = (load: LoadFeed | undefined): WorkerSystem => ({
  ...subwayFeeds,
  provider: {
    system: "subway",
    // All feeds, as the app does for its second look, so that trains rerouted to this station are found too.
    departures: (stations, ctx) => createSubwayProvider(load).departures(stations, { ...ctx, allFeeds: true }),
  },
  station: (id) => SUBWAY_STATIONS.get(id),
});

/** PATH_LIVE is an off switch, as the Port Authority publishes no terms for this file and may object. Anything but "on" sends nothing to it. */
const path = (env: Env): WorkerSystem => ({
  system: "path",
  provider: env.PATH_LIVE === "on" ? pathProvider : undefined,
  // The app asks every 30 s. A copy kept that long could be handed out twice and be a minute old in the end.
  cacheSeconds: 20,
  // One URL: at most 3 a minute normally, 6 while it is failing.
  maxCallsPerMinute: 10,
  // All stations share the one URL, so one client cannot take anything from the others.
  maxCallsPerClient: 10,
  maxPauseSeconds: 180,
  deadlineMs: 5_000,
  isUsable: (body) => isRidePath(text(body)),
  station(id) {
    const name = PATH_STATION_NAMES.get(id.slice("path:".length));
    // The phone does the distance maths, so the Worker needs no coordinates.
    return name === undefined ? undefined : { id, system: "path", name, lat: 0, lon: 0, routes: [] };
  },
});

/** The only stations of NJ Transit that are parts of one place. A board says from which of them a train leaves. */
const SECAUCUS = new Map([["njt:38174", "Secaucus Lower Level"], ["njt:38187", "Secaucus Upper Level"]]);

/**
 * Only live times are served, once SHARED has the live provider and all its settings are there. The app has the
 * timetable itself, and reading it here could take more CPU time than the free plan allows.
 */
function njt(env: Env, { client, forWidget }: RequestContext): WorkerSystem {
  const isLive = Boolean(env.NJT_USERNAME && env.NJT_PASSWORD);
  const isReady = SHARED.njt && env.TIMETABLE_URL && (isLive || forWidget);
  return {
    system: "njt",
    provider: isReady && env.SHARED_SYSTEM ? sharedProvider("njt", env.SHARED_SYSTEM, client, SHARED, forWidget) : undefined,
    usesObject: true,
    ...(!isLive && { timetableOnly: true as const }),
    // Its calls are made inside the shared object, where maxDailyCallsPerClient applies instead of these limits.
    cacheSeconds: 0,
    maxCallsPerMinute: 0,
    maxCallsPerClient: 0,
    maxPauseSeconds: 0,
    // The provider's own is 7 s.
    deadlineMs: 8_000,
    station: (id) =>
      Object.hasOwn(STATION_CODES, id.slice("njt:".length)) ? { id, system: "njt", name: SECAUCUS.get(id) ?? id, lat: 0, lon: 0, routes: [], ...(SECAUCUS.has(id) && { complex: "njt:secaucus" }) } : undefined,
  };
}

const BAY_AREA_STATIONS = new Set([...bartStations.stations, ...caltrainStations.stations].map((station) => station.id));
/** Muni's stations may not be kept in this repository. The provider has the full list, and downloads and sends nothing for any other ID. */
const isBayAreaStation = (id: string) => (id.startsWith("muni:") ? /^muni:\d{1,5}$/.test(id) : BAY_AREA_STATIONS.has(id));

/**
 * BART needs no key. Muni and Caltrain are off without 511.org's: the app then uses its own timetable, which is the same. MUNI_LIVE is an off switch
 * for Muni alone, whose large feed may need more CPU time than the free plan allows.
 */
function bayArea(env: Env, { client, forWidget }: RequestContext): WorkerSystem[] {
  const hasKey = Boolean(env.API_511_KEY?.trim());
  const isOn = { bart: true, muni: hasKey && env.MUNI_LIVE === "on", caltrain: hasKey };
  return (["bart", "muni", "caltrain"] as const).map((system) => ({
    system,
    provider: SHARED[system] && env.BAYAREA_TIMETABLE_URL && (isOn[system] || forWidget) && env.SHARED_SYSTEM
      ? sharedProvider(system, env.SHARED_SYSTEM, client, SHARED, forWidget) : undefined,
    usesObject: true as const,
    ...(!isOn[system] && { timetableOnly: true as const }),
    // As for NJ Transit, calls are made and limited inside the shared object.
    cacheSeconds: 0,
    maxCallsPerMinute: 0,
    maxCallsPerClient: 0,
    maxPauseSeconds: 0,
    // Riders wait up to 3.6 s for live times and up to 6 s for the timetable, at the same time.
    deadlineMs: 8_000,
    station: (id) => (isBayAreaStation(id) ? { id, system, name: id, lat: 0, lon: 0, routes: [] } : undefined),
  }));
}

/** LTA allows 10 million calls a day with one key: more than 100,000 requests can cause, at 6 for buses or 12 for trains. */
function singapore(env: Env, { report }: RequestContext): WorkerSystem[] {
  const accountKey = env.LTA_ACCOUNT_KEY?.trim();
  const create = (system: System, createProvider: (options: DataMallOptions) => Provider) => accountKey ? createProvider({
    accountKey,
    // Other failures are already logged where the call is made.
    onFailure: (failure) => { if (failure === "bad_payload" || failure === "malformed_key") report(system, failure); },
  }) : undefined;
  const shared = {
    keyName: "lta",
    maxPauseSeconds: 300,
    // Each call ends after 80% of this, so one stop that hangs does not hold up the others for long.
    deadlineMs: 5_000,
    isUsable: (body: Uint8Array, url: string) => isDataMall(text(body), url),
    station(id: StationId): Station | undefined {
      const name = stationName(id);
      return name === undefined ? undefined : { id, system: id.startsWith("sgbus:") ? "sgbus" : "sgrail", name, lat: 0, lon: 0, routes: [] };
    },
  };
  return [
    {
      ...shared,
      system: "sgbus",
      provider: create("sgbus", createSgBusProvider),
      // As often as LTA updates them.
      cacheSeconds: 20,
      maxCallsPerMinute: 600,
      // One call per stop: six stops, each asked for three times a minute, by several people behind one address.
      maxCallsPerClient: 120,
    },
    {
      ...shared,
      system: "sgrail",
      provider: create("sgrail", createSgRailProvider),
      // Crowding changes every 10 minutes.
      cacheSeconds: (url) => (url.includes("/PCDRealTime") ? 300 : 60),
      // 12 URLs in all, shared by all stations: at most 72 a minute while all are failing.
      maxCallsPerMinute: 100,
      // So one client cannot take anything from the others.
      maxCallsPerClient: 100,
    },
  ];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a reply has the shape that LTA documents for this address. The provider still checks every field. */
function isDataMall(body: string, url: string): boolean {
  const { pathname, searchParams } = new URL(url);
  const isStop = (code: unknown) => String(code).padStart(5, "0") === searchParams.get("BusStopCode");
  if (pathname.endsWith("/BusArrival")) {
    // Parsing a busy stop takes most of its CPU time and the provider does it too, so the start of the text is enough for a normal reply.
    const start = body.slice(0, 300);
    const code = /"BusStopCode"\s*:\s*"?(\d+)/.exec(start)?.[1];
    if (/^\s*\{[^{}]*"Services"\s*:\s*\[/.test(start) && body.trimEnd().endsWith("}")) return code === undefined || isStop(code);
  }
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    return false;
  }
  if (!isRecord(reply)) return false;
  if (pathname.endsWith("/TrainServiceAlerts")) return isRecord(reply.value);
  if (pathname.endsWith("/PCDRealTime")) return Array.isArray(reply.value);
  if ("BusStopCode" in reply && !isStop(reply.BusStopCode)) return false;
  if ("Services" in reply) return Array.isArray(reply.Services);
  // Without services the list may be left out, but then nothing else may be there: that could be an error.
  return "BusStopCode" in reply && Object.keys(reply).every((key) => key === "BusStopCode" || key === "odata.metadata");
}

/**
 * Add new systems here. One that needs a key adds it to `Env` as an optional secret and sets
 * `provider: env.SOME_KEY ? createSomeProvider(env.SOME_KEY) : undefined`.
 */
export function createSystems(env: Env, request: RequestContext): WorkerSystem[] {
  return [...(request.forWidget ? [subway(request.loadFeed)] : []), path(env), njt(env, request), ...singapore(env, request), ...bayArea(env, request)];
}

export interface Env {
  /** Comma-separated origins, or "*". */
  ALLOWED_ORIGINS?: string;
  /** "on" answers /v1/board, for widgets and followed stations. */
  BOARDS?: string;
  /** "on" serves live PATH times. */
  PATH_LIVE?: string;
  /** NJ Transit's developer login, both secrets. */
  NJT_USERNAME?: string;
  NJT_PASSWORD?: string;
  /** LTA DataMall's account key for Singapore, a secret. */
  LTA_ACCOUNT_KEY?: string;
  /** The web app's published folder that holds the NJ Transit index.json, for when live times fail. */
  TIMETABLE_URL?: string;
  /** 511.org's key for Muni and Caltrain, a secret. */
  API_511_KEY?: string;
  /** "on" serves live Muni times, if the key is there. */
  MUNI_LIVE?: string;
  /** The web app's published folder that holds the folders bart, caltrain and muni. */
  BAYAREA_TIMETABLE_URL?: string;
  /** Single objects for systems whose riders share one key. See shared.ts. */
  SHARED_SYSTEM?: ObjectNamespace;
  /** Cloudflare's rate limiting binding, which counts per Cloudflare location. */
  CLIENT_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}
