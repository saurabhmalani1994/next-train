/** Passes the MTA's subway feeds on to phones, which decode them. The Worker never learns which station a rider looks at. */
import { FEED_BASE, packFeeds, RELAY_FEEDS, type RelayFeed } from "@train-time/providers/relay";
import type { UpstreamSettings } from "./systems.ts";

export const SUBWAY_REUSE_SECONDS = 20;

export const subwayFeeds: UpstreamSettings = {
  system: "subway",
  // The MTA publishes about every 15 s. Phones compare feeds with each other, so their ages should not differ much.
  cacheSeconds: SUBWAY_REUSE_SECONDS,
  // Eight feeds: 24 a minute normally, 48 while all fail, and a few more when a phone gets an old copy.
  maxCallsPerMinute: 120,
  // Only a client that keeps asking for newer copies causes this many.
  maxCallsPerClient: 60,
  maxPauseSeconds: 180,
  deadlineMs: 5_000,
  isUsable: isWholeFeed,
};

/**
 * Whether this is a feed that arrived whole, going by the outermost fields only: a header that starts with the version, then others whose
 * lengths end exactly where the body does. An error page or a feed cut short must not replace a good copy.
 */
export function isWholeFeed(body: Uint8Array): boolean {
  // Field 1, its length in one or two bytes, then its own field 1: three characters such as "1.0".
  if (!/^\n[^]{1,2}\n\x03\d\.\d/.test(String.fromCharCode(...body.subarray(0, 8)))) return false;
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let scale = 1; at < body.length && scale < 2 ** 35; scale *= 128) {
      const byte = body[at++]!;
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
    return NaN;
  };
  while (at < body.length) {
    // All outermost fields have a length, and a number from 1.
    const key = varint();
    if (key % 8 !== 2 || key < 8) return false;
    const size = varint();
    at += size;
  }
  return at === body.length;
}

export interface FeedRequest {
  names: string[];
  /** Unix seconds: the caller has a copy that the Worker got then, and wants a newer one. */
  newerThan: number | undefined;
}

/** Only sorted, different, known names, so that there is one way to ask for the same feeds. */
export function readFeedRequest(query: URLSearchParams): FeedRequest | undefined {
  const names = (query.get("feeds") ?? "").split(",");
  const after = query.get("after");
  const isValid = names.every((name, i) => RELAY_FEEDS.has(name) && (i === 0 || names[i - 1]! < name)) && (after === null || /^\d{1,15}$/.test(after));
  return isValid ? { names, newerThan: after === null ? undefined : Number(after) / 1000 } : undefined;
}

/** All feeds in one reply. One that fails is marked and does not hold back the others. */
export async function relayFeeds(names: readonly string[], fetch: typeof globalThis.fetch, now: () => number): Promise<Uint8Array<ArrayBuffer>> {
  const feeds = await Promise.all(names.map(async (name): Promise<RelayFeed> => {
    const response = await fetch(FEED_BASE + RELAY_FEEDS.get(name)!).catch(() => undefined);
    if (!response?.ok) return { name };
    return { name, receivedAt: Number(response.headers.get("Received-At")), body: new Uint8Array(await response.arrayBuffer()) };
  }));
  // Read last: phones correct their clock with it.
  return packFeeds(Math.floor(now()), feeds);
}
