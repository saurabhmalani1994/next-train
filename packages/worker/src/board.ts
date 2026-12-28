/** One station's times ready made, for a widget or a notification: /v1/board in the README. Made with the app's own code, so that both show the same. */
import type { Departure, Station, StationResult, System } from "@train-time/shared";
import { badgeColors } from "@train-time/web/src/badges.ts";
import { groupPlaces } from "@train-time/web/src/places.ts";
import { dataTime, isTimetable, placeView, STALE_SECONDS, type Board as AppBoard, type Row, type StationBoard } from "@train-time/web/src/model.ts";

export const BOARD_PATH = "/v1/board";
const MAX_ROWS = 12;
const MAX_BYTES = 8192;
/** Android renews a widget every half hour, or later while the phone sleeps. So a row has the trains of an hour, but at least three. */
const TIMES_SECONDS = 3600;
const MIN_TIMES = 3;
const MAX_TIMES = 12;
const MAX_CANCELLED = 2;
/** Texts come from feeds. Longer ones would make the answer larger than a widget may have to read. */
const MAX_TEXT = 60;

export interface BoardTime {
  at: number;
  live: boolean;
  state?: "cancelled" | "delayed";
  /** Of this train alone: a widget shows the answer for a while, and then the next one leads. */
  track?: string;
  load?: Departure["load"];
}
export interface BoardRow {
  system: System;
  line: string;
  color?: string;
  textColor?: string;
  to: string;
  direction?: string;
  /** The part of a large station where it leaves, such as "Upper Level". */
  from?: string;
  /** The live times of this row are old, while others may not be. */
  old?: true;
  times: BoardTime[];
}
export interface StationBoardAnswer {
  v: 1;
  /** The server's time in Unix seconds, as are all times. */
  at: number;
  status: "ok" | "partly" | "old" | "unavailable" | "unsupported" | "unknown";
  dataAt?: number;
  oldAt?: number;
  missing?: string[];
  otherLines?: true;
  /** The last running time ahead of the row that runs out first. */
  until?: number;
  coveredUntil?: number;
  more?: true;
  rows: BoardRow[];
}

/** What was found out about a station, and how. */
export interface Found {
  station: Station;
  result: StationResult;
  /** Its system has no live times on this server, only the timetable. */
  timetableOnly?: boolean;
  /** Unix seconds: when this server got the data, if it is a copy that was kept. */
  receivedAt?: number;
}

const short = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);
const some = <T extends object>(fields: T): Partial<T> => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== false)) as Partial<T>;

function times(row: Row, now: number): BoardTime[] {
  const running = (row.cancelled ? [] : [row, ...row.later]).filter((d, i) => i < MIN_TIMES || d.departsAt <= now + TIMES_SECONDS);
  const cancelled = row.dropped.slice(0, MAX_CANCELLED);
  const shown = [...running, ...cancelled].sort((a, b) => a.departsAt - b.departsAt).slice(0, MAX_TIMES);
  return shown.map((d) => ({
    at: d.departsAt, live: d.source === "live",
    ...(d.cancelled ? { state: "cancelled" as const } : d.overdue && { state: "delayed" as const }),
    ...some({ track: d.track && short(d.track), load: d.load }),
  }));
}

function toRow(system: System, row: Row, now: number): BoardRow {
  const badge = badgeColors(system, row.route, row.color, row.textColor);
  return {
    system, line: short(row.route), ...(badge && { color: badge.bg, textColor: badge.fg }), to: short(row.destination),
    ...some({ direction: row.direction && short(row.direction), from: row.at && short(row.at), old: (row.old && row.source === "live") || undefined }),
    times: times(row, now),
  } as BoardRow;
}

/** The name that the app gives this place, or undefined if the Worker does not know its stations' names. */
function placeName(found: readonly Found[]): string | undefined {
  const hasName = ({ station: { id, name } }: Found) => name !== "" && name !== id;
  if (!found.every((f) => f.result.status === "error" || hasName(f))) return undefined;
  const places = groupPlaces(found.filter(hasName).map(({ station }) => station));
  return places.length === 1 ? places[0]!.name : undefined;
}

/** The soonest rows, but with the first of every direction among them. */
function choose(rows: Row[]): Row[] {
  const first = new Map<string, Row>();
  for (const row of rows) if (!row.cancelled && !first.has(row.direction ?? "")) first.set(row.direction ?? "", row);
  const wanted = new Set([...first.values()].slice(0, MAX_ROWS));
  for (const row of rows) if (wanted.size < MAX_ROWS) wanted.add(row);
  return rows.filter((row) => wanted.has(row));
}

