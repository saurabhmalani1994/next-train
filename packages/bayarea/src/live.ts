/** Puts live trips and the timetable together for one station. */
import type { Departure } from "@train-time/shared";
import type { LiveCall, LiveFeed, LiveTrip } from "./feeds.ts";
import { pacificDate } from "./time.ts";
import { HORIZON, platformHeading, rowsBetween, scheduled, type Row, type StationData, type TimetableIndex } from "./timetable.ts";

/** A train past its time stays listed this long while the feed still has it at the station. */
const MAX_OVERDUE = 900;
/** How late a trip can be and still be recognised as this one, rather than yesterday's or tomorrow's of the same name. */
const SAME_RUN = 6 * 3600;
/** A cancelled trip may come without times or date. Then it is the run closest to now, at most this far away. */
const SAME_CANCELLED_RUN = 12 * 3600;
/**
 * Trains that have not set off and are on time differ from the timetable by up to 90 seconds, and by up to 120 between
 * Pittsburg/Bay Point and Antioch (17,000 readings of both feeds).
 * If the difference is larger, the feed knows something that the timetable does not, and its time is live.
 */
const AS_PLANNED = 150;
/** A live trip under an unknown name is taken for the scheduled one at the same platform at most this far away. */
const SAME_TRAIN = 600;

export interface Description {
  route?: string;
  destination?: string;
  direction?: string;
  /** Shown as the destination when it is not known. */
  otherwise?: string;
}

export interface LiveRules {
  /**
   * Whether a stop's live trips never carry the timetable's names, so that they are matched by time there. True for BART
   * between Pittsburg/Bay Point and Antioch.
   */
  ownNames(stop: string): boolean;
  /** Whether the trip has yet to set off, and the feed reports no delay. `origin` is where it begins, if the timetable has it. */
  isWaiting(trip: LiveTrip, origin: string | undefined, index: TimetableIndex, timestamp: number): boolean;
  /**
   * For a stop that the feed does not list for this trip: when the train leaves the last listed stop before it, or
   * undefined if the train has passed it already. 0 if it is still ahead, but no time is known.
   */
  leavesBefore(trip: LiveTrip, row: Row): number | undefined;
  /** The last stop served, if the trip ends before its usual last stop. */
  endsEarly(trip: LiveTrip, index: TimetableIndex): LiveCall | undefined;
  /** Line and destination of a trip that is not in the timetable, when the feed says enough. */
  describe(trip: LiveTrip, index: TimetableIndex): Description;
}

/**
 * The time a train leaves. For a train that ends at Antioch, BART gives an arrival and the departure 2147483, in the year
 * 1970. That must stay the answer: the arrival is no departure.
 */
export const leaves = (call: LiveCall) => call.departure || call.arrival;

/** The last stop served, if the trip's last stops are marked as skipped. */
export function endsEarly({ calls }: LiveTrip): LiveCall | undefined {
  const end = calls.findLast((c) => !c.skipped);
  return end && end !== calls.at(-1) ? end : undefined;
}

/**
 * Whether a trip in the feed is this day's run. Its times tell, as a trip runs once a day. Its date is less sure: after midnight it can be the
 * service date, which is the day before, as the specification says, or by mistake the date on the calendar.
 */
function isRun(row: Row, trip: LiveTrip, now: number): boolean {
  const first = trip.calls.find(leaves);
  if (first) return Math.abs(row.time - leaves(first)) <= SAME_RUN;
  if (!trip.date) return Math.abs(row.time - now) <= SAME_CANCELLED_RUN;
  // Without times, the calendar's date is only believed on that day.
  return trip.date === row.date || (trip.date === pacificDate(row.time) && trip.date === pacificDate(now));
}

