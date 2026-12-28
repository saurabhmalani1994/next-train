/** What is particular to each agency's GTFS. The facts and their sources are in the README. */
import { distanceMeters } from "@train-time/shared";
import { caltrainNumber, caltrainRoute } from "../src/caltrain-names.ts";
import { csvRecords } from "@train-time/data/csv";
import { colors, file, readStops, readTrips, serviceDates, type GtfsFiles, type Stop } from "./gtfs.ts";
import type { Network, Trip } from "./pack.ts";
import { correctAirportLine } from "./part-holidays.ts";

/** Names on BART's departure signs, where they are not the station's own name. */
const BART_SIGNS: Record<string, string> = {
  BERY: "Berryessa", DUBL: "Dublin/Pleasanton", PITT: "Pittsburg/Bay Point", SFIA: "SFO Airport", OAKL: "Oakland Airport",
};

const bartName = (name: string) => name.replace(" Del Norte", " del Norte").replace(/\s*\/\s*/g, " / ");

/**
 * BART publishes one file per timetable. `feeds` are in order of their first date, and each is used until the next begins.
 */
export function bart(feeds: GtfsFiles[], from: string): Network {
  const places: Network["places"] = new Map();
  const platforms: Network["platforms"] = new Map();
  const parents = new Map<string, string>();
  const routes: Network["routes"] = new Map();
  const trips: Trip[] = [];
  const dates = new Map<string, Set<string>>();
  const starts = feeds.map((f) => {
    const all = [...serviceDates(f, "00000000").values()].flatMap((d) => [...d]);
    if (!all.length) throw new Error("A BART feed has no service dates");
    return all.reduce((a, b) => (a < b ? a : b));
  });
  if (starts.some((s, i) => i > 0 && s <= starts[i - 1]!)) throw new Error(`BART feeds are not in date order: ${starts}`);

  feeds.forEach((files, i) => {
    const running = serviceDates(files, from);
    for (const set of running.values()) for (const d of set) if (i + 1 < feeds.length && d >= starts[i + 1]!) set.delete(d);
    const lines = new Map<string, { name: string; direction: string }>();
    const direction = new Map([...csvRecords(file(files, "directions.txt"), ["route_id", "direction"])].map((d) => [d.route_id, d.direction]));
    for (const r of csvRecords(file(files, "routes.txt"), ["route_id", "route_short_name", "route_type", "route_color", "route_text_color"])) {
      if (r.route_type !== "1") continue; // bus bridges
      const color = /^([A-Z][a-z]+)-[NS]$/.exec(r.route_short_name)?.[1];
      // The train to Oakland Airport is no colour on BART's map.
      const name = color === "Grey" ? "OAK" : color;
      if (!name) throw new Error(`Unexpected BART route name "${r.route_short_name}"`);
      const way = direction.get(r.route_id);
      if (!way) throw new Error(`BART route ${r.route_short_name} has no direction`);
      lines.set(r.route_id, { name, direction: way });
      routes.set(name, colors(r.route_color, r.route_text_color));
    }
    for (const s of readStops(files).values()) {
      if (s.type === "1") places.set(s.id, { name: bartName(s.name), lat: s.lat, lon: s.lon });
      if (s.type !== "0") continue;
      if (!s.parent) throw new Error(`BART platform ${s.id} has no station`);
      // Some platforms have the placeholder number 0.
      platforms.set(s.id, s.platform === "0" ? "" : s.platform);
      parents.set(s.id, s.parent);
    }
    // Two files may use the same service name for different days.
    const own = (service: string) => `${i}/${service}`;
    for (const [service, set] of running) dates.set(own(service), set);
    for (const t of readTrips(files, (r) => lines.has(r), running)) {
      trips.push({ id: t.id, service: own(t.service), route: lines.get(t.route)!.name, way: lines.get(t.route)!.direction, feed: i, calls: t.calls.map((c) => ({ ...c, station: parents.get(c.stop)! })) });
    }
  });
  correctAirportLine({ trips, dates }, "OAK");
  if (new Set(trips.map((t) => t.id)).size !== trips.length) throw new Error("Two BART feeds share trip IDs");

  // Trains to Antioch change at Pittsburg/Bay Point, and live data gives the two halves separate trips.
  const beyond = new Set(trips.flatMap((t) => t.calls.flatMap((c, i) => (c.station === "PITT" && t.calls[i + 1]?.station === "PCTR" ? [c.stop] : []))));
  const endName = (station: string) => BART_SIGNS[station] ?? places.get(station)!.name;
  return {
    system: "bart", routes, places, platforms, trips, dates, keepTripIds: true, omitsEnd: true, usualFrom: 4,
    ends: new Map([...beyond].map((stop) => [stop, "Antioch"])),
    // The headsigns are wrong for trips that end early: some to Daly City or the airport say "Antioch". So the real end is used.
    destination: (trip) => endName(trip.calls.at(-1)!.station),
    endName,
  };
}

