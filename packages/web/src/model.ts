/** Countdown, staleness and grouping of departures. Pure functions of data and time. */
import { REGION_TIME_ZONE, type Departure, type LineInfo, type Region, type Station, type StationId, type StationResult, type System } from "@train-time/shared";
import { partName, type Place } from "./places.ts";

/** Arrival times ("ok") or, where the operator publishes none, line details ("info"). */
export type DataResult = Exclude<StationResult, { status: "error" }>;

/** Why the newest attempt for a station did not give data. */
export type FetchProblem = "offline" | "timeout" | "unreachable" | "upstream_unavailable" | "unknown_station" | "not_configured" | "clock";

export interface StationBoard {
  /** Last successful result. Kept when later attempts fail. */
  last?: {
    result: DataResult;
    /** Unix seconds on this phone. */
    fetchedAt: number;
    /** Read back from storage, not fetched since the app opened. */
    restored?: boolean;
    /** From the timetable on the phone: delays and cancellations are not known. */
    timetableOnly?: boolean;
    /** Rows found only by the wider second look (reroutes). They go last, so nothing being read moves. */
    late?: string[];
    /** Unix seconds: the oldest data a kept rerouted train on show was found in. */
    keptAt?: number;
    /** The feed reached the server more than a minute after it was written. */
    delayed?: boolean;
    /** Unix seconds, by our server's clock: when it got the feed. */
    receivedAt?: number;
    /** The times before these were old, so these must be clearly newer to count as live. */
    wasOld?: boolean;
  };
  error?: FetchProblem;
  /** A first automatic refresh failed: the times keep their normal age limit. */
  quiet?: boolean;
}

export type Board = Partial<Record<StationId, StationBoard>>;

/**
 * Data older than this is old. PATH's feed is already one to two minutes old when published; line
 * information changes every ten minutes or so.
 */
export const STALE_SECONDS: Record<System, number> = { subway: 120, path: 300, njt: 300, sgbus: 120, sgrail: 600, bart: 120, muni: 300, caltrain: 300 };
/** A train stays listed this long after its departure time. A late bus stays for a minute. */
export const GONE_SECONDS: Record<System, number> = { subway: 60, path: 30, njt: 30, sgbus: 60, sgrail: 30, bart: 30, muni: 30, caltrain: 30 };
/** How long an overdue train survives in data that is no longer being refreshed. */
const OVERDUE_KEEP_SECONDS = 3600;
/** Most trains past their predicted time are only seconds over: they read "Now" this long before "Delayed". */
export const OVERDUE_GRACE_SECONDS = 60;
/** Departures further off than this are not "coming up". */
export const HORIZON_SECONDS = 24 * 3600;
/** How many later departures a row names. */
export const LATER = 2;

/** One line to one destination: its next departure, and the ones after. */
export interface Row extends Departure {
  old: boolean;
  later: Departure[];
  /** Cancelled departures of this line to this destination. The row itself is cancelled only if none runs. */
  dropped: Departure[];
  /** Found only by the wider look, so it sits below the rows already on screen. */
  late?: boolean;
  /** Name of the part of a complex this leaves from, when it differs from the place's name. */
  at?: string;
}

export interface DirectionGroup {
  direction: string;
  rows: Row[];
}

export interface PlaceView {
  /** "loading": nothing yet. "failed": nothing to show. "ok": a result, possibly old. */
  status: "loading" | "failed" | "ok";
  groups: DirectionGroup[];
  /** Lines with no published arrival times. Never to be shown as departures. */
  lines: LineInfo[];
  /** True if anything shown is old. */
  old: boolean;
  /** Some of what is shown reached the server late. */
  delayed: boolean;
  /** Unix seconds of the oldest data that says its age: live, not old, and a while behind. */
  liveTime?: number;
  /** When only part is old: the lines that are, and the time of the freshest rest. */
  partlyOld?: { routes: string[]; freshTime: number };
  /** Unix seconds of the oldest data shown. */
  dataTime?: number;
  problem?: FetchProblem;
  /** Routes that should be here but have no data, so the list is incomplete. */
  missingRoutes: string[];
  alertsUnavailable: boolean;
  /** The list may be short of trains, with no particular line known to be affected. */
  incomplete: boolean;
  timetableOnly: boolean;
  /** Set when a timetable ends here: nothing is known after it. */
  coveredUntil?: number;
  hasLive: boolean;
  hasScheduled: boolean;
  /** Nothing is left of what was listed, which is not the same as nothing having been listed. */
  passed: boolean;
  /** A feed is dated well after this phone's time, so its clock is wrong. */
  clockBehind: boolean;
}

