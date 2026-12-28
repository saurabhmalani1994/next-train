import { distanceMeters, SYSTEM_REGION, type Region, type StationId, type System } from "@train-time/shared";

/** `optional` station lists may be missing from a build: Muni is left out until its files are published. */
export const REGIONS: Record<Region, { label: string; short: string; lat: number; lon: number; files: string[]; optional?: string[] }> = {
  nynj: { label: "New York & New Jersey", short: "NY and NJ", lat: 40.75, lon: -74.1, files: ["stations.json"] },
  bayarea: {
    label: "San Francisco Bay Area", short: "Bay Area", lat: 37.62, lon: -122.2,
    files: ["bayarea/bart/stations.json", "bayarea/caltrain/stations.json"], optional: ["bayarea/muni/stations.json"],
  },
  singapore: { label: "Singapore", short: "Singapore", lat: 1.35, lon: 103.82, files: ["stations-sg.json"] },
};

export const isRegion = (value: unknown): value is Region => typeof value === "string" && Object.hasOwn(REGIONS, value);

export function regionAt(lat: number, lon: number): Region {
  const away = (r: Region) => distanceMeters(lat, lon, REGIONS[r].lat, REGIONS[r].lon);
  return (Object.keys(REGIONS) as Region[]).reduce((best, r) => (away(r) < away(best) ? r : best));
}

export const regionOfId = (id: string): Region | undefined => SYSTEM_REGION[id.split(":")[0] as System];
export type { Region, StationId };
