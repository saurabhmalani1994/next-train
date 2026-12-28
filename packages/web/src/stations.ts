import type { Region, Station, StationsFile, System } from "@train-time/shared";
import { REGIONS } from "./regions.ts";

export function parseStations(body: unknown): Station[] {
  const file = body as StationsFile | null;
  if (file?.version !== 1 || !Array.isArray(file.stations)) throw new Error("unsupported stations file");
  const stations = file.stations.filter(
    (s) => typeof s?.id === "string" && typeof s.name === "string" && Number.isFinite(s.lat) && Number.isFinite(s.lon) && Array.isArray(s.routes),
  );
  if (!stations.length) throw new Error("no stations");
  return stations;
}

/** A region's stations. `missing` names the systems whose list could not be had. */
export type RegionStations = Station[] & { missing?: System[] };

/** All of a region's station lists as one, with those that loaded if some did not. Fails only if none did. */
export async function loadRegion(region: Region, load: (url: string) => Promise<Station[]>, withOptional = true): Promise<RegionStations> {
  const { files, optional = [] } = REGIONS[region];
  const wanted = [...files, ...(withOptional ? optional : [])];
  const lists = await Promise.allSettled(wanted.map((file) => load(`./${file}`)));
  const stations: RegionStations = lists.flatMap((list) => (list.status === "fulfilled" ? list.value : []));
  const failed = wanted.filter((_, i) => lists[i]!.status === "rejected");
  if (failed.length === wanted.length) throw new Error(`no station list for ${region}`);
  // A file in a system's own folder is named for it.
  if (failed.length) stations.missing = failed.map((file) => file.split("/")[1] as System);
  return stations;
}
