import type { Departure, Provider, ProviderContext, Station, StationResult } from "@train-time/shared";
import { isRow, isTwin, MAX_DELAY, parseBoard, type BoardRow } from "./board.ts";
import { createDemand } from "./budget.ts";
import { mayBeSameLine, mayBeSamePlace } from "./lines.ts";
import { createRailData, RailDataError, wholeNumber, within, type GoneTrain, type LiveStore, type Problem, type RailDataOptions } from "./rail-data.ts";
import { STATION_CODES } from "./station-codes.ts";
import { createTimetable, failure, isObject, stopId, type Fate, type LoadTimetable } from "./timetable.ts";

export type { LiveStore, Problem } from "./rail-data.ts";

export interface NjtLiveOptions extends Omit<RailDataOptions, "store" | "username" | "password"> {
  store?: LiveStore;
  /** Without a username, a password and a store, the provider answers from the timetable. */
  username?: string;
  password?: string;
  load: LoadTimetable;
  /** An answer is given within this time. Default 7 s, of which storage and live data get the first 60%. */
  deadlineMs?: number;
  /** Told why live data or the timetable was not used. Carries a fixed word, never a token or the feed's text. */
  onProblem?: (problem: Problem, stationCode: string) => void;
}

interface Board { at: number; rows: BoardRow[] }

/** The app asks every 30 seconds, not exactly. So its second round gets the held board and the third a new one, even if early. */
const MIN_REFRESH = 55;
/** Older than this is not called live. Stations that cannot be kept fresher get the timetable. */
const MAX_AGE = 120;
/** Requests kept back from each station for every more wanted one, up to the reserve. */
const PER_RANK = 5;
const RESERVE = 60;
/** Boards refreshed for one request while others are still usable, to spread the work. */
const AT_ONCE = 3;
/** A train number is used once a day, so this never reaches the next day's train. */
const SAME_RUN = 6 * 3600;
/** How long a station's report that a train runs counts for more than a cancellation from elsewhere. */
const STILL_RUNNING = 600;

const isBoard = (x: unknown): x is Board => isObject(x) && Number.isFinite(x.at) && Array.isArray(x.rows) && x.rows.every(isRow);

const sameRun = (g: GoneTrain, train: string, at: number) => g.train === train && Math.abs(g.at - at) < SAME_RUN;
/** Said again so long after a station took it back that the news must have reached this one too. */
const outlasts = (g: GoneTrain, at: number | undefined) => at !== undefined && g.withdrawnAt !== undefined && at - g.withdrawnAt > STILL_RUNNING;
/** Once a station has taken it back, only while another still says so, or if it still said so long after. */
const isCancelledElsewhere = (g: GoneTrain, now: number) => (g.withdrawnAt === undefined
  ? Object.keys(g.cancelled).length > 0 : Object.values(g.repeated).some((at) => now - at <= STILL_RUNNING || outlasts(g, at)));
const codeOf = (station: Station) => {
  const id = stopId(station);
  return id && Object.hasOwn(STATION_CODES, id) ? STATION_CODES[id] : undefined;
};

/** Every train the board lists. One past its time is overdue: people may still be waiting for it. */
function departures(board: Board, now: number): Departure[] {
  return board.rows
    .filter((row) => row.listed && row.state !== "departed")
    .sort((a, b) => Number(!a.track) - Number(!b.track))
    // One train is sometimes listed under two numbers. Judged by scheduled time: two late trains can be due together.
    .filter((row, i, all) => all.findIndex((other) => isTwin(other, row)) === i)
    .map((row) => ({ row, departsAt: row.scheduledAt + (row.state === "cancelled" ? 0 : row.delay) }))
    .filter(({ row, departsAt }) => departsAt >= now || (row.state === "running" && departsAt > now - MAX_DELAY))
    .sort((a, b) => a.departsAt - b.departsAt)
    .map(({ row, departsAt }): Departure => ({
      route: row.route,
      ...(row.color ? { color: row.color, textColor: row.textColor } : {}),
      destination: row.destination,
      ...(row.track ? { track: row.track } : {}),
      ...(row.state === "cancelled" ? { cancelled: true } : departsAt < now ? { overdue: true } : {}),
      departsAt,
      source: "live",
    }));
}