/** For each trip in the feed, its run at this station. A trip runs once a day, so at most one run is within either limit. */
function matchRuns(rows: Row[], trips: Map<string, LiveTrip>, rules: LiveRules, now: number): Map<Row, LiveTrip> {
  const runs = new Map<Row, LiveTrip>();
  for (const row of rows) {
    const trip = row.trip === undefined || rules.ownNames(row.stop) ? undefined : trips.get(row.trip);
    if (!trip) continue;
    if (isRun(row, trip, now)) runs.set(row, trip);
  }
  return runs;
}

export function liveDepartures(data: StationData, feed: LiveFeed, now: number, rules: LiveRules): { departures: Departure[]; incomplete: boolean } {
  const { index, station } = data;
  const rows = rowsBetween(index, station, now - SAME_RUN, now + HORIZON);
  const platforms = new Map(station.stops.map(([stop, platform]) => [stop, platform]));
  // A trip listed twice counts once. One without stops says nothing, unless it is cancelled.
  const trips = new Map(feed.trips.filter((t) => t.cancelled || t.calls.length).map((t) => [t.id, t]));
  const runs = matchRuns(rows, trips, rules, now);
  const found: Departure[] = [];
  let incomplete = false;

  /** Adds a train the feed has at this station. `planned` is its row in the timetable. */
  function add(base: Omit<Departure, "departsAt" | "source">, trip: LiveTrip, call: LiveCall, planned?: Row) {
    const departsAt = leaves(call);
    if (!departsAt) return;
    // The live platform wins. If its number is not known, the timetable's must not stand in for it.
    const { direction, ...rest } = base;
    const heading = index.system === "bart" ? platformHeading(platforms.get(call.stop)) : direction ? { direction } : {};
    const departure = { ...rest, ...heading, departsAt };
    const asPlanned = !planned || Math.abs(departsAt - planned.time) <= AS_PLANNED;
    if (departsAt >= now && asPlanned && rules.isWaiting(trip, planned?.origin, index, feed.timestamp)) {
      found.push({ ...departure, departsAt: Math.max(now, planned?.time ?? departsAt), source: "scheduled" });
    } else if (departsAt >= now) found.push({ ...departure, source: "live" });
    // Its time had passed when the feed was made, and the feed still had it here. A time passed since then means it has left.
    else if (departsAt < feed.timestamp && now - departsAt <= MAX_OVERDUE) found.push({ ...departure, overdue: true, source: "live" });
  }

  const unused: Row[] = [];
  const seen = new Set<LiveTrip>();
  for (const row of rows) {
    const trip = runs.get(row);
    if (!trip) {
      unused.push(row);
      continue;
    }
    seen.add(trip);
    if (row.ends) continue;
    const call = trip.calls.find((c) => platforms.has(c.stop));
    const end = rules.endsEarly(trip, index);
    const base = { ...scheduled(row), ...(end && index.names[end.stop] && { destination: index.names[end.stop] }) };
    // `before` is known for a stop that is still ahead of the train.
    const before = call ? undefined : rules.leavesBefore(trip, row);
    if (trip.cancelled || call?.skipped || (end && (call === end || before !== undefined))) {
      if (row.time >= now) found.push({ ...scheduled(row), cancelled: true, source: "live" });
    } else if (call) add(base, trip, call, row);
    else {
      // Beyond the end of the feed's list, or left out of it for a moment. Not live, but the train cannot come before
      // it has left the stop before.
      const departsAt = Math.max(row.time, before ?? 0);
      if (before !== undefined && departsAt >= now) found.push({ ...base, departsAt });
    }
  }

  function closest(stop: string, time: number, known: Description): Row | undefined {
    const distance = (row: Row) => Math.abs(row.time - time);
    return unused.filter((row) => !row.ends && row.stop === stop && distance(row) <= SAME_TRAIN
        && (!known.route || known.route === row.route.name) && (!known.destination || known.destination === row.destination))
      .sort((a, b) => distance(a) - distance(b))[0];
  }

  // Trips that are not in the timetable under this name. Each takes the place of the closest scheduled one, if any.
  // In order of time, so that a later train does not take an earlier one's.
  const last = new Map<string, number>();
  const extra = [...trips.values()].filter((trip) => !seen.has(trip) && !trip.cancelled)
    .flatMap((trip) => trip.calls.filter((c) => platforms.has(c.stop) && !c.skipped).slice(0, 1).map((call) => ({ trip, call })))
    .sort((a, b) => leaves(a.call) - leaves(b.call));
  for (const { trip, call } of extra) {
    const time = leaves(call);
    if (rules.ownNames(call.stop)) last.set(call.stop, Math.max(last.get(call.stop) ?? 0, time));
    const end = rules.endsEarly(trip, index);
    if (end === call) continue; // it goes no further
    const known = rules.describe(trip, index);
    // Where trains are always matched by time, the reported delay tells which one a late train is.
    const twin = closest(call.stop, time - (rules.ownNames(call.stop) ? call.delay ?? 0 : 0), known);
    // Without a destination of its own, the scheduled train nearby may be another one, so its destination is not used.
    // On BART's Antioch branch all trains of a platform go the same way.
    const isSure = known.destination || rules.ownNames(call.stop);
    const short = end && index.names[end.stop];
    const usual = twin && isSure ? scheduled(twin) : describeAlone(known.destination ? known : { ...known, destination: short }, call.stop, data);
    const base = usual && short ? { ...usual, destination: short } : usual;
    if (base) {
      if (twin) unused.splice(unused.indexOf(twin), 1);
      add(base, trip, call, twin);
    }
    // A train whose destination nobody knows. Some can at least be shown with their direction.
    if (time >= now && (!base || base.destination === base.direction)) incomplete = true;
  }

  // Where trains are always matched by time, also those that are cancelled or skip the stop. The trains that do come have taken theirs.
  for (const trip of trips.values()) {
    const call = trip.calls.find((c) => platforms.has(c.stop));
    if (!call || !rules.ownNames(call.stop) || !(trip.cancelled || call.skipped)) continue;
    // With an arrival only, it is the end. A skipped stop may have no time, but the next stop is minutes away.
    const timed = call.departure ? call : trip.calls.find((c) => c.departure);
    const row = timed && closest(call.stop, timed.departure - (timed.delay ?? 0), {});
    if (!row) continue;
    unused.splice(unused.indexOf(row), 1);
    if (row.time >= now) found.push({ ...scheduled(row), cancelled: true, source: "live" });
  }

  for (const row of unused) {
    if (row.ends || row.time < now) continue;
    // Where the feed lists every coming train, one it leaves out among them is not coming.
    if (row.time <= (last.get(row.stop) ?? 0)) continue;
    found.push(scheduled(row));
  }
  return { departures: found, incomplete };
}

const SYSTEM_NAMES = { bart: "BART", caltrain: "Caltrain", muni: "Muni" };

/** Undefined when nothing tells where the train goes. */
function describeAlone(known: Description, stop: string, { index, station }: StationData) {
  const stopNumber = station.stops.findIndex(([id]) => id === stop);
  const usual = station.groups.filter(([route, destination, , at, ends]) => at === stopNumber && !ends
    && (!known.route || index.routes[route]!.name === known.route)
    && (!known.destination || index.destinations[destination] === known.destination));
  const only = (field: 0 | 2) => (new Set(usual.map((g) => g[field])).size === 1 ? usual[0]![field] : -1);
  const destination = known.destination ?? known.otherwise;
  const direction = known.direction ?? index.directions[only(2)];
  // Two lines can share a platform and a destination. Then the line is not known, but the train still comes.
  const route = index.routes.find((r) => r.name === known.route) ?? index.routes[only(0)] ?? { name: SYSTEM_NAMES[index.system] };
  if (!destination) return undefined;
  return {
    route: route.name, ...(route.color && { color: route.color, textColor: route.textColor }), destination, ...(direction && { direction }),
  };
}
