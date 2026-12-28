import { distanceMeters, type Station, type StationId } from "@train-time/shared";
import { coveredUntil, rowsBetween, type BayAreaSystem, type TimetableIndex } from "../src/timetable.ts";
import { addDays, serviceDayStart, weekday } from "../src/time.ts";
import { isHoliday, KINDS, kindOf, type Kind, type Packed } from "./pack.ts";

/** From Gilroy to Antioch. */
const REGION = { minLat: 36.95, maxLat: 38.1, minLon: -122.55, maxLon: -121.5 };

interface Expected {
  stations: [number, number];
  /** Departures expected on every date at a busy station. */
  busiest: string;
  perDay: number;
  /**
   * Trips expected on every day of each kind, for each line and way, in each feed. This catches a line that is missing even
   * without an earlier build to compare with. Nothing is expected of a kind that is left out.
   */
  lines: { names: string[]; ways: string[]; least: Partial<Record<Kind, number>> }[];
}

/** Chosen by hand, well under the figures of December 2026. */
export const EXPECTED: Record<BayAreaSystem, Expected> = {
  bart: {
    stations: [50, 52], busiest: "Embarcadero", perDay: 200,
    lines: [{ names: ["Yellow", "Orange", "Green", "Red", "Blue", "OAK"], ways: ["North", "South"], least: { weekday: 30, saturday: 30, sunday: 25, holiday: 25 } }],
  },
  caltrain: {
    stations: [28, 33], busiest: "San Jose Diridon", perDay: 50,
    lines: [
      { names: ["Local"], ways: ["Northbound", "Southbound"], least: { weekday: 20, saturday: 20, sunday: 20, holiday: 20 } },
      // None at weekends, nor on 1 January. The day in January that honours Martin Luther King Jr. has South County trains only.
      { names: ["Limited", "Express"], ways: ["Northbound", "Southbound"], least: { weekday: 5 } },
      { names: ["South County"], ways: ["Northbound", "Southbound"], least: { weekday: 2 } },
    ],
  },
  muni: {
    stations: [180, 260], busiest: "Embarcadero", perDay: 300,
    lines: [
      { names: ["F", "J", "K", "L", "M", "N", "CA", "PH", "PM"], ways: ["Inbound", "Outbound"], least: { weekday: 40, saturday: 40, sunday: 40, holiday: 40 } },
      { names: ["T"], ways: ["Northbound", "Southbound"], least: { weekday: 40, saturday: 40, sunday: 40, holiday: 40 } },
    ],
  },
};

/**
 * One connected place served by two systems. SFMTA's access guide says "the downtown subway stations between Civic Center
 * and The Embarcadero are shared by Muni and BART"; its stop at Balboa Park is named "Balboa Park BART/Mezzanine Level";
 * Caltrain's GTFS gives Millbrae BART's station ID, and BART's page describes a cross-platform connection.
 * The systems are built apart, so each side is checked against the place itself.
 */
const COMPLEXES: { id: string; name: string; lat: number; lon: number; bart: string; other: "muni" | "caltrain" }[] = [
  { id: "bayarea:embarcadero", name: "Embarcadero", lat: 37.7928, lon: -122.397, bart: "EMBR", other: "muni" },
  { id: "bayarea:montgomery", name: "Montgomery", lat: 37.7892, lon: -122.4016, bart: "MONT", other: "muni" },
  { id: "bayarea:powell", name: "Powell", lat: 37.7846, lon: -122.4073, bart: "POWL", other: "muni" },
  { id: "bayarea:civic-center", name: "Civic Center", lat: 37.7794, lon: -122.4138, bart: "CIVC", other: "muni" },
  { id: "bayarea:balboa-park", name: "Balboa Park", lat: 37.7217, lon: -122.4475, bart: "BALB", other: "muni" },
  { id: "bayarea:millbrae", name: "Millbrae", lat: 37.6002, lon: -122.3868, bart: "MLBR", other: "caltrain" },
];
const COMPLEX_METERS = 200;

