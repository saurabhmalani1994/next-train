import type { Departure, Provider, ProviderContext, Station, StationResult } from "@train-time/shared";
import { decodeFeed, type Feed, type Trip } from "./gtfs-realtime.ts";
import { getOk } from "./http.ts";
import { FEED_BASE } from "./relay.ts";

const PREFIX = "subway:";

/** Feed URL suffix -> GTFS route IDs it normally carries. packages/data checks its own copy against this. */
export const FEED_ROUTES: Record<string, string> = {
  "": "1 2 3 4 5 6 6X 7 7X GS",
  "-ace": "A C E H",
  "-bdfm": "B D F FX M FS",
  "-g": "G",
  "-jz": "J Z",
  "-nqrw": "N Q R W",
  "-l": "L",
  "-si": "SI SS SIR",
};
const ALL_FEEDS = Object.keys(FEED_ROUTES);
const FEED_OF_ROUTE = new Map(ALL_FEEDS.flatMap((feed) => FEED_ROUTES[feed]!.split(" ").map((route) => [route, feed] as const)));

/** GTFS route colours; the default is the shuttle and L grey. */
const COLORS = new Map(Object.entries({
  "1": "D82233", "2": "D82233", "3": "D82233",
  "4": "009952", "5": "009952", "6": "009952", "6X": "009952",
  "7": "9A38A1", "7X": "9A38A1",
  A: "0062CF", C: "0062CF", E: "0062CF",
  B: "EB6800", D: "EB6800", F: "EB6800", FX: "EB6800", M: "EB6800",
  G: "799534", J: "8E5C33", Z: "8E5C33", L: "7C858C", S: "7C858C", SIR: "08179C",
  N: "F6BC26", Q: "F6BC26", R: "F6BC26", W: "F6BC26",
}));
/** The three shuttles share the public name "S". SS is the Staten Island express, which is only in the live feed. */
const SHORT_NAME = new Map([["GS", "S"], ["FS", "S"], ["H", "S"], ["SI", "SIR"], ["SS", "SIR"]]);

/** These feeds list a stop until the train has left it. The others often keep one until the next stop is reached. */
const LISTS_UNTIL_LEFT = new Set(["", "-l"]);
/** A train is late if it was due longer ago than this at the feed's own time. */
const LATE_SECONDS = 30;
/** Any other train is taken to have left this long after its time. Longer than LATE_SECONDS, so that a late one is seldom missing until the next copy. */
const GONE_SECONDS = 60;
/** A late train, or a trip still waiting for its train, is shown up to here. Beyond it, it has probably been abandoned. */
const MAX_OVERDUE_SECONDS = 900;
/**
 * Feeds are published at slightly different times, so one up to this much older still counts as equally recent. With allFeeds, one
 * further behind the station's own is left out, as feedUpdatedAt would not be true of it.
 */
const MAX_BEHIND_SECONDS = 60;

/** Rockaway Park shuttles run on empty from Broad Channel to this turning point, which is not a station. */
const NOT_A_STATION = new Set(["H19"]);

/** Feeds were at most 15 s old when measured. One this far off has stopped updating or has a bad time, so it counts as failed. */
const MAX_AGE_SECONDS = 180;
/** Up to here, feeds that agree with each other are believed over the phone's clock. */
const MAX_CLOCK_ERROR_SECONDS = 600;

/** If all trips of a route ended this long ago, the feed holds old data for it. One such trip is just left over, as at night. */
const OLD_TRIP_SECONDS = 1800;
/** The numbered feed publishes a copy with old trips for some routes about every 15 s, and a good one some 2 s later. */
const RETRY_AFTER_MS = 2_500;

const publicName = (routeId: string) => SHORT_NAME.get(routeId) ?? routeId;
/** Feeds of a single line. A code there that is not known yet must be a variant of it. */
const ONLY_LINE = new Map([["-g", "G"], ["-l", "L"], ["-si", "SIR"]]);
export const isKnownRoute = (routeId: string) => FEED_OF_ROUTE.has(routeId);
const nameIn = (suffix: string, routeId: string) => (isKnownRoute(routeId) ? undefined : ONLY_LINE.get(suffix)) ?? publicName(routeId);
/** The line of an express variant, such as 6X. */
const lineOf = (route: string) => route.replace(/^(.)X$/, "$1");

function feedsForRoute(stop: string, route: string): string[] {
  if (route === "S") {
    // 42 St, Rockaway Park and Franklin Av shuttles, each in a different feed.
    if (stop[0] === "9") return [""];
    if (stop[0] === "H") return ["-ace"];
    if (stop[0] === "S" || stop === "D26") return ["-bdfm"];
    return ["", "-ace", "-bdfm"];
  }
  const feed = FEED_OF_ROUTE.get(route);
  // A route this table does not know could be in any feed.
  return feed === undefined ? ALL_FEEDS : [feed];
}

