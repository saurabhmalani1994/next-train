/**
 * MTA publishes one N and one S label per station, but some routes run the other way round there. These are the
 * per-route labels for them, and the check that fails the build when a label contradicts the schedule.
 */
import type { Station } from "@train-time/shared";
import type { MtaStationRow } from "./mta-stations.ts";

/** A label copied from the MTA dataset: [gtfs_stop_id, platform side]. */
type Source = [stop: string, side: "N" | "S"];

interface Override {
  stations: string[];
  routes: string[];
  N: Source;
  S: Source;
}

export const OVERRIDES: readonly Override[] = [
  // Williamsburg: the M runs through from the other end, so it reaches Manhattan from N and Middle Village from S.
  { stations: ["M11", "M12", "M13", "M14", "M16"], routes: ["M"], N: ["M16", "S"], S: ["M04", "S"] },
  // Delancey-Essex: the northbound M goes up 6th Av; the southbound M goes over the bridge. Labels of the F there.
  { stations: ["M18"], routes: ["M"], N: ["F15", "N"], S: ["F15", "S"] },
  // Hoyt-Schermerhorn: the station's "Queens" is true of the A only.
  { stations: ["A42"], routes: ["C"], N: ["A42", "N"], S: ["A43", "S"] },
  { stations: ["A42"], routes: ["G"], N: ["G36", "N"], S: ["G36", "S"] },
  // Lexington Av/63 St: "Uptown & Queens" is true of the F and M. These go up 2nd Av and stay in Manhattan.
  { stations: ["B08"], routes: ["N", "Q", "R"], N: ["Q03", "N"], S: ["B08", "S"] },
];

export function addRouteDirections(stations: Station[], rows: readonly MtaStationRow[]): void {
  const byStop = new Map(rows.map((r) => [r.gtfs_stop_id, r]));
  const label = ([stop, side]: Source) => {
    const row = byStop.get(stop);
    const value = (side === "N" ? row?.north_direction_label : row?.south_direction_label)?.trim();
    if (!value || value === "Last Stop") throw new Error(`Direction override needs a ${side} label at ${stop}`);
    return value;
  };
  for (const o of OVERRIDES) {
    for (const station of stations) {
      if (!o.stations.includes(station.id.slice("subway:".length))) continue;
      const labels = { N: label(o.N), S: label(o.S) };
      station.routeDirections ??= {};
      for (const route of o.routes) station.routeDirections[route] = { ...labels };
    }
  }
}

/** "stop|side|route|next stop" to every stop that some trip on that path goes on to. */
export type Patterns = ReadonlyMap<string, ReadonlySet<string>>;

/** The labels that claim a borough. */
const NAMES_BOROUGH: Record<string, string> = {
  Manhattan: "M", Brooklyn: "Bk", Queens: "Q", "The Bronx": "Bx", "Uptown & Queens": "Q", Jamaica: "Q",
};

/**
 * Fails if, for some route, platform and next stop:
 * - the label names a borough that no trip going that way reaches, or
 * - another route there reaches the same next stop from the opposite platform, yet shows the same label for a side.
 * Short turns pass, because other trips on the same path do reach the borough; no share of trips is ignored.
 */
export function checkDirections(stations: readonly Station[], rows: readonly MtaStationRow[], patterns: Patterns): void {
  const boroughOf = new Map(rows.map((r) => [r.gtfs_stop_id, r.borough]));
  const byId = new Map(stations.map((s) => [s.id.slice("subway:".length), s]));
  const labelFor = (s: Station, route: string, side: "N" | "S") => (s.routeDirections?.[route] ?? s.directions)?.[side];
  const problems = new Set<string>();
  const next = new Map<string, Map<string, Set<string>>>(); // "stop|next" to side to routes
  for (const [key, ahead] of patterns) {
    const [stop, side, route, to] = key.split("|") as [string, "N" | "S", string, string];
    const station = byId.get(stop);
    if (!station) continue;
    const label = labelFor(station, route, side);
    const borough = label && NAMES_BOROUGH[label];
    if (borough && ![...ahead].some((s) => boroughOf.get(s) === borough)) {
      problems.add(`${stop} ${station.name}: ${route} ${side} is labelled "${label}" but never goes there`);
    }
    const sides = next.get(`${stop}|${to}`) ?? next.set(`${stop}|${to}`, new Map()).get(`${stop}|${to}`)!;
    (sides.get(side) ?? sides.set(side, new Set()).get(side)!).add(route);
  }
  for (const [key, sides] of next) {
    const station = byId.get(key.split("|")[0])!;
    for (const a of sides.get("N") ?? []) {
      for (const b of sides.get("S") ?? []) {
        for (const side of ["N", "S"] as const) {
          const label = labelFor(station, a, side);
          if (a !== b && label && label === labelFor(station, b, side)) {
            const [x, y] = [a, b].sort();
            problems.add(`${key.split("|")[0]} ${station.name}: ${x} and ${y} run opposite ways but both show "${label}" for ${side}`);
          }
        }
      }
    }
  }
  if (problems.size) throw new Error(`Direction labels contradict the schedule:\n  ${[...problems].sort().join("\n  ")}`);
}