export function addComplexes(system: BayAreaSystem, stations: Station[]): void {
  for (const c of COMPLEXES) {
    if (system !== "bart" && system !== c.other) continue;
    const found = stations.filter((s) => (system === "bart" ? s.id === `bart:${c.bart}` : s.name === c.name));
    if (found.length !== 1) throw new Error(`Complex ${c.id}: found ${found.length} ${system} stations`);
    if (distanceMeters(c.lat, c.lon, found[0]!.lat, found[0]!.lon) > COMPLEX_METERS) throw new Error(`Complex ${c.id}: its ${system} station is too far away`);
    found[0]!.complex = c.id;
    found[0]!.name = c.name; // one place, one name: "Powell", not "Powell Street"
  }
}

export function checkStations(stations: readonly Station[]): void {
  const ids = new Set<StationId>();
  const names = new Set<string>();
  for (const s of stations) {
    if (ids.has(s.id)) throw new Error(`Duplicate station ${s.id}`);
    ids.add(s.id);
    if (names.has(s.name)) throw new Error(`Two ${s.system} stations are called ${s.name}`);
    names.add(s.name);
    if (!s.name.trim() || !s.routes.length) throw new Error(`${s.id} has no name or no routes`);
    if (!(s.lat > REGION.minLat && s.lat < REGION.maxLat && s.lon > REGION.minLon && s.lon < REGION.maxLon)) throw new Error(`${s.id} is outside the Bay Area`);
  }
}

export type Figures = Record<string, number>;

export interface Stats {
  stations: number;
  lastDate: string;
  /** Mean departures from all stations together, by kind of day. A kind that the timetable no longer has is left out. */
  departures: Figures;
  /** Trips of each line and way on the day of each kind that has the fewest. Holidays differ from each other, so they are left out. */
  lines: Figures;
}

const isFigures = (x: unknown): x is Figures => typeof x === "object" && x !== null && !Array.isArray(x)
  && Object.keys(x).length > 0 && Object.values(x).every((n) => Number.isFinite(n) && (n as number) >= 0);

/** Whether this is a whole stats.json. A part of one would let losses through unnoticed. */
export function isStats(x: unknown): x is Stats {
  const s = x as Stats;
  return typeof x === "object" && x !== null && Number.isInteger(s.stations) && s.stations > 0 && typeof s.lastDate === "string"
    && /^\d{8}$/.test(s.lastDate) && isFigures(s.departures) && isFigures(s.lines);
}

