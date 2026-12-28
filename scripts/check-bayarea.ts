/**
 * Checks the timetables of BART, Caltrain and Muni in packages/bayarea, after a build and before a commit or a publication.
 * Usage: node scripts/check-bayarea.ts <system>... [--min-days N] [--previous <folder>]
 * --min-days  fail if a timetable lasts fewer days than this, not counting today. Without it, one that has ended is no
 *             failure: the app then says so, and the other systems must still get their new data.
 * --previous  a folder with the systems' older folders: fail if stations or lines fell sharply, and report whether more
 *             than the build time changed
 * Warns when a timetable ends within three weeks, or has ended. On GitHub the page of the run shows it, twice: with the
 * messages and in the summary.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { StationsFile } from "../packages/shared/src/index.ts";
import { MAX_AGE_DAYS, stationFalls } from "./check-data.ts";

export const SYSTEMS = ["bart", "caltrain", "muni"] as const;
export type BayAreaSystem = (typeof SYSTEMS)[number];
const root = fileURLToPath(new URL("../packages/bayarea", import.meta.url));
/** Where the build puts a system. Muni's licence does not let us keep its data in the repository. */
export const folderOf = (system: BayAreaSystem) => join(root, system === "muni" ? "dist-data/muni" : `data/${system}`);

const WARN_DAYS = 21;
/** Muni's file covers a few weeks, and a newer one usually comes in time. */
const MUNI_HINT_DAYS = 7;
const DAY_MS = 86_400_000;
const FILES = /^(?:index\.json|stations\.json|stats\.json|NOTICE\.md|stations|stations\/[A-Za-z0-9_-]+\.json)$/;

interface Index { system: string; build: string; generatedAt: string; firstDate: string; lastDate: string; dates: Record<string, unknown[]> }
interface StationFile { build: string; stationId: string; services: Record<string, unknown[]> }

const names = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((name) => name.replaceAll("\\", "/"));

/** What keeps this folder from being a whole timetable: the index, the list, and a file of the same build for every station. */
export function gaps(dir: string, system: BayAreaSystem): string[] {
  const problems: string[] = [];
  const read = <T>(name: string): T | undefined => {
    if (!existsSync(join(dir, name))) return void problems.push(`${system}/${name} is missing`);
    try {
      const value = JSON.parse(readFileSync(join(dir, name), "utf8")) as T | null;
      if (value && typeof value === "object") return value;
    } catch {
      /* said below */
    }
    problems.push(`${system}/${name} is damaged`);
  };
  const index = read<Index>("index.json");
  const list = read<StationsFile>("stations.json");
  if (!index || !list) return problems;
  if (index.system !== system || !index.build || !/^\d{8}$/.test(index.lastDate) || !index.dates?.[index.lastDate]?.length) problems.push(`${system}/index.json is incomplete`);
  if (!list.stations?.length) problems.push(`${system}/stations.json has no stations`);
  const files = new Set(names(dir).filter((name) => name.startsWith("stations/")));
  for (const s of list.stations ?? []) {
    const name = `stations/${s.id.slice(system.length + 1)}.json`;
    if (s.system !== system) problems.push(`${system}/stations.json has ${s.id}, of ${s.system}`);
    files.delete(name);
    const file = read<StationFile>(name);
    if (!file) continue;
    if (file.build !== index.build) problems.push(`${system}/${name} is from another build`);
    if (file.stationId !== s.id || !Object.values(file.services ?? {}).some((rows) => rows.length)) problems.push(`${system}/${name} is not a timetable of ${s.id}`);
  }
  if (files.size) problems.push(`${system} has timetables without a station: ${[...files].join(", ")}`);
  return problems;
}

