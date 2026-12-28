/** Turns one system's trips into its stations and timetable files. */
import { createHash } from "node:crypto";
import type { Station, StationId } from "@train-time/shared";
import { addDays, weekday } from "../src/time.ts";
import type { BayAreaSystem, Group, StationTimetable, TimetableIndex } from "../src/timetable.ts";

export interface Trip {
  id: string;
  /** Unique across the feeds of a system. */
  service: string;
  route: string;
  direction?: string;
  /** Which way, for checking that no line loses one. The agency's own word or number. */
  way: string;
  /** Number of the feed it comes from, where a system has several. */
  feed?: number;
  calls: { stop: string; station: string; minute: number }[];
}

export interface Network {
  system: BayAreaSystem;
  routes: Map<string, { color?: string; textColor?: string }>;
  /** Station key to its details. The key becomes part of the ID. */
  places: Map<string, { name: string; lat: number; lon: number }>;
  /** Stop ID to its platform on the signs, or "". */
  platforms: Map<string, string>;
  trips: Trip[];
  dates: Map<string, ReadonlySet<string>>;
  /** A station's name as a destination. */
  endName(station: string): string;
  /** What riders are told, for a trip and the position of a call in it. */
  destination(trip: Trip, at: number): string;
  /** Live data uses these trip IDs. */
  keepTripIds: boolean;
  /** A route is listed at a station from this many departures on some day, or if no other route has more. */
  usualFrom: number;
  /** The feed leaves out the stop where a trip ends. */
  omitsEnd: boolean;
  /** More answers for `ends`: stop ID to destination. */
  ends?: Map<string, string>;
}

/** Trips of each line on the day of each kind that has the fewest, so that a loss on any day shows. */
export type Lines = Record<string, { trips: number; date: string }>;

export interface Packed {
  /** For each feed of the system, "Yellow South, saturday" to its trips. */
  lines: Lines[];
  stations: Station[];
  index: TimetableIndex;
  timetables: Map<string, StationTimetable>;
}

const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** Numbers each distinct value in the order first seen. */
function numbering<T extends string>() {
  const list: T[] = [];
  const of = new Map<T, number>();
  return { list, number: (value: T) => of.get(value) ?? (of.set(value, list.push(value) - 1), list.length - 1) };
}

const differences = (list: number[]) => list.map((n, i) => (i ? n - list[i - 1]! : n));

/**
 * The calls a rider can use. A train that turns back in a station is listed there twice at one platform: it leaves at the
 * later time. Two stops of one place in a row count once, at the earlier time, so nobody arrives too late.
 */
export function usableCalls(calls: Trip["calls"]): Trip["calls"] {
  const kept: Trip["calls"] = [];
  for (const call of calls) {
    const before = kept.at(-1);
    if (before?.station !== call.station) kept.push({ ...call });
    else if (before.stop === call.stop) before.minute = call.minute;
  }
  return kept;
}

/** On a holiday that falls on a weekday, agencies run other timetables, each its own. */
export const KINDS = ["weekday", "saturday", "sunday", "holiday"] as const;
export type Kind = (typeof KINDS)[number];

const HOLIDAYS = /^\d{4}(?:0101|0704|1224|1225)$/;
/** Month, day of the week, and which one in the month, or -1 for the last. */
const MOVING: [month: number, day: number, which: number][] = [[1, 1, 3], [2, 1, 3], [5, 1, -1], [9, 1, 1], [11, 4, 4]];

/**
 * New Year, Martin Luther King Jr. Day, Presidents' Day, Memorial Day, Independence Day, Labor Day, Thanksgiving and the day after,
 * Christmas Eve and Christmas. When one with a fixed date falls on a weekend, also the weekday on which it is observed.
 */
export function isHoliday(date: string): boolean {
  const isMoving = (d: string) => MOVING.some(([month, day, which]) => Number(d.slice(4, 6)) === month && weekday(d) === day
    && (which === -1 ? addDays(d, 7).slice(4, 6) !== d.slice(4, 6) : Math.ceil(Number(d.slice(6)) / 7) === which));
  const [before, after] = [addDays(date, -1), addDays(date, 1)];
  return HOLIDAYS.test(date) || isMoving(date) || (weekday(date) === 5 && date.slice(4, 6) === "11" && isMoving(before))
    || (weekday(date) === 1 && HOLIDAYS.test(before)) || (weekday(date) === 5 && HOLIDAYS.test(after));
}

