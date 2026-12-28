/** Station complexes and platform direction labels from MTA's "Subway Stations" dataset. */
import type { Station } from "@train-time/shared";

export interface MtaStationRow {
  gtfs_stop_id: string;
  complex_id: string;
  /** M, Bk, Q, Bx or SI. */
  borough: string;
  north_direction_label?: string;
  south_direction_label?: string;
}

/** The dataset writes this for the dead-end side of a terminal. It is not a direction. */
const DEAD_END = "Last Stop";

export function mtaRows(json: unknown): MtaStationRow[] {
  if (!Array.isArray(json) || json.length === 0) throw new Error("MTA stations dataset is empty");
  for (const r of json as Partial<MtaStationRow>[]) {
    if (!r?.gtfs_stop_id || !r.complex_id || !r.borough) throw new Error("MTA stations row without gtfs_stop_id, complex_id or borough");
  }
  return json as MtaStationRow[];
}

/**
 * Labels for one station. "Last Stop" is left out. `departing` is the platform suffixes the schedule departs from:
 * if the only one is marked "Last Stop", the dataset has the pair swapped (34 St-Hudson Yards), so the other
 * side's label belongs to it.
 */
export function directionLabels(row: MtaStationRow, departing: ReadonlySet<string>): Station["directions"] {
  const label = { N: row.north_direction_label?.trim(), S: row.south_direction_label?.trim() };
  for (const [side, other] of [["N", "S"], ["S", "N"]] as const) {
    if (label[side] === DEAD_END && departing.has(side) && !departing.has(other)) {
      label[side] = label[other];
      label[other] = DEAD_END;
      break;
    }
  }
  const out: NonNullable<Station["directions"]> = {};
  if (label.N && label.N !== DEAD_END) out.N = label.N;
  if (label.S && label.S !== DEAD_END) out.S = label.S;
  return out.N || out.S ? out : undefined;
}

/**
 * Adds `directions`, and `complex` where two or more stations share one. Returns the IDs of subway stations
 * the dataset does not list; they keep neither field.
 */
export function addMtaDetails(
  stations: Station[],
  rows: readonly MtaStationRow[],
  departing: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const byStop = new Map(rows.map((r) => [r.gtfs_stop_id, r]));
  const matched = stations.map((station) => ({ station, row: byStop.get(station.id.slice("subway:".length)) }));
  const size = new Map<string, number>();
  for (const { row } of matched) if (row) size.set(row.complex_id, (size.get(row.complex_id) ?? 0) + 1);
  for (const { station, row } of matched) {
    if (!row) continue;
    if (size.get(row.complex_id)! > 1) station.complex = `mta:${row.complex_id}`;
    const directions = directionLabels(row, departing.get(station.id) ?? new Set());
    if (directions) station.directions = directions;
  }
  return matched.filter((m) => !m.row).map((m) => m.station.id);
}