/** The station's usual routes, each with the feeds that carry it. */
function routeFeeds({ id, routes }: Station): [route: string, feeds: string[]][] {
  const known = routes.length ? routes : [...new Set([...FEED_OF_ROUTE.keys()].map(publicName))];
  return known.map((route) => [route, feedsForRoute(id.slice(PREFIX.length), route)]);
}
const feedsFor = (station: Station) => [...new Set(routeFeeds(station).flatMap(([, feeds]) => feeds))];

/** Gets and reads the feed at this address. The Worker has its own, which shares read feeds. Nobody may change what it gives. */
export type LoadFeed = (url: string, fetch: ProviderContext["fetch"]) => Promise<Feed>;
export const readFeed = async (response: Response): Promise<Feed> => decodeFeed(new Uint8Array(await response.arrayBuffer()));
const loadFeed: LoadFeed = (url, fetch) => getOk(fetch, url, readFeed);

/** A context with the way to load feeds. */
type Context = ProviderContext & { load: LoadFeed };

interface LiveFeed extends Feed {
  suffix: string;
  /** Routes with nothing but old trips. */
  oldRoutes: Set<string>;
  /** Trains that never move, found once for all stations. */
  stuck: Set<Trip>;
}

async function getFeed({ fetch, load }: Context, suffix: string, query = ""): Promise<LiveFeed> {
  const feed = await load(FEED_BASE + suffix + query, fetch);
  const current = new Set<string>();
  const old: string[] = [];
  for (const { routeId, stops } of feed.trips) {
    const last = stops.at(-1);
    if (!last) continue;
    if (feed.timestamp - (last.departure || last.arrival) <= OLD_TRIP_SECONDS) current.add(nameIn(suffix, routeId));
    // A train at the end of its trip has only its last stop left, and can be listed long after.
    else if (stops.length > 1) old.push(nameIn(suffix, routeId));
  }
  const stuck = new Set(feed.trips.filter((trip) => isStuck(feed, suffix, trip)));
  return { ...feed, suffix, stuck, oldRoutes: new Set(old.filter((route, i) => !current.has(route) && old.indexOf(route) < i)) };
}

/** Fetches a feed, and once more if `routes` has one for which it holds only old trips. */
async function getGoodFeed(ctx: Context, suffix: string, routes: ReadonlySet<string>): Promise<LiveFeed> {
  const first = await getFeed(ctx, suffix);
  if (![...first.oldRoutes].some((route) => routes.has(route))) return first;
  // Asking again at once returns the same copy.
  await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
  // A URL of its own, so that a fetch which reuses replies does not return the first one.
  const second = await getFeed(ctx, suffix, "?again=1").catch(() => first);
  return second.oldRoutes.size < first.oldRoutes.size ? second : first;
}

/**
 * The feeds that arrived and are still updating, and the time to compare trains with. `own` are the feeds of the stations asked for:
 * only they decide what is current, so that reading the others too cannot change which trains are shown.
 */
async function getFeeds(suffixes: string[], own: ReadonlySet<string>, routes: ReadonlySet<string>, ctx: Context): Promise<{ feeds: Map<string, LiveFeed>; now: number }> {
  const settled = await Promise.allSettled(suffixes.map((suffix) => getGoodFeed(ctx, suffix, routes)));
  // In the order asked for, so the result does not depend on which feed answers first.
  const feeds = new Map(settled.flatMap((result, i) => (result.status === "fulfilled" ? [[suffixes[i]!, result.value] as const] : [])));

  // The phone's clock is believed if any feed agrees with it. If none does, the feeds are judged against each other, because
  // the clock may be wrong and browsers cannot read the MTA's Date header.
  const times = [...feeds].filter(([suffix]) => own.has(suffix)).map(([, feed]) => feed.timestamp);
  const isNear = (time: number) => Math.abs(ctx.now - time) <= MAX_AGE_SECONDS;
  if (times.length === 1 && !isNear(times[0]!)) {
    // One feed on its own is checked against one of the smallest others.
    const other = own.has("-si") ? "-g" : "-si";
    const loaded = suffixes.includes(other) ? Promise.resolve(feeds.get(other)) : getFeed(ctx, other);
    times.push(await loaded.then((feed) => feed?.timestamp ?? ctx.now, () => ctx.now));
  }
  const near = times.filter(isNear);
  const newest = Math.max(...(near.length ? near : times));
  for (const [suffix, { timestamp }] of feeds) {
    if (Math.abs(newest - timestamp) > MAX_AGE_SECONDS || Math.abs(ctx.now - timestamp) > MAX_CLOCK_ERROR_SECONDS) feeds.delete(suffix);
  }
  // With a wrong clock, trains that are on time would look overdue or gone.
  return { feeds, now: near.length ? ctx.now : newest };
}

