/**
 * Figures about a build, so the next build can spot a partial feed: dist-data/stats.json for the committed data,
 * dist-built/njt-stats.json for NJ Transit.
 */
import { createHash } from "node:crypto";
import type { Station } from "@train-time/shared";
import { csvRecords } from "./csv.ts";
import { file, type GtfsFiles } from "./gtfs.ts";
import { serviceDates } from "./njt.ts";
import type { NjtIndex, NjtStationFile } from "./njt-lookup.ts";

export const DAY_KINDS = ["weekday", "saturday", "sunday"] as const;
/** Mean trips per date of each kind of day. */
export type PerDay = Record<(typeof DAY_KINDS)[number], number>;

export interface Stats {
  subway: {
    stations: number;
    stationRoutes: number;
    stopTimes: number;
    /** Mean trips per date of each kind, so that renaming a service_id changes nothing. */
    weekdayTrips: number;
    saturdayTrips: number;
    sundayTrips: number;
    /** By route_id. */
    routes: Record<string, PerDay>;
  };
  path: { stations: number };
  /** Hash of the stations in stations.json, so that hand edits are noticed. */
  stationsHash: string;
}

/** Kept apart, because nothing made from NJ Transit's file is committed. */
export interface NjtStats {
  njt: {
    stations: number;
    /** Mean departure rows per date, weekdays and weekends separately. */
    weekdayDepartures: number;
    weekendDepartures: number;
    lastDate: string;
    /** By route short name. */
    routes: Record<string, PerDay>;
  };
}

export const stationsHash = (stations: readonly Station[]) =>
  createHash("sha256").update(JSON.stringify(stations)).digest("hex").slice(0, 12);

