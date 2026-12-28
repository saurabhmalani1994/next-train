import { createHash } from "node:crypto";
import { distanceMeters, type Station } from "@train-time/shared";
import { csvRecords } from "./csv.ts";
import { compare, file, type GtfsFiles } from "./gtfs.ts";
import { titleCase } from "./names.ts";
import type { NjtIndex, NjtRow, NjtStationFile } from "./njt-lookup.ts";

/** A route is listed at a station if it calls on at least this share of the timetable's dates. */
const USUAL_SHARE = 0.1;

/** GTFS route_type for commuter rail. Light rail (0) in the same feed is left out. */
const RAIL = "2";

/**
 * Stops that are one building. The feed cannot say so (no parent_station column, no transfers.txt), so this is
 * kept by hand: Secaucus Junction's upper and lower levels, published at the same point.
 */
const ONE_BUILDING = [{ complex: "njt:secaucus", stops: ["38174", "38187"] }];

function joinBuildings(stations: Station[]): void {
  for (const { complex, stops } of ONE_BUILDING) {
    const found = stations.filter((s) => stops.includes(s.id.slice("njt:".length)));
    if (found.length < 2) continue;
    const [a, ...others] = found;
    if (others.some((b) => distanceMeters(a.lat, a.lon, b.lat, b.lon) > 100)) {
      throw new Error(`Stops ${stops.join(" and ")} are no longer in one place; check ONE_BUILDING`);
    }
    for (const s of found) s.complex = complex;
  }
}

export interface NjtBuild {
  stations: Station[];
  index: NjtIndex;
  timetables: Map<string, NjtStationFile>;
  /** Rail trips left out because their service has no dates. */
  undatedTrips: number;
  /** route_id and short name of each rail route. */
  routeIds: [string, string][];
  railTrips: number;
}