export function checkSystem({ index, stations, timetables, lines }: Packed, today: string): Stats {
  const { system } = index;
  const expected = EXPECTED[system];
  const [least, most] = expected.stations;
  if (stations.length < least || stations.length > most) throw new Error(`${system}: ${stations.length} stations, expected ${least} to ${most}`);
  if (index.firstDate > today || index.lastDate < today) throw new Error(`${system}: the timetable covers ${index.firstDate} to ${index.lastDate}, not ${today}`);
  for (const route of index.routes) if (!route.color) throw new Error(`${system}: route ${route.name} has no colour`);

  const fewest: Figures = {};
  lines.forEach((feed, i) => {
    for (const [line, { trips }] of Object.entries(feed)) if (!line.endsWith(", holiday")) fewest[line] = Math.min(fewest[line] ?? Infinity, trips);
    const kinds = KINDS.filter((kind) => Object.keys(feed).some((line) => line.endsWith(`, ${kind}`)));
    for (const { names, ways, least } of expected.lines) for (const name of names) for (const way of ways) for (const kind of kinds) {
      const { trips, date } = feed[`${name} ${way}, ${kind}`] ?? { trips: 0, date: "any date" };
      if (trips < (least[kind] ?? 0)) throw new Error(`${system}: feed ${i + 1} has ${trips} trips for ${name} ${way} on ${date} (${kind}), expected ${least[kind]} or more`);
    }
  });

  const busiest = stations.find((s) => s.name === expected.busiest);
  if (!busiest) throw new Error(`${system}: no station called ${expected.busiest}`);
  const perService = new Map<number, number>();
  const atBusiest = new Map<number, number>();
  for (const [id, file] of timetables) {
    for (const [service, groups] of Object.entries(file.services)) {
      const n = groups.reduce((sum, [group, times]) => sum + (file.groups[group]![4] ? 0 : times.length), 0);
      perService.set(+service, (perService.get(+service) ?? 0) + n);
      if (busiest.id.endsWith(`:${id}`)) atBusiest.set(+service, n);
    }
  }
  const sums = new Map<string, [total: number, days: number]>();
  for (let date = index.firstDate; date <= index.lastDate; date = addDays(date, 1)) {
    const running = index.dates[date];
    if (!running) throw new Error(`${system}: no service on ${date}`);
    const n = running.reduce((sum, s) => sum + (atBusiest.get(s) ?? 0), 0);
    if (n < expected.perDay) throw new Error(`${system}: only ${n} departures from ${expected.busiest} on ${date}`);
    const [total, days] = sums.get(kindOf(date)) ?? [0, 0];
    sums.set(kindOf(date), [total + running.reduce((sum, s) => sum + (perService.get(s) ?? 0), 0), days + 1]);
  }
  // The files must read back to what was counted.
  const noon = serviceDayStart(today) + 43_200;
  const file = timetables.get(busiest.id.slice(system.length + 1))!;
  if (coveredUntil(index) > noon + 7200 && !rowsBetween(index, file, noon, noon + 7200).some((r) => !r.ends)) {
    throw new Error(`${system}: nothing leaves ${expected.busiest} around noon on ${today}`);
  }
  return {
    stations: stations.length, lastDate: index.lastDate,
    departures: Object.fromEntries([...sums].filter(([kind]) => kind !== "holiday").map(([kind, [total, days]]) => [kind, Math.round(total / days)])), lines: fewest,
  };
}

/** Weekdays from today on whose timetable looks like a mistake about a holiday. Riders still see what the agency publishes. */
export function oddDays({ dates, lastDate }: Pick<TimetableIndex, "dates" | "lastDate">, today: string): string[] {
  const found: string[] = [];
  const isSame = (a: string, b: string) => dates[a] !== undefined && dates[b] !== undefined && dates[a].join() === dates[b].join();
  for (let date = today; date <= lastDate; date = addDays(date, 1)) {
    const day = weekday(date);
    if (day === 0 || day === 6) continue;
    if (!isHoliday(date)) {
      // The Saturdays and Sundays around it.
      if ([-day - 1, -day, 6 - day, 7 - day].some((n) => isSame(date, addDays(date, n)))) found.push(`${date} is no known holiday, but has a weekend's timetable`);
    // Many agencies run as usual on Christmas Eve and the day after Thanksgiving.
    } else if (!date.endsWith("1224") && !(day === 5 && date.slice(4, 6) === "11")
      && [-7, 7].map((n) => addDays(date, n)).some((d) => !isHoliday(d) && isSame(date, d))) found.push(`${date} is a holiday, but has a usual weekday's timetable`);
  }
  return found;
}

/** Falls from the previous build that somebody should look at: 2% of stations, 10% of departures, half of a line. */
export function drops(system: BayAreaSystem, before: Stats, after: Stats): { key: string; message: string }[] {
  const found: { key: string; message: string }[] = [];
  const check = (key: string, was: number, is: number, allowed: number) => {
    if (is < was * (1 - allowed)) found.push({ key: `${system}.${key}`.replace(/,? /g, "-"), message: `${was} -> ${is}` });
  };
  check("stations", before.stations, after.stations, 0.02);
  // Near the end of a timetable no day of one kind may be left.
  for (const [kind, n] of Object.entries(before.departures)) if (kind in after.departures) check(kind, n, after.departures[kind]!, 0.1);
  for (const [line, n] of Object.entries(before.lines)) if (line.split(", ")[1]! in after.departures) check(line, n, after.lines[line] ?? 0, 0.5);
  if (after.lastDate < before.lastDate) found.push({ key: `${system}.lastDate`, message: `${before.lastDate} -> ${after.lastDate}` });
  return found;
}
