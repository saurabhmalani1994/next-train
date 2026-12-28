import { readFileSync } from "node:fs";
import type { Departure, Provider, ProviderContext, Station, StationId, StationResult } from "@train-time/shared";
import type { LoadTimetable } from "../src/timetable.ts";

const at = (path: string) => new URL(`./fixtures/${path}`, import.meta.url);
export const fixture = (path: string) => readFileSync(at(path));
export const fixtureText = (path: string) => readFileSync(at(path), "utf8");

/** When the live samples were taken: Sunday 27 December 2026, 14:34:29 in San Francisco. */
export const SAMPLE_TIME = 1_798_410_869;

/** Real timetable files, cut down to 26, 27 and 28 December 2026. */
export const load: LoadTimetable = async (path) => {
  try {
    return JSON.parse(fixtureText(`timetable/${path}`));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

export const station = (id: string): Station => ({ id: id as StationId, system: id.split(":")[0] as Station["system"], name: id, lat: 0, lon: 0, routes: [] });

export const noFetch = (async () => { throw new Error("This test may not fetch"); }) as unknown as typeof fetch;
export const context = (now: number, fetch: typeof globalThis.fetch = noFetch): ProviderContext => ({ now, fetch, stationName: () => undefined });
/** Always gives the same reply. */
export const replies = (body: Uint8Array | string, init?: ResponseInit) => (async () => new Response(body as BodyInit, init)) as unknown as typeof fetch;

export async function ask(provider: Provider, id: string, ctx: ProviderContext): Promise<StationResult> {
  const results = await provider.departures([station(id)], ctx);
  if (results.length !== 1) throw new Error("Expected one result");
  return results[0]!;
}

export function departures(result: StationResult): Departure[] {
  if (result.status !== "ok") throw new Error(`Status is ${result.status}`);
  return result.departures;
}

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", second: "2-digit" });
/** One line for each departure, such as "14:36:10 Yellow Antioch (Platform 2) live". */
export const show = (list: Departure[]) => list.map((d) => [
  clock.format(d.departsAt * 1000), d.route, d.destination, d.direction && `(${d.direction})`, d.track && `track ${d.track}`,
  d.cancelled ? "cancelled" : d.overdue ? "overdue" : d.source,
].filter(Boolean).join(" "));

/** Unix time of a Pacific clock time. `offset` is -8 in winter and -7 in summer. */
export const pacific = (dateTime: string, offset: -7 | -8 = -8) => Date.parse(`${dateTime}-0${-offset}:00`) / 1000;

// A small writer for GTFS-realtime, for made-up feeds.
type Bytes = number[];
const varint = (n: number | bigint): Bytes => {
  let rest = BigInt.asUintN(64, BigInt(n));
  const out: Bytes = [];
  do {
    out.push(Number(rest & 127n) | (rest > 127n ? 128 : 0));
    rest >>= 7n;
  } while (rest);
  return out;
};
const int = (field: number, n: number | undefined): Bytes => (n === undefined ? [] : [...varint(field * 8), ...varint(n)]);
const bytes = (field: number, content: Bytes): Bytes => [...varint(field * 8 + 2), ...varint(content.length), ...content];
const string = (field: number, s: string | undefined): Bytes => (s === undefined ? [] : bytes(field, [...new TextEncoder().encode(s)]));

export interface MadeUpCall { stop: string; arrival?: number; departure?: number; delay?: number; skipped?: boolean }
export interface MadeUpTrip { id: string; route?: string; direction?: number; relationship?: number; date?: string; deleted?: boolean; calls: MadeUpCall[] }

/** A made-up feed. No agency sent this. */
export function madeUpFeed(timestamp: number, trips: MadeUpTrip[]): Uint8Array<ArrayBuffer> {
  const event = (field: number, time: number | undefined, delay: number | undefined) =>
    (time === undefined ? [] : bytes(field, [...int(1, delay), ...int(2, time)]));
  const out = bytes(1, [...string(1, "2.0"), ...int(2, 0), ...int(3, timestamp)]);
  for (const t of trips) {
    const update = [...bytes(1, [...string(1, t.id), ...string(3, t.date), ...int(4, t.relationship), ...string(5, t.route), ...int(6, t.direction)])];
    for (const c of t.calls) {
      for (const b of bytes(2, [...event(2, c.arrival, c.delay), ...event(3, c.departure, c.delay), ...string(4, c.stop), ...int(5, c.skipped ? 1 : undefined)])) update.push(b);
    }
    for (const b of bytes(2, [...string(1, t.id), ...int(2, t.deleted ? 1 : undefined), ...bytes(3, update)])) out.push(b);
  }
  return new Uint8Array(out);
}
