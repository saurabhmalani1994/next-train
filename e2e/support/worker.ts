/** The real Worker code, running in the test process and fetching from the stand-ins. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { builtNjtProblem } from "../../packages/data/src/built.ts";
import type { NjtIndex, NjtStationFile } from "../../packages/data/src/njt-lookup.ts";
import type { Site } from "./site.ts";
import { CORS, down, type Responder, type Upstreams } from "./upstreams.ts";
import { NEXT_WORKER, WORKER } from "./builds.ts";
import { SAVED_AT, SUBWAY, busArrivals, pathFeed } from "./made.ts";

export const MTA = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs";
export const PATH_FEED = "https://www.panynj.gov/bin/portauthority/ridepath.json";
export const DATAMALL = "https://datamall2.mytransport.sg/ltaodataservice/";
/** Put together here so that it cannot be mistaken for a real one. */
export const LTA_KEY = ["not", "a", "real", "key"].join("-");

/** The MTA's real answer to a preflight, on 2026-12-27. */
const MTA_PREFLIGHT = { ...CORS, "access-control-allow-headers": "Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token", "access-control-allow-methods": "OPTIONS,GET" };
const subwayFeed = (url: string, body: () => BodyInit): Responder =>
  exactly(url, (request) => (request.method === "OPTIONS" ? new Response(null, { headers: MTA_PREFLIGHT }) : new Response(body(), { headers: CORS })));

/** The made-up New York feeds, read at this time. They do not move on, as when a server is stuck. */
export async function newYorkFeeds(upstreams: Upstreams, at = SAVED_AT): Promise<void> {
  upstreams.on(MTA, down);
  for (const [suffix, trips] of Object.entries(SUBWAY)) await madeFeed(upstreams, suffix, trips, { at, writtenAt: new Date(at.getTime() - 20_000) });
  // Like the real one, without a CORS header: only the Worker can read it.
  upstreams.on(PATH_FEED, () => Response.json(pathFeed(at)));
}

/** Whether NJ Transit's timetable was built here, and is whole: npm run build:njt -w @train-time/data */
export const hasBuiltData = () => !builtNjtProblem(fileURLToPath(new URL("../../packages/data", import.meta.url)));
const inBuild = <T>(dir: string, name: string) => JSON.parse(readFileSync(join(dir, name), "utf8")) as T;
/** A weekday noon in New York just after the data in this build of the app was made. */
export function dayOf(dir: string): Date {
  const { generatedAt } = inBuild<{ generatedAt: string }>(dir, "stations.json");
  const noon = new Date(`${generatedAt.slice(0, 10)}T17:00:00Z`);
  do noon.setUTCDate(noon.getUTCDate() + 1);
  while ([0, 6].includes(noon.getUTCDay()));
  return noon;
}

type BayArea = "bart" | "caltrain" | "muni";
const day = (date: string, plus = 0) => new Date(Date.parse(`${date.replace(/(....)(..)(..)/, "$1-$2-$3")}T20:00:00Z`) + plus * 86_400_000);
/**
 * Midday in San Francisco on a weekday that the build's own timetables of these systems all cover, and the day after too, if there is one.
 * Each has its own dates: one may have ended while the others, and New York's, are new.
 */
export function bayAreaDay(dir: string, ...systems: BayArea[]): Date | undefined {
  const all = systems.map((system) => inBuild<{ generatedAt: string; firstDate: string; lastDate: string }>(dir, `bayarea/${system}/index.json`));
  const [first] = all.map((i) => i.firstDate).sort().slice(-1);
  const [last] = all.map((i) => i.lastDate).sort();
  const made = all.map((i) => i.generatedAt.slice(0, 10).replaceAll("-", "")).sort().at(-1)!;
  const isWeekday = (at: Date) => ![0, 6].includes(at.getUTCDay());
  const days: Date[] = [];
  for (let at = day(first!); at < day(last!); at = new Date(at.getTime() + 86_400_000)) if (isWeekday(at)) days.push(at);
  return days.find((at) => at > day(made)) ?? days.at(-1);
}
/** Midday, two days after the last day of a system's timetable. */
export const afterTheEnd = (dir: string, system: BayArea) => day(inBuild<{ lastDate: string }>(dir, `bayarea/${system}/index.json`).lastDate, 2);

