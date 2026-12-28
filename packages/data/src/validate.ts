import { distanceMeters, type Station } from "@train-time/shared";
import { njtLine } from "../../njt/src/lines.ts";
import type { NjtBuild } from "./njt.ts";
import { nextDepartures } from "./njt-lookup.ts";

/** Covers NY, NJ and the NJ Transit rail ends in Philadelphia and Port Jervis. */
export const REGION = { minLat: 39.3, maxLat: 41.55, minLon: -75.25, maxLon: -73.7 };

export const EXPECTED: Record<"subway" | "path" | "njt", [min: number, max: number]> = {
  subway: [450, 550],
  path: [13, 13],
  njt: [150, 200],
};

export function checkStations(stations: readonly Station[]): void {
  const ids = new Set<string>();
  for (const s of stations) {
    if (ids.has(s.id)) throw new Error(`Duplicate station ID ${s.id}`);
    ids.add(s.id);
    if (!s.id.startsWith(`${s.system}:`) || s.id.endsWith(":")) throw new Error(`Bad station ID ${s.id}`);
    if (!s.name) throw new Error(`${s.id} has no name`);
    const inside = s.lat >= REGION.minLat && s.lat <= REGION.maxLat && s.lon >= REGION.minLon && s.lon <= REGION.maxLon;
    if (!inside) throw new Error(`${s.id} is outside the region: ${s.lat}, ${s.lon}`);
    if (!s.routes.length || s.routes.some((r) => !r)) throw new Error(`${s.id} has no routes or an empty route name`);
  }
}

export function checkCounts(stations: readonly Station[], systems: readonly (keyof typeof EXPECTED)[]): void {
  for (const system of systems) {
    const [min, max] = EXPECTED[system];
    const n = stations.filter((s) => s.system === system).length;
    if (n < min || n > max) throw new Error(`Implausible ${system} station count ${n}, expected ${min} to ${max}`);
  }
}

/** About two thirds of a normal NJ Transit rail timetable. A fresh machine has no earlier build to compare with. */
export const NJT_FLOOR = { routes: 10, weekdayDepartures: 6000, weekendDepartures: 3500 };

export function checkNjtSize(njt: { routes: Record<string, unknown>; weekdayDepartures: number; weekendDepartures: number }): void {
  const found = { routes: Object.keys(njt.routes).length, weekdayDepartures: njt.weekdayDepartures, weekendDepartures: njt.weekendDepartures };
  for (const [key, min] of Object.entries(NJT_FLOOR) as [keyof typeof NJT_FLOOR, number][]) {
    if (found[key] < min) throw new Error(`Implausible NJ Transit timetable: ${key} ${found[key]}, expected at least ${min}`);
  }
}

/** The timetable's route codes that the app's own table (packages/njt/src/lines.ts) names. */
export const NJT_CODES = ["ATLC", "BNTN", "BNTNM", "MNBN", "MNBNP", "MNE", "MNEG", "MRL", "NEC", "NJCL", "NJCLL", "PASC", "PRIN", "RARV"];

/** Runs for events only, so a timetable without it is normal. */
const EVENT_CODE = "MRL";
/** Under half of what the quietest code has on a normal weekday. */
export const MIN_WEEKDAY_TRIPS = 5;

/**
 * Every code must have its trains, whatever there is to compare with: several share one line's badge, so a line can
 * be there while part of it is gone. `routes` is trips per date by code. Returns a warning if the Meadowlands line is
 * absent.
 */
export function checkNjtLines(routes: Readonly<Record<string, { weekday: number }>>): string | undefined {
  const short = NJT_CODES.filter((code) => code !== EVENT_CODE && !((routes[code]?.weekday ?? 0) >= MIN_WEEKDAY_TRIPS)).map(
    (code) => `${njtLine(code)!.name} (${code}, ${routes[code]?.weekday ?? 0})`,
  );
  if (short.length) throw new Error(`NJ Transit timetable has under ${MIN_WEEKDAY_TRIPS} trains a weekday on: ${short.join(", ")}`);
  if (!routes[EVENT_CODE]) return `NJ Transit timetable has no trains on the ${njtLine(EVENT_CODE)!.name} (runs for events only)`;
}

