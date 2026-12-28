/** Reads the timetable files in data/timetable. Web-standard APIs only, so it runs in browsers and Workers. */
import { withLimit } from "./limit.ts";
import type { Departure, ProviderContext, Station, StationId, StationResult } from "@train-time/shared";
import { addDays, pacificDate, serviceDayStart } from "./time.ts";

export type BayAreaSystem = "bart" | "muni" | "caltrain";

/** <system>/index.json */
export interface TimetableIndex {
  version: 1;
  system: BayAreaSystem;
  /** Must equal the station file's, so files from different builds are never mixed. */
  build: string;
  generatedAt: string;
  /** Service dates covered, YYYYMMDD, inclusive. */
  firstDate: string;
  lastDate: string;
  /** Largest departure time in any station file, in minutes. */
  maxMinutes: number;
  routes: { name: string; color?: string; textColor?: string }[];
  destinations: string[];
  directions: string[];
  /** Service date to the service numbers running that day. */
  dates: Record<string, number[]>;
  /** Stop IDs where trips begin, and where they end. */
  origins: string[];
  terminals: string[];
  /**
   * The last stop ID that a live feed gives for a trip, to a destination number. Only where there is one answer.
   * BART leaves out the stop where the trip ends, so there it is the one before. Not used for Caltrain.
   */
  ends: Record<string, number>;
  /** The part after "bart:" of each station that has a file, so that nothing is downloaded for one that does not exist. */
  stations: string[];
  /** Stop ID to the name of its station, for a trip that ends early. */
  names: Record<string, string>;
}

/** [route, destination, direction or -1, stop, 1 if trips end here, so they are not departures, origin where the trips begin] */
export type Group = [number, number, number, number, 0 | 1, number];

/** <system>/stations/<id>.json */
export interface StationTimetable {
  version: 1;
  build: string;
  stationId: StationId;
  /** [stop ID, platform on the signs or ""] */
  stops: [string, string][];
  groups: Group[];
  /**
   * Service number to [group, minutes, trip IDs]. Minutes count from the start of the service day and may exceed 1440.
   * Both lists hold the first value and then differences. Trip IDs are left out where live data does not use them.
   */
  services: Record<string, [number, number[], number[]?][]>;
}

export interface Row {
  /** Unix seconds. */
  time: number;
  stop: string;
  platform: string;
  route: TimetableIndex["routes"][number];
  destination: string;
  direction?: string;
  trip?: string;
  /** The trip ends here: not a departure, but needed to recognise the trip in live data. */
  ends: boolean;
  /** The stop ID where the trip begins. */
  origin: string;
  /** Service date, YYYYMMDD. */
  date: string;
}

/** Loads one file, such as "bart/index.json". Resolves to undefined when it does not exist, rejects on other failures. */
export type LoadTimetable = (path: string, ctx: ProviderContext, options: { reload: boolean; signal?: AbortSignal }) => Promise<unknown>;

const TIMEOUT_MS = 8_000;
const DAY = 86_400;

/**
 * Loads the files over HTTP from the folder that holds the three system folders. In the Worker's shared object, pass its
 * `plainFetch`: the context's `fetch` would count these files as calls to the agency.
 */
