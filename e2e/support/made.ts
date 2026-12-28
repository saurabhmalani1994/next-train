/**
 * Made-up feeds and an invented NJ Transit timetable, in the form of the real ones. No agency's reply is kept
 * in this repository. Station lists are copies of the ones it already holds: see saved/save.ts.
 */
import { readFileSync } from "node:fs";
import type { NjtIndex, NjtStationFile } from "../../packages/data/src/njt-lookup.ts";
import type { MadeTrip } from "./worker.ts";

/** 4:42:33 PM on a Sunday in New York. The made-up feeds were "read" now. */
export const SAVED_AT = new Date("2026-12-27T21:42:33Z");
/** 4:40:30 PM on a Monday in Singapore. */
export const BUS_TIME = new Date("2026-12-28T16:40:30+08:00");

const saved = (name: string) => JSON.parse(readFileSync(new URL(`../saved/${name}`, import.meta.url), "utf8")) as { stations: unknown[] };

const DAY = 86_400_000;
/** A day as timetables write it. */
const dayKey = (at: number | Date) => new Date(at).toISOString().slice(0, 10).replaceAll("-", "");
const FIRST = Date.UTC(2026, 11, 2);
/** The app knows NJ Transit stations by their numbers, so these are real; the trains are not. Number, name, place, and [minute, line, destination] of trains in each hour from 5 AM to midnight. */
const STATIONS: [id: string, name: string, lat: number, lon: number, routes: string[], trains: [minute: number, route: number, destination: number][]][] = [
  ["105", "New York Penn Station", 40.7506, -73.9935, ["NEC", "NJCL"], [[3, 0, 1], [33, 0, 1], [18, 1, 2]]],
  ["107", "Newark Penn Station", 40.7347, -74.1644, ["NEC", "NJCL"], [[14, 0, 0], [44, 1, 0], [21, 0, 1], [38, 1, 2]]],
  ["148", "Trenton Transit Center", 40.2185, -74.7539, ["NEC"], [[7, 0, 0]]],
];

/**
 * On a weekend, that minute plus 0, 2 or 4 in turn, so that no train is there an hour later or earlier. On a weekday nine
 * minutes more, so that the wrong day shows too. Each day's service ends with one train after midnight.
 */
const minuteOf = (hour: number, minute: number, weekday: boolean) => minute + (hour % 3) * 2 + (weekday ? 9 : 0);
const LATE = { weekend: 24 * 3600 + 31 * 60, weekday: 24 * 3600 + 52 * 60 };

/**
 * What the app's own site serves: station lists and the timetable. Some tests run in real time, so its last day moves
 * with today. Tests about the end name the day.
 */
export function madeSite(last = dayKey(Date.now() + 120 * DAY)): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const add = (name: string, content: unknown) => files.set(name, Buffer.from(JSON.stringify(content)));
  const list = saved("stations.json");
  add("stations.json", { ...list, stations: [...list.stations, ...STATIONS.map(([id, name, lat, lon, routes]) => ({ id: `njt:${id}`, system: "njt", name, lat, lon, routes }))] });
  add("stations-sg.json", saved("stations-sg.json"));
  const dates: NjtIndex["dates"] = {};
  for (let day = FIRST; dayKey(day) <= last; day += DAY) dates[dayKey(day)] = [[0, 6].includes(new Date(day).getUTCDay()) ? 1 : 0];
  const index: NjtIndex = {
    version: 1, build: "made-up", generatedAt: SAVED_AT.toISOString(), timezone: "America/New_York", firstDate: dayKey(FIRST), lastDate: last, maxTime: LATE.weekday, dates,
    routes: [{ shortName: "NEC", name: "Northeast Corridor" }, { shortName: "NJCL", name: "North Jersey Coast Line" }],
    destinations: ["New York Penn Station", "Trenton Transit Center", "Long Branch"],
  };
  add("njt/index.json", index);
  for (const [id, , , , , trains] of STATIONS) {
    const rows = (weekday: boolean) => Array.from({ length: 19 }, (_, i) => i + 5).flatMap((hour) =>
      trains.map(([minute, route, destination]): [number, number, number, string] => [hour * 3600 + minuteOf(hour, minute, weekday) * 60, route, destination, `${hour}${minute}`]))
      .concat([[weekday ? LATE.weekday : LATE.weekend, 0, id === "105" ? 1 : 0, "2400"]]).sort((a, b) => a[0] - b[0]);
    const file: NjtStationFile = { version: 1, build: index.build, stationId: `njt:${id}`, services: { 0: rows(true), 1: rows(false) } };
    add(`njt/stations/${id}.json`, file);
  }
  return files;
}