/**
 * Caltrain's GTFS of November 2026 gives Martin Luther King Jr. Day as 27 January 2027. It is 18 January, and Caltrain's
 * holiday page says a modified schedule runs then.
 */
const WRONG_HOLIDAY = { name: "Martin Luther King Jr. Day", wrong: "20270127", right: "20270118" };

export function correctHoliday(files: GtfsFiles, today: string): GtfsFiles {
  const text = file(files, "calendar_dates.txt");
  if (today > WRONG_HOLIDAY.wrong) return files;
  const isHoliday = (e: Record<string, string>) => e.holiday_name === WRONG_HOLIDAY.name && e.date.startsWith("2027");
  const found = [...csvRecords(text, ["service_id", "date", "holiday_name", "exception_type"])].filter(isHoliday).map((e) => e.date);
  if (found.length && found.every((d) => d === WRONG_HOLIDAY.right)) return files; // Caltrain has corrected it
  if (!found.length && today > WRONG_HOLIDAY.right) return files; // the past is left out
  if (found.length !== 2 || found.some((d) => d !== WRONG_HOLIDAY.wrong) || text.includes(WRONG_HOLIDAY.right)) {
    throw new Error(`Caltrain's ${WRONG_HOLIDAY.name} 2027 is now on ${found.join(", ") || "no date"}: check its holiday page and correctHoliday()`);
  }
  return { ...files, "calendar_dates.txt": text.replaceAll(WRONG_HOLIDAY.wrong, WRONG_HOLIDAY.right) };
}

export function caltrain(raw: GtfsFiles, from: string): Network {
  const files = correctHoliday(raw, from);
  const running = serviceDates(files, from);
  const names = new Map<string, string>();
  const routes: Network["routes"] = new Map();
  for (const r of csvRecords(file(files, "routes.txt"), ["route_id", "route_short_name", "route_type", "route_color", "route_text_color"])) {
    if (r.route_type !== "2") continue; // shuttle buses
    names.set(r.route_id, caltrainRoute(r.route_short_name));
    routes.set(caltrainRoute(r.route_short_name), colors(r.route_color, r.route_text_color));
  }
  const stops = readStops(files);
  const places: Network["places"] = new Map();
  for (const s of stops.values()) {
    if (s.type === "1") places.set(s.id, { name: s.name.replace(/( Caltrain)? Station$/, ""), lat: s.lat, lon: s.lon });
  }
  const directions: Record<string, string> = {};
  for (const d of csvRecords(file(files, "directions.txt"), ["route_id", "direction_id", "direction"])) {
    if (!/^(North|South)$/.test(d.direction)) throw new Error(`Unexpected Caltrain direction "${d.direction}"`);
    directions[`${d.route_id}|${d.direction_id}`] = `${d.direction}bound`;
  }
  const trips = readTrips(files, (r) => names.has(r), running).map((t): Trip => ({
    id: caltrainNumber(t.id), service: t.service, route: names.get(t.route)!, direction: directions[`${t.route}|${t.direction}`], way: directions[`${t.route}|${t.direction}`]!,
    calls: t.calls.map((c) => ({ ...c, station: stops.get(c.stop)!.parent })),
  }));
  return {
    system: "caltrain", routes, places, trips, dates: running, keepTripIds: true, omitsEnd: false, usualFrom: 1,
    platforms: new Map(),
    destination: (trip) => places.get(trip.calls.at(-1)!.station)!.name,
    endName: (station) => places.get(station)!.name,
  };
}

