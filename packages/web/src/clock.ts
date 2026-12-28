/**
 * Countdowns are only as right as the clock, and a phone's can be wrong. It is corrected only when two
 * independent sources agree: the Date of a fresh reply from this app's own site, the Worker's time, and
 * the time an MTA feed was written. One source alone changes nothing; the rider is told instead.
 *
 * The Worker's time and a feed it passed on count as two: the feed's time is written by the MTA's clock
 * inside the file, which the Worker does not change. Two feeds count as one source, and so do two answers
 * from the Worker.
 */

/** Smaller differences are within what a reply's one-second time can tell. */
export const IGNORE_SECONDS = 10;
/** A reply that sat in a shared cache longer than this says nothing reliable about the time. */
const MAX_AGE_SECONDS = 5;
/** Two sources agree when they are this close. A feed may also lag the true time by this much. */
const AGREE_SECONDS = 30;
/** A phone that is ahead looks the same as an old feed, so only a large lead counts on a feed's word. */
const AHEAD_MIN_SECONDS = 120;
/** A single source this far from the phone is worth telling the rider about. */
const WARN_SECONDS = 60;
const FEED_MEMORY_SECONDS = 300;

export interface Clock {
  /** Unix seconds, corrected. */
  now: () => number;
  /** Seconds added to the phone's clock. */
  offset: () => number;
  /** True when a server disagrees with the phone and nothing confirms which is right. */
  suspect: () => boolean;
  /** The timestamp of a feed read straight from its operator. */
  evidence: (server: number) => void;
  /** The Worker's time, from a reply just received. */
  worker: (generatedAt: number) => void;
  /** The phone's own clock, uncorrected: for how long something took, which no correction comes into. */
  device?: () => number;
  /**
   * The app has gone to the background, or come back. The timer beside the clock can stand still while a phone
   * sleeps, so meanwhile a step forward is time passed, not a clock that was set.
   */
  hidden?: () => void;
  resumed?: () => void;
  /** How many times the phone's clock has been seen to jump. */
  jumps?: () => number;
  /** Asks this app's site for the time. */
  sync: () => Promise<void>;
  /**
   * The time by another source, once the check in progress has ended: the site's last Date, or else the
   * Worker's time, which is all the Android app has. Not applied by itself.
   */
  other: () => Promise<number | undefined>;
}

export function createClock(
  options: {
    device?: () => number;
    monotonic?: () => number;
    fetch?: typeof fetch;
    url?: string;
    timeoutMs?: number;
    /** The page is served from the phone itself, as in the Android app: its Date is only the phone's clock. */
    local?: boolean;
  } = {},
): Clock {
  const device = options.device ?? (() => Date.now() / 1000);
  const monotonic = options.monotonic ?? (() => performance.now() / 1000);
  const request = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const { url = "./manifest.webmanifest", timeoutMs = 3000, local = "Capacitor" in globalThis } = options;
  /** What each server suggests adding to the phone's clock. */
  let date: number | undefined;
  let worker: number | undefined;
  let feeds: { server: number; at: number }[] = [];
  let applied = 0;
  let mark = { device: device(), monotonic: monotonic() };
  let jumped = 0;
  let asleep = false;
  let syncing: Promise<void> = Promise.resolve();

  /** A clock that has been set since the measurements makes them worthless. */
  function checkJump(): void {
    const drift = device() - mark.device - (monotonic() - mark.monotonic);
    mark = { device: device(), monotonic: monotonic() };
    if (Math.abs(drift) <= IGNORE_SECONDS || (asleep && drift > 0)) return;
    jumped++;
    date = worker = undefined;
    feeds = [];
    applied = 0;
  }

  const plausible = (server: number) => Math.abs(server - device()) < 86_400;

  /** Something measured that cannot be true if the correction is right. A feed lagging behind proves nothing. */
  const contradicted = () =>
    feeds.some((f) => f.server - f.at > applied + AGREE_SECONDS) || [date, worker].some((x) => x !== undefined && Math.abs(x - applied) > AGREE_SECONDS);

  function decide(): void {
    feeds = feeds.filter((f) => device() - f.at < FEED_MEMORY_SECONDS);
    // This app's own site agreeing with the phone settles it, whatever the Worker and its feeds say.
    if (date !== undefined && Math.abs(date) <= IGNORE_SECONDS) {
      applied = 0;
      return;
    }
    const confirmed = [date, worker].find((x) => {
      if (x === undefined || Math.abs(x) <= IGNORE_SECONDS) return false;
      // A feed written after the corrected time shows the correction is wrong.
      if (feeds.some((f) => f.server - f.at > x + AGREE_SECONDS)) return false;
      const other = x === date ? worker : date;
      if (other !== undefined && Math.abs(x - other) <= AGREE_SECONDS) return true;
      return feeds.some(
        (f) =>
          Math.abs(f.server - (f.at + x)) <= AGREE_SECONDS &&
          // The Worker's time does not depend on the feed's age, so with it any lead or lag counts.
          (x === worker || (x > 0 ? f.server - f.at > IGNORE_SECONDS : -x >= AHEAD_MIN_SECONDS)),
      );
    });
    // Once confirmed, a correction stays until something contradicts it or the phone's clock is set.
    if (confirmed !== undefined) applied = Math.round(confirmed);
    else if (applied !== 0 && contradicted()) applied = 0;
  }

  async function ask(): Promise<void> {
    checkJump();
    const sent = device();
    let found: number | undefined;
    if (local) return;
    try {
      // HEAD with a new address each time: neither the service worker nor any cache should answer it.
      const response = await request(`${url}?clock=${Math.round(sent * 1000)}`, {
        method: "HEAD",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const received = device();
      const stamp = Date.parse(response.headers.get("date") ?? "") / 1000;
      // Age is never added: some caches already send the current time with a cached copy.
      if (plausible(stamp) && Number(response.headers.get("age") ?? 0) <= MAX_AGE_SECONDS && received - sent <= IGNORE_SECONDS) {
        found = stamp - (sent + received) / 2;
      }
    } catch {
      /* offline */
    }
    // A check that failed says nothing; the last one is not repeated as if it were new.
    date = found;
    decide();
  }

  return {
    device,
    hidden() {
      checkJump();
      asleep = true;
    },
    resumed() {
      checkJump();
      asleep = false;
    },
    sync: () => (syncing = ask()),
    async other() {
      await syncing;
      checkJump();
      const by = date ?? worker;
      return by === undefined ? undefined : Math.floor(device() + by);
    },
    now() {
      checkJump();
      return Math.floor(device() + applied);
    },
    offset: () => applied,
    jumps() {
      checkJump();
      return jumped;
    },
    suspect: () => applied === 0 && [date, worker].some((x) => x !== undefined && Math.abs(x) > WARN_SECONDS),
    evidence(server) {
      checkJump();
      // Nonsense from a feed proves nothing.
      if (!plausible(server)) return;
      // Feeds never confirm each other, however many there are: only one of the other sources.
      feeds = [...feeds, { server, at: device() }];
      decide();
    },
    worker(generatedAt) {
      checkJump();
      if (!plausible(generatedAt)) return;
      worker = generatedAt + 0.5 - device();
      decide();
    },
  };
}