/** What the platform sign says, where official data gives it for this route. */
function directionLabel(station: Station, route: string, side: "N" | "S", isNew: boolean): string {
  // Express variants run the same way as their line.
  const line = lineOf(route);
  const own = station.routeDirections;
  const listed = own && [route, line].find((name) => Object.hasOwn(own, name));
  // Station labels describe its usual lines. A rerouted train can go somewhere else from the same platform.
  const isUsual = station.routes.some((usual) => usual === route || usual === line);
  // A code not known yet is most likely a variant of them, and must not split the board.
  const labels = listed ? own[listed] : isUsual || isNew ? station.directions : undefined;
  return labels?.[side] || (side === "N" ? "Northbound" : "Southbound");
}

/** If two entries are the same train. The trip ID alone does not tell. An entry without a train ID can be any train with its trip ID. */
const isSameTrain = (a: Trip, b: Trip) =>
  a.tripId === b.tripId && a.startDate === b.startDate && (a.trainId === b.trainId || !a.trainId || !b.trainId);

const stopsOf = (trip: Trip) => trip.stops.filter((s) => !s.skipped && !NOT_A_STATION.has(s.stopId.slice(0, -1)));

/**
 * A train that the feed goes on listing without it ever moving, as 07 0704+ 111/34H on 28 December 2026 for over 50 minutes: its next stop is long past at the
 * feed's own time, and so is the one after. A train that is only held gets new times for the stops after, so it stays. Without this a train that
 * does not come would be counted down at every later station.
 */
function isStuck(feed: Feed, suffix: string, trip: Trip): boolean {
  if (!trip.assigned) return false;
  const first = trip.stops[0];
  // Most trains, without looking further: no stop after the first is earlier.
  if (!first || feed.timestamp - (first.departure || first.arrival) <= MAX_OVERDUE_SECONDS) return false;
  // Where a stop stays listed until the next one is reached, the first can be one that the train has left.
  const [next, after] = stopsOf(trip).slice(LISTS_UNTIL_LEFT.has(suffix) ? 0 : 1).map((s) => s.departure || s.arrival);
  return !!next && feed.timestamp - next > MAX_OVERDUE_SECONDS && (!after || after < feed.timestamp);
}

/** One feed's trains at a station. */
function departuresIn(feed: LiveFeed, station: Station, now: number, { stationName }: ProviderContext): [Trip, Departure][] {
  const stop = station.id.slice(PREFIX.length);
  const listsUntilLeft = LISTS_UNTIL_LEFT.has(feed.suffix);
  const carriesUsual = feedsFor(station).includes(feed.suffix);
  const found: [Trip, Departure][] = [];
  for (const trip of feed.trips) {
    if (trip.canceled || feed.stuck.has(trip)) continue;
    // Here a train is assigned before it starts, so a trip without one long after that is not running.
    const start = trip.stops[0];
    if (listsUntilLeft && !trip.assigned && start && now - (start.departure || start.arrival) > MAX_OVERDUE_SECONDS) continue;
    const stops = stopsOf(trip);
    const index = stops.findIndex((s) => s.stopId === `${stop}N` || s.stopId === `${stop}S`);
    // The last stop is where the train terminates, so nobody can board there.
    if (index < 0 || index === stops.length - 1) continue;
    const here = stops[index]!;
    const departsAt = here.departure || here.arrival;
    const isOverdue = departsAt < now;
    // A trip without a train that is past its time never left, so it is not late: it is not running.
    if (isOverdue && !(listsUntilLeft && trip.assigned)) continue;
    // The feed's own time tells if a train was late. Otherwise an old copy would make trains look late that have left since.
    const isLate = feed.timestamp - departsAt > LATE_SECONDS;
    if (now - departsAt > (isLate ? MAX_OVERDUE_SECONDS : GONE_SECONDS)) continue;

    const route = nameIn(feed.suffix, trip.routeId);
    const direction = directionLabel(station, route, here.stopId.endsWith("N") ? "N" : "S", !isKnownRoute(trip.routeId) && carriesUsual);
    // Work trains and reroutes can end at a stop ID that is not in the station list.
    const destination = stops.slice(index + 1)
      .map((s) => stationName(`${PREFIX}${s.stopId.slice(0, -1)}` as Station["id"]))
      .findLast((name) => name !== undefined) ?? direction;
    const color = COLORS.get(route) ?? COLORS.get(lineOf(route));
    found.push([trip, {
      route,
      ...(color && { color, textColor: color === "F6BC26" ? "000000" : "FFFFFF" }),
      destination,
      direction,
      departsAt,
      ...(isOverdue && isLate && { overdue: true as const }),
      source: trip.assigned ? "live" : "scheduled",
    }]);
  }
  return found;
}