/** SFMTA light rail and streetcars (0) and cable cars (5). Buses, also those that replace a rail line at night, are 3. */
const MUNI_TYPES = new Set(["0", "5"]);
/** Platforms or opposite kerbs of one stop. */
const SAME_PLACE_METERS = 150;

/** "Metro Civic Center Station/Downtn" -> "Civic Center", "Right Of Way/20th St" -> "Right of Way/20th St". */
export function muniName(name: string): string {
  return name.replace(/^Metro /, "")
    .replace(/ Station(\/?\s*(Downtown|Downtn|Outbound|Outbd|Inbound|Northbound|Southbound))?$/, "")
    .replace(/ (North|South|In|Out)bound$/, "")
    .replace(/ BART\/Mezzanine Level$/, "")
    .replace(/\bThird Street\b/, "3rd St").replace(/\bFourth Street\b/, "4th St").replace(/\bStreet\b/g, "St")
    .replace(/^4th & Brannan$/, "4th St & Brannan").replace("Right Of Way", "Right of Way")
    .replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ").trim();
}

/** Stops that belong together although their names differ: Balboa Park's platforms, and two kerbs across from each other. */
const TOGETHER = [
  ["Balboa Park BART/Mezzanine Level", "San Jose Ave & Geneva Ave"], ["Bayshore Blvd & Blanken Ave", "Bayshore Blvd & Areta Ave"],
];

/** The names that make up a stop's name, without the order or "St" and "Ave". */
const nameParts = (name: string) => new Set(muniName(name).toLowerCase().split(/\s*[&/()]\s*/)
  .map((p) => p.replace(/^the\s+/, "").replace(/\s+(st|ave|blvd|dr|way|ter)$/, "").trim()).filter(Boolean));

/** The N stops on King Street and the T on 4th Street, across the junction. Their signs differ, so these are two stops. */
const KEEP_APART = ["King St & 4th St", "4th St & King St"];