/** When the first train to this place leaves at or after `at`, as a sign shows it, read from the build's own timetable. */
export function firstTrain(dir: string, station: string, to: string, at: Date): string {
  const index = inBuild<NjtIndex>(dir, "njt/index.json");
  const { services } = inBuild<NjtStationFile>(dir, `njt/stations/${station}.json`);
  const [day, clock] = at.toLocaleString("sv-SE", { timeZone: "America/New_York" }).split(" ") as [string, string];
  const [hour, minute] = clock.split(":").map(Number) as [number, number];
  const seconds = index.dates[day.replaceAll("-", "")]!.flatMap((service) => services[service] ?? [])
    .filter(([time, , destination]) => time >= (hour * 60 + minute) * 60 && index.destinations[destination] === to)
    .map(([time]) => time).sort((a, b) => a - b)[0]!;
  return `${Math.floor(seconds / 3600 + 11) % 12 + 1}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")} ${seconds % 86_400 < 43_200 ? "AM" : "PM"}`;
}

export interface MadeTrip {
  route: string;
  /** Stop ID and seconds from SAVED_AT, or from `at`. */
  stops: [stop: string, at: number][];
}
/**
 * One made-up feed with these trains, for what no saved feed shows. All of them have been given a train,
 * and the feed is always up to date unless
 * it was `writtenAt` some time. `delayMs` makes the server slow.
 */
export async function madeFeed(upstreams: Upstreams, suffix: string, trips: MadeTrip[], { delayMs = 0, writtenAt, at = SAVED_AT }: { delayMs?: number; writtenAt?: Date; at?: Date } = {}): Promise<void> {
  const source = "../../packages/providers/test/feeds.ts";
  const { feed } = (await import(source)) as { feed: (at: number, trips: { id: string; route: string; assigned: boolean; stops: [string, number][] }[]) => Uint8Array<ArrayBuffer> };
  const start = at.getTime() / 1000;
  const bytes = () => feed(Math.floor((writtenAt ?? upstreams.now()).getTime() / 1000), trips.map(({ route, stops }, i) => ({ id: `${suffix}${i}`, route, assigned: true, stops: stops.map(([id, after]) => [id, start + after]) })));
  const answer = subwayFeed(MTA + suffix, bytes);
  upstreams.on(MTA + suffix, async (request) => {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return answer(request);
  });
}

const SUBWAY_FEEDS = ["", "-ace", "-bdfm", "-g", "-jz", "-nqrw", "-l", "-si"];
/** Every subway feed works and is up to date, but lists no trains. */
export async function quietFeeds(upstreams: Upstreams): Promise<void> {
  for (const suffix of SUBWAY_FEEDS) await madeFeed(upstreams, suffix, []);
}
/** Every subway feed does this. */
export function allFeeds(upstreams: Upstreams, responder: Responder): void {
  upstreams.on(MTA, responder);
  for (const suffix of SUBWAY_FEEDS) upstreams.on(MTA + suffix, responder);
}

/** Prefixes overlap ("gtfs" and "gtfs-ace"), so anything longer is another feed. */
const exactly = (url: string, responder: Responder): Responder => (request) => (request.url.split("?")[0] === url ? responder(request) : down(request));

/** Made-up bus arrivals, and rail alerts and crowding as given. */
export function singaporeFeeds(upstreams: Upstreams, rail: { alerts?: unknown; crowd?: Record<string, string>; now?: Date } = {}): void {
  upstreams.on(`${DATAMALL}v3/BusArrival`, (request) => {
    const code = new URL(request.url).searchParams.get("BusStopCode")!;
    return Response.json(busArrivals(code));
  });
  upstreams.on(`${DATAMALL}TrainServiceAlerts`, () => Response.json(rail.alerts ?? { value: { Status: 1, AffectedSegments: [], Message: [] } }));
  upstreams.on(`${DATAMALL}PCDRealTime`, () =>
    Response.json({
      value: Object.entries(rail.crowd ?? {}).map(([Station, CrowdLevel]) => ({ Station, CrowdLevel, EndTime: (rail.now ?? new Date()).toISOString() })),
    }));
}

/** Runs the Worker at the address the test builds use. */
export async function runWorker(upstreams: Upstreams, options: { allow?: string; ltaKey?: string } = {}): Promise<(site: Site) => void> {
  // Loaded late, so that the tests of the test tools run without this package.
  const source = "../../packages/worker/src/app.ts";
  const { createApp } = (await import(source)) as { createApp: (o: { fetch: typeof fetch; now: () => number }) => (r: Request, env: Record<string, string>) => Promise<Response> };
  const handle = createApp({ fetch: upstreams.fetch, now: () => upstreams.now().getTime() / 1000 });
  return (site) => {
    // As it will be deployed first: without a key for live NJ Transit, whose timetable is on the phone.
    const env: Record<string, string> = { ALLOWED_ORIGINS: options.allow ?? site.origin, PATH_LIVE: "on" };
    if (options.ltaKey) env.LTA_ACCOUNT_KEY = options.ltaKey;
    for (const address of [WORKER, NEXT_WORKER, process.env.WORKER_URL]) if (address) upstreams.on(address, (request) => handle(request, env));
  };
}