/**
 * The trains in all these feeds. Rerouted trips can be listed in two: one copy is kept, preferring one with a real train, then the
 * earlier feed. Only copies that can be shown are compared, so one more feed never makes a train disappear, unless it says that the
 * train is cancelled. Two entries of one feed are two trains, unless both have the same train ID.
 */
function departuresAt(station: Station, feeds: LiveFeed[], now: number, ctx: ProviderContext, own: number): Departure[] {
  const cancelled = feeds.flatMap(({ trips, timestamp }) => trips.filter((trip) => trip.canceled).map((trip) => ({ trip, timestamp })));
  // Another feed's copy without a train does not bring a stuck one back, but one that says it runs does.
  const stuck = feeds.flatMap((feed) => [...feed.stuck].filter((trip) => trip.trainId));
  const found: { trip: Trip; departure: Departure; in: Set<LiveFeed> }[] = [];
  for (const feed of feeds)
    for (const [trip, plain] of departuresIn(feed, station, now, ctx)) {
      if (cancelled.some((c) => feed.timestamp - c.timestamp <= MAX_BEHIND_SECONDS && isSameTrain(c.trip, trip))) continue;
      if (plain.source !== "live" && stuck.some((s) => isSameTrain(s, trip))) continue;
      const departure = ctx.allFeeds && feed.timestamp < own ? { ...plain, dataAt: feed.timestamp } : plain;
      const same = found.filter((f) => isSameTrain(f.trip, trip) && (!f.in.has(feed) || (trip.trainId && f.trip.trainId)));
      const seen = same.find((f) => f.trip.trainId === trip.trainId) ?? same[0];
      if (!seen) found.push({ trip, departure, in: new Set([feed]) });
      else {
        seen.in.add(feed);
        if (departure.source === "live" && seen.departure.source !== "live") Object.assign(seen, { trip, departure });
      }
    }
  return found.map(({ departure }) => departure).sort((a, b) => a.departsAt - b.departsAt);
}

export const createSubwayProvider = (load: LoadFeed = loadFeed): Provider => ({
  system: "subway",
  async departures(stations, ctx) {
    const known = stations.filter(({ id }) => id.startsWith(PREFIX) && ctx.stationName(id) !== undefined);
    const usual = new Set(known.flatMap(feedsFor));
    const needed = ALL_FEEDS.filter((feed) => usual.has(feed) || (ctx.allFeeds && known.length));
    const { feeds, now } = await getFeeds(needed, usual, new Set(known.flatMap((station) => station.routes)), { ...ctx, load });

    return stations.map((station): StationResult => {
      const stationId = station.id;
      if (!known.includes(station)) return { stationId, status: "error", error: "unknown_station" };
      const routes = routeFeeds(station);
      const missingRoutes = routes
        .filter(([route, needs]) => needs.some((feed) => !feeds.has(feed) || feeds.get(feed)!.oldRoutes.has(route)))
        .map(([route]) => route);
      const own = feedsFor(station).flatMap((feed) => feeds.get(feed) ?? []);
      if (!own.length) return { stationId, status: "error", error: "upstream_unavailable" };
      // Only of the station's own lines, so that an old feed of another line does not make them look old.
      const feedUpdatedAt = Math.min(...own.map((feed) => feed.timestamp));
      // Not filtered by the station's usual routes, so rerouted trains in these feeds are shown.
      const recent = [...feeds.values()].filter((feed) => feedUpdatedAt - feed.timestamp <= MAX_BEHIND_SECONDS);
      const departures = departuresAt(station, recent, now, ctx, feedUpdatedAt);
      if (missingRoutes.length === routes.length && !departures.length) return { stationId, status: "error", error: "upstream_unavailable" };
      const unread = ctx.allFeeds ? [...FEED_OF_ROUTE].filter(([route, feed]) => !recent.some((f) => f.suffix === feed && !f.oldRoutes.has(publicName(route)))) : [];
      const uncheckedRoutes = [...new Set(unread.map(([route]) => publicName(route)))].filter((route) => !routes.some(([usual]) => usual === route));
      return {
        stationId,
        status: "ok",
        ...(missingRoutes.length && { missingRoutes }),
        ...(uncheckedRoutes.length && { uncheckedRoutes }),
        feedUpdatedAt,
        departures,
      };
    });
  },
});
export const subwayProvider = createSubwayProvider();