const weekday = (date: string) => new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T12:00:00Z`).getUTCDay();
/** To two decimals, rounding up so that a rare service never reads as none. */
const hundredth = (n: number) => Math.ceil(n * 100 - 1e-9) / 100 || 0; // || 0 turns -0 into 0

/** Trips per date: by kind of day, and by route. `name` turns a route_id into the key to report, or drops it. */
export function tripFigures(files: GtfsFiles, name: (routeId: string) => string | undefined) {
  const dates = serviceDates(files);
  const all = new Set([...dates.values()].flatMap((d) => [...d]));
  const kinds = { weekday: 0, saturday: 0, sunday: 0 };
  const kindOf = (date: string) => (weekday(date) === 0 ? "sunday" : weekday(date) === 6 ? "saturday" : "weekday");
  const days = { weekday: 0, saturday: 0, sunday: 0 };
  for (const date of all) days[kindOf(date)]++;
  const routes: Record<string, PerDay> = {};
  for (const t of csvRecords(file(files, "trips.txt"), ["route_id", "service_id"])) {
    const route = name(t.route_id);
    if (route === undefined) continue;
    const running = dates.get(t.service_id) ?? [];
    for (const date of running) {
      kinds[kindOf(date)]++;
      (routes[route] ??= { weekday: 0, saturday: 0, sunday: 0 })[kindOf(date)]++;
    }
  }
  for (const r of Object.values(routes)) {
    for (const k of DAY_KINDS) r[k] = days[k] ? hundredth(r[k] / days[k]) : 0;
  }
  const mean = (k: keyof typeof kinds) => (days[k] ? Math.round(kinds[k] / days[k]) : 0);
  return { weekdayTrips: mean("weekday"), saturdayTrips: mean("saturday"), sundayTrips: mean("sunday"), routes };
}

export function departuresPerDate(index: NjtIndex, files: Iterable<NjtStationFile>) {
  const perService: number[] = [];
  for (const f of files) {
    for (const [service, rows] of Object.entries(f.services)) perService[+service] = (perService[+service] ?? 0) + rows.length;
  }
  const sums = { weekday: [0, 0], weekend: [0, 0] };
  for (const [date, services] of Object.entries(index.dates)) {
    const day = weekday(date);
    const sum = sums[day === 0 || day === 6 ? "weekend" : "weekday"];
    sum[0] += services.reduce((n, s) => n + (perService[s] ?? 0), 0);
    sum[1]++;
  }
  const mean = ([total, days]: number[]) => (days ? Math.round(total / days) : 0);
  return { weekdayDepartures: mean(sums.weekday), weekendDepartures: mean(sums.weekend) };
}

const numbers = (o: object | undefined, keys: readonly string[]) =>
  !!o && keys.every((k) => Number.isFinite((o as Record<string, unknown>)[k]));
const hasRoutes = (o: Record<string, PerDay> | undefined) =>
  !!o && Object.keys(o).length > 0 && Object.values(o).every((r) => numbers(r, DAY_KINDS));

/** Every figure must be there: a missing one would compare as "nothing fell". */
export function isStats(value: unknown): value is Stats {
  const s = value as Partial<Stats> | undefined;
  return (
    !!s &&
    numbers(s.subway, ["stations", "stationRoutes", "stopTimes", "weekdayTrips", "saturdayTrips", "sundayTrips"]) &&
    hasRoutes(s.subway!.routes) &&
    numbers(s.path, ["stations"]) &&
    typeof s.stationsHash === "string"
  );
}

export function isNjtStats(value: unknown): value is NjtStats {
  const s = value as Partial<NjtStats> | undefined;
  return (
    !!s &&
    numbers(s.njt, ["stations", "weekdayDepartures", "weekendDepartures"]) &&
    hasRoutes(s.njt!.routes) &&
    /^\d{8}$/.test(s.njt!.lastDate ?? "")
  );
}

/** Largest fall from the previous build that needs no confirmation. A route may lose up to half its trips. */
const ALLOWED = { stations: 0.02, stationRoutes: 0.05, stopTimes: 0.05, trips: 0.1, route: 0.5 };

/**
 * The Meadowlands Rail Line (MRL) runs for events only, so a feed with none, or none on some kind of day, is normal.
 * Its falls are logged and need no --accept. Named on purpose: every other route, however small, still does.
 */
const EVENT_ONLY = new Set(["njt.route.MRL"]);

export interface Drop {
  /** What to pass to --accept, with `value`. */
  key: string;
  /** The new figure. Absent only for no-baseline. */
  value?: number;
  message: string;
  /** Only worth a warning: the build goes ahead. */
  expected?: true;
}

/**
 * What the person running the build has checked: key to the lowest new figure they accept. A later build that
 * falls further still fails.
 */
export type Accepted = ReadonlyMap<string, number | undefined>;

export function parseAccept(args: readonly string[]): Accepted {
  const accepted = new Map<string, number | undefined>();
  for (const arg of args) {
    if (!arg.startsWith("--accept=")) throw new Error(`Unknown argument ${arg}; use --accept=<key>=<value>,...`);
    for (const item of arg.slice("--accept=".length).split(",")) {
      const [key, value, ...rest] = item.split("=");
      if (key === "no-baseline" && value === undefined) accepted.set(key, undefined);
      else if (key && value && Number.isFinite(Number(value)) && !rest.length) accepted.set(key, Number(value));
      else throw new Error(`--accept needs <key>=<value>, got "${item}"`);
    }
  }
  return accepted;
}

export const isAccepted = (drop: Drop, accepted: Accepted) =>
  accepted.has(drop.key) && (drop.value === undefined || drop.value >= (accepted.get(drop.key) ?? Infinity));

export const acceptArgument = (found: readonly Drop[]) =>
  `--accept=${found.map((d) => (d.value === undefined ? d.key : `${d.key}=${d.value}`)).join(",")}`;

function fallCheck(found: Drop[]) {
  return (key: string, before: number, after: number | undefined, allowed: number) => {
    if ((after ?? 0) < before * (1 - allowed)) found.push({ key, value: after ?? 0, message: `${before} -> ${after ?? 0}` });
  };
}

function routeFalls(found: Drop[], system: "subway" | "njt", previous: Record<string, PerDay>, next: Record<string, PerDay>): void {
  const check = fallCheck(found);
  for (const [route, before] of Object.entries(previous)) {
    const after = next[route];
    if (!after) found.push({ key: `${system}.route.${route}`, value: 0, message: "gone" });
    // Each kind of day on its own, so that losing all weekend trains cannot hide in a total.
    else for (const k of DAY_KINDS) check(`${system}.route.${route}.${k}`, before[k], after[k], ALLOWED.route);
  }
}

const markExpected = (found: Drop[]) =>
  found.map((d): Drop => (EVENT_ONLY.has(d.key.split(".").slice(0, 3).join(".")) ? { ...d, expected: true } : d));

/** Each figure of the committed data that fell further than allowed. */
export function drops(previous: Stats, next: Stats): Drop[] {
  const found: Drop[] = [];
  const check = fallCheck(found);
  for (const s of ["subway", "path"] as const) check(`${s}.stations`, previous[s].stations, next[s].stations, ALLOWED.stations);
  check("subway.stationRoutes", previous.subway.stationRoutes, next.subway.stationRoutes, ALLOWED.stationRoutes);
  check("subway.stopTimes", previous.subway.stopTimes, next.subway.stopTimes, ALLOWED.stopTimes);
  for (const k of ["weekdayTrips", "saturdayTrips", "sundayTrips"] as const) {
    check(`subway.${k}`, previous.subway[k], next.subway[k], ALLOWED.trips);
  }
  routeFalls(found, "subway", previous.subway.routes, next.subway.routes);
  return markExpected(found);
}

/** The same for NJ Transit. */
export function njtDrops(previous: NjtStats, next: NjtStats): Drop[] {
  const found: Drop[] = [];
  const check = fallCheck(found);
  check("njt.stations", previous.njt.stations, next.njt.stations, ALLOWED.stations);
  for (const k of ["weekdayDepartures", "weekendDepartures"] as const) check(`njt.${k}`, previous.njt[k], next.njt[k], ALLOWED.trips);
  routeFalls(found, "njt", previous.njt.routes, next.njt.routes);
  const lastDate = Number(next.njt.lastDate);
  if (lastDate < Number(previous.njt.lastDate)) {
    found.push({ key: "njt.lastDate", value: lastDate, message: `${previous.njt.lastDate} -> ${next.njt.lastDate}` });
  }
  return markExpected(found);
}
