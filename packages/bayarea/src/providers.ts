import type { Departure, Provider, ProviderContext, Station, StationResult } from "@train-time/shared";
import { createTimetable, fromTimetable, result, type BayAreaSystem, type LoadTimetable, type StationData } from "./timetable.ts";

/** The departures at a station for which the timetable was found. May throw; the station is then unavailable. */
type Answer = (station: Station, data: StationData, ctx: ProviderContext) => StationResult;

/** For live answers, so that the Worker, which waits 8 s, gets one in time. */
export const LIVE_READ_MS = 6_000;

/**
 * `prepare`s live data as soon as the timetable's index is there, then answers for each station by itself. Without an index nothing is asked.
 * `readMs` after the request began, `late` resolves, and `prepare` answers with what it has.
 */
export function createProvider(system: BayAreaSystem, load: LoadTimetable, prepare: (ctx: ProviderContext, late: Promise<void>) => Promise<Answer>, readMs = LIVE_READ_MS): Provider {
  const timetable = createTimetable(system, load, readMs);
  return {
    system,
    async departures(stations, ctx) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, readMs); });
      let tell: (hasIndex: boolean) => void = () => {};
      const index = new Promise<boolean>((resolve) => { tell = resolve; });
      const [found, answer] = await Promise.all([
        timetable.read(stations, ctx, () => tell(true)).finally(() => tell(false)),
        index.then((hasIndex) => (hasIndex ? prepare(ctx, late) : timetableAnswer)),
      ]).finally(() => clearTimeout(timer));
      return stations.map((station, i): StationResult => {
        const data = found[i]!;
        if (typeof data === "string") return { stationId: station.id, status: "error", error: data };
        try {
          return answer(station, data, ctx);
        } catch {
          return { stationId: station.id, status: "error", error: "upstream_unavailable" };
        }
      });
    },
  };
}

export const timetableAnswer: Answer = (station, data, ctx) => fromTimetable(station.id, data, ctx.now);

/** From `feed`, or from the timetable without one. */
export const liveAnswer = <Feed extends { timestamp: number }>(feed: Feed | undefined,
  departures: (data: StationData, feed: Feed) => { departures: Departure[]; incomplete: boolean }): Answer => (feed
  ? (station, data, { now }) => {
    const live = departures(data, feed);
    return result(station.id, data, now, live.departures, { at: feed.timestamp, incomplete: live.incomplete });
  }
  : timetableAnswer);

/** The published timetable only: every departure is "scheduled". Runs in the browser, and needs no Worker. */
export function createTimetableProvider(system: BayAreaSystem, options: { load: LoadTimetable }): Provider {
  return createProvider(system, options.load, async () => timetableAnswer, 16_000);
}