/** All that a rider could notice, without the time of the build and the days that are over. */
function content(dir: string, from: string): string {
  const text = names(dir).filter((name) => name.endsWith(".json") && name !== "stats.json").sort().map((name) => {
    const file = JSON.parse(readFileSync(join(dir, name), "utf8")) as Partial<Index>;
    const dates = file.dates && Object.fromEntries(Object.entries(file.dates).filter(([day]) => day >= from));
    return [name, { ...file, build: "", generatedAt: "", firstDate: "", dates }];
  });
  return JSON.stringify([text, existsSync(join(dir, "NOTICE.md")) && readFileSync(join(dir, "NOTICE.md"), "utf8")]);
}

export interface BayAreaReport {
  problems: string[];
  /** Full days of timetable after today. Less than 0 if it has ended. */
  days: number;
  changed: boolean;
}

const lasts = (system: BayAreaSystem, days: number) => `The timetable of ${system} ${days < 0 ? "has ended" : `lasts ${days} more days`}`;

export function checkBayArea(dir: string, system: BayAreaSystem, options: { now?: Date; minDays?: number; previous?: string } = {}): BayAreaReport {
  const { now = new Date(), minDays, previous } = options;
  if (!existsSync(dir)) return { problems: [`${system} has not been built`], days: 0, changed: false };
  const problems = gaps(dir, system);
  const strange = names(dir).filter((name) => !FILES.test(name));
  if (strange.length) problems.push(`${system} has unexpected files: ${strange.slice(0, 10).join(", ")}`);
  if (problems.length) return { problems, days: 0, changed: false };

  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as Index;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
  const days = Math.round((Date.parse(index.lastDate.replace(/(....)(..)(..)/, "$1-$2-$3")) - Date.parse(today)) / DAY_MS);
  if (minDays !== undefined && days < minDays) problems.push(`${lasts(system, days)}. It needs ${minDays}`);

  let changed = false;
  if (previous) {
    // Not whole before: anything whole is better, and there is nothing to compare with.
    if (!existsSync(previous) || gaps(previous, system).length) changed = true;
    else {
      const stations = (from: string) => (JSON.parse(readFileSync(join(from, "stations.json"), "utf8")) as StationsFile).stations;
      problems.push(...stationFalls(stations(previous), stations(dir)));
      const old = JSON.parse(readFileSync(join(previous, "index.json"), "utf8")) as Index;
      const from = [index.firstDate, old.firstDate].sort()[1]!;
      changed = content(dir, from) !== content(previous, from) || now.getTime() - Date.parse(old.generatedAt) > MAX_AGE_DAYS * DAY_MS;
    }
  }
  return { problems, days, changed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const systems: BayAreaSystem[] = [];
  let minDays: number | undefined;
  let previous: string | undefined;
  while (args.length) {
    const arg = args.shift()!;
    if (arg === "--min-days" && /^\d+$/.test(args[0] ?? "")) minDays = Number(args.shift());
    else if (arg === "--previous" && args[0]) previous = args.shift();
    else if ((SYSTEMS as readonly string[]).includes(arg)) systems.push(arg as BayAreaSystem);
    else throw new Error(`bad argument ${arg}`);
  }
  if (!systems.length) throw new Error("Usage: node scripts/check-bayarea.ts <bart|caltrain|muni>... [--min-days N] [--previous <folder>]");
  const [error, warning] = process.env.GITHUB_ACTIONS ? ["::error::", "::warning::"] : ["FAIL ", "WARNING "];
  let anything = false;
  for (const system of systems) {
    const { problems, days, changed } = checkBayArea(folderOf(system), system, { minDays, previous: previous && join(previous, system) });
    anything ||= changed;
    for (const p of problems) console.log(`${error}${p}`);
    if (problems.length) process.exitCode = 1;
    else {
      const text = `${lasts(system, days)}.${previous ? ` Changed: ${changed}.` : ""}${system === "muni" && days < MUNI_HINT_DAYS ? " To publish without it, set MUNI to off." : ""}`;
      console.log(`${days < WARN_DAYS ? warning : ""}${text}`);
      if (days < WARN_DAYS && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `:warning: ${text}\n\n`);
    }
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${anything}\n`);
}
