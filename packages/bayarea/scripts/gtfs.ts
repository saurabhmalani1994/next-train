/** GTFS reading shared by the three agencies. Build only. */
import { csvRecords } from "@train-time/data/csv";
import { addDays, weekday } from "../src/time.ts";

export type GtfsFiles = Record<string, string>;
export const GTFS_FILES = ["stops.txt", "routes.txt", "trips.txt", "stop_times.txt", "calendar.txt", "calendar_dates.txt", "directions.txt"];

export function file(files: GtfsFiles, name: string): string {
  const text = files[name];
  if (!text) throw new Error(`GTFS feed has no ${name}, or it is empty`);
  return text;
}

/** Minutes, rounded down so that nobody is told a train leaves later than it does. */
export function minutes(time: string): number {
  const m = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(time);
  if (!m) throw new Error(`Bad GTFS time "${time}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Longer than any real timetable. A date such as 99991231 would keep the build busy for hours. */
const MAX_DAYS = 3 * 366;

/** A real date as YYYYMMDD. */
function checkDate(date: string): string {
  if (!/^20\d{6}$/.test(date) || addDays(date, 0) !== date) throw new Error(`Bad GTFS date "${date}"`);
  return date;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

/** The dates each service runs on, from `from` onwards. */
export function serviceDates(files: GtfsFiles, from: string): Map<string, Set<string>> {
  const dates = new Map<string, Set<string>>();
  const of = (id: string) => dates.get(id) ?? dates.set(id, new Set()).get(id)!;
  for (const c of csvRecords(file(files, "calendar.txt"), ["service_id", "start_date", "end_date", ...DAYS])) {
    const set = of(c.service_id);
    if (checkDate(c.end_date) > addDays(checkDate(c.start_date), MAX_DAYS)) throw new Error(`Service ${c.service_id} runs from ${c.start_date} to ${c.end_date}`);
    for (let d = c.start_date; d <= c.end_date; d = addDays(d, 1)) if (d >= from && c[DAYS[weekday(d)]!] === "1") set.add(d);
  }
  for (const e of csvRecords(file(files, "calendar_dates.txt"), ["service_id", "date", "exception_type"])) {
    if (e.exception_type !== "1" && e.exception_type !== "2") throw new Error(`Unknown exception_type "${e.exception_type}"`);
    if (checkDate(e.date) < from) continue;
    if (e.exception_type === "1") of(e.service_id).add(e.date);
    else of(e.service_id).delete(e.date);
  }
  return dates;
}

export interface Stop { id: string; code: string; name: string; lat: number; lon: number; type: string; parent: string; platform: string }

export function readStops(files: GtfsFiles): Map<string, Stop> {
  const stops = new Map<string, Stop>();
  for (const s of csvRecords(file(files, "stops.txt"), ["stop_id", "stop_code", "stop_name", "stop_lat", "stop_lon"])) {
    stops.set(s.stop_id, {
      id: s.stop_id, code: s.stop_code, name: s.stop_name.replace(/\s+/g, " "), lat: Number(s.stop_lat), lon: Number(s.stop_lon),
      type: s.location_type || "0", parent: s.parent_station ?? "", platform: s.platform_code ?? "",
    });
  }
  return stops;
}

export interface RawTrip { id: string; route: string; service: string; headsign: string; direction: string; calls: { stop: string; minute: number }[] }

/** Trips of the wanted routes that run on some date, with their stops in order. */
export function readTrips(files: GtfsFiles, wanted: (route: string) => boolean, dates: Map<string, Set<string>>): RawTrip[] {
  const trips = new Map<string, RawTrip & { at: number[] }>();
  for (const t of csvRecords(file(files, "trips.txt"), ["route_id", "service_id", "trip_id", "trip_headsign", "direction_id"])) {
    if (!wanted(t.route_id) || !dates.get(t.service_id)?.size) continue;
    if (trips.has(t.trip_id)) throw new Error(`Trip ${t.trip_id} is listed twice`);
    trips.set(t.trip_id, { id: t.trip_id, route: t.route_id, service: t.service_id, headsign: t.trip_headsign, direction: t.direction_id, calls: [], at: [] });
  }
  for (const s of csvRecords(file(files, "stop_times.txt"), ["trip_id", "stop_id", "departure_time", "stop_sequence"])) {
    const trip = trips.get(s.trip_id);
    if (!trip) continue;
    // None of these feeds uses such calls. If one starts to, look at it before showing them as departures.
    if ((s.pickup_type || "0") !== "0") throw new Error(`Trip ${s.trip_id} has pickup_type ${s.pickup_type}`);
    trip.calls.push({ stop: s.stop_id, minute: minutes(s.departure_time) });
    trip.at.push(Number(s.stop_sequence));
  }
  return [...trips.values()].map(({ at, ...trip }) => {
    if (trip.calls.length < 2) throw new Error(`Trip ${trip.id} has ${trip.calls.length} stops`);
    const order = at.map((_, i) => i).sort((a, b) => at[a]! - at[b]!);
    const calls = order.map((i) => trip.calls[i]!);
    if (calls.some((c, i) => i > 0 && c.minute < calls[i - 1]!.minute)) throw new Error(`Trip ${trip.id} runs backwards in time`);
    return { ...trip, calls };
  });
}

/** Black or white: the operator's own choice if it can be read (contrast 3 or more, enough for large bold text), otherwise the better one. */
export function textColor(background: string, official: string): string {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(background.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const contrast: Record<string, number> = { "000000": (light + 0.05) / 0.05, FFFFFF: 1.05 / (light + 0.05) };
  if (contrast[official]! >= 3) return official;
  return contrast["000000"]! >= contrast.FFFFFF! ? "000000" : "FFFFFF";
}

export function colors(color: string, text: string): { color?: string; textColor?: string } {
  const hex = color.trim().toUpperCase();
  return /^[0-9A-F]{6}$/.test(hex) ? { color: hex, textColor: textColor(hex, text.trim().toUpperCase()) } : {};
}
