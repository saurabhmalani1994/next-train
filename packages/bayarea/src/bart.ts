/** Live BART. The feed needs no key, but does not allow calls from a web page. */
import type { Provider } from "@train-time/shared";
import type { LiveTrip } from "./feeds.ts";
import { endsEarly, leaves, liveDepartures, type LiveRules } from "./live.ts";
import { createProvider, liveAnswer } from "./providers.ts";
import { openFeed, type OnProblem, type SharedStore } from "./shared-feed.ts";
import type { LoadTimetable, TimetableIndex } from "./timetable.ts";

export const BART_FEED = "https://api.bart.gov/gtfsrt/tripupdate.aspx";
/** A reply is used for this long, for all riders. */
const REUSE_SECONDS = 30;
const MAX_AGE = 180;

const destinationAfter = (trip: LiveTrip, index: TimetableIndex) => index.destinations[index.ends[trip.calls.at(-1)?.stop ?? ""] ?? -1];

/** Between Pittsburg/Bay Point and Antioch, where BART runs a separate train with trip IDs of its own. */
const isAntiochBranch = (stop: string) => stop.startsWith("E");
/** From Pittsburg/Bay Point to Pittsburg Center takes about 10 minutes, so a train further off has not left. */
const ANTIOCH_TRAIN_LEFT = 720;

export const bartRules: LiveRules = {
  ownNames: isAntiochBranch,
  isWaiting(trip, origin, index, timestamp) {
    const first = trip.calls[0]!;
    if ((first.delay ?? 0) > 0) return false;
    return first.stop === "E20-1" ? first.departure > timestamp + ANTIOCH_TRAIN_LEFT
      // The live trip of a train from Antioch begins at Pittsburg/Bay Point.
      : origin && isAntiochBranch(origin) ? ["C80-2", origin].includes(first.stop) && first.departure > timestamp
      // A train on its way can come next to a stop where other trips begin, such as Concord.
      : (origin ? origin === first.stop : index.origins.includes(first.stop)) && first.departure > timestamp;
  },
  // The feed gives the delay at each stop, and so its scheduled time, which is within 90 seconds of the timetable's.
  leavesBefore: (trip, row) => trip.calls.filter((c) => leaves(c) && leaves(c) - (c.delay ?? 0) <= row.time).map(leaves).at(-1)
    // A skipped stop may have no time. If the list begins with one, the train may still be ahead of this stop.
    ?? (trip.calls[0] && !leaves(trip.calls[0]) ? 0 : undefined),
  /**
   * The feed leaves out the stop where a trip ends, except at Antioch. So if only the last one it lists is skipped, the train still goes on
   * to its end.
   */
  endsEarly(trip) {
    return trip.calls.at(-1)?.stop === "E30-2" || trip.calls.at(-2)?.skipped ? endsEarly(trip) : undefined;
  },
  describe: (trip, index) => (isAntiochBranch(trip.calls[0]?.stop ?? "")
    ? { destination: destinationAfter(trip, index), otherwise: "Pittsburg/Bay Point" }
    : { destination: destinationAfter(trip, index) }),
};

export interface BartOptions {
  load: LoadTimetable;
  /** Without one, the last reply is forgotten when the object sleeps. */
  store?: Pick<SharedStore, "get" | "put">;
  onProblem?: OnProblem;
}

/** BART, with the timetable when live data fails. For a shared object: see shared-feed.ts. */
export function createBartProvider({ load, store, onProblem }: BartOptions): Provider {
  const current = openFeed({ url: BART_FEED, maxAge: MAX_AGE, reuseSeconds: REUSE_SECONDS, deadlineMs: 6_000, onProblem, store, name: "bart" });
  return createProvider("bart", load, async (ctx, late) => liveAnswer(await current(ctx, late), (data, feed) => liveDepartures(data, feed, ctx.now, bartRules)));
}