/** Two trains each way at every stop used, the second ten minutes after the first. Seconds from SAVED_AT. */
const both = (route: string, stop: string, at: number, end: string): MadeTrip[] => [0, 600].map((more) => ({ route, stops: [[stop, at + more], [end, at + more + 1800]] }));
/** Subway trains by feed. The G, the J and Z, and the Staten Island Railway have none: their feeds are down. */
export const SUBWAY: Record<string, MadeTrip[]> = {
  "": [
    ...both("2", "127S", 250, "247S"), ...both("3", "127N", 200, "301N"), ...both("1", "127S", 95, "142S"), ...both("1", "127N", 400, "101N"),
    ...both("7", "725N", 330, "701N"), ...both("2", "128S", 340, "247S"),
  ],
  "-ace": [...both("C", "A27S", 70, "A55S"), ...both("A", "A27N", 290, "A02N"), ...both("E", "A27N", 480, "G05N"), ...both("C", "A28S", 130, "A55S")],
  "-bdfm": [...both("F", "D17S", 160, "D43S"), ...both("D", "D17N", 280, "D01N"), ...both("F", "D16S", 100, "D43S"), ...both("D", "D16N", 340, "D01N")],
  "-nqrw": [...both("N", "R16N", 220, "R01N"), ...both("Q", "R16S", 310, "D43S"), ...both("R", "R17S", 190, "R45S"), ...both("N", "R17N", 370, "R01N")],
  "-l": [...both("L", "L03S", 210, "L29S"), ...both("L", "L03N", 270, "L01N")],
};

/** PATH's own counting starts when it was written, 95 seconds before `at`. */
export function pathFeed(at = SAVED_AT): unknown {
  // In New York's time, as in 2026-12-27T16:40:58.000000-05:00.
  const zone = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" }).format(at).slice(-6);
  const written = `${new Date(at.getTime() - 95_000 + Number(zone.slice(0, 3)) * 3_600_000).toISOString().slice(0, 19)}.000000${zone}`;
  const NAMES: Record<string, string> = { WTC: "World Trade Center", "33S": "33rd Street", NWK: "Newark", JSQ: "Journal Square", HOB: "Hoboken" };
  const train = (target: string, seconds: number) => ({
    target, secondsToArrival: String(seconds), arrivalTimeMessage: `${Math.floor(seconds / 60)} min`, lineColor: "336699", headSign: NAMES[target], lastUpdated: written,
  });
  const station = (code: string, to: Record<string, [string, number][]>) => ({
    consideredStation: code, destinations: Object.entries(to).map(([label, trains]) => ({ label, messages: trains.map(([target, seconds]) => train(target, seconds)) })),
  });
  return {
    results: [
      station("NWK", { ToNY: [["WTC", 545], ["WTC", 1745]] }),
      station("GRV", { ToNY: [["WTC", 260], ["33S", 700]], ToNJ: [["NWK", 380], ["JSQ", 910]] }),
      station("33S", { ToNJ: [["JSQ", 330], ["HOB", 640], ["JSQ", 1530]] }),
    ],
  };
}

/** Two made-up bus services at one stop: one with buses on the road, one planned only. */
export function busArrivals(code: string): unknown {
  const bus = (end: string, after: number, live: boolean) => ({
    OriginCode: end, DestinationCode: end, EstimatedArrival: `${new Date(BUS_TIME.getTime() + 8 * 3_600_000 + after * 1000).toISOString().slice(0, 19)}+08:00`, Monitored: live ? 1 : 0,
    Latitude: live ? "1.32" : "0.0", Longitude: live ? "103.90" : "0.0", VisitNumber: "1", Load: "SEA", Feature: "WAB", Type: "SD",
  });
  const none = { OriginCode: "", DestinationCode: "", EstimatedArrival: "", Monitored: 0, Latitude: "", Longitude: "", VisitNumber: "", Load: "", Feature: "", Type: "" };
  return {
    BusStopCode: code,
    Services: code !== "83139" ? [] : [
      { ServiceNo: "901", Operator: "SBST", NextBus: bus("77009", 105, true), NextBus2: bus("77009", 560, true), NextBus3: bus("77009", 1460, true) },
      { ServiceNo: "902", Operator: "SBST", NextBus: bus("82009", 840, false), NextBus2: none, NextBus3: none },
    ],
  };
}

export const railAlert = {
  value: {
    Status: 2,
    AffectedSegments: [{ Line: "NEL", Direction: "HarbourFront", Stations: "NE8,NE7,NE6", FreePublicBus: "NE8,NE7,NE6", FreeMRTShuttle: "", MRTShuttleDirection: "" }],
    Message: [{ Content: "0815hrs : NEL - Trains take 15 minutes longer from Farrer Park to Dhoby Ghaut because of a track fault.", CreatedDate: "2026-12-28 08:15:00" }],
  },
};
