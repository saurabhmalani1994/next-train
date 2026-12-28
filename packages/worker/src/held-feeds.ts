import { readFeed, type LoadFeed } from "@train-time/providers/subway";

/** Asks upstream for the feed at this address, received after `newerThan` if that is given. */
type Ask = (url: string, newerThan: number | undefined) => Promise<Response>;

interface Held {
  work: Promise<{ feed: Awaited<ReturnType<LoadFeed>>; at: number }>;
  /** Unix seconds: when the copy was received. Unset while it is on its way. */
  at?: number;
}

/**
 * Subway feeds that are read once and shared by all answers, inside an object only: in an ordinary instance a request may not wait for another's promise. A read
 * feed takes several times the memory of its bytes, and reading it is most of the work. At most one copy of each address is held.
 */
export function createHeldFeeds(now: () => number, seconds: number) {
  const held = new Map<string, Held>();

  /** Asks upstream, and reads the reply unless it is the copy that is held already, as while the operator fails. */
  async function get(url: string, ask: Ask, newerThan: number | undefined, previous: Held | undefined): Held["work"] {
    const response = await ask(url, newerThan);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const at = Number(response.headers.get("Received-At")) / 1000 || now();
    return previous?.at === at ? previous.work : { feed: await readFeed(response), at };
  }

  /** For one answer. `note` is told when the copies that it uses were received. */
  return (ask: Ask, note: (at: number) => void): LoadFeed => {
    const used = new Map<string, number>();
    return async (address) => {
      // The provider asks again like this when its copy holds only old trips. A newer one, if another answer has got it, will do.
      const url = address.replace(/\?again=1$/, "");
      const newerThan = url === address ? undefined : used.get(url);
      let entry = held.get(url);
      if (!entry || (entry.at !== undefined && (now() - entry.at >= seconds || entry.at <= (newerThan ?? -Infinity)))) {
        const previous = entry;
        const started: Held = { work: get(url, ask, newerThan, previous) };
        entry = started;
        held.set(url, started);
        started.work.then(({ at }) => { started.at = at; }, () => {
          // The older copy stays for when upstream gives it once more.
          if (held.get(url) !== started) return;
          if (previous) held.set(url, previous);
          else held.delete(url);
        });
      }
      const { feed, at } = await entry.work;
      used.set(url, at);
      note(at);
      return feed;
    };
  };
}
