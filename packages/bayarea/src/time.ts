const DAY = 86_400;
const pacific = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
});

function parts(unix: number) {
  const p = Object.fromEntries(pacific.formatToParts(unix * 1000).map((x) => [x.type, x.value]));
  return { date: `${p.year}${p.month}${p.day}`, hour: Number(p.hour) };
}

/** YYYYMMDD in San Francisco. */
export const pacificDate = (unix: number) => parts(unix).date;

export const utcDay = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)) / 1000;

export const addDays = (date: string, days: number) =>
  new Date((utcDay(date) + days * DAY) * 1000).toISOString().slice(0, 10).replaceAll("-", "");

/** 0 is Sunday. */
export const weekday = (date: string) => new Date(utcDay(date) * 1000).getUTCDay();

/**
 * Unix time that GTFS times on this service date count from: local noon minus 12 hours. That is local midnight
 * except on the two days when the clocks change.
 */
export function serviceDayStart(date: string): number {
  const guess = utcDay(date) + 20 * 3600; // noon standard time, 13:00 daylight time
  return guess - (parts(guess).hour - 12) * 3600 - 12 * 3600;
}
