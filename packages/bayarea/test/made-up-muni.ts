/**
 * MADE UP. Muni's licence does not let us keep parts of its files here, so this is an invented timetable in the same form. Only names that
 * the build has rules for (scripts/agencies.ts), and the letters of the lines, are Muni's.
 */
import type { GtfsFiles } from "../scripts/gtfs.ts";
import { muni } from "../scripts/agencies.ts";
import { pack, type Packed } from "../scripts/pack.ts";
import type { LoadTimetable } from "../src/timetable.ts";

export const csv = (header: string, rows: string[]) => [header, ...rows, ""].join("\n");
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00`;

/** Number, name, and metres north and east of an invented point. */
const STOPS: [number, string, number, number][] = [
  [1001, "Metro Harbor Station", 9000, 5000], [1002, "Metro Harbor Station/Outbound", 9030, 5000],
  [1003, "Metro Bell Tower Station/Downtown", 8500, 4600], [1004, "Metro Bell Tower Station/Outbound", 8530, 4600],
  [1005, "Hill Tunnel Station", 4000, 1000], [1006, "Hill Tunnel Station", 4020, 1000],
  [1008, "Balboa Park BART/Mezzanine Level", 1000, 2000], [1009, "San Jose Ave & Geneva Ave", 900, 2060], [1010, "San Jose Ave & Geneva Ave", 910, 2100],
  [1011, "Elm Ave & Fir St", 300, 1500],
  [1020, "Dune St/Shell St/Sand Beach", 6000, -4000], [1021, "Mill St & Park Ave", 7000, 2000], [1022, "Mill St & Park Ave", 7030, 2000],
  [1023, "King St & 4th St", 7800, 5300], [1024, "King St & 4th St", 7820, 5300],
  [1030, "4th St & King St", 7810, 5340], [1031, "Lantern Hill - Upper Station", 9300, 4000], [1032, "4th St & King St", 7790, 5340],
  [1040, "The Quay & Rope St", 8800, 5400], [1041, "Quay & Rope St", 8815, 5400],
  [1050, "Oak Ave & Fir St", 1000, -900], [1051, "Oak Ave & Fir St", 830, -780], [1052, "Oak Ave & Fir St", 840, -780],
  [1060, "Bayshore Blvd & Blanken Ave", 100, 6000], [1061, "Bayshore Blvd & Areta Ave", 104, 6002],
];

interface Line { route: string; way: 0 | 1; headsign: string; stops: number[]; first: number; every: number; last: number }
/** Trains take four minutes from each stop to the next. */
const LINES: Line[] = [
  { route: "K", way: 0, headsign: "Balboa Park", stops: [1002, 1004, 1006, 1008], first: 360, every: 12, last: 1380 },
  { route: "K", way: 1, headsign: "Harbor Station", stops: [1009, 1005, 1003, 1001], first: 360, every: 12, last: 1380 },
  { route: "N", way: 0, headsign: "Sand Beach", stops: [1024, 1002, 1004, 1022, 1020], first: 365, every: 12, last: 1385 },
  { route: "N", way: 1, headsign: "Caltrain/Ballpark", stops: [1020, 1021, 1003, 1001, 1023], first: 363, every: 12, last: 1380 },
  { route: "N", way: 1, headsign: "23rd St & Third", stops: [1020, 1021, 1003, 1001, 1023], first: 1392, every: 12, last: 1392 },
  { route: "N", way: 1, headsign: "Mill + Park", stops: [1020, 1021], first: 1500, every: 12, last: 1500 },
  { route: "M", way: 0, headsign: "Balboa Park via College", stops: [1002, 1004, 1006, 1050, 1051, 1010, 1011], first: 368, every: 12, last: 1380 },
  { route: "M", way: 1, headsign: "Harbor Station", stops: [1009, 1052, 1005, 1003, 1001], first: 368, every: 12, last: 1200 },
  { route: "M", way: 1, headsign: "Harbor Station", stops: [1009, 1052, 1005, 1003, 1001, 1040], first: 1212, every: 12, last: 1212 },
  { route: "T", way: 0, headsign: "Lantern Hill", stops: [1060, 1030, 1031], first: 370, every: 10, last: 1380 },
  { route: "T", way: 1, headsign: "Sunny Hill", stops: [1031, 1032, 1061], first: 370, every: 10, last: 1380 },
  { route: "F", way: 0, headsign: "Sailor`s Wharf", stops: [1041, 1022], first: 600, every: 15, last: 1200 },
  { route: "F", way: 1, headsign: "", stops: [1022, 1040], first: 600, every: 15, last: 1200 },
  { route: "PH", way: 1, headsign: "Hill & Quay", stops: [1031, 1003], first: 600, every: 10, last: 1200 },
  { route: "NBUS", way: 0, headsign: "Sand Beach", stops: [1024, 1020], first: 300, every: 15, last: 345 },
];

export function madeUpMuni(lines: Line[] = LINES): GtfsFiles {
  const routes = [...new Set(lines.map((l) => l.route))];
  const trips = lines.flatMap((line, l) => Array.from({ length: Math.floor((line.last - line.first) / line.every) + 1 }, (_, i) => ({ line, id: `${l + 1}${String(i).padStart(3, "0")}`, at: line.first + i * line.every })));
  const words = (route: string) => (route === "T" ? ["NORTH", "SOUTH"] : ["Outbound", "Inbound"]);
  return {
    "stops.txt": csv("stop_id,stop_code,stop_name,stop_lat,stop_lon", STOPS.map(([id, name, north, east]) =>
      `${id},${id + 10_000},${name},${(37.7 + north / 111_195).toFixed(6)},${(-122.45 + east / 87_970).toFixed(6)}`)),
    "routes.txt": csv("route_id,route_short_name,route_type,route_color,route_text_color", routes.map((r) =>
      `${r},${r},${r === "PH" ? 5 : r === "NBUS" ? 3 : 0},${r === "PH" ? "B49A36 ,000000" : "005B95 ,FFFFFF"}`)),
    "directions.txt": csv("route_id,direction_id,direction", routes.flatMap((r) => words(r).map((word, i) => `${r},${i},${word}`))),
    "trips.txt": csv("route_id,service_id,trip_id,trip_headsign,direction_id", trips.map(({ line, id }) => `${line.route},daily,${id},${line.headsign},${line.way}`)),
    "stop_times.txt": csv("trip_id,departure_time,stop_id,stop_sequence", trips.flatMap(({ line, id, at }) => line.stops.map((stop, i) => `${id},${clock(at + i * 4)},${stop},${i + 1}`))),
    "calendar.txt": csv("service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date", ["daily,1,1,1,1,1,1,1,20261201,20270115"]),
    "calendar_dates.txt": "service_id,date,exception_type\n",
  };
}

export const muniPacked = (files = madeUpMuni()): Packed => pack(muni(files, "20261226"), "2026-12-27T00:00:00Z");

const packed = muniPacked();
export const loadMuni: LoadTimetable = async (path) => {
  const id = /^muni\/stations\/(\d+)\.json$/.exec(path)?.[1];
  return structuredClone(path === "muni/index.json" ? packed.index : id ? packed.timetables.get(id) : undefined);
};