export const kindOf = (date: string): Kind => {
  const day = weekday(date);
  return day === 0 ? "sunday" : day === 6 ? "saturday" : isHoliday(date) ? "holiday" : "weekday";
};

function countLines({ trips, dates }: Network): Lines[] {
  const feeds: Lines[] = [];
  const services = new Map<string, { feed: number; count: Map<string, number> }>();
  for (const t of trips) {
    const service = services.get(t.service) ?? services.set(t.service, { feed: t.feed ?? 0, count: new Map() }).get(t.service)!;
    const line = `${t.route} ${t.way}`;
    service.count.set(line, (service.count.get(line) ?? 0) + 1);
  }
  const perDate = new Map<string, Map<string, number>>();
  const names = new Map<number, Set<string>>();
  for (const [service, { feed, count }] of services) {
    for (const date of dates.get(service)!) {
      const day = perDate.get(`${feed} ${date}`) ?? perDate.set(`${feed} ${date}`, new Map()).get(`${feed} ${date}`)!;
      for (const [line, n] of count) {
        day.set(line, (day.get(line) ?? 0) + n);
        (names.get(feed) ?? names.set(feed, new Set()).get(feed)!).add(line);
      }
    }
  }
  for (const [key, day] of perDate) {
    const [feed, date] = key.split(" ") as [string, string];
    const lines = (feeds[Number(feed)] ??= {});
    // Also lines without trips that day, so that a loss shows as 0.
    for (const line of names.get(Number(feed))!) {
      const name = `${line}, ${kindOf(date)}`;
      const n = day.get(line) ?? 0;
      if (n < (lines[name]?.trips ?? Infinity)) lines[name] = { trips: n, date };
    }
  }
  return feeds.filter(Boolean);
}