function seconds(time: string): number {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(time);
  if (!m) throw new Error(`Bad GTFS time "${time}"`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** Black or white, whichever reads better on the background. */
function textColorFor(hex: string): string {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "000000" : "FFFFFF";
}

/**
 * The routes that call often enough. A station where none does (Meadowlands, events only) keeps its most frequent.
 */
export function usualRoutes(days: ReadonlyMap<string, ReadonlySet<string>>, totalDates: number): string[] {
  const most = Math.max(...[...days.values()].map((d) => d.size));
  const usual = [...days].filter(([, d]) => d.size >= totalDates * USUAL_SHARE);
  return (usual.length ? usual : [...days].filter(([, d]) => d.size === most)).map(([route]) => route).sort(compare);
}

/** Hash of everything in the timetable files. */
export function timetableBuild(index: Omit<NjtIndex, "build">, files: ReadonlyMap<string, Pick<NjtStationFile, "services">>): string {
  const ids = [...files.keys()].sort(compare);
  return createHash("sha256")
    .update(JSON.stringify([index.routes, index.destinations, index.dates, ids.map((id) => [id, files.get(id)!.services])]))
    .digest("hex").slice(0, 12);
}

/** Dates on which each service runs, from calendar.txt (if any) plus calendar_dates.txt. */
export function serviceDates(files: GtfsFiles): Map<string, Set<string>> {
  const dates = new Map<string, Set<string>>();
  const of = (id: string) => dates.get(id) ?? dates.set(id, new Set()).get(id)!;
  if (files["calendar.txt"]) {
    const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
    for (const c of csvRecords(files["calendar.txt"], ["service_id", "start_date", "end_date", ...days])) {
      const parse = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
      for (let t = parse(c.start_date); t <= parse(c.end_date); t += 86_400_000) {
        if (c[days[new Date(t).getUTCDay()]] === "1") of(c.service_id).add(new Date(t).toISOString().slice(0, 10).replaceAll("-", ""));
      }
    }
  }
  // GTFS allows either file to be absent, not both.
  const exceptions = files["calendar_dates.txt"] || !files["calendar.txt"] ? file(files, "calendar_dates.txt") : "service_id,date,exception_type\n";
  for (const e of csvRecords(exceptions, ["service_id", "date", "exception_type"])) {
    if (e.exception_type === "1") of(e.service_id).add(e.date);
    else if (e.exception_type === "2") of(e.service_id).delete(e.date);
    else throw new Error(`Unknown exception_type "${e.exception_type}"`);
  }
  return dates;
}

export function njtData(files: GtfsFiles, generatedAt: string): NjtBuild {
  const routes: NjtIndex["routes"] = [];
  const routeIndex = new Map<string, number>();
  for (const r of csvRecords(file(files, "routes.txt"), ["route_id", "route_short_name", "route_long_name", "route_type", "route_color"])) {
    if (r.route_type !== RAIL) continue;
    const color = r.route_color.toUpperCase();
    routeIndex.set(r.route_id, routes.length);
    routes.push({
      shortName: r.route_short_name, name: r.route_long_name,
      ...(/^[0-9A-F]{6}$/.test(color) ? { color, textColor: textColorFor(color) } : {}),
    });
  }

  const destinations: string[] = [];
  const destinationIndex = (name: string) => {
    const i = destinations.indexOf(name);
    return i >= 0 ? i : destinations.push(name) - 1;
  };
  const trips = new Map<string, { service: string; route: number; headsign: string; train: string }>();
  for (const t of csvRecords(file(files, "trips.txt"), ["route_id", "service_id", "trip_id", "trip_headsign", "block_id"])) {
    const route = routeIndex.get(t.route_id);
    if (route === undefined) continue;
    trips.set(t.trip_id, { service: t.service_id, route, headsign: t.trip_headsign, train: t.block_id });
  }

  const calls = new Map<string, { seq: number; stop: string; time: string; pickup: boolean }[]>();
  for (const s of csvRecords(file(files, "stop_times.txt"), ["trip_id", "stop_id", "departure_time", "stop_sequence"])) {
    if (!trips.has(s.trip_id)) continue;
    const list = calls.get(s.trip_id) ?? calls.set(s.trip_id, []).get(s.trip_id)!;
    list.push({ seq: Number(s.stop_sequence), stop: s.stop_id, time: s.departure_time, pickup: s.pickup_type !== "1" });
  }

  const without = [...trips.keys()].filter((id) => !calls.has(id)).length;
  if (without) throw new Error(`${without} NJ Transit rail trips have no stop times`);

  const stops = new Map<string, { name: string; lat: number; lon: number }>();
  for (const s of csvRecords(file(files, "stops.txt"), ["stop_id", "stop_name", "stop_lat", "stop_lon"])) {
    stops.set(s.stop_id, { name: titleCase(s.stop_name), lat: Number(s.stop_lat), lon: Number(s.stop_lon) });
  }

  const dates = serviceDates(files);
  const services = [...new Set([...trips.values()].map((t) => t.service))].filter((s) => dates.get(s)?.size).sort(compare);
  const serviceIndex = new Map(services.map((s, i) => [s, i]));

  // For each station: route short name to the dates it calls there.
  const visited = new Map<string, { routes: Map<string, Set<string>>; services: Record<string, NjtRow[]> }>();
  let undatedTrips = 0;
  let maxTime = 0;
  for (const [tripId, list] of [...calls].sort(([a], [b]) => compare(a, b))) {
    const trip = trips.get(tripId)!;
    const service = serviceIndex.get(trip.service);
    if (service === undefined) {
      undatedTrips++;
      continue;
    }
    list.sort((a, b) => a.seq - b.seq);
    const last = stops.get(list.at(-1)!.stop);
    const destination = destinationIndex(trip.headsign ? titleCase(trip.headsign) : last!.name);
    list.forEach((call, i) => {
      if (!stops.has(call.stop)) throw new Error(`Trip ${tripId} uses unknown stop ${call.stop}`);
      const station = visited.get(call.stop) ?? visited.set(call.stop, { routes: new Map(), services: {} }).get(call.stop)!;
      const route = routes[trip.route].shortName;
      const days = station.routes.get(route) ?? station.routes.set(route, new Set()).get(route)!;
      for (const d of dates.get(trip.service)!) days.add(d);
      if (i === list.length - 1 || !call.pickup) return; // arrivals are not departures
      const time = seconds(call.time);
      maxTime = Math.max(maxTime, time);
      (station.services[service] ??= []).push([time, trip.route, destination, trip.train]);
    });
  }

  const allDates = [...new Set(services.flatMap((s) => [...dates.get(s)!]))].sort();
  const calendar: Record<string, number[]> = Object.fromEntries(
    allDates.map((d) => [d, services.flatMap((s, i) => (dates.get(s)!.has(d) ? [i] : []))]),
  );
  const ids = [...visited.keys()].sort(compare);
  for (const id of ids) for (const rows of Object.values(visited.get(id)!.services)) rows.sort((a, b) => a[0] - b[0]);

  const content = {
    version: 1 as const, generatedAt, timezone: "America/New_York" as const,
    firstDate: allDates[0], lastDate: allDates.at(-1)!, maxTime, routes, destinations, dates: calendar,
  };
  const build = timetableBuild(content, visited);

  const stations = ids.map((id): Station => ({
    id: `njt:${id}`, system: "njt", ...stops.get(id)!, routes: usualRoutes(visited.get(id)!.routes, allDates.length),
  }));
  joinBuildings(stations);

  return {
    stations,
    index: { build, ...content },
    undatedTrips,
    routeIds: [...routeIndex].map(([id, i]) => [id, routes[i].shortName]),
    railTrips: trips.size,
    timetables: new Map(ids.map((id) => [id, { version: 1, build, stationId: `njt:${id}`, services: visited.get(id)!.services }])),
  };
}