/** A feed this far ahead of the clock cannot be explained by ordinary drift. */
const AHEAD_SECONDS = 90;

/** From this age on, live data says how old it is. */
const LATE_AGE_SECONDS = 90;

/** Systems with a published timetable on the phone. */
const TIMETABLED: readonly System[] = ["njt", "bart", "muni", "caltrain"];

/**
 * Nothing live: the published timetable, whose age does not matter. An empty list has no rows to say which it
 * is, so there the source does: `fromPhone` is set on what a timetable on the phone answered.
 */
export function isTimetable(result: DataResult, system: System, fromPhone: boolean | undefined): boolean {
  if (!TIMETABLED.includes(system) || result.status !== "ok") return false;
  return result.departures.length ? !result.departures.some((d) => d.source === "live" || d.cancelled) : !!fromPhone;
}

/**
 * The time a result speaks for: the feed's own age, even when it lists nothing. A timetable (NJ Transit
 * without live data) or fixed line text has no age of its own, so use when we fetched it.
 */
export function dataTime(last: NonNullable<StationBoard["last"]>, system: System): number {
  const { result } = last;
  if (result.status === "info") {
    return result.lines.some((l) => l.alert || l.crowding) ? Math.min(result.updatedAt, last.fetchedAt) : last.fetchedAt;
  }
  return isTimetable(result, system, last.timetableOnly) ? last.fetchedAt : Math.min(result.feedUpdatedAt, last.fetchedAt);
}

/** A fetch this recent is still the current one: times are fetched once a minute. */
const RECENT_FETCH_SECONDS = 75;
/** Once old, data must arrive this much under its limit to be live again. */
const LIVE_AGAIN_SECONDS = 20;

/**
 * Old by how it arrived, or by having aged with no newer fetch. Its age alone would not do: data that
 * arrives near the limit would turn old and live again with every fetch.
 */
export function isOld(entry: StationBoard, now: number, system: System): boolean {
  const { last } = entry;
  // A timetable is no less true when read back or when a later attempt fails.
  if (!last || isTimetable(last.result, system, last.timetableOnly)) return false;
  if ((!!entry.error && !entry.quiet) || last.restored) return true;
  // Both times are our server's where it dates the feed, so the phone's clock does not come into it.
  const arrived =
    last.receivedAt !== undefined && last.result.status === "ok" ? last.receivedAt - last.result.feedUpdatedAt : last.fetchedAt - dataTime(last, system);
  if (arrived >= STALE_SECONDS[system] - (last.wasOld ? LIVE_AGAIN_SECONDS : 0)) return true;
  return now - dataTime(last, system) > STALE_SECONDS[system] && now - last.fetchedAt > RECENT_FETCH_SECONDS;
}

/** Whole minutes until departure; 0 means now. */
export function minutesUntil(departsAt: number, now: number): number {
  return Math.max(0, Math.floor((departsAt - now) / 60));
}

export function ageText(seconds: number): string {
  if (seconds < 10) return "just now";
  if (seconds < 90) return `${Math.floor(seconds / 10) * 10} seconds ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  return hours < 36 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`;
}

const clocks = new Map<Region, Intl.DateTimeFormat>();
export function clockText(unix: number, region: Region): string {
  let format = clocks.get(region);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: REGION_TIME_ZONE[region] });
    clocks.set(region, format);
  }
  // A time never breaks between the digits and AM or PM.
  return format.format(unix * 1000).replace(/\s/g, "\u00a0");
}

