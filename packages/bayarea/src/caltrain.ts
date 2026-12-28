/** Live Caltrain from 511.org, which needs a key. No real reply has been seen yet, so unknown trips are shown with their direction only. */
import type { Provider } from "@train-time/shared";
import { caltrainNumber, caltrainRoute } from "./caltrain-names.ts";
import type { LiveFeed, LiveTrip } from "./feeds.ts";
import { endsEarly, leaves, liveDepartures, type LiveRules } from "./live.ts";
import { createProvider, liveAnswer, timetableAnswer } from "./providers.ts";
import { access, isTrip, keyedFeed, type KeyedOptions } from "./shared-feed.ts";
import type { LoadTimetable } from "./timetable.ts";

/** At most 21 requests in any 60 minutes. With Muni's 31 that is 52 of the key's 60. */
export const CALTRAIN_INTERVAL = 180;
const MAX_PER_HOUR = 20;
const MAX_AGE = 480;

const DIRECTIONS = ["Northbound", "Southbound"];

export const caltrainRules: LiveRules = {
  ownNames: () => false,
  isWaiting(trip, origin, _index, timestamp) {
    const first = trip.calls[0]!;
    return leaves(first) > timestamp && (origin ? origin === first.stop : first.arrival === 0);
  },
  leavesBefore(trip, row) {
    // Stop IDs run from 70011 in San Francisco to 70322 in Gilroy.
    const south = row.direction === "Southbound" ? 1 : -1;
    const before = trip.calls.filter((c) => (Number(row.stop) - Number(c.stop)) * south > 0);
    // A skipped stop may have no time.
    return before.length ? before.map(leaves).findLast(Boolean) ?? 0 : undefined;
  },
  endsEarly,
  describe(trip, index) {
    const direction = DIRECTIONS[trip.direction ?? -1];
    const route = caltrainRoute(trip.route);
    return { ...(index.routes.some((r) => r.name === route) && { route }), direction, otherwise: direction };
  },
};

/** 511.org may put the operator in front, as in "CT:101". */
const own = (id: string) => id.replace(/^CT:/, "");
const pack = (feed: LiveFeed): LiveTrip[] => feed.trips.map((t) => ({
  ...t, id: caltrainNumber(own(t.id)), route: own(t.route), calls: t.calls.map((c) => ({ ...c, stop: own(c.stop) })),
}));

/** Caltrain, with the timetable when live data fails or there is no key. For a shared object: see shared-feed.ts. */
export function createCaltrainProvider({ load, ...options }: { load: LoadTimetable } & KeyedOptions): Provider {
  const keyed = access(options);
  if (!keyed) return createProvider("caltrain", load, async () => timetableAnswer);
  const current = keyedFeed<LiveTrip>({
    ...keyed, agency: "CT", name: "caltrain", interval: CALTRAIN_INTERVAL, maxPerHour: MAX_PER_HOUR, maxAge: MAX_AGE,
    deadlineMs: options.deadlineMs ?? 6_000, onProblem: options.onProblem, pack, isPacked: isTrip,
  });
  return createProvider("caltrain", load, async (ctx, late) => liveAnswer(await current(ctx, late), (data, feed) => liveDepartures(data, feed, ctx.now, caltrainRules)));
}