/**
 * Live departures, falling back to the timetable station by station.
 * All riders share one key, so exactly one instance may exist: run it in a single Durable Object (see README).
 */
export function createNjtLiveProvider(options: NjtLiveOptions): Provider {
  const { username, password, load } = options;
  const deadlineMs = wholeNumber("deadlineMs", options.deadlineMs ?? 7_000, 1, 60_000);
  const timetable = createTimetable(load);
  const report = (problem: Problem, code: string) => {
    try { options.onProblem?.(problem, code); } catch { /* a faulty log must not cost riders their trains */ }
  };
  /** Once for each request, with the first station concerned: a wrong address fails for all of them. */
  const reportTimetable = (stations: readonly Station[], results: readonly StationResult[]) => {
    const failed = stations.find((s, i) => codeOf(s) && results[i]?.status !== "ok");
    if (failed) report("timetable_failed", codeOf(failed)!);
  };
  const { store } = options;
  if (!username || !password || typeof store?.reserve !== "function" || typeof store.loginFetch !== "function" || typeof store.callsToday !== "function") {
    // Only the store can count logins for everyone, so without one that does, live stays off.
    if (username && password) report("no_store", "");
    return { system: "njt", departures: async (stations, ctx) => {
      const results = await timetable.lookup(stations, ctx);
      reportTimetable(stations, results);
      return results;
    } };
  }

  const api = createRailData({ ...options, username, password, store });
  const boards = new Map<string, Board>();
  const running = new Map<string, Promise<Board>>();
  const loaded = new Map<string, Promise<void>>();
  /** Boards asked for and not back yet. A station stays in `running` for longer, until its board is saved. */
  let reading = 0;
  const demand = createDemand();

  /** The last board, if it is recent enough to be called live. */
  function usable(code: string, now: number): Board | undefined {
    const last = boards.get(code);
    // Slightly negative ages come from requests that overlap; more than that is a wrong clock.
    return last && now - last.at <= MAX_AGE && now - last.at >= -60 ? last : undefined;
  }

  /** Brings back a station's last board after the object has slept. Without it, only that is lost. */
  async function loadBoard(code: string) {
    const saved = await api.boards.load(code);
    // A new one may have come while storage was slow.
    if (!boards.has(code) && isBoard(saved)) boards.set(code, saved);
  }
  /** What was saved about these stations, read once. The rest is read at the same time, as it is needed next. */
  async function wake(codes: Set<string>, now: number) {
    const fresh = [...codes].filter((code) => !loaded.has(code));
    for (const code of fresh) loaded.set(code, loadBoard(code).catch(() => {}));
    await Promise.all([fresh.length > 0 && api.wake(now), ...[...codes].map((code) => loaded.get(code))]);
  }

  /** Remembers cancelled and departed trains, so a later fallback does not list them as coming. */
  function remember(code: string, rows: BoardRow[], now: number) {
    for (const { train, state: status, scheduledAt, route, destination } of rows) {
      if (!train) continue;
      let entry = api.gone.of(train).find((g) => sameRun(g, train, scheduledAt));
      if (!entry) {
        if (status === "running") continue;
        // Stations read a moment earlier may have said that it runs.
        const ran = [...boards].filter(([c, board]) => c !== code && now - board.at <= STILL_RUNNING && board.rows.some((row) =>
          row.state === "running" && row.train === train && Math.abs(row.scheduledAt - scheduledAt) < SAME_RUN));
        api.gone.add((entry = {
          train, at: scheduledAt, route, destination, cancelled: {}, departed: [],
          running: Object.fromEntries(ran.map(([c, board]) => [c, board.at])), repeated: {},
        }));
      }
      // A station's own last report holds there, since a train can be cancelled for part of its route.
      if (status === "cancelled") {
        const before = entry.repeated[code];
        entry.repeated[code] = now;
        if (entry.cancelled[code] === scheduledAt) {
          // Saved once, as it then counts without a time limit.
          if (outlasts(entry, now) && !outlasts(entry, before)) api.gone.changed(train, now);
          else api.gone.repeated(code, now);
          continue;
        }
        if (entry.cancelled[code] === undefined) delete entry.withdrawnAt;
        entry.cancelled[code] = scheduledAt;
      } else {
        const known = status === "running" ? entry.running[code] : entry.departed.includes(code) ? now : undefined;
        if (status === "running") entry.running[code] = now;
        if (known !== undefined) {
          if (status === "running") api.gone.repeated(code, now);
          continue;
        }
        if (entry.cancelled[code] !== undefined) {
          delete entry.cancelled[code];
          delete entry.repeated[code];
          entry.withdrawnAt = now;
        }
      }
      if (status !== "running") delete entry.running[code];
      entry.departed = entry.departed.filter((c) => c !== code);
      if (status === "departed") entry.departed.push(code);
      api.gone.changed(train, now);
    }
  }

  async function refresh(code: string, ctx: ProviderContext): Promise<Board> {
    reading++;
    try {
      const rows = await api.call("getTrainSchedule19Rec", code, { station: code, line: "" }, ctx, (body) => parseBoard(body, code, ctx.now));
      const board = { at: ctx.now, rows };
      remember(code, rows, ctx.now);
      boards.set(code, board);
      return board;
    } finally {
      reading--; // before waiting for anything
      // Boards that are read together are saved together. The board is good even if this fails, but after a restart the
      // fallback would not know.
      const board = boards.get(code);
      await Promise.all([
        api.gone.save(ctx.now, reading === 0),
        board?.at === ctx.now && api.boards.save(code, board),
      ]).catch(() => report("store_failed", code));
    }
  }

  async function getBoard(code: string, ctx: ProviderContext, mayRefresh: boolean): Promise<Board | undefined> {
    const { now } = ctx;
    const last = usable(code, now);
    if (last && (now - last.at < MIN_REFRESH || !mayRefresh)) return last;
    const { bank, rate, hasSpare } = await api.plan(code, now);
    // As many stations as can be kept live, the most wanted first. The rest get the timetable.
    const rank = demand.rank(code, now);
    const most = Math.max(1, Math.floor(rate * MAX_AGE));
    // Beyond what one client may ask for: only from calls that nobody else needs, and not before the board is too old.
    const isExtra = !demand.wanted(code);
    if (isExtra && last) return last;
    if (isExtra && !hasSpare(demand.active())) throw new RailDataError("quota_spent");
    if (last && now - last.at < Math.min(demand.active(), most) / rate) return last;
    if (!isExtra && (rank >= most || bank <= Math.min(RESERVE, rank * PER_RANK))) throw new RailDataError("quota_spent");
    for (;;) {
      const other = running.get(code);
      if (!other) break;
      try {
        return await other;
      } catch (error) {
        // That rider had no calls left, or theirs could not be counted. That says nothing about this one.
        if (!(error instanceof RailDataError && error.refused && error.problem !== "quota_spent")) throw error;
      }
    }
    const job = refresh(code, ctx).finally(() => running.delete(code));
    running.set(code, job);
    return await job;
  }

  /** At most three of the boards that could wait are refreshed, the oldest first. */
  function chooseRefreshes(codes: Set<string>, now: number): Set<string> {
    const waiting = [...codes].filter((code) => usable(code, now)).sort((a, b) => boards.get(a)!.at - boards.get(b)!.at);
    const later = new Set(waiting.slice(AT_ONCE));
    return new Set([...codes].filter((code) => !later.has(code)));
  }

  async function departuresAt(stations: readonly Station[], ctx: ProviderContext): Promise<StationResult[]> {
    const { now } = ctx;
    const started = performance.now();
    const codes = new Set(stations.map(codeOf).filter((c) => c !== undefined));
    if (Number.isFinite(now)) for (const code of codes) demand.add(code, now, ctx.client);
    if (Number.isFinite(now)) await within(wake(codes, now), deadlineMs * 0.3, "too_slow").catch(() => {}); // it carries on
    const refreshing = chooseRefreshes(codes, now);
    const limit = Math.max(1, deadlineMs * 0.6 - (performance.now() - started));
    const found = await Promise.all(stations.map(async (s) => {
      const code = codeOf(s);
      if (!code) return { board: undefined, live: [] };
      // The limit covers storage as well. A slow refresh carries on for the next rider.
      const board = await within(getBoard(code, ctx, refreshing.has(code)), limit, "too_slow").catch((error) => {
        report(error instanceof RailDataError ? error.problem : "malformed", code);
        return usable(code, now);
      });
      return { board, live: board ? departures(board, now) : [] };
    }));

    // A board holds 19 trains, about half an hour at a busy station. The timetable carries on from its last one.
    const boardOf = new Map(stations.map((s, i) => [s, found[i].board]));
    const cancelledAt = new Map<string, GoneTrain[]>();
    const fate = (station: Station, train: string, { route, destination, departsAt }: Departure): Fate => {
      // The board has the last word on the trains it lists and the time it covers.
      const rows = boardOf.get(station)?.rows ?? [];
      const own = rows.find((row) => row.train === train && Math.abs(row.scheduledAt - departsAt) < SAME_RUN);
      if (own && !own.listed) return "cancelled"; // reported without a readable time
      // The board can end between two trains of the same minute, so in its last minute only a train like this one covers it.
      const minute = Math.floor(departsAt / 60);
      if (own || rows.some((row) => row.listed && (Math.floor(row.scheduledAt / 60) > minute || (Math.floor(row.scheduledAt / 60) === minute
        && mayBeSameLine(row.route, route) && mayBeSamePlace(row.destination, destination))))) return "departed";
      const code = codeOf(station) ?? "";
      const known = api.gone.of(train).filter((g) => sameRun(g, train, departsAt));
      if (known.some((g) => g.departed.includes(code))) return "departed";
      if (known.some((g) => g.cancelled[code] !== undefined || (isCancelledElsewhere(g, now) && !((g.running[code] ?? -Infinity) >= now - STILL_RUNNING)))) return "cancelled";
      // After midnight the feed and the timetable can use different numbers, so the place and time also count.
      let here = cancelledAt.get(code);
      if (!here) cancelledAt.set(code, (here = api.gone.cancelledAt(code)));
      const same = here.some((g) => Math.abs(g.cancelled[code] - departsAt) < 60
        && mayBeSameLine(g.route, route) && mayBeSamePlace(g.destination, destination));
      return same ? "cancelled" : undefined;
    };
    const left = Math.max(1, deadlineMs - (performance.now() - started));
    const scheduled = await within(timetable.lookup(stations, ctx, fate), left, "too_slow").catch((): StationResult[] => []);
    reportTimetable(stations, scheduled);
    return stations.map((s, i) => {
      const { board, live } = found[i];
      const rest = scheduled[i] ?? failure(s, "upstream_unavailable");
      // An empty board says nothing by itself.
      if (!board || board.rows.length === 0) return rest;
      // Without the timetable, nothing is known after the board's last train.
      if (rest.status !== "ok") return { stationId: s.id, status: "ok", feedUpdatedAt: board.at, departures: live, incomplete: true };
      return { ...rest, feedUpdatedAt: board.at, departures: [...live, ...rest.departures].sort((a, b) => a.departsAt - b.departsAt) };
    });
  }

  return { system: "njt", departures: departuresAt };
}
