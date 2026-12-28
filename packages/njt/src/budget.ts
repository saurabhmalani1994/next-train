/** Spreads the daily request quota over the day. Pure functions of the time and what has been spent. */
import { newYorkHour } from "./time.ts";

/** Share of the day's requests released in each New York hour: most in the two peaks, least when few trains run. */
const HOURS = [1, 1, 0.3, 0.3, 1, 3, 6, 7, 7, 5, 4, 4, 4, 4, 4, 5, 7, 7, 7, 5, 3, 3, 2, 2];
const TOTAL = HOURS.reduce((a, b) => a + b);
/** Requests available at midnight, so the first riders are served. */
const START = 1 / 300;
/** Unspent requests are offered over this long, not all at once. */
const SPREAD = 3600;

/** What a normal hour like this one gets. No more than this is kept from earlier hours, so no hour has over twice its share. */
export const hourly = (daily: number, now: number) => (daily * HOURS[Math.floor(newYorkHour(now))]) / TOTAL;

/** In an hour, for a station refreshed every 55 seconds. */
const CALLS_PER_STATION = 66;

export interface Plan {
  /** Released and not yet spent. Never more than this may be used now. */
  bank: number;
  /** Requests a second that can be kept up. */
  rate: number;
  /** Whether calls will be left over this hour even if `active` stations stay fresh. A quarter of an hour's share is kept back. */
  hasSpare(active: number): boolean;
}

/**
 * Whatever is asked for, spending cannot get ahead of the release, so the quota lasts until midnight
 * and the evening peak always has its share.
 */
export function plan(daily: number, spent: number, now: number): Plan {
  const hour = newYorkHour(now);
  const whole = Math.floor(hour);
  const share = (HOURS.slice(0, whole).reduce((a, b) => a + b, 0) + HOURS[whole] * (hour - whole)) / TOTAL;
  const released = Math.floor(daily * (START + (1 - START) * share));
  const bank = Math.max(0, released - spent);
  const normal = hourly(daily, now);
  const rest = 1 - (hour - whole);
  return {
    bank,
    rate: normal / 3600 + bank / SPREAD,
    hasSpare: (active) => bank > normal / 4 && bank + normal * rest > active * CALLS_PER_STATION * rest,
  };
}

/** The stations with the most trains on a weekday. When someone asks for them they come before all others. */
export const BUSIEST = new Set(["SE", "NP", "ND", "NY", "TS", "NA", "PJ", "ST", "HB", "RH"]);
/** One client counts for this many stations besides the busiest, which come first anyway, and once for each, in five minutes. */
const PER_CLIENT = 12;
const CLIENT_SECONDS = 300;
const MOST_CLIENTS = 5_000;

/** How many different clients want each station lately. Halves every five minutes. */
export function createDemand() {
  const scores = new Map<string, { score: number; at: number }>();
  /** When each client last counted for a station. Kept in memory only, and never shown to anyone. */
  const clients = new Map<string, Map<string, number>>();
  const score = (code: string, now: number) => {
    const s = scores.get(code);
    return s ? s.score * 2 ** (-Math.max(0, now - s.at) / 300) : 0;
  };
  function mayCount(code: string, now: number, client: string): boolean {
    const counted = clients.get(client) ?? new Map<string, number>();
    for (const [c, at] of counted) if (Math.abs(now - at) >= CLIENT_SECONDS) counted.delete(c);
    if (counted.has(code) || (counted.size >= PER_CLIENT && !BUSIEST.has(code))) return false;
    counted.set(code, now);
    clients.delete(client); // moves it to the end
    clients.set(client, counted);
    if (clients.size > MOST_CLIENTS) clients.delete(clients.keys().next().value!);
    return true;
  }
  return {
    /** Requests without a client count as one client's. */
    add(code: string, now: number, client = "") {
      if (!mayCount(code, now, client)) return;
      scores.set(code, { score: score(code, now) + 1, at: now });
      for (const other of scores.keys()) if (score(other, now) < 0.2) scores.delete(other);
    },
    /** False for the stations that one client asks for beyond its share, unless someone else wants them. They come last. */
    wanted: (code: string) => scores.has(code),
    /** Stations asked for in about the last ten minutes. */
    active: () => scores.size,
    /** 0 for the most wanted. */
    rank(code: string, now: number): number {
      const own = score(code, now);
      let rank = 0;
      for (const other of scores.keys()) {
        const theirs = score(other, now);
        if (BUSIEST.has(other) !== BUSIEST.has(code)) {
          if (BUSIEST.has(other)) rank++;
        } else if (theirs > own || (theirs === own && other < code)) rank++;
      }
      return rank;
    },
  };
}
