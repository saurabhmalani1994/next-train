/** Live Muni from 511.org, which needs a key. Built from the published specification only: no real reply has been seen yet. */
import type { Departure, Provider } from "@train-time/shared";
import type { LiveFeed } from "./feeds.ts";
import { endsEarly, leaves } from "./live.ts";
import { createProvider, liveAnswer, timetableAnswer } from "./providers.ts";
import { access, keyedFeed, type KeyedOptions } from "./shared-feed.ts";
import { HORIZON, rowsBetween, scheduled, type LoadTimetable, type StationData } from "./timetable.ts";

/** At most 31 requests in any 60 minutes. With Caltrain's 21 that is 52 of the key's 60. */
export const MUNI_INTERVAL = 120;
const MAX_PER_HOUR = 30;
const MAX_AGE = 360;
/** The whole feed, with buses, was about 1 MB by a third party's count. */
export const MUNI_MAX_BYTES = 6 * 1024 * 1024;
const RAIL = new Set(["F", "J", "K", "L", "M", "N", "S", "T", "CA", "PH", "PM"]);

/** A trip without what is not used: line, 1 if it ends early, then stops and times in turn. Times count from the feed's own. */
type Compact = [route: string, endsEarly: 0 | 1, ...calls: (string | number)[]];

/** 511 may put the operator in front, as in "SF:15731", and use the public stop number, 15731, where the timetable has 5731. */
export function muniStop(id: string): string {
  const own = id.replace(/^SF:/, "");
  return /^1\d{4}$/.test(own) ? String(Number(own) - 10_000) : own;
}
const muniRoute = (id: string) => id.replace(/^SF:/, "");

const pack = (feed: LiveFeed): Compact[] => feed.trips.filter((t) => !t.cancelled).map((t) => [
  muniRoute(t.route), endsEarly(t) ? 1 : 0,
  ...t.calls.filter((c) => !c.skipped && leaves(c)).flatMap((c) => [muniStop(c.stop), leaves(c) - feed.timestamp]),
]);
const isPacked = (x: unknown): x is Compact => Array.isArray(x) && typeof x[0] === "string" && x.length % 2 === 0
  && x.slice(2).every((v, i) => typeof v === (i % 2 ? "number" : "string"));

export interface MuniTrip { route: string; endsEarly: boolean; calls: { stop: string; time: number }[] }
const unpack = (trips: Compact[], timestamp: number): MuniTrip[] => trips.map(([route, early, ...rest]) => ({
  route, endsEarly: early === 1,
  calls: Array.from({ length: rest.length / 2 }, (_, i) => ({ stop: String(rest[2 * i]), time: Number(rest[2 * i + 1]) + timestamp })),
}));

/** A live and a scheduled time this close are the same car. */
const SAME_CAR = 900;
/** After the last live car of a line, the next scheduled one must be at least this much later to be another. */
const NEXT_CAR = 300;

/** Trips are matched by line, platform and time, because it is not known whether 511's trip IDs match SFMTA's file. */
export function muniDepartures(data: StationData, trips: MuniTrip[], timestamp: number, now: number): { departures: Departure[]; incomplete: boolean } {
  const { index, station } = data;
  const unused = rowsBetween(index, station, now - SAME_CAR, now + HORIZON);
  const stops = new Set(station.stops.map(([stop]) => stop));
  const found: Departure[] = [];
  let incomplete = false;
  /** Line and platform to the last live car's time. */
  const last = new Map<string, number>();
  const here = trips.flatMap((trip) => {
    const at = trip.calls.findIndex((c) => stops.has(c.stop));
    return at < 0 ? [] : [{ trip, at, ...trip.calls[at]! }];
  });
  // Those that go on come first, so that one that ends here does not take their place in the timetable.
  const isLast = ({ trip, at }: (typeof here)[number]) => at === trip.calls.length - 1;
  const stopsHere = (x: (typeof here)[number]) => Number(x.trip.endsEarly && isLast(x));
  here.sort((a, b) => stopsHere(a) - stopsHere(b) || a.time - b.time);
  for (const car of here) {
    const { trip, stop, time } = car;
    const end = trip.calls.at(-1)!;
    const endsHere = isLast(car);
    if (endsHere && !trip.endsEarly && index.terminals.includes(stop)) continue;
    last.set(`${trip.route}|${stop}`, Math.max(last.get(`${trip.route}|${stop}`) ?? 0, time));
    if (time < now) continue;
    const distance = (row: { time: number }) => Math.abs(row.time - time);
    const twin = unused.filter((r) => r.route.name === trip.route && r.stop === stop && distance(r) <= SAME_CAR).sort((a, b) => distance(a) - distance(b))[0];
    if (twin) unused.splice(unused.indexOf(twin), 1);
    if (stopsHere(car)) {
      // The car goes no further. Without a scheduled one, nobody expects it.
      if (twin && twin.time >= now) found.push({ ...scheduled(twin), cancelled: true, source: "live" });
      continue;
    }
    const stopNumber = station.stops.findIndex(([id]) => id === stop);
    const directions = new Set(station.groups.filter((g) => g[3] === stopNumber && index.routes[g[0]]!.name === trip.route).map((g) => g[2]));
    const direction = twin?.direction ?? (directions.size === 1 ? index.directions[[...directions][0]!] : undefined);
    // Where the trip ends is known from its last stop only. The scheduled car nearest in time may be another one.
    const destination = trip.endsEarly ? index.names[end.stop] : index.destinations[index.ends[end.stop] ?? -1];
    if (!destination) incomplete = true;
    const label = destination ?? direction;
    const route = index.routes.find((r) => r.name === trip.route);
    if (!route || !label) {
      incomplete = true;
      continue;
    }
    // A car that has yet to set off, at exactly the timetable's time, tells no more than the timetable.
    const isWaiting = twin !== undefined && trip.calls[0]!.stop === twin.origin && trip.calls[0]!.time > timestamp && distance(twin) < 60;
    found.push({
      route: route.name, ...(route.color && { color: route.color, textColor: route.textColor }), destination: label,
      ...(direction && { direction }), departsAt: time, source: isWaiting ? "scheduled" : "live",
    });
  }
  for (const row of unused) {
    const covered = last.get(`${row.route.name}|${row.stop}`);
    if (row.time >= now && (covered === undefined || row.time > covered + NEXT_CAR)) found.push(scheduled(row));
  }
  return { departures: found, incomplete };
}

/** Muni, with the timetable when live data fails or there is no key. For a shared object: see shared-feed.ts. */
export function createMuniProvider({ load, ...options }: { load: LoadTimetable } & KeyedOptions): Provider {
  const keyed = access(options);
  if (!keyed) return createProvider("muni", load, async () => timetableAnswer);
  const current = keyedFeed<Compact>({
    ...keyed, agency: "SF", name: "muni", interval: MUNI_INTERVAL, maxPerHour: MAX_PER_HOUR, maxAge: MAX_AGE, maxBytes: MUNI_MAX_BYTES,
    deadlineMs: options.deadlineMs ?? 6_000, onProblem: options.onProblem, wanted: (route) => RAIL.has(muniRoute(route)), pack, isPacked,
  });
  return createProvider("muni", load, async (ctx, late) => {
    const feed = await current(ctx, late);
    return liveAnswer(feed && { timestamp: feed.timestamp, trips: unpack(feed.trips, feed.timestamp) },
      (data, { trips, timestamp }) => muniDepartures(data, trips, timestamp, ctx.now));
  });
}
