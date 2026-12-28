import { readFileSync } from "node:fs";
import type { GtfsFiles } from "../src/gtfs.ts";
import type { PathStationsSource } from "../src/path.ts";

export const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/**
 * Made-up samples in the form of the feeds. No agency's data is in them: names, places, times and labels are
 * invented. Only the IDs and names that the code itself looks for are real.
 */
export function fixture(system: "sub" | "njt"): GtfsFiles {
  const names = ["stops.txt", "routes.txt", "trips.txt", "stop_times.txt", ...(system === "njt" ? ["calendar_dates.txt"] : [])];
  return Object.fromEntries(names.map((n) => [n, read(`./fixtures/${system}/${n}`)]));
}

export const pathSource = () => JSON.parse(read("../path-stations.json")) as PathStationsSource;
/** A stops.txt in PATH's form that agrees with the table. */
export const pathGtfs = (): GtfsFiles => ({
  "stops.txt": [
    "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station",
    ...pathSource().stations.map((s, i) => `${i},${s.name},${s.lat},${s.lon},1,`),
    "",
  ].join("\n"),
});

/** Unix seconds from an ISO time with offset. */
export const at = (iso: string) => Date.parse(iso) / 1000;
