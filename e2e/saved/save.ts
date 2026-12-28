/**
 * Copies the station lists of this repository for the journeys, so that a data refresh can never break
 * them. Only needed when the file format changes: node e2e/saved/save.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PLACES } from "../support/places.ts";

interface Station { system: string; lat: number; lon: number }
const save = (name: string, from: string, keep: (s: Station) => boolean) => {
  const file = JSON.parse(readFileSync(new URL(`../../packages/${from}`, import.meta.url), "utf8")) as { stations: Station[] };
  const { stations, ...rest } = file;
  const rows = stations.filter(keep).map((s) => JSON.stringify(s));
  writeFileSync(new URL(name, import.meta.url), `${JSON.stringify(rest).slice(0, -1)},"stations":[\n${rows.join(",\n")}\n]}\n`);
};
// NJ Transit's stations are made up, in support/made.ts.
save("stations.json", "data/dist-data/stations.json", (s) => s.system !== "njt");
// Singapore's list is long, so only what is within about 1 km of the places used.
save("stations-sg.json", "singapore/data/stations-sg.json", (s) => Object.values(PLACES).some((p) => Math.hypot(s.lat - p.latitude, s.lon - p.longitude) < 0.009));
