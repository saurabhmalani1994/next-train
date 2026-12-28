/** Turns a getTrainSchedule19Rec answer into rows. Everything here is unverified against a real answer, see README. */
import { njtLine, riderName } from "./lines.ts";
import { parseFeedTime } from "./time.ts";
import { isObject, trainNumber } from "./timetable.ts";

export interface BoardRow {
  train: string;
  scheduledAt: number;
  /** Seconds, never negative: trains do not leave early. */
  delay: number;
  state: "running" | "cancelled" | "departed";
  /** False for a cancellation too damaged to show; it is still matched to the timetable. */
  listed: boolean;
  route: string;
  color?: string;
  textColor?: string;
  destination: string;
  track?: string;
}

export const MAX_DELAY = 12 * 3600;

const isText = (x: unknown) => typeof x === "string";
/** Whether something read from storage is a row as `parseBoard` gives it. */
export const isRow = (x: unknown): x is BoardRow => isObject(x) && isText(x.train) && Number.isFinite(x.scheduledAt) && Number.isFinite(x.delay)
  && ["running", "cancelled", "departed"].includes(x.state as string) && typeof x.listed === "boolean" && isText(x.route) && isText(x.destination)
  && [x.color, x.textColor, x.track].every((y) => y === undefined || isText(y));
/** "in 7 Min" is whole minutes, counted from when the board was made. */
const STATUS_MARGIN = 120;
/** The feed promises 19. */
const MAX_ROWS = 100;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const text = (x: unknown) => (typeof x === "string" || typeof x === "number" ? String(x).trim() : "");

/** Plain text for display. It may contain "<": the web app must not insert it as HTML. */
function displayName(raw: unknown, length: number): string {
  return text(raw).slice(0, 500)
    .replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|([a-z]+));?/gi, (all, dec, hex, name) =>
      name ? ENTITIES[name.toLowerCase()] ?? all : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16)))
    .replace(/[\p{C}\u2708\ufe0f]/gu, " ") // the aeroplane marks trains that call at Newark Airport
    .replace(/\s*-\s*SEC\b/i, "") // "via Secaucus"
    .replace(/\s+/g, " ").trim().slice(0, length);
}

/**
 * A client library translates these values to different platform numbers, citing the official appendix.
 * A wrong platform is worse than none, so they are left out until checked with a key.
 */
const DOUBTFUL_TRACKS: Record<string, RegExp> = { TS: /^[1-4]$/, NA: /^0$/, MP: /^2$/, UV: /^B$/i };

function trackName(raw: unknown, code: string): string | undefined {
  const track = text(raw);
  // "Si" is the start of "Single": the station has one track, and that is not its name.
  if (!/^[a-z0-9]{1,3}( \d{1,2})?$/i.test(track) || /^si/i.test(track) || DOUBTFUL_TRACKS[code]?.test(track)) return undefined;
  return track.toUpperCase();
}

/** Undefined when the row cannot be read. */
function parseRow(item: unknown, code: string, now: number): BoardRow | undefined {
  if (!isObject(item)) return undefined;
  const status = text(item.STATUS);
  const cancelled = /cancel|annul/i.test(status);
  const train = /^[a-z0-9-]{1,12}$/i.test(text(item.TRAIN_ID)) ? trainNumber(text(item.TRAIN_ID)) : "";
  const late = text(item.SEC_LATE);
  let delay = late === "" ? 0 : /^-?\d{1,6}$/.test(late) ? Math.max(0, Number(late)) : NaN;
  let scheduledAt = parseFeedTime(item.SCHED_DEP_DATE, now, delay || 0);
  if (scheduledAt !== undefined && Math.abs(scheduledAt - now) > 36 * 3600) scheduledAt = undefined;
  // A cancellation is worth keeping even when its time is unreadable.
  const listed = scheduledAt !== undefined;
  if (scheduledAt === undefined && cancelled && train) scheduledAt = now;
  // What the board tells riders wins over the delay field when they disagree.
  const minutes = /^in\s+(\d{1,3})\s*min/i.exec(status)?.[1];
  if (minutes && scheduledAt !== undefined) {
    const expected = now + Number(minutes) * 60;
    // Trains do not leave early, so in the repeated hour when clocks go back this was the first of the two.
    if (scheduledAt > expected + STATUS_MARGIN) scheduledAt = parseFeedTime(item.SCHED_DEP_DATE, now, Infinity) ?? scheduledAt;
    if (!(Math.abs(scheduledAt + delay - expected) <= STATUS_MARGIN)) delay = Math.max(0, expected - scheduledAt);
  }
  const destination = riderName(displayName(item.DESTINATION, 60));
  if (scheduledAt === undefined || !Number.isFinite(delay) || delay > MAX_DELAY) return undefined;
  if (!destination && !cancelled) return undefined;

  const known = [item.LINECODE, item.LINEABBREVIATION].map((x) => njtLine(text(x))).find(Boolean);
  const track = trackName(item.TRACK, code);
  return {
    train, scheduledAt, destination,
    listed: listed && destination !== "",
    delay,
    state: cancelled ? "cancelled" : /^departed/i.test(status) ? "departed" : "running",
    route: known?.badge ?? (displayName(text(item.LINEABBREVIATION) || item.LINE, 24) || "NJT"),
    ...(known ? { color: known.color, textColor: known.textColor } : {}),
    ...(track ? { track } : {}),
  };
}

/** Amtrak and SEPTA trains share some boards, but NJ Transit tickets are not valid on them. */
const isOtherOperator = (item: unknown) => isObject(item)
  && (/^(AM|SP)$/i.test(text(item.LINECODE)) || /amtrak|septa/i.test(text(item.LINE)));

/** One train under two numbers: no line sends two to the same place in the same minute. */
export const isTwin = (a: BoardRow, b: BoardRow) =>
  a.scheduledAt === b.scheduledAt && a.route === b.route && a.destination === b.destination;

/** Throws when the answer is not a board for this station, or most of it is unreadable. */
export function parseBoard(body: unknown, code: string, now: number): BoardRow[] {
  if (!isObject(body) || text(body.STATION_2CHAR).toUpperCase() !== code || !Array.isArray(body.ITEMS)
    || body.ITEMS.length > MAX_ROWS) {
    throw new Error("Board is malformed");
  }
  const items = body.ITEMS.filter((item) => !isOtherOperator(item));
  const rows = items.map((item) => parseRow(item, code, now)).filter((row) => row !== undefined);
  if (rows.length * 2 < items.length) throw new Error("Board is mostly unreadable");
  // Trains leave a board when they go, so one full of trains long gone has stopped being updated.
  const running = rows.filter((row) => row.state === "running");
  if (running.length >= 5 && running.every((row) => row.scheduledAt + row.delay < now - 900)) throw new Error("Board is frozen");
  // One train is sometimes listed under two numbers. If it runs under one, it is not cancelled under the other.
  return rows.map((row) => {
    const twin = row.state === "cancelled" && running.find((other) => isTwin(other, row));
    return twin ? { ...twin, train: row.train } : row;
  });
}
