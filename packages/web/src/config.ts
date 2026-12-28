/** Which source serves which system. The one place to wire in real providers. */
import { createTimetableProvider, httpTimetable as httpBayArea } from "@train-time/bayarea";
import { createNjtTimetableProvider, httpTimetable } from "@train-time/njt";
import { relayFetch } from "@train-time/providers/relay";
import { subwayProvider } from "@train-time/providers/subway";
import type { Station } from "@train-time/shared";
import { IGNORE_SECONDS, type Clock } from "./clock.ts";
import { providerSource, renewed, sayingEnded, timetableSource, withTimetableFallback, workerSource, type Sources } from "./sources.ts";
import type { Updates } from "./updates.ts";

/** A reply that waited longer than this in a cache does not say what time it is. */
const MAX_AGE_SECONDS = 5;

export function productionSources(
  env: { workerUrl?: string },
  stationName: (id: Station["id"]) => string | undefined,
  clock?: Clock,
  /** Only in the Android app: newer timetables than those inside it. */
  updates?: Updates,
): Sources {
  const now = clock?.now;
  const version = (system: "njt" | "bart" | "muni" | "caltrain") => () => updates?.version(system) ?? 0;
  const sources: Sources = {};
  // NJ Transit's published timetable ships with the app, so it works with no Worker at all.
  const timetable = renewed(version("njt"), () => providerSource(createNjtTimetableProvider({ load: httpTimetable("./njt") }), {
    stationName,
    now,
    cache: "default",
    fetch: updates?.fetch,
  }));
  sources.njt = timetableSource(timetable);
  // So do the Bay Area's. Muni's source is simply never asked in a build without its stations.
  const files = httpBayArea("./bayarea");
  /** When each system's timetable runs out: the end of its last day, near enough midnight in California. */
  const until = new Map<string, number>();
  const load: typeof files = async (path, ...rest) => {
    const file = await files(path, ...rest);
    const [system, name] = path.split("/");
    const day = name === "index.json" && /^(\d{4})(\d\d)(\d\d)$/.exec(String((file as { lastDate?: unknown } | undefined)?.lastDate));
    if (day) until.set(system!, Date.UTC(+day[1]!, +day[2]! - 1, +day[3]! + 1, 8) / 1000);
    return file;
  };
  const bayArea = (["bart", "muni", "caltrain"] as const).map((system) => {
    const source = renewed(version(system), () => providerSource(createTimetableProvider(system, { load }), { stationName, now, cache: "default", fetch: updates?.fetch }));
    return [system, sayingEnded(source, () => until.get(system), now ?? (() => Math.floor(Date.now() / 1000)))] as const;
  });
  for (const [system, source] of bayArea) sources[system] = timetableSource(source);
  if (env.workerUrl) {
    // The MTA lets an app read its feeds only through the developer's own server. The Worker passes them on
    // unread and the phone decodes them.
    const server = { down: false, held: false, slow: false };
    const toServer: typeof fetch = async (input, init) => {
      try {
        const sent = performance.now();
        const response = await globalThis.fetch(input, init);
        // A reply that took long says too little about the time now.
        server.slow = performance.now() - sent > IGNORE_SECONDS * 1000;
        server.down = !response.ok;
        server.held = Number(response.headers?.get("age") ?? 0) > MAX_AGE_SECONDS;
        return response;
      } catch (error) {
        server.down = true;
        throw error;
      }
    };
    sources.subway = providerSource(subwayProvider, {
      stationName,
      now,
      reroutes: true,
      otherTime: clock?.other,
      server: () => server,
      fetch: relayFetch(env.workerUrl, { fetch: toServer, onTime: (at) => !server.held && !server.slow && clock?.worker(at) }),
    });
    const worker = workerSource(env.workerUrl, { onTime: clock?.worker });
    sources.path = worker;
    sources.njt = withTimetableFallback(worker, timetable);
    sources.sgbus = worker;
    sources.sgrail = worker;
    for (const [system, source] of bayArea) sources[system] = withTimetableFallback(worker, source);
  }
  return sources;
}
