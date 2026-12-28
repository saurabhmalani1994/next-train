/**
 * What a timetable says, whatever its build ID: two builds a day apart from the same agency file differ in their ID, their
 * first day and their numbering, but not in this. Used by the web build and, for the copy it holds, by the Android app.
 */
import type { Station } from "@train-time/shared";

/** <system>/newest.json: small, so the Android app reads it first. */
export interface Summary {
  version: 1;
  system: string;
  build: string;
  generatedAt: string;
  firstDate: string;
  lastDate: string;
  /** Hash of the station list. */
  stations: string;
  /** Hash of all else in the index but the build, its time and the dates. */
  rest: string;
  /** Service number to a hash of every train it has, and service date to the numbers running that day. */
  services: Record<string, string>;
  dates: Record<string, number[]>;
}

/** A timetable that is known to be well formed. The rows are those of NJ Transit, or groups with times for the Bay Area. */
interface Parts {
  system: string;
  index: { build: string; generatedAt: string; firstDate: string; lastDate: string; dates: Record<string, unknown[]>; routes: unknown[]; destinations?: unknown[]; directions?: unknown[]; origins?: unknown[] };
  stations: Station[];
  files: Record<string, unknown>;
}
interface File {
  stops?: unknown[];
  groups?: number[][];
  services: Record<string, [number, unknown, unknown, unknown][]>;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Hashed by the days they are for, or different in every build. */
const APART = ["build", "generatedAt", "firstDate", "lastDate", "dates"];

/** The rest of the index, in an order that does not depend on the numbering. Fields that nobody knows yet count too. */
function restOf(index: Parts["index"]): string {
  const fields = Object.entries(index).filter(([name]) => !APART.includes(name)).map(([name, value]) => {
    if (Array.isArray(value)) return [name, value.map((v) => JSON.stringify(v)).sort(byText)];
    if (typeof value !== "object" || value === null) return [name, value];
    const entries = Object.entries(value as Record<string, unknown>).map(([k, v]) => JSON.stringify([k, name === "ends" ? index.destinations?.[v as number] : v]));
    return [name, entries.sort(byText)];
  });
  return fields.map((f) => JSON.stringify(f)).sort(byText).join("\n");
}

/** The texts to hash, with every number replaced by what it stands for. */
export function textsOf({ index, stations, files }: Parts): { stations: string; rest: string; services: Record<string, string> } {
  const routes = index.routes.map((r) => JSON.stringify(r));
  const services = new Map<string, string[]>();
  const list = stations.map((s) => ({ id: s.id, text: JSON.stringify([s.id, s.name, s.lat, s.lon, s.routes, s.complex ?? ""]) })).sort((a, b) => byText(a.id, b.id));
  for (const { id } of list) {
    const file = files[id.slice(id.indexOf(":") + 1)] as File;
    const groups = file.groups?.map(([route, to, direction, stop, ends, origin]) =>
      JSON.stringify([routes[route!], index.destinations?.[to!], index.directions?.[direction!], file.stops?.[stop!], ends, index.origins?.[origin!]]));
    for (const [number, rows] of Object.entries(file.services)) {
      const lines = rows.map(([a, b, c, d]) => (groups ? `${groups[a]} ${JSON.stringify([b, c])}` : `${a} ${routes[b as number]} ${JSON.stringify([index.destinations?.[c as number], d])}`)).sort(byText);
      if (!services.has(number)) services.set(number, []);
      services.get(number)!.push(id, ...lines);
    }
  }
  return { stations: list.map((s) => s.text).join("\n"), rest: restOf(index), services: Object.fromEntries([...services].map(([number, lines]) => [number, lines.join("\n")])) };
}

export function summaryOf({ system, index }: Parts, stations: string, rest: string, services: Record<string, string>): Summary {
  const { build, generatedAt, firstDate, lastDate, dates } = index;
  return { version: 1, system, build, generatedAt, firstDate, lastDate, stations, rest, services, dates: dates as Record<string, number[]> };
}

/** Whether both have the same stations, and the same trains on every day from `from` until the first of them ends. */
export function sameTrains(a: Summary, b: Summary, from: string): boolean {
  if (a.stations !== b.stations || a.rest !== b.rest) return false;
  const until = a.lastDate < b.lastDate ? a.lastDate : b.lastDate;
  const trains = (s: Summary, date: string) => (s.dates[date] ?? []).map((n) => s.services[n]).sort().join();
  return [...new Set([...Object.keys(a.dates), ...Object.keys(b.dates)])].every((date) => date < from || date > until || trains(a, date) === trains(b, date));
}
