/**
 * Checks the files that packages/data makes, independently of its own checks: dist-data, which is committed and
 * must hold nothing of NJ Transit, or with --built dist-built, which is made for publishing and never committed.
 *
 *   node scripts/check-data.ts [--built [--min-days N]] [--previous <older folder of the same kind>]
 *
 * --min-days  fail unless New York Penn has a normal number of trains on each of the next N days
 * --previous  fail if stations, lines or trains fell sharply; also reports whether anything but the build time changed
 * In GitHub Actions it also writes the outputs `days` and `changed`.
 */
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { builtNjtProblem } from "../packages/data/src/built.ts";
import type { NjtIndex, NjtStationFile } from "../packages/data/src/njt-lookup.ts";
import type { StationsFile } from "../packages/shared/src/index.ts";

/** The quietest day in the timetable of December 2026 had 72. */
const MIN_PENN_TRAINS_PER_DAY = 40;
/** Rebuild the file at least this often, so the repo stays active enough for GitHub to keep the schedule running. */
export const MAX_AGE_DAYS = 30;
/** How far each may fall from one build to the next. A larger real fall is accepted by a person, by building by hand. */
const MAX_FALL = { stations: 0.05, stationRoutes: 0.1, trains: 0.1, trainsAtOneStation: 0.5 };
/** Stations with fewer trains a day than this may change more. */
const BUSY_STATION = 5;
const DAY_MS = 86_400_000;

const read = <T>(dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8")) as T;

type Timetables = ReadonlyMap<string, NjtStationFile>;
const isWeekend = (date: string) => [0, 6].includes(new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6))).getUTCDay());
const median = (n: number[]) => n.sort((a, b) => a - b)[n.length >> 1] ?? 0;

/** Trains on the usual weekday and weekend day at each station. Holidays and the length of the timetable do not matter. */
function usualTrains(index: NjtIndex, timetables: Timetables): Map<string, [weekday: number, weekend: number]> {
  const dates = Object.keys(index.dates);
  const kinds = [dates.filter((d) => !isWeekend(d)), dates.filter(isWeekend)];
  return new Map([...timetables].map(([id, file]) => {
    const on = (date: string) => index.dates[date]!.reduce((n, service) => n + (file.services[service]?.length ?? 0), 0);
    return [id, kinds.map((list) => median(list.map(on))) as [number, number]];
  }));
}

function trainFalls(before: Map<string, [number, number]>, after: Map<string, [number, number]>): string[] {
  const problems: string[] = [];
  ["weekday", "weekend day"].forEach((kind, k) => {
    const sum = (m: Map<string, [number, number]>) => [...m.values()].reduce((n, v) => n + v[k]!, 0);
    if (sum(after) < sum(before) * (1 - MAX_FALL.trains)) problems.push(`trains on a ${kind} fell from ${sum(before)} to ${sum(after)}, counted at every station`);
    const fallen = [...before].filter(([id, v]) => v[k]! >= BUSY_STATION && (after.get(id)?.[k] ?? Infinity) < v[k]! * (1 - MAX_FALL.trainsAtOneStation));
    if (fallen.length) problems.push(`trains on a ${kind} more than halved at ${fallen.length} stations: ${fallen.slice(0, 10).map(([id, v]) => `${id} ${v[k]} to ${after.get(id)?.[k] ?? 0}`).join(", ")}`);
  });
  return problems;
}

const COMMITTED = /^(?:stations|stats)\.json$/;
const BUILT = /^(?:stations\.json|njt-stats\.json|njt|njt\/index\.json|njt\/stations|njt\/stations\/\d+\.json)$/;

type Station = StationsFile["stations"][number];
export function stationFalls(before: Station[], after: Station[]): string[] {
  const problems: string[] = [];
  const ids = new Set(after.map((s) => s.id));
  for (const system of new Set(before.map((s) => s.system))) {
    const old = before.filter((s) => s.system === system);
    const gone = old.filter((s) => !ids.has(s.id));
    if (gone.length > old.length * MAX_FALL.stations) problems.push(`${gone.length} of ${old.length} ${system} stations vanished: ${gone.slice(0, 10).map((s) => s.id).join(", ")}`);
    const lines = (list: Station[]) => list.filter((s) => s.system === system).reduce((n, s) => n + s.routes.length, 0);
    if (lines(after) < lines(old) * (1 - MAX_FALL.stationRoutes)) problems.push(`${system} lines at stations fell from ${lines(old)} to ${lines(after)}`);
  }
  return problems;
}

export interface DataReport {
  problems: string[];
  /** Full days after today with a normal service in the timetable. 0 for committed data. */
  days: number;
  changed: boolean;
}

