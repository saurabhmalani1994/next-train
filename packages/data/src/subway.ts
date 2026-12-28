import type { Station } from "@train-time/shared";
import { csvRecords } from "./csv.ts";
import { compare, file, type GtfsFiles } from "./gtfs.ts";

export interface Subway {
  stations: Station[];
  /** Station ID to the platform suffixes ("N", "S") that some trip departs from. */
  departing: Map<string, Set<string>>;
  /** Scheduled calls at stations. */
  stopTimes: number;
  /** Where trips go next from each platform, for checking direction labels. */
  patterns: Map<string, Set<string>>;
}

/** A route is usual at a station if some service day (weekday, Saturday, Sunday) has this many trips there. */
const USUAL_TRIPS = 4;

/** The routes in each MTA realtime feed, as FEED_ROUTES in packages/providers groups them. */
export const FEED_GROUPS = ["A C E H", "B D F FX M FS", "G", "J Z", "N Q R W", "L", "1 2 3 4 5 6 6X 7 7X GS", "SI SS SIR"];

/**
 * MTA realtime feed that carries each route. The departures provider fetches feeds by Station.routes, so a rare
 * route is kept when it is the only one here from its feed; dropping it would hide its trains.
 */
const FEED: Record<string, string> = Object.fromEntries(
  FEED_GROUPS.flatMap((routes, feed) => routes.split(" ").map((route) => [route, String(feed)])),
);

/** `trips` is each route's trip count on its busiest service day. */
export function usualRoutes(trips: ReadonlyMap<string, number>): string[] {
  const all = [...trips.keys()];
  const usual = all.filter((r) => trips.get(r)! >= USUAL_TRIPS);
  const feeds = new Set(usual.map((r) => FEED[r] ?? r));
  // Busiest first, so that one route stands in for each feed not yet covered.
  for (const r of all.sort((a, b) => trips.get(b)! - trips.get(a)! || compare(a, b))) {
    if (!feeds.has(FEED[r] ?? r)) {
      usual.push(r);
      feeds.add(FEED[r] ?? r);
    }
  }
  return usual.sort(compare);
}

/** Parent stations, with the routes of the trips that stop at them or their platforms. */
export function subwayData(files: GtfsFiles): Subway {
  const routeName = new Map<string, string>();
  for (const r of csvRecords(file(files, "routes.txt"), ["route_id", "route_short_name"])) {
    routeName.set(r.route_id, r.route_short_name || r.route_id);
  }
  const tripRoute = new Map<string, { name: string; service: string }>();
  for (const t of csvRecords(file(files, "trips.txt"), ["route_id", "trip_id", "service_id"])) {
    const name = routeName.get(t.route_id);
    if (!name) throw new Error(`Trip ${t.trip_id} has unknown route ${t.route_id}`);
    tripRoute.set(t.trip_id, { name, service: t.service_id });
  }

  const parentOf = new Map<string, string>();
  // routes: route name to service_id to number of calls
  const parents = new Map<string, { name: string; lat: number; lon: number; routes: Map<string, Map<string, number>> }>();
  let stopTimes = 0;
  for (const s of csvRecords(file(files, "stops.txt"), ["stop_id", "stop_name", "stop_lat", "stop_lon", "location_type", "parent_station"])) {
    if (s.location_type === "1") {
      parents.set(s.stop_id, { name: s.stop_name, lat: Number(s.stop_lat), lon: Number(s.stop_lon), routes: new Map() });
      parentOf.set(s.stop_id, s.stop_id);
    } else if (s.parent_station) parentOf.set(s.stop_id, s.parent_station);
  }

  // stop_times is ~37 MB, so read it by line. Its two columns used here never contain quotes or commas.
  const text = file(files, "stop_times.txt");
  let end = text.indexOf("\n");
  const header = text.slice(0, end).trim().split(",");
  const tripCol = header.indexOf("trip_id");
  const stopCol = header.indexOf("stop_id");
  const seqCol = header.indexOf("stop_sequence");
  if (tripCol < 0 || stopCol < 0 || seqCol < 0) throw new Error("stop_times.txt is missing trip_id, stop_id or stop_sequence");
  const calls = new Map<string, number>(); // platform to number of trips calling there
  const paths = new Map<string, [seq: number, stop: string][]>(); // trip to its calls
  for (let start = end + 1; start < text.length; start = end + 1) {
    end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const cols = text.slice(start, end).trim().split(",");
    if (cols.length < header.length) continue;
    const station = parents.get(parentOf.get(cols[stopCol]) ?? "");
    const route = tripRoute.get(cols[tripCol]);
    if (!station || !route) continue;
    stopTimes++;
    const services = station.routes.get(route.name) ?? station.routes.set(route.name, new Map()).get(route.name)!;
    services.set(route.service, (services.get(route.service) ?? 0) + 1);
    calls.set(cols[stopCol], (calls.get(cols[stopCol]) ?? 0) + 1);
    const path = paths.get(cols[tripCol]) ?? paths.set(cols[tripCol], []).get(cols[tripCol])!;
    path.push([Number(cols[seqCol]), cols[stopCol]]);
  }

  // A platform is departed from if some call there is not the trip's last.
  const patterns = new Map<string, Set<string>>();
  const seen = new Set<string>(); // most trips repeat another's path
  for (const [trip, path] of paths) {
    const platforms = path.sort((a, b) => a[0] - b[0]).map(([, stop]) => stop);
    calls.set(platforms.at(-1)!, calls.get(platforms.at(-1)!)! - 1);
    const route = tripRoute.get(trip)!.name;
    const signature = `${route}|${platforms.join()}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    const ahead: string[] = [];
    for (let i = platforms.length - 2; i >= 0; i--) {
      const to = parentOf.get(platforms[i + 1])!;
      ahead.push(to);
      const from = parentOf.get(platforms[i])!;
      const key = `${from}|${platforms[i].slice(from.length)}|${route}|${to}`;
      const reached = patterns.get(key) ?? patterns.set(key, new Set()).get(key)!;
      for (const stop of ahead) reached.add(stop);
    }
  }
  const departing = new Map<string, Set<string>>();
  for (const [stop, count] of calls) {
    const parent = parentOf.get(stop)!;
    if (count <= 0 || stop === parent) continue;
    const id = `subway:${parent}`;
    (departing.get(id) ?? departing.set(id, new Set()).get(id)!).add(stop.slice(parent.length));
  }

  const stations = [...parents]
    .filter(([, s]) => s.routes.size > 0)
    .map(([id, s]): Station => ({
      id: `subway:${id}`, system: "subway", name: s.name, lat: s.lat, lon: s.lon,
      routes: usualRoutes(new Map([...s.routes].map(([route, days]) => [route, Math.max(...days.values())]))),
    }))
    .sort((a, b) => compare(a.id, b.id));
  return { stations, departing, stopTimes, patterns };
}
