/** Reads the NJ Transit timetable files. Web-standard APIs only, so it runs in browsers and Workers. */
import type { Departure, StationId } from "@train-time/shared";

/** [seconds after the start of the service day (may exceed 86400), route index, destination index, train number] */
export type NjtRow = [number, number, number, string];

/** njt/index.json */
export interface NjtIndex {
  version: 1;
  /** Must equal the station file's, so files from different builds are never mixed. */
  build: string;
  generatedAt: string;
  timezone: "America/New_York";
  /** YYYYMMDD, inclusive. */
  firstDate: string;
  lastDate: string;
  /** Largest departure time in any row. */
  maxTime: number;
  routes: { shortName: string; name: string; color?: string; textColor?: string }[];
  destinations: string[];
  /** Service date to the service numbers running that day. */
  dates: Record<string, number[]>;
}

/** njt/stations/<stop_id>.json */
export interface NjtStationFile {
  version: 1;
  build: string;
  stationId: StationId;
  /** Service number to departures, sorted by time. */
  services: Record<string, NjtRow[]>;
}

const DAY = 86_400;
const newYork = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
});

function localParts(unix: number) {
  const p = Object.fromEntries(newYork.formatToParts(unix * 1000).map((x) => [x.type, x.value]));
  return { date: `${p.year}${p.month}${p.day}`, hour: Number(p.hour) };
}

const utcDay = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)) / 1000;
const dateString = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10).replaceAll("-", "");

/**
 * Unix time that GTFS times on this service date count from: local noon minus 12 hours.
 * That is local midnight except on the two daylight saving change days.
 */
export function serviceDayStart(date: string): number {
  const guess = utcDay(date) + 17 * 3600; // noon EST, or 13:00 EDT
  return guess - (localParts(guess).hour - 12) * 3600 - 12 * 3600;
}

export interface LookupOptions {
  /** Default 10. */
  limit?: number;
  /** How far ahead to look. Default 24 hours. */
  horizonSeconds?: number;
}

export interface Lookup {
  departures: Departure[];
  /**
   * False when the timetable ends (or has not begun) inside the time asked about, so departures may be missing.
   * The app must say so, and must not read an empty list as "no trains".
   */
  complete: boolean;
  /** Unix seconds: the end of the last date in the timetable. Later departures are not all known. */
  coveredUntil: number;
}

/**
 * Next scheduled departures at or after `now` (Unix seconds), soonest first.
 * Throws before the first date and once the last date's trips are all over, so stale data is never shown as
 * "no trains". Also throws if a date inside the timetable's range is missing.
 */
export function nextDepartures(index: NjtIndex, station: NjtStationFile, now: number, options: LookupOptions = {}): Lookup {
  const { limit = 10, horizonSeconds = DAY } = options;
  if (index.build !== station.build) throw new Error(`Timetable files are from different builds (${index.build}, ${station.build})`);
  const today = localParts(now).date;
  const lastStart = serviceDayStart(index.lastDate);
  if (today < index.firstDate || now > lastStart + index.maxTime) {
    throw new Error(`Timetable covers ${index.firstDate} to ${index.lastDate}, not ${today}`);
  }
  const until = now + horizonSeconds;
  const found = new Map<string, Departure>(); // two trains can share one route, destination and time
  const first = utcDay(today) - Math.ceil(index.maxTime / DAY) * DAY; // earlier days' after-midnight trips
  for (let day = first; day <= utcDay(localParts(until).date) + DAY; day += DAY) {
    const date = dateString(day);
    if (date < index.firstDate || date > index.lastDate) continue;
    const running = index.dates[date];
    if (!running) throw new Error(`Timetable has no entry for ${date}`);
    const start = serviceDayStart(date);
    for (const service of running) {
      for (const [time, routeNo, destination] of station.services[service] ?? []) {
        const departsAt = start + time;
        if (departsAt < now || departsAt > until) continue;
        const route = index.routes[routeNo];
        found.set(`${departsAt}|${routeNo}|${destination}`, {
          route: route.shortName,
          ...(route.color ? { color: route.color, textColor: route.textColor } : {}),
          destination: index.destinations[destination],
          departsAt,
          source: "scheduled",
        });
      }
    }
  }
  const departures = [...found.values()].sort((a, b) => a.departsAt - b.departsAt).slice(0, limit);
  const coveredUntil = serviceDayStart(dateString(utcDay(index.lastDate) + DAY));
  // Early on the first date, the day before's after-midnight trips are unknown.
  const begun = now >= serviceDayStart(index.firstDate) + index.maxTime - DAY;
  const filled = departures.length === limit && departures.every((d) => d.departsAt <= coveredUntil);
  return { departures, complete: begun && (until <= coveredUntil || filled), coveredUntil };
}
