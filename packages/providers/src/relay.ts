/**
 * The MTA's terms let apps read its feeds only through the developer's own server. So the Worker passes them on unread, several in
 * one reply, and the phone decodes them. This file has both ends of that.
 *
 * A reply is one line of JSON (RelayHead) and then the feeds that it lists, one after another.
 */
export const FEED_BASE = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs";

/** The name that the Worker uses for a feed -> what the MTA adds to FEED_BASE. Sorted by name. */
export const RELAY_FEEDS: ReadonlyMap<string, string> = new Map(
  ["ace", "bdfm", "g", "jz", "l", "main", "nqrw", "si"].map((name) => [name, name === "main" ? "" : `-${name}`]),
);
export const RELAY_PATH = "/v1/subway-feeds";

export interface RelayFeed {
  name: string;
  /** Missing if the feed could not be read. */
  body?: Uint8Array<ArrayBuffer>;
  /** Unix milliseconds: when the Worker got it from the MTA. */
  receivedAt?: number;
}
interface RelayHead {
  /** The Worker's time in Unix seconds. */
  generatedAt: number;
  feeds: { name: string; bytes?: number; receivedAt?: number; error?: true }[];
}

export function packFeeds(generatedAt: number, feeds: readonly RelayFeed[]): Uint8Array<ArrayBuffer> {
  const head: RelayHead = {
    generatedAt,
    feeds: feeds.map(({ name, body, receivedAt }) => (body ? { name, bytes: body.length, receivedAt } : { name, error: true })),
  };
  const line = new TextEncoder().encode(`${JSON.stringify(head)}\n`);
  const bodies = feeds.flatMap(({ body }) => body ?? []);
  const packed = new Uint8Array(bodies.reduce((size, body) => size + body.length, line.length));
  let at = 0;
  for (const part of [line, ...bodies]) {
    packed.set(part, at);
    at += part.length;
  }
  return packed;
}

/** Throws unless every feed is there in full. */
export function unpackFeeds(packed: Uint8Array<ArrayBuffer>): { generatedAt: number; feeds: RelayFeed[] } {
  let at = packed.indexOf(10) + 1;
  const { generatedAt, feeds } = JSON.parse(new TextDecoder().decode(packed.subarray(0, at))) as RelayHead;
  const unpacked = feeds.map(({ name, bytes, receivedAt, error }): RelayFeed => {
    if (error) return { name };
    if (!Number.isSafeInteger(bytes) || bytes! < 0 || !Number.isFinite(receivedAt)) throw new Error("bad relay reply");
    return { name, receivedAt: receivedAt!, body: packed.subarray(at, (at += bytes!)) };
  });
  if (!Number.isFinite(generatedAt) || at !== packed.length) throw new Error("bad relay reply");
  return { generatedAt, feeds: unpacked };
}

export interface RelayOptions {
  fetch?: typeof fetch;
  /** Told the Worker's time in Unix seconds. */
  onTime?: (generatedAt: number) => void;
}

/** Longer than the Worker may take, so that its answer arrives even if one feed hangs. */
const TIMEOUT_MS = 8_000;
/** The Worker's replies must not be cached, so one that is older than this was kept by something on the way. Its time is not the time now. */
const MAX_AGE_SECONDS = 5;

interface Asked {
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
}

/**
 * A `fetch` for subwayProvider that asks the Worker instead of the MTA. Feeds asked for at the same moment go in one request, and each
 * caller gets its own Response, whose Date is when the Worker got the feed. If something on the way kept the Worker's reply, its Age is
 * passed on too: over 5 seconds, neither the feed's time nor the Date says what time it is now. Other addresses are fetched as usual.
 */
export function relayFetch(workerUrl: string, { fetch = (input, init) => globalThis.fetch(input, init), onTime }: RelayOptions = {}): typeof globalThis.fetch {
  const endpoint = workerUrl.replace(/\/+$/, "") + RELAY_PATH;
  const nameOf = new Map([...RELAY_FEEDS].map(([name, suffix]) => [FEED_BASE + suffix, name]));
  /** When the Worker got the copy that this phone has. */
  const received = new Map<string, number>();
  let batch: Map<string, Asked[]> | undefined;
  let newerBatch: Map<string, Asked[]> | undefined;

  async function send(asked: Map<string, Asked[]>, mustBeNewer: boolean): Promise<void> {
    const names = [...asked.keys()].sort();
    const after = Math.max(...names.map((name) => received.get(name) ?? 0));
    const answer = (name: string, make: () => Response) => { for (const { resolve } of asked.get(name) ?? []) resolve(make()); };
    try {
      const response = await fetch(`${endpoint}?feeds=${names.join(",")}${mustBeNewer && after ? `&after=${after}` : ""}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      });
      if (!response.ok) {
        const wait = response.headers.get("Retry-After");
        for (const name of names) answer(name, () => new Response(null, { status: response.status, headers: wait ? { "Retry-After": wait } : {} }));
        return;
      }
      const { generatedAt, feeds } = unpackFeeds(new Uint8Array(await response.arrayBuffer()));
      const age = response.headers.get("Age");
      if (!(Number(age ?? 0) > MAX_AGE_SECONDS)) onTime?.(generatedAt);
      const found = new Map(feeds.map((feed) => [feed.name, feed]));
      for (const name of names) {
        const { body, receivedAt } = found.get(name) ?? {};
        if (receivedAt !== undefined) received.set(name, receivedAt);
        answer(name, () => (body ? new Response(body, { headers: { Date: new Date(receivedAt!).toUTCString(), ...(age && { Age: age }) } }) : new Response(null, { status: 502 })));
      }
    } catch (error) {
      for (const { reject } of [...asked.values()].flat()) reject(error);
    }
  }

  /** Adds to the request that goes out once everything running now has asked. */
  function ask(name: string, mustBeNewer: boolean): Promise<Response> {
    let open = mustBeNewer ? newerBatch : batch;
    if (!open) {
      const started = (open = new Map());
      if (mustBeNewer) newerBatch = started;
      else batch = started;
      queueMicrotask(() => {
        if (mustBeNewer) newerBatch = undefined;
        else batch = undefined;
        void send(started, mustBeNewer);
      });
    }
    const asked = open;
    return new Promise((resolve, reject) => asked.set(name, [...(asked.get(name) ?? []), { resolve, reject }]));
  }

  return (input, init) => {
    // subway.ts asks with "?again=1" when the copy it got holds only old trips.
    const [address, query] = String(input instanceof Request ? input.url : input).split("?");
    const name = nameOf.get(address!);
    if (name === undefined) return fetch(input, init);
    const signal = init?.signal;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const answer = ask(name, query === "again=1");
    if (!signal) return answer;
    // One caller giving up does not end the request, which may be for others too.
    const givenUp = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    return Promise.race([answer, givenUp]);
  };
}
