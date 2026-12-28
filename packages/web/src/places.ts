/** Turns GTFS stations into places a rider recognises, such as one "Times Sq-42 St". */
import { distanceMeters, type Station, type StationId, type System } from "@train-time/shared";

export interface Place {
  /** Smallest station id in the group, so it is stable between builds. */
  id: StationId;
  system: System;
  name: string;
  lat: number;
  lon: number;
  routes: string[];
  stations: Station[];
}

export interface NearbyPlace {
  place: Place;
  /** Undefined when the place was picked without a location. */
  meters?: number;
}

/** Entries with the same name farther apart than this are different stations (e.g. the two "23 St"). */
export const GROUP_METERS = 220;

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(\d+)(st|nd|rd|th)\b/g, "$1")
    .replace(/\bstreet\b/g, "st")
    .replace(/\bavenue\b|\bave\b/g, "av")
    .replace(/\bsquare\b/g, "sq")
    .replace(/\bstation\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The order of a shared station's parts, which the first of names the place. */
const PART_ORDER: System[] = ["bart", "muni", "caltrain"];

/** A place shared by several systems, as one place for each of them. Any other is itself. */
export function parts(place: Place): Place[] {
  const systems = [...new Set(place.stations.map((s) => s.system))];
  if (systems.length < 2) return [place];
  return systems
    .sort((a, b) => PART_ORDER.indexOf(a) - PART_ORDER.indexOf(b))
    .map((system) => {
      const own = place.stations.filter((s) => s.system === system);
      return { ...place, system, stations: own, routes: routesOf(own) };
    });
}

const routesOf = (stations: readonly Station[]) => [...new Set(stations.flatMap((s) => s.routes))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

function toPlace(group: Station[], name?: string): Place {
  const sorted = group.sort((a, b) => a.id.localeCompare(b.id));
  const first = sorted[0]!;
  return {
    id: first.id,
    system: [...sorted].sort((a, b) => PART_ORDER.indexOf(a.system) - PART_ORDER.indexOf(b.system))[0]!.system,
    name: name ?? first.name,
    lat: sorted.reduce((sum, s) => sum + s.lat, 0) / sorted.length,
    lon: sorted.reduce((sum, s) => sum + s.lon, 0) / sorted.length,
    routes: routesOf(sorted),
    stations: sorted,
  };
}

const LEVEL = / (Upper|Lower) Level$/;

/** A complex goes by the name most of its parts share, or by all of them if none does. */
function complexName(group: Station[]): string {
  // "Secaucus Upper Level" and "Secaucus Lower Level" are Secaucus.
  const levels = new Set(group.map((s) => s.name.replace(LEVEL, "")));
  if (levels.size === 1 && group.every((s) => LEVEL.test(s.name))) return [...levels][0]!;
  const count = new Map<string, number>();
  for (const s of [...group].sort((a, b) => b.routes.length - a.routes.length)) count.set(s.name, (count.get(s.name) ?? 0) + 1);
  const [first, second] = [...count].sort((a, b) => b[1] - a[1]);
  return !second || first![1] > second[1] ? first![0] : [...count.keys()].join(" / ");
}

/** Stations the operator marks as one complex are one place; otherwise same name and close together. */
export function groupPlaces(stations: readonly Station[]): Place[] {
  const marked = new Map<string, Station[]>();
  for (const s of stations) {
    if (!s.complex) continue;
    // The Bay Area's stations are one across systems, where the agencies say so.
    const key = s.complex.startsWith("bayarea:") ? s.complex : `${s.system}|${s.complex}`;
    marked.set(key, [...(marked.get(key) ?? []), s]);
  }
  const complexes = [...marked.values()].map((group) => toPlace(group, complexName(group)));

  const byName = new Map<string, Station[][]>();
  for (const s of [...stations].sort((a, b) => a.id.localeCompare(b.id))) {
    if (s.complex) continue;
    // Each bus stop is its own place: two stops of one name usually serve opposite directions.
    // The subway says which of its stations are one; two of a name can be different places (50 St).
    const key = s.system === "sgbus" || s.system === "subway" ? s.id : `${s.system}|${normalizeName(s.name)}`;
    const groups = byName.get(key) ?? [];
    // Single linkage: a station may bridge two groups that were separate so far.
    const near = groups.filter((g) => g.some((o) => distanceMeters(s.lat, s.lon, o.lat, o.lon) <= GROUP_METERS));
    const merged = [...near.flat(), s];
    byName.set(key, [...groups.filter((g) => !near.includes(g)), merged]);
  }
  return [...complexes, ...[...byName.values()].flat().map((group) => toPlace(group))];
}

/**
 * Distances to the rider that differ by less than this count as equal. PATH's point is one of its own entrances, so
 * at some doors of a shared station NJ Transit is the nearer one.
 */
const SAME_METERS = 25;
/** Among equals: the shorter board first, so the next one shows below it. Never the order of the file. */
const SYSTEM_ORDER: System[] = ["subway", "path", "njt", "bart", "caltrain", "muni", "sgrail", "sgbus"];

function byDistance(a: Required<NearbyPlace>, b: Required<NearbyPlace>): number {
  return (
    Math.round(a.meters / SAME_METERS) - Math.round(b.meters / SAME_METERS) ||
    SYSTEM_ORDER.indexOf(a.place.system) - SYSTEM_ORDER.indexOf(b.place.system) ||
    a.meters - b.meters ||
    a.place.id.localeCompare(b.place.id)
  );
}

/** Bus stops are dense; this many at most, so rail stations are not crowded out. */
const MAX_BUS_STOPS = 3;

/**
 * The nearest places, closest first. The closest place of every other system within
 * `otherSystemMeters` is included even if it is not among the closest few.
 */
export function nearbyPlaces(
  lat: number,
  lon: number,
  places: readonly Place[],
  limit = 5,
  otherSystemMeters = 3000,
): Required<NearbyPlace>[] {
  const all = places
    .map((place) => ({
      place,
      // Distance to the closest entry, not to the middle of a large complex.
      meters: Math.min(...place.stations.map((s) => distanceMeters(lat, lon, s.lat, s.lon))),
    }))
    .sort(byDistance);
  let buses = 0;
  const has = (place: Place, system: System) => place.stations.some((s) => s.system === system);
  // A Muni stop whose lines are all at a nearer place adds nothing, and the N alone would fill the list.
  const muni = new Set<string>();
  const adds = ({ place }: NearbyPlace) => {
    if (!has(place, "muni")) return true;
    const lines = place.stations.filter((s) => s.system === "muni").flatMap((s) => s.routes);
    const fresh = place.system !== "muni" || lines.some((line) => !muni.has(line));
    for (const line of lines) muni.add(line);
    return fresh;
  };
  const picked = all.filter((p) => (p.place.system !== "sgbus" || ++buses <= MAX_BUS_STOPS) && adds(p)).slice(0, limit);
  for (const system of SYSTEM_ORDER) {
    if (picked.some((p) => has(p.place, system))) continue;
    const found = all.find((p) => has(p.place, system));
    if (found && found.meters <= otherSystemMeters && !picked.includes(found)) picked.push(found);
  }
  return picked.sort(byDistance);
}

/** Words people type or say where the signs abbreviate. */
const SPOKEN: Record<string, string> = {
  first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6", seventh: "7", eighth: "8", ninth: "9",
  tenth: "10", eleventh: "11", twelfth: "12", east: "e", west: "w", north: "n", south: "s", saint: "st",
};

/** Words that say what kind of place it is, not which. */
const NOISE = new Set(["mrt", "lrt", "interchange", "stn"]);
/** Common names for places the signs call something else. */
const ALSO_KNOWN: Record<string, string> = { ewr: "newark airport" };
/** What the signs shorten, for matching a misspelt long form. */
const LONG: Record<string, string> = { sq: "square", ctr: "center", av: "avenue", st: "street" };

/** One letter wrong, missing, extra or swapped; two in a long word. */
function close(typed: string, word: string): boolean {
  const allowed = typed.length >= 7 ? 2 : typed.length >= 4 ? 1 : 0;
  if (!allowed || Math.abs(typed.length - word.length) > allowed) return false;
  const rows = [Array.from({ length: word.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= typed.length; i++) {
    rows[i] = [i];
    for (let j = 1; j <= word.length; j++) {
      let cost = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + Number(typed[i - 1] !== word[j - 1]));
      if (i > 1 && j > 1 && typed[i - 1] === word[j - 2] && typed[i - 2] === word[j - 1]) cost = Math.min(cost, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = cost;
    }
  }
  return rows[typed.length]![word.length]! <= allowed;
}

export function searchPlaces(
  places: readonly Place[],
  query: string,
  limit = 20,
  metersTo: (place: Place) => number | undefined = () => undefined,
): Place[] {
  const code = query.trim();
  // Singapore bus stops by the number on the pole.
  if (/^\d{4,5}$/.test(code)) {
    return places.filter((p) => p.system === "sgbus" && p.id.startsWith(`sgbus:${code}`)).slice(0, limit);
  }
  const typed = normalizeName(Object.hasOwn(ALSO_KNOWN, code.toLowerCase()) ? ALSO_KNOWN[code.toLowerCase()]! : query).split(" ").filter(Boolean);
  const meaningful = typed.filter((w) => !NOISE.has(w));
  const words = meaningful.length ? meaningful : typed;
  if (!words.length) return [];
  const short = words.map((w) => (Object.hasOwn(SPOKEN, w) ? SPOKEN[w]! : w === "center" ? "ctr" : w));
  const rank = (p: Place) => (normalizeName(p.name).startsWith(words.join(" ")) || normalizeName(p.name).startsWith(short.join(" ")) ? 0 : 1);
  // Also match the names of the parts, so "Port Authority" finds the Times Sq complex.
  const namesOf = (p: Place) => [p.name, ...p.stations.map((s) => s.name)].map(normalizeName);
  // A name with every typed word whole comes before one that only begins like them.
  const whole = (p: Place) => (namesOf(p).some((name) => words.every((w, i) => name.split(" ").includes(w) || name.split(" ").includes(short[i]!))) ? 0 : 1);
  const joined = words.join("");
  let found = places.filter((p) =>
    namesOf(p).some(
      (name) =>
        // A short form counts only as a whole word, or "e" would match almost anything.
        words.every((w, i) => name.includes(w) || (short[i] !== w && name.split(" ").includes(short[i]!))) ||
        // Run together, with the sign's short forms or the long ones: "grandcentral", "timessquare".
        (joined.length >= 6 &&
          [name, name.replace(/\bsq\b/g, "square").replace(/\bctr\b/g, "center")].some((n) => n.replaceAll(" ", "").includes(joined))),
    ),
  );
  // Only when nothing matches as typed, allow for slips of the finger.
  if (!found.length) {
    found = places.filter((p) =>
      namesOf(p).some((name) => {
        const tokens = name.split(" ").flatMap((t) => (Object.hasOwn(LONG, t) ? [t, LONG[t]!] : [t]));
        return words.every((w, i) => tokens.some((t) => t.includes(w) || t === short[i] || close(w, t)));
      }),
    );
  }
  return found
    .sort(
      (a, b) =>
        whole(a) - whole(b) ||
        rank(a) - rank(b) ||
        (metersTo(a) ?? 0) - (metersTo(b) ?? 0) ||
        SYSTEM_ORDER.indexOf(a.system) - SYSTEM_ORDER.indexOf(b.system) ||
        a.name.localeCompare(b.name, "en", { numeric: true }),
    )
    .slice(0, limit);
}

/** A part of a complex, without what the sign already says, and without "Bus Terminal". */
export function partName(name: string, placeName: string): string {
  if (name.startsWith(`${placeName} `) && LEVEL.test(name)) return name.slice(placeName.length + 1);
  const own = name
    .split("-")
    .filter((part) => !placeName.includes(part))
    .join("-")
    .replace(/ Bus Terminal\b/, "");
  // "23 St" alone would name some other station.
  return !own || /^\d+ (St|Av)$/.test(own) ? name : own;
}
