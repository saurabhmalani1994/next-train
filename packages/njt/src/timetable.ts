import type { Departure, Provider, ProviderContext, Station, StationResult } from "@train-time/shared";
import { nextDepartures, serviceDayStart, type NjtIndex, type NjtRow, type NjtStationFile } from "@train-time/data/njt";
import { njtLine, riderName } from "./lines.ts";
import { STATION_CODES } from "./station-codes.ts";
import { newYorkDate } from "./time.ts";

/**
 * Loads one timetable file: "index.json" or "stations/<stop_id>.json".
 * Resolves to undefined when the file does not exist and rejects on any other failure.
 * `reload` asks for a copy that did not come from an HTTP cache.
 */
export type LoadTimetable = (path: string, ctx: ProviderContext, options: { reload: boolean }) => Promise<unknown>;

/**
 * Loads the files over HTTP from the folder that holds index.json. Give `ownFetch` where `ctx.fetch` counts each request as a
 * call to the live feed.
 */
export function httpTimetable(baseUrl: string, timeoutMs = 15_000, ownFetch?: typeof fetch): LoadTimetable {
  const base = baseUrl.replace(/\/*$/, "/");
  return async (path, ctx, { reload }) => {
    const fetch = ownFetch ?? ctx.fetch; // called unbound: browsers and Workers reject fetch as a method of another object
    // Not AbortSignal.timeout, which cannot be cancelled: a timer that runs on would keep the Worker's shared object active.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await fetch(base + path + (reload ? `?fresh=${ctx.now}` : ""), { // a new URL, for caches that ignore no-store
        signal: abort.signal, ...(reload ? { cache: "no-store" } : {}),
      });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`Timetable file ${path}: HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  };
}

/** What the live feed last said about a scheduled train. A departed train is left out, a cancelled one is marked. */
export type Fate = "cancelled" | "departed" | undefined;
export type KnownFate = (station: Station, train: string, departure: Departure) => Fate;

export interface Timetable {
  lookup(stations: readonly Station[], ctx: ProviderContext, fate?: KnownFate): Promise<StationResult[]>;
}

/** Longer-lived copies are refreshed so a long-running tab or Worker picks up a new timetable. */
const REFRESH_SECONDS = 3600;
const RELOAD_SECONDS = 300;
const PUBLISHING_SECONDS = 15;
/** A reload is shared, so one that never ends would block its station for good. */
const RELOAD_LIMIT_MS = 20_000;
/** Its event trains are not in the published timetable, so its list can never be called complete. */
const MEADOWLANDS = "40570";
const WINDOW = 2 * 3600;
const PER_LINE = 3;
/** Not reached by the current timetable, whose longest list is 61 (Secaucus, morning peak). */
const MOST = 100;
const DAY = 86_400;

/**
 * What riders need out of a day's departures: every train in the next two hours, then the next three of each line
 * and destination. Cancelled trains do not count towards the three. `cutAt` is set if the list had to be shortened.
 */
export function choose(sorted: Departure[], now: number): { departures: Departure[]; cutAt?: number } {
  const seen = new Map<string, number>();
  const departures = sorted.filter((d) => {
    const key = `${d.route}|${d.destination}`;
    const before = seen.get(key) ?? 0;
    if (!d.cancelled) seen.set(key, before + 1);
    return d.departsAt <= now + WINDOW || before < PER_LINE;
  });
  if (departures.length <= MOST) return { departures };
  return { departures: departures.slice(0, MOST), cutAt: departures[MOST - 1].departsAt };
}

export const stopId = (station: Station) => /^njt:(\d{1,9})$/.exec(station.id)?.[1];
/** The timetable pads train numbers with zeros; the live feed may not. */
export const trainNumber = (raw: string) => raw.trim().toUpperCase().replace(/^0+(?=.)/, "");

export const failure = (station: Station, error: "unknown_station" | "upstream_unavailable"): StationResult =>
  ({ stationId: station.id, status: "error", error });

export const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isDate = (x: unknown): x is string => typeof x === "string" && /^\d{8}$/.test(x);

function checkIndex(x: unknown): NjtIndex {
  const ok = isObject(x) && x.version === 1 && typeof x.build === "string" && isDate(x.firstDate) && isDate(x.lastDate)
    && Number.isFinite(Date.parse(String(x.generatedAt)))
    && typeof x.maxTime === "number" && x.maxTime >= 0 && x.maxTime <= 7 * DAY
    && Array.isArray(x.routes) && x.routes.every((r) => isObject(r) && typeof r.shortName === "string")
    && Array.isArray(x.destinations) && x.destinations.every((d) => typeof d === "string")
    && isObject(x.dates) && Object.values(x.dates).every(Array.isArray);
  if (!ok) throw new Error("Timetable index is malformed");
  return x as unknown as NjtIndex;
}

function checkStation(x: unknown, id: string, index: NjtIndex): NjtStationFile {
  const row = (r: unknown) => Array.isArray(r) && Number.isFinite(r[0]) && typeof r[3] === "string"
    && index.routes[r[1]]?.shortName !== undefined && typeof index.destinations[r[2]] === "string";
  const ok = isObject(x) && x.version === 1 && x.build === index.build && x.stationId === id && isObject(x.services)
    && Object.values(x.services).every((rows) => Array.isArray(rows) && rows.every(row));
  if (!ok) throw new Error("Timetable station file is malformed or from another build");
  return x as unknown as NjtStationFile;
}

interface Prepared {
  build: string;
  rows: NjtRow[];
  /** The station file with each row pointing at its own place in `rows`. */
  station: NjtStationFile;
  destinations: string[];
}

/** Checked and numbered once per download, because a Worker has little processor time per request. */
function prepare(x: unknown, id: string, index: NjtIndex): Prepared {
  const station = checkStation(x, id, index);
  const rows: NjtRow[] = [];
  const services = Object.fromEntries(Object.entries(station.services).map(([service, list]) =>
    [service, list.map((row): NjtRow => [row[0], row[1], rows.push(row) - 1, row[3]])]));
  return { build: index.build, rows, station: { ...station, services }, destinations: rows.map((_, i) => String(i)) };
}

/**
 * The only use of nextDepartures. It does not return train numbers, so each row has its own destination entry
 * to find it again. That also means listing repeated trains once has to be done here.
 */
function lookUp(index: NjtIndex, { rows, station, destinations }: Prepared, now: number, fate: (train: string, departure: Departure) => Fate) {
  const end = endOf(index.lastDate);
  // Over, with its last after-midnight trains gone. The app can then say that the timetable has ended.
  if (now > serviceDayStart(index.lastDate) + index.maxTime) return { departures: [], coveredUntil: end };
  const found = nextDepartures({ ...index, destinations }, station, now, { limit: Infinity });

  // The feed sometimes lists one train under two numbers. What is known of either is true of both.
  const trains = new Map<string, Departure | undefined>();
  for (const departure of found.departures) {
    const [, routeNo, destinationNo, train] = rows[Number(departure.destination)];
    const key = `${departure.departsAt}|${routeNo}|${destinationNo}`;
    const earlier = trains.get(key);
    if (trains.has(key) && (!earlier || earlier.cancelled)) continue;
    const shown: Departure = {
      ...departure,
      route: njtLine(departure.route)?.badge ?? departure.route,
      destination: riderName(index.destinations[destinationNo]),
    };
    const known = fate(trainNumber(train), shown);
    trains.set(key, known === "departed" ? undefined : known === "cancelled" ? { ...shown, cancelled: true } : shown);
  }
  const { departures, cutAt } = choose([...trains.values()].filter((d) => d !== undefined), now);
  if (departures.length === 0 && now < end && index.dates[newYorkDate(now)]?.length === 0) throw new Error("No service is known today");
  const { complete, coveredUntil } = found;
  if (complete && cutAt === undefined) return { departures };
  return { departures, coveredUntil: Math.min(coveredUntil, cutAt ?? Infinity) };
}

/** Midnight at the end of a service date. */
function endOf(date: string): number {
  const next = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) + 1));
  return serviceDayStart(next.toISOString().slice(0, 10).replaceAll("-", ""));
}

