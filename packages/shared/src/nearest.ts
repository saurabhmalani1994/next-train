import type { Station } from "./contract.ts";

export interface NearbyStation {
  station: Station;
  meters: number;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in metres. */
export function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const h =
    Math.sin(rad(bLat - aLat) / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLon - aLon) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Closest stations first. Throws on invalid coordinates, which would otherwise return arbitrary stations. */
export function nearestStations(lat: number, lon: number, stations: readonly Station[], limit = 3): NearbyStation[] {
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new RangeError(`Invalid location ${lat}, ${lon}`);
  return stations
    .map((station) => ({ station, meters: distanceMeters(lat, lon, station.lat, station.lon) }))
    .sort((a, b) => a.meters - b.meters)
    .slice(0, limit);
}