/** The weekday of a time that is on a later day and not just past midnight. */
export function otherDay(unix: number, now: number, region: Region): string | undefined {
  if (unix - now < 6 * 3600) return undefined;
  const day = (at: number) => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: REGION_TIME_ZONE[region] }).format(at * 1000);
  return day(unix) === day(now) ? undefined : day(unix);
}

/** The lines the old rows are of; with no train listed, the lines only the old data serves. */
const oldRoutes = (rows: readonly Row[], served: string[]): string[] => {
  const listed = [...new Set(rows.filter((r) => r.old).map((r) => r.route))];
  return listed.length ? listed : served;
};

/** `most` is how many later departures a row names: the Worker gives widgets more than the app shows. */
export function placeView(place: Place, board: Board, now: number, most = LATER): PlaceView {
  const rows: Row[] = [];
  const seen = new Set<string>();
  const missing = new Set<string>();
  const lines = new Map<string, LineInfo>();
  let alertsUnavailable = false;
  let incomplete = false;
  let coveredUntil: number | undefined;
  let problem: FetchProblem | undefined;
  let time: number | undefined;
  let old = false;
  let delayed = false;
  let freshTime: number | undefined;
  let liveTime: number | undefined;
  let answered = 0;
  let pending = 0;

  let timetableOnly = false;
  /** Lines of the stations whose data is old, and of those whose data is not. */
  const oldLines = new Set<string>();
  const freshLines = new Set<string>();
  let passed = false;
  let clockBehind = false;
  const late = new Set<string>();
  /** Directions in the order of the place's stations, north before south. */
  const rank = new Map<string, number>();

  for (const [index, station] of place.stations.entries()) {
    const entry = board[station.id];
    problem ??= entry?.error;
    if (!entry?.last) {
      if (entry?.error) for (const r of station.routes) missing.add(r);
      else pending++;
      continue;
    }
    answered++;
    const stale = isOld(entry, now, station.system);
    old ||= stale;
    for (const r of station.routes) (stale ? oldLines : freshLines).add(r);
    // Live data of any system says its age once it is a while old; a timetable has none to say.
    const last = entry.last.result;
    const live =
      last.status === "info" ||
      (!entry.last.timetableOnly && !isTimetable(last, station.system, entry.last.timetableOnly) && (!last.departures.length || last.departures.some((d) => d.source === "live") || (station.system === "subway" && entry.last.receivedAt !== undefined)));
    // A train kept from an earlier look can be older than the rest, and its age is not to be hidden.
    const oldest = Math.min(dataTime(entry.last, station.system), entry.last.keptAt ?? Infinity);
    const behind = !stale && live && (!!entry.last.delayed || now - oldest >= LATE_AGE_SECONDS);
    delayed ||= behind;
    if (behind) liveTime = Math.min(liveTime ?? Infinity, oldest);
    if (!stale) freshTime = Math.max(freshTime ?? 0, dataTime(entry.last, station.system));
    time = Math.min(time ?? Infinity, dataTime(entry.last, station.system));
    const { result } = entry.last;
    clockBehind ||= (result.status === "info" ? result.updatedAt : result.feedUpdatedAt) - entry.last.fetchedAt > AHEAD_SECONDS;
    if (result.status === "info") {
      alertsUnavailable ||= !!result.alertsUnavailable;
      for (const line of result.lines) lines.set(line.route, line);
      continue;
    }
    timetableOnly ||= !!entry.last.timetableOnly;
    for (const key of entry.last.late ?? []) late.add(key);
    for (const route of result.missingRoutes ?? []) missing.add(route);
    incomplete ||= !!result.incomplete;
    if (result.coveredUntil !== undefined) coveredUntil = Math.min(coveredUntil ?? Infinity, result.coveredUntil);
    for (const d of result.departures) {
      // An overdue train has not left, however late; only long-old data may drop it.
      const gone = d.overdue ? stale && d.departsAt < now - OVERDUE_KEEP_SECONDS : d.departsAt < now - GONE_SECONDS[station.system];
      passed ||= gone;
      if (gone || d.departsAt > now + HORIZON_SECONDS) continue;
      const key = `${d.route}|${d.destination}|${d.direction}|${d.departsAt}|${d.track}|${d.cancelled}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // The provider already names directions as the platform signs do.
      const { direction } = d;
      const order = index * 2 + (isSouth(station, d.route, direction) ? 1 : 0);
      rank.set(direction ?? "", Math.min(rank.get(direction ?? "") ?? Infinity, order));
      const overdue = d.overdue && d.departsAt < now - OVERDUE_GRACE_SECONDS ? (true as const) : undefined;
      rows.push({ ...d, overdue, old: stale, later: [], dropped: [], at: station.name === place.name ? undefined : partName(station.name, place.name) });
    }
  }

  // In the same minute the live train leads: the certain one never hides behind the uncertain one.
  const minute = (d: Departure) => Math.floor((d.departsAt - now) / 60);
  rows.sort((a, b) => minute(a) - minute(b) || Number(a.source !== "live") - Number(b.source !== "live") || a.departsAt - b.departsAt);
  for (const row of rows) row.late = late.has(rowKey(row));
  const groups = directionGroups(rows, most).sort(
    (a, b) => (rank.get(a.direction) ?? 0) - (rank.get(b.direction) ?? 0) || a.direction.localeCompare(b.direction, "en", { numeric: true }),
  );
  if (late.size) for (const g of groups) g.rows.sort((a, b) => Number(a.late) - Number(b.late));
  // A bus rider looks for their number, so rows go by service and do not move.
  if (place.system === "sgbus") for (const g of groups) g.rows.sort((a, b) => a.route.localeCompare(b.route, "en", { numeric: true }));

  return {
    status: answered ? "ok" : pending ? "loading" : "failed",
    partlyOld: old && freshTime !== undefined ? { routes: oldRoutes(rows, [...oldLines].filter((r) => !freshLines.has(r))), freshTime } : undefined,
    groups,
    lines: [...lines.values()].sort((a, b) => a.route.localeCompare(b.route, "en", { numeric: true })),
    old,
    delayed,
    liveTime,
    dataTime: time,
    problem,
    missingRoutes: answered ? [...missing].sort() : [],
    alertsUnavailable,
    incomplete: answered > 0 && incomplete,
    timetableOnly,
    coveredUntil,
    hasLive: rows.some((r) => r.source === "live"),
    hasScheduled: rows.some((r) => r.source === "scheduled"),
    passed: passed && !rows.length,
    clockBehind,
  };
}

/** Where a direction sits on the screen: north before south, whatever the platform signs call them. */
function isSouth(station: Station, route: string, direction: string | undefined): boolean {
  // Also the second of a pair by another name: Muni lists Outbound first.
  return direction === "Southbound" || direction === "Inbound" || (!!direction && direction === (station.routeDirections?.[route] ?? station.directions)?.S);
}

/** One row per line and destination. */
export const rowKey = (d: Departure): string => `${d.route}|${d.destination}`;

function directionGroups(rows: Row[], most: number): DirectionGroup[] {
  const groups = new Map<string, Map<string, Row>>();
  const order = new Map(rows.map((r, i) => [r, i]));
  for (const row of rows) {
    const direction = row.direction || "";
    const lines = groups.get(direction) ?? new Map<string, Row>();
    groups.set(direction, lines);
    const key = rowKey(row);
    const first = lines.get(key);
    if (!first) {
      lines.set(key, row);
      if (row.cancelled) row.dropped.push(row);
    } else if (row.cancelled) first.dropped.push(row);
    // A cancelled train never leads while a later one runs.
    else if (first.cancelled) lines.set(key, Object.assign(row, { dropped: first.dropped }));
    // The later places are for trains that are still to come.
    else if (!row.overdue && first.later.length < most) first.later.push(row);
  }
  return [...groups].map(([direction, lines]) => ({
    direction,
    // By the leading train, in the order given: a later train may have taken over a cancelled one's row.
    rows: [...lines.values()].sort((a, b) => order.get(a)! - order.get(b)!),
  }));
}

/** Rows a rider can catch. */
export const running = (view: PlaceView): Row[] => view.groups.flatMap((g) => g.rows).filter((r) => !r.cancelled);
