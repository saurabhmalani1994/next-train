/**
 * Looks in the MTA's live subway feeds for route codes that the app does not know, for a scheduled run.
 * Usage: node scripts/check-live-routes.ts
 * A feed that cannot be read, or has no trains in it, is tried again twice, five minutes apart. Exits with 1 if there is
 * an unknown code, or if a feed still cannot be read, as then nobody would notice a new code in it. On GitHub the output
 * `kind` says which, in words that are safe in an issue.
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { unknownRoutes } from "../packages/providers/scripts/check-routes.ts";
import { decodeFeed } from "../packages/providers/src/gtfs-realtime.ts";
import { FEED_BASE } from "../packages/providers/src/relay.ts";
import { FEED_ROUTES } from "../packages/providers/src/subway.ts";

const TRIES = 3;
export interface Options { fetch?: typeof fetch; pause?: number; log?: (line: string) => void }

/** What is wrong, in a few words, or "". The same problem has the same words. */
export async function checkLiveRoutes({ fetch: get = fetch, pause = 300_000, log = console.log }: Options = {}): Promise<string> {
  const feeds: Uint8Array[] = [];
  let left = Object.keys(FEED_ROUTES);
  for (let tries = 1; ; tries++) {
    const failed: string[] = [];
    await Promise.all(left.map(async (suffix) => {
      try {
        const response = await get(FEED_BASE + suffix, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const feed = new Uint8Array(await response.arrayBuffer());
        if (!decodeFeed(feed).trips.length) throw new Error("no trains in it");
        feeds.push(feed);
      } catch (error) {
        failed.push(suffix);
        log(`Try ${tries}: feed "${suffix}" cannot be read: ${JSON.stringify((error as Error).message)}`);
      }
    }));
    left = left.filter((suffix) => failed.includes(suffix));
    if (!left.length || tries === TRIES) break;
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
  // The codes come from outside, and the words go into an issue: nothing that GitHub would read as a name, link or comment.
  const codes = [...unknownRoutes(feeds).keys()].map((code) => code.replace(/[^A-Za-z0-9]/g, "?").slice(0, 10) || "(empty)").sort();
  return [
    codes.length && `unknown route codes: ${codes.slice(0, 10).join(", ")}${codes.length > 10 ? " and more" : ""}`,
    left.length && `feeds that could not be read: ${left.map((suffix) => suffix.slice(1) || "main").join(", ")}`,
  ].filter(Boolean).join("; ");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const kind = await checkLiveRoutes();
  console.log(kind ? `${process.env.GITHUB_ACTIONS ? "::error::" : "FAIL "}Subway: ${kind}.` : "The app knows every route code in the subway's live feeds.");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `kind=${kind}\n`);
  if (kind) process.exitCode = 1;
}
