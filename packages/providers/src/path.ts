import type { Departure, Provider, StationResult } from "@train-time/shared";
import { getOk } from "./http.ts";

const URL = "https://www.panynj.gov/bin/portauthority/ridepath.json";
const PREFIX = "path:";

/** `consideredStation` codes in the feed. */
export const PATH_STATION_NAMES: ReadonlyMap<string, string> = new Map([
  ["NWK", "Newark"],
  ["HAR", "Harrison"],
  ["JSQ", "Journal Square"],
  ["GRV", "Grove Street"],
  ["NEW", "Newport"],
  ["EXP", "Exchange Place"],
  ["HOB", "Hoboken"],
  ["WTC", "World Trade Center"],
  ["CHR", "Christopher Street"],
  ["09S", "9th Street"],
  ["14S", "14th Street"],
  ["23S", "23rd Street"],
  ["33S", "33rd Street"],
]);

/** The feed names no line, only its colours. These are the route names used in stations.json. */
const ROUTE_BY_COLOR = new Map([
  ["D93A30", "NWK-WTC"],
  ["FF9900", "JSQ-33"],
  ["65C100", "HOB-WTC"],
  ["4D92FB", "HOB-33"],
]);
const DIRECTIONS = new Map([["ToNY", "To New York"], ["ToNJ", "To New Jersey"]]);

/** Which way Hoboken lies on the 33rd Street line. Past it, "via Hoboken" would no longer be true. */
const TOWARDS_HOBOKEN = new Map([
  ...["JSQ", "GRV", "NEW"].map((code) => [code, "ToNY"] as const),
  ...["CHR", "09S", "14S", "23S", "33S"].map((code) => [code, "ToNJ"] as const),
]);
/** Messages were up to 141 s old when measured, plus 30 s in the Worker's cache. Older ones are frozen. */
const MAX_AGE_SECONDS = 300;

/** Trains are listed up to about 40 minutes ahead. Anything past this is a mistake. */
const MAX_SECONDS_AHEAD = 6 * 3600;

/** What the feed should hold. Nothing here is checked until it is read. */
interface Message {
  target?: unknown;
  secondsToArrival: unknown;
  lineColor?: unknown;
  headSign?: unknown;
  lastUpdated: unknown;
}
interface RidePath {
  results: { consideredStation: string; destinations: { label: string; messages: Message[] }[] }[];
}

/** Whether a reply is the PATH feed at all, rather than an error page. */
export function isRidePath(body: string): boolean {
  try {
    const { results } = JSON.parse(body);
    return Array.isArray(results) && results.length > 0;
  } catch {
    return false;
  }
}

/** Optional text. Throws if it is something else. */
function optionalText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > 100) throw new Error("Malformed text");
  return value.trim();
}

/** Unix seconds. Throws rather than guess, because a wrong time is worse than none. */
function updatedAt(message: Message, now: number): number {
  const iso = String(message.lastUpdated);
  // An offset is required: without one the time would be read in the machine's own zone.
  const time = /(Z|[+-]\d\d:\d\d)$/.test(iso) ? Date.parse(iso.replace(/(\.\d{3})\d+/, "$1")) / 1000 : NaN;
  // A time in the future would keep a frozen feed looking current.
  if (!(time <= now + MAX_AGE_SECONDS)) throw new Error("Malformed lastUpdated");
  return time;
}

function toDeparture(message: Message, label: string, code: string, now: number): Departure {
  // Below zero is a train that has gone, which is then dropped like any other.
  const seconds = /^-?\d+$/.test(String(message.secondsToArrival)) ? Number(message.secondsToArrival) : NaN;
  if (!(seconds <= MAX_SECONDS_AHEAD)) throw new Error("Malformed secondsToArrival");
  const colors = optionalText(message.lineColor).toUpperCase().split(",").map((c) => c.trim().replace("#", ""))
    .filter((c) => /^[0-9A-F]{6}$/.test(c)).sort();
  // Two colours: the 33rd Street trains that also call at Hoboken, a variant of the JSQ-33 line.
  const color = colors.includes("FF9900") ? "FF9900" : colors[0];
  const direction = DIRECTIONS.get(label);
  const destination = optionalText(message.headSign) || PATH_STATION_NAMES.get(optionalText(message.target)) || direction || "PATH";
  const isViaHoboken = colors.includes("FF9900") && colors.includes("4D92FB") && label === TOWARDS_HOBOKEN.get(code) && !/hoboken/i.test(destination);
  return {
    route: (color && ROUTE_BY_COLOR.get(color)) || "PATH",
    ...(color && { color, textColor: color === "D93A30" ? "FFFFFF" : "000000" }),
    destination: isViaHoboken ? `${destination} via Hoboken` : destination,
    ...(direction && { direction }),
    departsAt: Math.round(updatedAt(message, now) + seconds),
    source: "live",
  };
}

export const pathProvider: Provider = {
  system: "path",
  async departures(stations, ctx) {
    const { fetch } = ctx;
    const known = (id: string) => id.startsWith(PREFIX) && PATH_STATION_NAMES.has(id.slice(PREFIX.length));
    let feed: RidePath | undefined;
    if (stations.some((station) => known(station.id))) {
      feed = await getOk(fetch, URL, (r) => r.json() as Promise<RidePath>).catch(() => undefined);
    }

    return stations.map(({ id: stationId }): StationResult => {
      if (!known(stationId)) return { stationId, status: "error", error: "unknown_station" };
      try {
        const code = stationId.slice(PREFIX.length);
        const entry = feed!.results.find((r) => r.consideredStation === code)!;
        const own = entry.destinations.flatMap((d) =>
          d.messages.map((message) => ({ at: updatedAt(message, ctx.now), departure: toDeparture(message, d.label, code, ctx.now) })));
        // Trains with a frozen time are left out, and their routes reported as missing.
        const isFresh = ({ at }: { at: number }) => ctx.now - at <= MAX_AGE_SECONDS;
        const fresh = own.filter(isFresh);
        const missingRoutes = [...new Set(own.filter((m) => !isFresh(m)).map((m) => m.departure.route))];
        // A station with no trains listed has no time of its own, so use the newest in the feed.
        const feedUpdatedAt = own.length
          ? Math.min(...fresh.map((m) => m.at))
          : Math.max(...feed!.results.flatMap((r) => r.destinations.flatMap((d) => d.messages.map((message) => updatedAt(message, ctx.now)))));
        if (!Number.isFinite(feedUpdatedAt) || !isFresh({ at: feedUpdatedAt })) throw new Error("No current data");
        return {
          stationId,
          status: "ok",
          ...(missingRoutes.length && { missingRoutes }),
          feedUpdatedAt: Math.floor(feedUpdatedAt),
          departures: fresh.map((m) => m.departure)
            .filter((departure) => departure.departsAt >= ctx.now)
            .sort((a, b) => a.departsAt - b.departsAt),
        };
      } catch {
        // No current feed, a station missing from it, or an unreadable entry: never pass that off as "no trains".
        return { stationId, status: "error", error: "upstream_unavailable" };
      }
    });
  },
};