export function pack(net: Network, generatedAt: string): Packed {
  const routes = numbering();
  const destinations = numbering();
  const directions = numbering();
  const origins = numbering();
  const terminals = new Set<string>();
  const ends = new Map<string, Map<string, number>>();
  const stationOf = new Map<string, string>();
  type Cell = { minute: number; trip: number };
  /** Station, service, group, calls. */
  const cells = new Map<string, Map<string, Map<string, Cell[]>>>();
  const stopsOf = new Map<string, ReturnType<typeof numbering>>();
  const at = <K, V>(map: Map<K, V>, key: K, make: () => V) => map.get(key) ?? map.set(key, make()).get(key)!;
  for (const name of [...net.routes.keys()].sort(compare)) routes.number(name);

  for (const trip of [...net.trips].sort((a, b) => compare(a.id, b.id))) {
    if (!net.routes.has(trip.route)) throw new Error(`Trip ${trip.id} is on unknown route ${trip.route}`);
    const calls = usableCalls(trip.calls);
    if (calls.length < 2) continue;
    if (net.keepTripIds && !/^[1-9]\d{0,14}$/.test(trip.id)) throw new Error(`Trip ID "${trip.id}" is not a plain number`);
    const origin = origins.number(calls[0]!.stop);
    terminals.add(calls.at(-1)!.stop);
    for (const { stop, station } of trip.calls) stationOf.set(stop, station);
    const names = at(ends, calls.at(net.omitsEnd ? -2 : -1)!.stop, () => new Map<string, number>());
    const end = net.destination({ ...trip, calls }, calls.length - 1);
    names.set(end, (names.get(end) ?? 0) + 1);
    calls.forEach((call, i) => {
      if (!net.places.has(call.station)) throw new Error(`Trip ${trip.id} calls at unknown station ${call.station}`);
      const isEnd = i === calls.length - 1;
      if (isEnd && !net.keepTripIds) return;
      const group: Group = [
        routes.number(trip.route), destinations.number(net.destination({ ...trip, calls }, i)),
        trip.direction ? directions.number(trip.direction) : -1,
        at(stopsOf, call.station, numbering).number(call.stop), isEnd ? 1 : 0, origin,
      ];
      const services = at(cells, call.station, () => new Map<string, Map<string, Cell[]>>());
      const groups = at(services, trip.service, () => new Map<string, Cell[]>());
      at(groups, JSON.stringify(group), () => []).push({ minute: call.minute, trip: Number(trip.id) });
    });
  }
  const endOf = new Map([...ends].flatMap(([stop, names]) => {
    if (names.size === 1) return [[stop, [...names.keys()][0]!] as const];
    // Trips with different signs end at one stop. Its own name is always true.
    return net.omitsEnd ? [] : [[stop, net.endName(stationOf.get(stop)!)] as const];
  }));
  for (const [stop, name] of net.ends ?? []) endOf.set(stop, name);

  // Services with the same departures everywhere, such as two weekday patterns that differ only for buses, become one.
  const used = [...new Set(net.trips.map((t) => t.service))].sort(compare);
  const contents = new Map(used.map((s) => [s, createHash("sha256")]));
  for (const id of [...cells.keys()].sort(compare)) {
    for (const [service, groups] of cells.get(id)!) {
      for (const list of groups.values()) list.sort((a, b) => a.minute - b.minute || a.trip - b.trip);
      const lines = [...groups].map(([g, list]) => `${g}${list.map((c) => (net.keepTripIds ? `${c.minute}/${c.trip}` : c.minute))}`).sort();
      contents.get(service)!.update(`${id}\n${lines.join("\n")}\n`);
    }
  }
  const byContent = numbering();
  const serviceNumber = new Map(used.map((s) => [s, byContent.number(contents.get(s)!.digest("hex"))]));

  const dates: Record<string, number[]> = {};
  const allDates = [...new Set(used.flatMap((s) => [...net.dates.get(s)!]))].sort();
  for (const date of allDates) {
    const running = used.filter((s) => net.dates.get(s)!.has(date)).map((s) => serviceNumber.get(s)!);
    if (new Set(running).size !== running.length) throw new Error(`${net.system}: two identical services run on ${date}`);
    dates[date] = running.sort((a, b) => a - b);
  }

  const lines = countLines(net);

  let maxMinutes = 0;
  const stations: Station[] = [];
  const files = new Map<string, Omit<StationTimetable, "build">>();
  for (const id of [...cells.keys()].sort(compare)) {
    const groupNumbers = numbering();
    const services: StationTimetable["services"] = {};
    const usual = new Map<string, number>();
    const done = new Set<number>();
    for (const service of used) {
      const number = serviceNumber.get(service)!;
      const groups = cells.get(id)!.get(service);
      if (!groups || done.has(number)) continue;
      done.add(number);
      const count = new Map<string, number>();
      services[number] = [...groups].map(([key, list]) => {
        const group = JSON.parse(key) as Group;
        maxMinutes = Math.max(maxMinutes, list.at(-1)!.minute);
        const route = routes.list[group[0]]!;
        if (!group[4]) count.set(route, (count.get(route) ?? 0) + list.length);
        const times = differences(list.map((c) => c.minute));
        return net.keepTripIds ? [groupNumbers.number(key), times, differences(list.map((c) => c.trip))] : [groupNumbers.number(key), times];
      });
      for (const [route, n] of count) usual.set(route, Math.max(usual.get(route) ?? 0, n));
    }
    if (!usual.size) continue; // trains only end here
    const most = Math.max(...usual.values());
    const place = net.places.get(id)!;
    // It becomes a file name.
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Error(`Bad station ID "${id}"`);
    const stationId: StationId = `${net.system}:${id}`;
    stations.push({
      id: stationId, system: net.system, ...place,
      routes: [...usual].filter(([, n]) => n >= Math.min(net.usualFrom, most)).map(([route]) => route).sort(compare),
    });
    files.set(id, {
      version: 1, stationId,
      stops: stopsOf.get(id)!.list.map((s) => [s, net.platforms.get(s) ?? ""]),
      groups: groupNumbers.list.map((key) => JSON.parse(key) as Group), services,
    });
  }

  const content = {
    version: 1 as const, system: net.system, generatedAt, firstDate: allDates[0]!, lastDate: allDates.at(-1)!, maxMinutes,
    routes: routes.list.map((name) => ({ name, ...net.routes.get(name)! })),
    destinations: destinations.list, directions: directions.list, dates, origins: origins.list, terminals: [...terminals].sort(compare),
    stations: [...files.keys()].sort(compare),
    names: Object.fromEntries([...stationOf].map(([stop, station]) => [stop, net.endName(station)] as const).sort(([a], [b]) => compare(a, b))),
    ends: Object.fromEntries([...endOf].map(([stop, name]) => [stop, destinations.number(name)] as const).sort(([a], [b]) => compare(a, b))),
  };
  const build = createHash("sha256").update(JSON.stringify([{ ...content, generatedAt: "" }, [...files]])).digest("hex").slice(0, 12);
  return { lines, stations, index: { build, ...content }, timetables: new Map([...files].map(([id, f]) => [id, { build, ...f }])) };
}