/**
 * The average over the whole timetable hides a line that is missing only now, so look at the next 7 days, today in
 * New York included. A code with no train on any of them fails; one with trains only at the weekend is returned as a
 * warning. A holiday without its trains changes neither.
 */
export function checkNjtWeek(njt: Pick<NjtBuild, "index" | "timetables">, now: number): string[] {
  const running = new Map<string, Set<string>>(); // service number to codes
  for (const file of njt.timetables.values()) {
    for (const [service, rows] of Object.entries(file.services)) {
      const codes = running.get(service) ?? running.set(service, new Set()).get(service)!;
      for (const [, route] of rows) codes.add(njt.index.routes[route]!.shortName);
    }
  }
  const today = Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now * 1000));
  const any = new Set<string>();
  const weekdays = new Set<string>();
  for (let i = 0; i < 7; i++) {
    const day = new Date(today + i * 86_400_000);
    const weekday = day.getUTCDay() % 6 !== 0;
    for (const service of njt.index.dates[day.toISOString().slice(0, 10).replaceAll("-", "")] ?? []) {
      for (const code of running.get(String(service)) ?? []) {
        any.add(code);
        if (weekday) weekdays.add(code);
      }
    }
  }
  const named = (codes: string[]) => codes.map((code) => `${njtLine(code)!.name} (${code})`).join(", ");
  const required = NJT_CODES.filter((code) => code !== EVENT_CODE);
  const none = required.filter((code) => !any.has(code));
  if (none.length) throw new Error(`NJ Transit timetable has no trains in the next 7 days on: ${named(none)}`);
  const weekend = required.filter((code) => !weekdays.has(code));
  return weekend.length ? [`NJ Transit timetable has no trains on any weekday of the next 7 days on: ${named(weekend)}`] : [];
}

/** New York Penn must have trains in the next day, or the timetable is expired or broken. */
export function checkTimetable(njt: NjtBuild, now: number): void {
  const penn = njt.stations.find((s) => s.name === "New York Penn Station");
  if (!penn) throw new Error("New York Penn Station is missing from NJ Transit");
  const file = njt.timetables.get(penn.id.slice("njt:".length))!;
  const found = nextDepartures(njt.index, file, now, { limit: 1000 }).departures.length;
  if (found < 50) throw new Error(`Only ${found} departures from New York Penn in the next 24 hours`);
}

/** Catches a mistyped hand-kept coordinate where an official NJ Transit stop is at the same station. */
export function checkPathAgainstNjt(stations: readonly Station[]): void {
  for (const [code, njtName] of [["NWK", "Newark Penn Station"], ["HOB", "Hoboken"]]) {
    const path = stations.find((s) => s.id === `path:${code}`);
    const njt = stations.find((s) => s.system === "njt" && s.name === njtName);
    if (!path || !njt) throw new Error(`Cannot cross-check path:${code} against NJ Transit "${njtName}"`);
    const meters = distanceMeters(path.lat, path.lon, njt.lat, njt.lon);
    if (meters > 400) throw new Error(`path:${code} is ${Math.round(meters)} m from NJ Transit "${njtName}"`);
  }
}

/** A few new stations may be missing from the MTA dataset for a while; more means the dataset is broken. */
export function checkMtaDetails(stations: readonly Station[], unmatched: readonly string[]): void {
  if (unmatched.length > 5) throw new Error(`${unmatched.length} subway stations are not in the MTA stations dataset`);
  const labelled = stations.filter((s) => s.directions).length;
  if (labelled < 450) throw new Error(`Only ${labelled} subway stations have direction labels`);
  const complexes = new Set(stations.flatMap((s) => (s.system === "subway" ? (s.complex ?? []) : []))).size;
  if (complexes < 25 || complexes > 60) throw new Error(`Implausible station complex count ${complexes}`);
}

/** A date with no service inside the range would look like a day without trains. */
export function checkDates(index: NjtBuild["index"]): void {
  const day = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6)) / 86_400_000;
  const expected = day(index.lastDate) - day(index.firstDate) + 1;
  const found = Object.keys(index.dates).length;
  if (found !== expected) throw new Error(`NJ Transit timetable has ${found} of ${expected} dates between ${index.firstDate} and ${index.lastDate}`);
}