export function httpTimetable(baseUrl: string, timeoutMs = TIMEOUT_MS, fetchFile?: typeof fetch): LoadTimetable {
  const base = baseUrl.replace(/\/*$/, "/");
  return async (path, ctx, { reload, signal }) => {
    signal?.throwIfAborted();
    const fetch = fetchFile ?? ctx.fetch;
    // `fetch` is called unbound: browsers and Workers refuse it as a method of another object.
    return withLimit(timeoutMs, async (limit) => {
      const response = await fetch(`${base}${path}${reload ? `?fresh=${ctx.now}` : ""}`, { signal: limit, ...(reload && { cache: "no-store" as const }) });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`Timetable file ${path}: HTTP ${response.status}`);
      return (await response.json()) as unknown;
    }, signal);
  };
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isDate = (x: unknown) => typeof x === "string" && /^\d{8}$/.test(x);
const isStrings = (x: unknown) => Array.isArray(x) && x.every((s) => typeof s === "string");
const isIntegers = (x: unknown) => Array.isArray(x) && x.every(Number.isInteger);

function checkIndex(x: unknown, system: BayAreaSystem): TimetableIndex {
  const ok = isObject(x) && x.version === 1 && x.system === system && typeof x.build === "string"
    && isDate(x.firstDate) && isDate(x.lastDate) && Number.isFinite(Date.parse(String(x.generatedAt)))
    && Number.isInteger(x.maxMinutes) && Number(x.maxMinutes) >= 0 && Number(x.maxMinutes) <= 3 * 1440
    && Array.isArray(x.routes) && x.routes.every((r) => isObject(r) && typeof r.name === "string")
    && isStrings(x.stations) && isStrings(x.destinations) && isStrings(x.directions) && isStrings(x.origins) && isStrings(x.terminals) && isObject(x.ends) && isObject(x.names)
    && isObject(x.dates) && Object.values(x.dates).every(isIntegers);
  if (!ok) throw new Error("Timetable index is malformed");
  return x as unknown as TimetableIndex;
}

function checkStation(x: unknown, id: StationId, index: TimetableIndex): StationTimetable {
  const isGroup = (g: unknown, stops: unknown[]) => isIntegers(g) && (g as number[]).length === 6
    && index.routes[(g as Group)[0]] !== undefined && index.destinations[(g as Group)[1]] !== undefined
    && ((g as Group)[2] === -1 || index.directions[(g as Group)[2]] !== undefined) && stops[(g as Group)[3]] !== undefined
    && index.origins[(g as Group)[5]] !== undefined;
  const ok = isObject(x) && x.version === 1 && x.stationId === id && x.build === index.build
    && Array.isArray(x.stops) && x.stops.every((s) => isStrings(s) && s.length === 2)
    && Array.isArray(x.groups) && x.groups.every((g) => isGroup(g, x.stops as unknown[]))
    && isObject(x.services) && Object.values(x.services).every((service) => Array.isArray(service) && service.every((s) =>
      Array.isArray(s) && (x.groups as unknown[])[s[0]] !== undefined && isIntegers(s[1])
      && (s[2] === undefined || (isIntegers(s[2]) && s[2].length === s[1].length))));
  if (!ok) throw new Error(`Timetable for ${id} is malformed or from another build`);
  return x as unknown as StationTimetable;
}

/** Every call at the station from `from` to `until` (Unix seconds), soonest first. Dates outside the timetable give none. */
export function rowsBetween(index: TimetableIndex, station: StationTimetable, from: number, until: number): Row[] {
  const rows: Row[] = [];
  const last = pacificDate(until);
  // Earlier days too: their trips can run past midnight.
  for (let date = addDays(pacificDate(from), -Math.ceil(index.maxMinutes / 1440)); date <= last; date = addDays(date, 1)) {
    if (date < index.firstDate || date > index.lastDate) continue;
    const running = index.dates[date];
    if (!running) throw new Error(`Timetable has no entry for ${date}`);
    const start = serviceDayStart(date);
    for (const service of running) {
      for (const [groupNo, minutes, trips] of station.services[service] ?? []) {
        const [route, destination, direction, stop, ends, origin] = station.groups[groupNo]!;
        let minute = 0;
        let trip = 0;
        for (let i = 0; i < minutes.length; i++) {
          minute += minutes[i]!;
          if (trips) trip += trips[i]!;
          const time = start + minute * 60;
          if (time < from || time > until) continue;
          rows.push({
            time, stop: station.stops[stop]![0], platform: station.stops[stop]![1],
            route: index.routes[route]!, destination: index.destinations[destination]!,
            ...(direction >= 0 && { direction: index.directions[direction] }),
            ...(trips && { trip: String(trip) }), ends: ends === 1, origin: index.origins[origin]!, date,
          });
        }
      }
    }
  }
  return rows.sort((a, b) => a.time - b.time);
}

/** The end of the last service date. Trips after midnight that belong to that date are still known. */
export const coveredUntil = (index: TimetableIndex) => serviceDayStart(addDays(index.lastDate, 1));

/** The contract asks for every train in the next two hours, then at least three to each destination. */
const WINDOW = 7200;
const PER_DESTINATION = 3;
export const HORIZON = DAY;

/** Every train of the next two hours, then the next few to each destination. Cancelled ones do not count. */
export function firstOfEach(departures: Departure[], now: number): Departure[] {
  const left = new Map<string, number>();
  return departures.sort((a, b) => a.departsAt - b.departsAt).filter((d) => {
    const key = `${d.route}|${d.destination}|${d.direction}`;
    const n = left.get(key) ?? PER_DESTINATION;
    if (!d.cancelled) left.set(key, n - 1);
    return n > 0 || d.departsAt <= now + WINDOW;
  });
}

/** BART's signs and riders go by platform. The other systems' files name no platforms. */
export const platformHeading = (platform: string | undefined) => (platform ? { direction: `Platform ${platform}` } : {});

export function scheduled(row: Row): Departure {
  return {
    route: row.route.name,
    ...(row.route.color && { color: row.route.color, textColor: row.route.textColor }),
    destination: row.destination,
    ...(row.direction && { direction: row.direction }),
    ...platformHeading(row.platform),
    departsAt: row.time,
    source: "scheduled",
  };
}

export interface StationData {
  index: TimetableIndex;
  station: StationTimetable;
}

/**
 * After the New Year's Eve fireworks Caltrain runs extra trains that are not in its file. Its holiday page of 2026 gives no
 * times for them.
 */
const hasExtraTrains = (index: TimetableIndex, now: number) => index.system === "caltrain"
  && pacificDate(now - 4 * 3600).endsWith("1231") && pacificDate(now + 12 * 3600).endsWith("0101");

/**
 * The result for a list of departures. Throws when there are none and the timetable has run out, because
 * that is not the same as "no trains".
 */
/** The busiest station has under 200. More can only come from a broken feed. */
export const MAX_DEPARTURES = 400;

export function result(id: StationId, { index }: StationData, now: number, departures: Departure[],
  live?: { at: number; incomplete: boolean }): StationResult {
  const until = coveredUntil(index);
  if (now < serviceDayStart(index.firstDate)) throw new Error("The timetable has not begun");
  if (!departures.length && now >= until) throw new Error("The timetable has ended");
  const list = firstOfEach(departures, now);
  return {
    stationId: id, status: "ok",
    feedUpdatedAt: live?.at ?? Math.min(now, Math.floor(Date.parse(index.generatedAt) / 1000)),
    departures: list.slice(0, MAX_DEPARTURES),
    ...((live?.incomplete || list.length > MAX_DEPARTURES || hasExtraTrains(index, now)) && { incomplete: true as const }),
    ...(now + HORIZON > until && { coveredUntil: until }),
  };
}

export function fromTimetable(id: StationId, data: StationData, now: number): StationResult {
  const rows = rowsBetween(data.index, data.station, now, now + HORIZON).filter((row) => !row.ends);
  return result(id, data, now, rows.map(scheduled));
}

/** Copies older than this are fetched again, so a tab or Worker that stays open picks up a new timetable. */
const REFRESH_SECONDS = 3600;
const RELOAD_SECONDS = 300;
/** How long a system that is not published is left alone. */
const MISSING_SECONDS = 60;
const NO_STATION = "unknown_station" as const;

export interface Timetable {
  /** Each station's data, or why there is none. Never rejects. Calls `onIndex` as soon as there is a usable index. */
  read(stations: readonly Station[], ctx: ProviderContext, onIndex?: () => void): Promise<(StationData | "unknown_station" | "upstream_unavailable")[]>;
}

/** `signal` ends all reading for one answer. */
type Reading = ProviderContext & { signal: AbortSignal; onIndex(): void };

export function createTimetable(system: BayAreaSystem, load: LoadTimetable, readMs: number): Timetable {
  // Values, never promises: a plain Worker may not wait for another request's promise.
  const files = new Map<string, { at: number; value: unknown }>();
  let reloadedAt = -Infinity;
  let missingAt = -Infinity;

  async function file(path: string, ctx: Reading, reload: boolean): Promise<unknown> {
    const kept = files.get(path);
    if (kept && !reload && Math.abs(ctx.now - kept.at) < REFRESH_SECONDS) return kept.value;
    try {
      const value = await load(`${system}/${path}`, ctx, { reload, signal: ctx.signal });
      if (value !== undefined) files.set(path, { at: ctx.now, value });
      // While files are being published, one may be missing for a moment. The copy held is still good.
      if (path === "index.json") missingAt = value === undefined && !kept ? ctx.now : -Infinity;
      return value === undefined && !reload ? kept?.value : value;
    } catch (error) {
      if (kept && !reload) return kept.value;
      throw error;
    }
  }

  async function one(station: Station, index: TimetableIndex, ctx: Reading, reload: boolean): Promise<StationData | typeof NO_STATION> {
    const id = new RegExp(`^${system}:([A-Za-z0-9_-]{1,40})$`).exec(station.id)?.[1];
    if (!id || !index.stations.includes(id)) return NO_STATION;
    const path = `stations/${id}.json`;
    const kept = files.get(path)?.value;
    if (isObject(kept) && kept.build !== index.build) files.delete(path);
    const raw = await file(path, ctx, reload);
    if (raw === undefined) throw new Error(`Missing: ${path}`); // the index has it, so its file is yet to come
    return { index, station: checkStation(raw, station.id, index) };
  }

  /** Undefined for each station that could not be read. */
  async function attempt(stations: readonly Station[], ctx: Reading, reload: boolean) {
    try {
      const index = checkIndex(await file("index.json", ctx, reload), system);
      ctx.onIndex();
      if (!reload && ctx.now >= coveredUntil(index)) return stations.map(() => undefined); // there may be a newer one
      return await Promise.all(stations.map((s) => one(s, index, ctx, reload).catch(() => undefined)));
    } catch {
      return stations.map(() => undefined);
    }
  }

  return {
    async read(stations, context, onIndex = () => {}) {
      if (Math.abs(context.now - missingAt) < MISSING_SECONDS) return stations.map(() => "upstream_unavailable");
      // One limit for all files, the first and the second attempt together.
      return withLimit(readMs, async (signal) => {
        const ctx = { ...context, signal, onIndex };
        const first = await attempt(stations, ctx, false);
        if (first.every((x) => x !== undefined)) return first;
        // Damaged, ended or from two builds. Go past any cache, but not on every request.
        const mayReload = Math.abs(ctx.now - reloadedAt) >= RELOAD_SECONDS;
        if (mayReload) reloadedAt = ctx.now;
        const second = mayReload ? await attempt(stations, ctx, true) : await ended(stations, ctx);
        return stations.map((_, i) => first[i] ?? second[i] ?? "upstream_unavailable");
      });
    },
  };

  /** An ended timetable still names lines and destinations for live trains, and has the last night's trips. */
  async function ended(stations: readonly Station[], ctx: Reading) {
    try {
      const index = checkIndex(files.get("index.json")?.value, system);
      return await Promise.all(stations.map((s) => one(s, index, ctx, false).catch(() => undefined)));
    } catch {
      return stations.map(() => undefined);
    }
  }
}
