import { distanceMeters, type Station } from "@train-time/shared";
import { csvRecords } from "./csv.ts";
import { file, type GtfsFiles } from "./gtfs.ts";

/**
 * path-stations.json: the hand-kept table of PATH's stations and the codes its live feed calls them by. The build
 * never asks the live feed; it checks the table against the station names in PATH's published timetable file.
 */
export interface PathStationsSource {
  note: string;
  stations: {
    code: string;
    name: string;
    lat: number;
    lon: number;
    routes: string[];
    source: string;
    url: string;
  }[];
}

export function pathStations(source: PathStationsSource): Station[] {
  return source.stations.map((s) => ({
    id: `path:${s.code}`, system: "path", name: s.name, lat: s.lat, lon: s.lon, routes: s.routes,
  }));
}

/** An entrance is this far from its station's own point at most. */
const NEAR_METERS = 300;

/** The table and PATH's stops.txt must name the same stations, at about the same places. */
export function checkPathNames(source: PathStationsSource, files: GtfsFiles): void {
  const published = new Map(
    [...csvRecords(file(files, "stops.txt"), ["stop_name", "stop_lat", "stop_lon", "location_type"])]
      .filter((s) => s.location_type === "1")
      .map((s) => [s.stop_name, { lat: Number(s.stop_lat), lon: Number(s.stop_lon) }]),
  );
  const problems: string[] = [];
  if (new Set(source.stations.map((s) => s.code)).size !== source.stations.length) problems.push("a code is used twice");
  for (const s of source.stations) {
    const found = published.get(s.name);
    published.delete(s.name);
    if (!found) problems.push(`${s.code} "${s.name}" is not a station in stops.txt`);
    else if (!(distanceMeters(s.lat, s.lon, found.lat, found.lon) <= NEAR_METERS)) problems.push(`${s.code} is over ${NEAR_METERS} m from stops.txt's "${s.name}"`);
  }
  for (const name of published.keys()) problems.push(`stops.txt has a station missing from path-stations.json: "${name}"`);
  if (problems.length) throw new Error(`PATH stations: ${problems.join("; ")}`);
}