const buildOf = (raw: unknown) => (isObject(raw) && typeof raw.build === "string" ? raw.build : undefined);

export function createTimetable(load: LoadTimetable): Timetable {
  let cachedIndex: { at: number; value: NjtIndex } | undefined;
  const prepared = new Map<string, { at: number; value: Prepared }>();
  const isFresh = (cached: { at: number } | undefined, now: number) => cached !== undefined && Math.abs(now - cached.at) < REFRESH_SECONDS;

  /**
   * Loads past the caches are limited by what they are for. A build that has just appeared is tried again after
   * 15 seconds, because its files are published moments apart; anything else after five minutes.
   */
  const reloads = new Map<string, { first: number; last: number }>();
  function mayReload(purpose: string, now: number, publishing: boolean): boolean {
    const done = reloads.get(purpose);
    if (!done) return true;
    const wait = publishing && Math.abs(now - done.first) < RELOAD_SECONDS ? PUBLISHING_SECONDS : RELOAD_SECONDS;
    return Math.abs(now - done.last) >= wait;
  }
  /**
   * One reload at a time for each purpose; requests that come meanwhile wait for the same one. Undefined if refused or
   * failed. Sharing it is why a plain Worker may not keep this object between requests (see README).
   */
  const reloading = new Map<string, Promise<unknown>>();
  function reload<T>(purpose: string, now: number, publishing: boolean, work: () => Promise<T>): Promise<T | undefined> {
    const running = reloading.get(purpose) as Promise<T | undefined> | undefined;
    if (running) return running;
    if (!mayReload(purpose, now, publishing)) return Promise.resolve(undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), RELOAD_LIMIT_MS); });
    const job = Promise.race([work().catch(() => undefined), late]).finally(() => {
      clearTimeout(timer);
      reloads.set(purpose, { first: reloads.get(purpose)?.first ?? now, last: now });
      reloading.delete(purpose);
    });
    reloading.set(purpose, job);
    return job;
  }

  async function loadIndex(ctx: ProviderContext, reload: boolean): Promise<NjtIndex> {
    const value = checkIndex(await load("index.json", ctx, { reload }));
    // A request that started earlier may finish later, with an older copy.
    const other = cachedIndex;
    if (other && Math.abs(ctx.now - other.at) < 60 && Date.parse(other.value.generatedAt) > Date.parse(value.generatedAt)) return other.value;
    cachedIndex = { at: ctx.now, value };
    return value;
  }

  /** The index, renewed every hour, or at once when it is damaged or its timetable has ended. */
  async function currentIndex(ctx: ProviderContext): Promise<NjtIndex> {
    let index = cachedIndex?.value;
    if (!isFresh(cachedIndex, ctx.now)) index = await loadIndex(ctx, false).catch(() => index);
    const purpose = index ? `ended ${index.build}` : "index";
    if (!index || ctx.now >= endOf(index.lastDate)) {
      index = await reload(purpose, ctx.now, false, () => loadIndex(ctx, true)) ?? cachedIndex?.value;
    }
    if (!index) throw new Error("No timetable index");
    return index;
  }

  /** Undefined if the station's timetable cannot be had, null if there is none. */
  async function find(station: Station, index: NjtIndex, ctx: ProviderContext) {
    const { now } = ctx;
    const path = `stations/${stopId(station)}.json`;
    const cached = prepared.get(path);
    const matching = cached?.value.build === index.build ? { index, file: cached.value } : undefined;
    if (matching && isFresh(cached, now)) return matching;
    const use = (raw: unknown, by: NjtIndex) => {
      const file = prepare(raw, station.id, by);
      prepared.set(path, { at: now, value: file });
      return { index: by, file };
    };

    let raw: unknown;
    try {
      raw = await load(path, ctx, { reload: false });
      if (raw === undefined) return null;
      if (buildOf(raw) === index.build) return use(raw, index);
    } catch { /* unreachable or damaged: tried again below */ }

    // From another build: one of the two files is old. First the index, since a station file is the likelier to be new.
    const build = buildOf(raw);
    const mismatch = build !== undefined && build !== index.build;
    if (mismatch) {
      // Another request may have fetched it meanwhile.
      if (cachedIndex?.value.build !== build) await reload(`build ${build}`, now, true, () => loadIndex(ctx, true));
      index = cachedIndex?.value ?? index;
      if (index.build === build) {
        try { return use(raw, index); } catch { /* damaged */ }
      }
    }
    const purpose = `${path} ${index.build}`;
    const again = await reload(purpose, now, mismatch, () => load(path, ctx, { reload: true }));
    try { if (again !== undefined) return use(again, index); } catch { /* still not right */ }
    const newest = prepared.get(path); // another request may have had more luck
    return newest?.value.build === index.build ? { index, file: newest.value } : matching; // older than an hour, but whole
  }

  return {
    async lookup(stations, ctx, fate = () => undefined) {
      // Only known stations cause a download, so made-up IDs cost nothing, even while the index cannot be loaded.
      const known = new Set(stations.filter((s) => Object.hasOwn(STATION_CODES, stopId(s) ?? "")));
      const index = known.size > 0 ? await currentIndex(ctx).catch(() => undefined) : undefined;

      return Promise.all(stations.map(async (s): Promise<StationResult> => {
        if (!known.has(s)) return failure(s, "unknown_station");
        if (!index) return failure(s, "upstream_unavailable");
        try {
          const found = await find(s, index, ctx);
          if (!found) return failure(s, found === null ? "unknown_station" : "upstream_unavailable");
          const result = lookUp(found.index, found.file, ctx.now, (train, departure) => fate(s, train, departure));
          const feedUpdatedAt = Math.min(ctx.now, Math.floor(Date.parse(found.index.generatedAt) / 1000));
          return { stationId: s.id, status: "ok", feedUpdatedAt, ...result, ...(stopId(s) === MEADOWLANDS ? { incomplete: true } : {}) };
        } catch {
          return failure(s, "upstream_unavailable");
        }
      }));
    },
  };
}

/** Published timetable only. Runs in the browser or the Worker; every departure is "scheduled". */
export function createNjtTimetableProvider(options: { load: LoadTimetable }): Provider {
  const timetable = createTimetable(options.load);
  return { system: "njt", departures: (stations, ctx) => timetable.lookup(stations, ctx) };
}