/** `direction` leaves only the rows with that one, by the name in this answer. */
export function makeBoard(found: readonly Found[], now: number, direction?: string): StationBoardAnswer {
  const errors = found.flatMap(({ result }) => (result.status === "error" ? result.error : []));
  const isUseless = ({ result }: Found) => result.status === "info" || (result.status === "error" && result.error !== "upstream_unavailable");
  if (errors.length === found.length || found.every(isUseless)) {
    const status = errors.includes("upstream_unavailable") ? "unavailable" : found.every(({ result }) => result.status === "error" && result.error === "unknown_station") ? "unknown" : "unsupported";
    return { v: 1, at: now, status, rows: [] };
  }

  const missing = new Set<string>();
  for (const { station, result } of found) {
    if (result.status === "error" && result.error === "upstream_unavailable") for (const name of station.routes.length ? station.routes : [station.system]) missing.add(name);
    else if (result.status === "ok") for (const route of result.missingRoutes ?? []) missing.add(route);
  }

  // Each system by itself, as the app does with a place that several share.
  const place = placeName(found);
  const systems = [...new Set(found.map(({ station }) => station.system))];
  const rows: { system: System; row: Row }[] = [];
  let isOld = false;
  // Also if one of the stations no longer exists or is not set up.
  let isPartly = missing.size > 0 || errors.length > 0;
  let dataAt: number | undefined;
  let oldAt: number | undefined;
  let coveredUntil: number | undefined;
  for (const system of systems) {
    const own = found.filter(({ station, result }) => station.system === system && result.status === "ok");
    if (!own.length) continue;
    const board: AppBoard = {};
    for (const { station, result, timetableOnly, receivedAt } of own) {
      const last: StationBoard["last"] = { result: result as Exclude<StationResult, { status: "error" }>, fetchedAt: now, ...some({ timetableOnly, receivedAt }) };
      board[station.id] = { last };
      if (isTimetable(last!.result, system, timetableOnly)) continue;
      const time = dataTime(last!, system);
      dataAt = Math.min(dataAt ?? Infinity, time);
      oldAt = Math.min(oldAt ?? Infinity, time + STALE_SECONDS[system]);
    }
    const { id, name } = own[0]!.station;
    // With one name for all, no row says which part it leaves from.
    const stations = own.map(({ station }) => (place ? station : { ...station, name }));
    const view = placeView({ id, system, name: place ?? name, lat: 0, lon: 0, routes: [], stations }, board, now, MAX_TIMES - 1);
    isOld ||= view.old;
    isPartly ||= view.incomplete;
    if (view.coveredUntil !== undefined) coveredUntil = Math.min(coveredUntil ?? Infinity, view.coveredUntil);
    for (const group of view.groups) for (const row of group.rows) if (direction === undefined || group.direction === direction) rows.push({ system, row });
  }

  // In a fixed order at equal times, so that a widget does not jump.
  const nameOf = ({ system, row }: (typeof rows)[number]) => `${system}|${row.route}|${row.destination}|${row.direction ?? ""}`;
  rows.sort((a, b) => a.row.departsAt - b.row.departsAt || (nameOf(a) < nameOf(b) ? -1 : 1));
  const chosen = new Set(choose(rows.map(({ row }) => row)));
  const answer = {
    v: 1, at: now, status: isOld ? "old" : isPartly ? "partly" : "ok",
    ...some({
      dataAt, oldAt, missing: missing.size ? [...missing].sort().slice(0, 20).map(short) : undefined,
      otherLines: found.some(({ result }) => result.status === "ok" && result.uncheckedRoutes?.length) || undefined, coveredUntil, more: rows.length > chosen.size || undefined,
    }),
    rows: rows.filter(({ row }) => chosen.has(row)).map(({ system, row }) => toRow(system, row, now)),
  } as StationBoardAnswer;
  // Only with unusually long names. The first train of a direction stays while there is another row to leave out.
  while (answer.rows.length > 1 && new TextEncoder().encode(JSON.stringify(answer)).length > MAX_BYTES) {
    const isSecond = (row: BoardRow, i: number) => answer.rows.findIndex((other) => other.direction === row.direction) < i;
    const at = answer.rows.findLastIndex(isSecond);
    answer.rows.splice(at < 0 ? -1 : at, 1);
    answer.more = true;
  }
  // Nothing is promised for a row of which only a late or a cancelled train is known.
  const ends = answer.rows.flatMap(({ times }) => times.findLast(({ at, state }) => state !== "cancelled" && at >= now)?.at ?? []);
  if (ends.length) answer.until = Math.min(...ends);
  return answer;
}

/** Whether this can be the name of a direction. */
export const isDirection = (text: string) => text.length > 0 && text.length <= MAX_TEXT;
