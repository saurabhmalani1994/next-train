/** Days on which only some lines run a weekend's timetable, which is probably a mistake in an agency's file. */
import { addDays, weekday } from "../src/time.ts";
import { isHoliday, type Network } from "./pack.ts";

type Days = Pick<Network, "trips" | "dates">;

const isWeekend = (date: string) => weekday(date) === 0 || weekday(date) === 6;
/** The days up to a week before and after. */
const around = (date: string) => [-7, -6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6, 7].map((n) => addDays(date, n));

/** The most frequent one: a single odd day nearby must not count as usual. */
function mostFrequent(values: string[]): string | undefined {
  const count = (value: string) => values.filter((v) => v === value).length;
  return values.reduce<string | undefined>((best, v) => (best === undefined || count(v) > count(best) ? v : best), undefined);
}

/** For a line and a date, the services it runs, as one text. */
function servicesByLine({ trips, dates }: Days): Map<string, (date: string) => string> {
  const services = new Map<string, Set<string>>();
  for (const t of trips) services.set(t.route, (services.get(t.route) ?? new Set()).add(t.service));
  return new Map([...services].map(([line, all]) => [line, (date) => [...all].filter((s) => dates.get(s)?.has(date)).sort().join()]));
}

/** The usual weekdays nearby. */
const weekdaysNear = (date: string, all: ReadonlySet<string>) => around(date).filter((d) => all.has(d) && !isWeekend(d) && !isHoliday(d));
const allDates = ({ dates }: Days) => new Set([...dates.values()].flatMap((d) => [...d]));

/** The weekdays on which some lines run as on a weekend nearby, and others as on a usual weekday. */
export function partHolidays(network: Days, from: string): { date: string; weekend: string[]; usual: string[] }[] {
  const lines = servicesByLine(network);
  const all = allDates(network);
  const found = [];
  for (const date of [...all].filter((d) => d >= from && !isWeekend(d)).sort()) {
    const weekends = around(date).filter((d) => all.has(d) && isWeekend(d));
    const weekdays = weekdaysNear(date, all);
    const those = (test: (services: (date: string) => string) => boolean) => [...lines].filter(([, s]) => test(s)).map(([line]) => line).sort();
    const asWeekend = those((s) => weekends.some((d) => s(d) === s(date)));
    const asUsual = those((s) => mostFrequent(weekdays.map(s)) === s(date));
    // A line that runs the same every day says nothing.
    const [weekend, usual] = [asWeekend.filter((line) => !asUsual.includes(line)), asUsual.filter((line) => !asWeekend.includes(line))];
    if (weekend.length && usual.length) found.push({ date, weekend, usual });
  }
  return found;
}

/**
 * The holidays from Monday to Friday on which some lines have trains of a usual weekday, if only in one direction or besides others, and
 * other lines have none. Trains that also run at weekends say nothing.
 */
export function mixedHolidays(network: Days, from: string): { date: string; usual: string[]; other: string[] }[] {
  const lines = servicesByLine(network);
  const all = allDates(network);
  const found = [];
  for (const date of [...all].filter((d) => d >= from && !isWeekend(d) && isHoliday(d)).sort()) {
    const weekends = around(date).filter(isWeekend);
    const usual: string[] = [];
    const other: string[] = [];
    for (const [line, services] of lines) {
      const list = (d: string) => services(d).split(",").filter(Boolean);
      const atWeekends = new Set(weekends.flatMap(list));
      const ofWeekdays = (mostFrequent(weekdaysNear(date, all).map(services)) ?? "").split(",").filter((s) => s && !atWeekends.has(s));
      if (ofWeekdays.length) (list(date).some((s) => ofWeekdays.includes(s)) ? usual : other).push(line);
    }
    if (usual.length && other.length) found.push({ date, usual: usual.sort(), other: other.sort() });
  }
  return found;
}

/**
 * BART's file of August 2026 leaves the line to Oakland Airport out of its holidays: on New Year's Day it has a usual weekday's trains, from 5 am.
 * BART's holiday page gives one service for the whole of BART, on that day Sunday's, from 8 am. So on a known holiday on which all other
 * lines run as on a Saturday or Sunday nearby, this line does too. Changes `dates`, and nothing where the file is right or the case is not clear.
 */
export function correctAirportLine(network: { trips: Days["trips"]; dates: Map<string, Set<string>> }, line: string): void {
  const services = servicesByLine(network);
  const own = services.get(line);
  const others = [...services].filter(([name]) => name !== line).map(([, s]) => s);
  for (const { date, usual } of partHolidays(network, "00000000")) {
    if (!own || !isHoliday(date) || usual.join() !== line) continue;
    const same = around(date).filter((d) => isWeekend(d) && others.every((s) => s(d) === s(date))).map(own);
    if (!same[0] || new Set(same).size !== 1) continue;
    for (const service of own(date).split(",")) network.dates.get(service)!.delete(date);
    for (const service of same[0].split(",")) network.dates.get(service)!.add(date);
  }
}