export function checkData(dir: string, options: { now?: Date; built?: boolean; minDays?: number; previous?: string } = {}): DataReport {
  const { now = new Date(), built = false, minDays = 0, previous } = options;
  const problems: string[] = [];
  const { stations } = read<StationsFile>(dir, "stations.json");
  const names = readdirSync(dir, { recursive: true, encoding: "utf8" }).map((name) => name.replaceAll("\\", "/"));
  const strange = names.filter((name) => !(built ? BUILT : COMMITTED).test(name));
  if (strange.length) problems.push(`unexpected files: ${strange.slice(0, 10).join(", ")}`);
  const before = previous ? read<StationsFile>(previous, "stations.json") : undefined;
  if (before) problems.push(...stationFalls(before.stations, stations));
  const njt = stations.filter((s) => s.system === "njt");

  if (!built) {
    if (njt.length) problems.push(`${njt.length} NJ Transit stations are in the committed data`);
    // Compares content without the build time.
    const content = (s: StationsFile) => JSON.stringify({ ...s, generatedAt: "" });
    const changed = !!before && (content(read<StationsFile>(dir, "stations.json")) !== content(before) || now.getTime() - Date.parse(before.generatedAt) > MAX_AGE_DAYS * DAY_MS);
    return { problems, days: 0, changed };
  }

  const index = read<NjtIndex>(dir, "njt/index.json");
  const files = new Set(readdirSync(join(dir, "njt/stations")));
  const timetables = new Map<string, NjtStationFile>();
  for (const s of njt) {
    const name = `${s.id.slice("njt:".length)}.json`;
    if (!files.delete(name)) {
      problems.push(`${s.id} has no timetable file`);
      continue;
    }
    const file = read<NjtStationFile>(dir, `njt/stations/${name}`);
    if (file.build !== index.build) problems.push(`${name} is from another build`);
    if (file.stationId !== s.id) problems.push(`${name} is for ${file.stationId}`);
    timetables.set(s.id, file);
  }
  if (files.size) problems.push(`timetables without a station: ${[...files].join(", ")}`);

  const penn = timetables.get(njt.find((s) => s.name === "New York Penn Station")?.id ?? "");
  const trains = (day: string) => (index.dates[day] ?? []).reduce((n, service) => n + (penn?.services[service]?.length ?? 0), 0);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  const day = (n: number) => new Date(Date.parse(today) + n * DAY_MS).toISOString().slice(0, 10).replaceAll("-", "");
  let days = -1;
  while (trains(day(days + 1)) >= MIN_PENN_TRAINS_PER_DAY) days++;
  if (days < minDays) problems.push(`the NJ Transit timetable is good for ${Math.max(days, 0)} more days, needs ${minDays} (it says it ends ${index.lastDate})`);

  if (before && previous) {
    const old = new Map(before.stations.filter((s) => s.system === "njt").map((s) => [s.id as string, read<NjtStationFile>(previous, `njt/stations/${s.id.slice("njt:".length)}.json`)]));
    problems.push(...trainFalls(usualTrains(read<NjtIndex>(previous, "njt/index.json"), old), usualTrains(index, timetables)));
  }
  return { problems, days: Math.max(days, 0), changed: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const options: { built?: boolean; minDays?: number; previous?: string } = {};
  while (args.length) {
    const name = args.shift()!;
    if (name === "--built") options.built = true;
    else {
      const value = args.shift();
      if (name === "--min-days" && /^\d+$/.test(value ?? "")) options.minDays = Number(value);
      else if (name === "--previous" && value) options.previous = value;
      else throw new Error(`bad argument ${name} ${value ?? ""}`);
    }
  }
  if (options.minDays !== undefined && !options.built) throw new Error("--min-days needs --built: the committed data has no timetable");
  const folder = options.built ? "dist-built" : "dist-data";
  const problem = options.built && builtNjtProblem(fileURLToPath(new URL("../packages/data", import.meta.url)));
  if (problem) {
    console.log(`${process.env.GITHUB_ACTIONS ? "::error::" : "FAIL "}The NJ Transit data cannot be used: ${problem}. Run: npm run build:njt -w @train-time/data`);
    process.exit(1);
  }
  const { problems, days, changed } = checkData(fileURLToPath(new URL(`../packages/data/${folder}`, import.meta.url)), options);
  if (options.built) console.log(`NJ Transit timetable: good for ${days} more days.`);
  else console.log(`Committed station data.${options.previous ? ` Changed: ${changed}.` : ""}`);
  for (const p of problems) console.log(`${process.env.GITHUB_ACTIONS ? "::error::" : "FAIL "}${p}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `days=${days}\nchanged=${changed}\n`);
  if (problems.length) process.exitCode = 1;
}
