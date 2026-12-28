import type { LiveFeed } from "./feeds.ts";
import { leaves } from "./live.ts";
import { HORIZON } from "./timetable.ts";

/** A feed from further ahead than this has a broken clock. */
const MAX_AHEAD = 300;
/** A trip whose next departure is this long past has stopped being updated. */
const OLD_TRIP = 300;

/** Throws when the feed is old, its trips are, or its times cannot be right. */
export function checkFresh(feed: LiveFeed, now: number, maxAge: number): LiveFeed {
  if (now - feed.timestamp > maxAge || feed.timestamp - now > MAX_AHEAD) throw new Error("Feed is out of date");
  // Another unit or format would put trains where none are.
  if (feed.trips.some((t) => t.calls.some((c) => leaves(c) > feed.timestamp + HORIZON))) throw new Error("Feed has impossible times");
  // BART stamps each reply with the time of asking, so the stamp alone does not show that the trips are frozen.
  // A skipped stop may have no time, which says nothing.
  const next = feed.trips.flatMap((t) => t.calls.map(leaves).filter(Boolean).slice(0, 1));
  const old = next.filter((time) => time < feed.timestamp - OLD_TRIP).length;
  if (old >= 3 && old * 2 > next.length) throw new Error("Feed has stopped updating");
  return feed;
}
