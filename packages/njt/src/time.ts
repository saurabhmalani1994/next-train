const format = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

/** Offsets only change on the hour, and the formatter is slow, so each hour is worked out once. */
const offsets = new Map<number, number>();

/** The New York clock reading at a moment, as if it were UTC (Unix seconds). */
function clock(unix: number): number {
  const hour = Math.floor(unix / 3600);
  let offset = offsets.get(hour);
  if (offset === undefined) {
    const p = Object.fromEntries(format.formatToParts(hour * 3_600_000).map((x) => [x.type, Number(x.value)]));
    offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - hour * 3600;
    if (offsets.size > 500) offsets.clear();
    offsets.set(hour, offset);
  }
  return unix + offset;
}

/** YYYYMMDD in New York. */
export const newYorkDate = (unix: number) => new Date(clock(unix) * 1000).toISOString().slice(0, 10).replaceAll("-", "");

/** Hours since midnight on the New York clock, with fractions. */
export const newYorkHour = (unix: number) => (clock(unix) % 86_400) / 3600;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * Reads the feed's "01-Dec-2026 03:52:30 PM" (New York time) as Unix seconds, or undefined if it is not that.
 * In the repeated hour when clocks go back, picks the first reading that, with its delay, is not already well past.
 */
export function parseFeedTime(text: unknown, now: number, delay = 0): number | undefined {
  const m = typeof text === "string" ? /^\s*(\d{1,2})-([a-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])m\s*$/i.exec(text) : null;
  if (!m) return undefined;
  const [day, month, year] = [Number(m[1]), MONTHS.indexOf(m[2].toLowerCase()), Number(m[3])];
  const [hour, minute, second] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (month < 0 || hour < 1 || hour > 12 || minute > 59 || second > 59) return undefined;
  const wall = Date.UTC(year, month, day, (hour % 12) + (m[7].toLowerCase() === "p" ? 12 : 0), minute, second) / 1000;
  if (new Date(wall * 1000).getUTCDate() !== day) return undefined; // e.g. 31 February
  const readings = [wall + 4 * 3600, wall + 5 * 3600].filter((unix) => clock(unix) === wall);
  // No reading: the hour skipped when clocks go forward. Count it from standard time.
  return readings.find((unix) => unix + delay >= now - 900) ?? readings.at(-1) ?? wall + 5 * 3600;
}
