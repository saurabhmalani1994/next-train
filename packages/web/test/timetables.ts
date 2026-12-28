/**
 * Small timetables that never change, for tests with a fixed time. The committed and the built ones do change: every day
 * they are made anew, and begin later. The trains of BART and Caltrain are the frozen samples of the bayarea package,
 * NJ Transit's are made up. All run from 20 December 2026 to 31 January 2027.
 */
import { readFileSync } from "node:fs";
import type { Station } from "@train-time/shared";

type Json = any;
export type Frozen = { read: (name: string) => Json; stations: Station[] };

const FIRST = Date.UTC(2026, 11, 20);
const LAST = Date.UTC(2027, 0, 31);
const DAY = 86_400_000;

/** Every date, with what runs on a weekday or at the weekend. */
function calendar(weekday: number[], weekend: number[]): { firstDate: string; lastDate: string; dates: Record<string, number[]> } {
  const key = (at: number) => new Date(at).toISOString().slice(0, 10).replaceAll("-", "");
  const dates: Record<string, number[]> = {};
  for (let at = FIRST; at <= LAST; at += DAY) dates[key(at)] = [0, 6].includes(new Date(at).getUTCDay()) ? weekend : weekday;
  return { firstDate: key(FIRST), lastDate: key(LAST), dates };
}

const sample = (path: string): Json => JSON.parse(readFileSync(new URL(`../../bayarea/test/fixtures/timetable/${path}`, import.meta.url), "utf8"));
const PLACES: Record<"bart" | "caltrain", [string, string, number, number][]> = {
  bart: [["DALY", "Daly City", 37.7061, -122.469], ["EMBR", "Embarcadero", 37.7929, -122.397], ["MLBR", "Millbrae", 37.6003, -122.3867], ["RICH", "Richmond", 37.9368, -122.3531]],
  caltrain: [["california_ave", "California Avenue", 37.4293, -122.142], ["palo_alto", "Palo Alto", 37.4434, -122.1652], ["san_francisco", "San Francisco", 37.7764, -122.3943], ["sj_diridon", "San Jose Diridon", 37.3299, -121.9026], ["tamien", "Tamien", 37.3113, -121.8832]],
};

function bayArea(system: "bart" | "caltrain" | "muni"): Frozen {
  // Muni's files are not in the repository, so BART's stand in under its name.
  const from = system === "muni" ? "bart" : system;
  const named = (x: Json): Json => (system === "muni" ? JSON.parse(JSON.stringify(x).replaceAll('"bart', '"muni')) : x);
  const stations = named(PLACES[from].map(([id, name, lat, lon]) => ({ id: `${from}:${id}`, system: from, name, lat, lon, routes: ["Local"] })));
  const { dates, ...index } = sample(`${from}/index.json`);
  // The sample has a Saturday, a Sunday and a Monday.
  Object.assign(index, calendar(dates["20261228"], dates["20261226"]), { stations: PLACES[from].map(([id]) => id) });
  return { stations, read: (name) => named(name === "index.json" ? index : name === "stations.json" ? { version: 1, stations } : sample(`${from}/${name}`)) };
}

function njTransit(): Frozen {
  const build = "0123456789ab";
  const stations = ([["105", "New York Penn Station", 40.7506, -73.9935], ["107", "Newark Penn Station", 40.7347, -74.1644], ["38187", "Newark Airport", 40.7044, -74.1907]] as const)
    .map(([id, name, lat, lon]): Station => ({ id: `njt:${id}`, system: "njt", name, lat, lon, routes: ["NEC"] }));
  const index = {
    build, version: 1, generatedAt: "2026-12-28T04:21:09.000Z", timezone: "America/New_York", ...calendar([0], [1]), maxTime: 90_000,
    routes: [{ shortName: "NEC", name: "Northeast Corridor", color: "DD3439", textColor: "FFFFFF" }], destinations: ["New York Penn Station", "Trenton"],
  };
  // Half-hourly from 5 AM to 1 AM, hourly at the weekend, and at each station some minutes later.
  const trains = (id: string, every: number, first: number) => Array.from({ length: 72_000 / every }, (_, i) => [18_000 + 300 * stations.findIndex((s) => s.id === `njt:${id}`) + i * every, 0, i % 2, String(first + i)]);
  return { stations, read: (name) => structuredClone(name === "index.json" ? index : { version: 1, build, stationId: `njt:${name.slice(9, -5)}`, services: { 0: trains(name.slice(9, -5), 1800, 3000), 1: trains(name.slice(9, -5), 3600, 7000) } }) };
}

export const frozen = (system: "njt" | "bart" | "caltrain" | "muni"): Frozen => (system === "njt" ? njTransit() : bayArea(system));