function samePlace(a: Stop, b: Stop): boolean {
  if (a.name !== b.name && KEEP_APART.includes(a.name) && KEEP_APART.includes(b.name)) return false;
  if (distanceMeters(a.lat, a.lon, b.lat, b.lon) > SAME_PLACE_METERS) return false;
  if (TOGETHER.some((names) => names.includes(a.name) && names.includes(b.name))) return true;
  // The underground stations and the streets above them are different places.
  if (/ Station\b/.test(a.name) !== / Station\b/.test(b.name)) return false;
  const [small, large] = [nameParts(a.name), nameParts(b.name)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return [...small].every((p) => large.has(p)) && (small.size > 1 || large.size === 1);
}

/** The last day with rail service in the file. */
export function muniLastDate(files: GtfsFiles): string {
  const rail = new Set([...csvRecords(file(files, "routes.txt"), ["route_id", "route_type"])].filter((r) => MUNI_TYPES.has(r.route_type)).map((r) => r.route_id));
  const services = new Set([...csvRecords(file(files, "trips.txt"), ["route_id", "service_id"])].filter((t) => rail.has(t.route_id)).map((t) => t.service_id));
  const last = [...serviceDates(files, "00000000")].flatMap(([service, dates]) => (services.has(service) ? [...dates] : [])).sort().at(-1);
  if (!last) throw new Error("Muni's file has no days with rail service");
  return last;
}

export function muni(files: GtfsFiles, from: string): Network {
  const running = serviceDates(files, from);
  const routes: Network["routes"] = new Map();
  for (const r of csvRecords(file(files, "routes.txt"), ["route_id", "route_short_name", "route_type", "route_color", "route_text_color"])) {
    if (!MUNI_TYPES.has(r.route_type)) continue;
    if (r.route_id !== r.route_short_name) throw new Error(`Muni route ${r.route_id} is called ${r.route_short_name}`);
    routes.set(r.route_id, colors(r.route_color, r.route_text_color));
  }
  const directions: Record<string, string> = { Inbound: "Inbound", Outbound: "Outbound", NORTH: "Northbound", SOUTH: "Southbound" };
  const direction = new Map([...csvRecords(file(files, "directions.txt"), ["route_id", "direction_id", "direction"])]
    .map((d) => [`${d.route_id}|${d.direction_id}`, directions[d.direction]]));
  const stops = readStops(files);
  const raw = readTrips(files, (r) => routes.has(r), running);

  // The feed has no stations, only stops, so stops with the same street names close together become one place.
  const used = [...new Set(raw.flatMap((t) => t.calls.map((c) => c.stop)))].sort((a, b) => Number(a) - Number(b)).map((id) => stops.get(id)!);
  // The live provider relies on this to accept either number.
  for (const s of used) if (s.code !== String(Number(s.id) + 10_000)) throw new Error(`Muni stop ${s.id} has the code ${s.code}`);
  const placeOf = new Map<string, string>();
  for (const stop of used) {
    if (placeOf.has(stop.id)) continue;
    const queue = [stop];
    for (const next of queue) {
      if (placeOf.has(next.id)) continue;
      placeOf.set(next.id, stop.id);
      queue.push(...used.filter((s) => !placeOf.has(s.id) && samePlace(next, s)));
    }
  }
  const places: Network["places"] = new Map();
  for (const id of new Set(placeOf.values())) {
    const members = used.filter((s) => placeOf.get(s.id) === id);
    const mean = (key: "lat" | "lon") => Math.round((members.reduce((n, s) => n + s[key], 0) / members.length) * 1e6) / 1e6;
    // The fullest name: "Mason St & Jackson St/Cable Car Museum" rather than "Jackson St & Mason St".
    const name = members.some((s) => s.name.startsWith("Balboa Park BART")) ? "Balboa Park"
      : members.map((s) => muniName(s.name)).sort((a, b) => b.length - a.length || (a < b ? -1 : 1))[0]!;
    places.set(id, { name, lat: mean("lat"), lon: mean("lon") });
  }

  // Two stops with one name, too far apart to be one: those with a single direction say which.
  const waysAt = new Map<string, Set<string>>();
  for (const t of raw) for (const c of t.calls.slice(0, -1)) {
    const id = placeOf.get(c.stop)!;
    (waysAt.get(id) ?? waysAt.set(id, new Set()).get(id)!).add(direction.get(`${t.route}|${t.direction}`)!);
  }
  for (const [id, place] of [...places]) {
    const ways = [...waysAt.get(id) ?? []];
    if (ways.length === 1 && [...places].some(([other, p]) => other !== id && p.name.replace(/ \(\w+\)$/, "") === place.name)) place.name += ` (${ways[0]})`;
  }

  const headsigns = new Map(raw.map((t) => [t.id, t.headsign]));
  return {
    system: "muni", routes, places, dates: running, keepTripIds: false, omitsEnd: false, usualFrom: 10,
    platforms: new Map(),
    trips: raw.map((t) => {
      const label = direction.get(`${t.route}|${t.direction}`);
      if (!label) throw new Error(`Muni route ${t.route} has no direction name for ${t.direction}`);
      return { id: t.id, service: t.service, route: t.route, direction: label, way: label, calls: t.calls.map((c) => ({ ...c, station: placeOf.get(c.stop)! })) };
    }),
    destination(trip, at) {
      const end = places.get(trip.calls.at(-1)!.station)!.name;
      const label = muniDestination(headsigns.get(trip.id)!, end);
      // Some evening trains "to Embarcadero" go on to Folsom Street. At Embarcadero that sign would say nothing.
      return label.split(" via ")[0] === places.get(trip.calls[at]!.station)!.name ? end : label;
    },
    endName: (station) => places.get(station)!.name,
  };
}

/** Headsigns that name a place the trip does not reach, with what to say instead, or "" for its last stop. */
const BEYOND_THE_TRIP: Record<string, string> = { "23rd St & Third": "Caltrain/Ballpark", "Third St & 23rd St": "" };

export function muniDestination(headsign: string, end: string): string {
  if (!headsign || headsign in BEYOND_THE_TRIP) return BEYOND_THE_TRIP[headsign] || end;
  if (headsign === "WESTPORTAL") return "West Portal";
  return headsign.replace("`", "'").replace(/ Station$/, "").replace(" + ", " & ");
}
