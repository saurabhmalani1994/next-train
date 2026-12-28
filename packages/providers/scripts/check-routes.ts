/**
 * Looks for route codes in the MTA's live feeds that the app does not know: `node packages/providers/scripts/check-routes.ts [recorded feed...]`.
 * Exits with 1 if there is one. Such codes are not in the timetable, and some only run in the rush hour, as SS did (28 December 2026).
 * Run it on a weekday between 7:00 and 9:00 in New York. Reads the live feeds if no files are given; needs no key.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decodeFeed } from "../src/gtfs-realtime.ts";
import { FEED_BASE } from "../src/relay.ts";
import { FEED_ROUTES, isKnownRoute } from "../src/subway.ts";

/** Trips by unknown code. */
export function unknownRoutes(feeds: Uint8Array[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const { routeId } of feeds.flatMap((feed) => decodeFeed(feed).trips)) {
    if (!isKnownRoute(routeId)) found.set(routeId, (found.get(routeId) ?? 0) + 1);
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = process.argv.slice(2);
  const feeds = files.length ? files.map((file) => readFileSync(file)) : await Promise.all(Object.keys(FEED_ROUTES).map(async (suffix) => {
    const response = await fetch(FEED_BASE + suffix, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Feed "${suffix}" answered ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }));
  const found = [...unknownRoutes(feeds)].map(([route, trips]) => `${JSON.stringify(route)} (${trips} trips)`);
  const [error, unknown] = [process.env.GITHUB_ACTIONS ? "::error::" : "", found.join(", ")];
  console.log(found.length ? `${error}Route codes the app does not know: ${unknown}. Add them to packages/providers/src/subway.ts, packages/data/src/subway.ts and the badges in packages/web/src.` : `No unknown route codes in ${feeds.length} feeds.`);
  if (found.length) process.exitCode = 1;
}
