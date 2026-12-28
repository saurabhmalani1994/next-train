/** The data build. Downloading and the clock are passed in, so tests run it offline. */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { gzipSync } from "node:zlib";
import { unzip } from "@train-time/data/zip";
import { publish, recover, withLock } from "../../data/src/publish.ts";
import type { BayAreaSystem } from "../src/timetable.ts";
import { addDays, pacificDate, utcDay } from "../src/time.ts";
import { bart, caltrain, muni, muniLastDate } from "./agencies.ts";
import { GTFS_FILES, serviceDates, type GtfsFiles } from "./gtfs.ts";
import { notice } from "./notices.ts";
import { pack, type Network } from "./pack.ts";
import { mixedHolidays, partHolidays } from "./part-holidays.ts";
import { addComplexes, checkStations, checkSystem, drops, isStats, oddDays } from "./validate.ts";

export const SOURCES = {
  /** The newest timetable, which can begin weeks from now. */
  bartNewest: "https://www.bart.gov/dev/schedules/google_transit.zip",
  /** Links the current one. */
  bartPage: "https://www.bart.gov/schedules/developers/gtfs",
  caltrain: "https://data.trilliumtransit.com/gtfs/caltrain-ca-us/caltrain-ca-us.zip",
  muni: "https://muni-gtfs.apps.sfmta.com/data/muni_gtfs-current.zip",
};

export interface BuildOptions {
  download(url: string): Promise<Uint8Array>;
  systems: readonly BayAreaSystem[];
  /** The folder of a system, which is replaced as a whole. */
  folder(system: BayAreaSystem): string;
  /** Keys that the person running the build has checked and accepts. A scheduled job must accept nothing. */
  accept: ReadonlySet<string>;
  /**
   * Builds from Muni's file also when it ends within days or has ended, with a loud warning. For the website, which would otherwise not be
   * published at all: it has nothing newer either, and the app says that the timetable has ended.
   */
  acceptEnding?: boolean;
  /** Unix seconds. */
  now: number;
  log(message: string): void;
}

const MUNI_DAYS = 3;

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * The timetable files on BART's page, such as google_transit_20260810-20270108_v06.zip. The words next to the links are
 * not to be trusted: in December 2026 the one for January led to the file of August.
 */
export function bartLinks(page: string): string[] {
  const links = [...page.matchAll(/href="(?:https:\/\/www\.bart\.gov)?(\/sites\/default\/files\/[\w/-]*google_transit_[\w-]+\.zip)"/g)].map((m) => m[1]!);
  const unique = [...new Set(links)];
  if (!unique.length || unique.length > 4) throw new Error(`BART's page lists ${unique.length} timetables: has its layout changed?`);
  return unique.sort().map((path) => `https://www.bart.gov${path}`);
}

type Read = (url: string) => Promise<GtfsFiles>;

const networks: Record<BayAreaSystem, (o: BuildOptions, gtfs: Read, from: string) => Promise<Network>> = {
  async bart(o, gtfs, from) {
    const all = await Promise.all([...bartLinks(text(await o.download(SOURCES.bartPage))), SOURCES.bartNewest].map(gtfs));
    // One per first date. The permanent link comes last, so it wins over an older version on the page.
    const byStart = new Map<string, GtfsFiles>();
    for (const files of all) {
      const dates = [...serviceDates(files, "00000000").values()].flatMap((d) => [...d]).sort();
      if (dates.length && dates.at(-1)! >= from) byStart.set(dates[0]!, files);
    }
    return bart([...byStart].sort(([a], [b]) => a.localeCompare(b)).map(([, files]) => files), from);
  },
  caltrain: async (_, gtfs, from) => caltrain(await gtfs(SOURCES.caltrain), from),
  async muni(o, gtfs, from) {
    const files = await gtfs(SOURCES.muni);
    // From an ended file its last week, which has every kind of day.
    const lastWeek = o.acceptEnding ? addDays(muniLastDate(files), -7) : from;
    return muni(files, lastWeek < from ? lastWeek : from);
  },
};

async function buildSystem(system: BayAreaSystem, o: BuildOptions, gtfs: Read): Promise<void> {
  const out = o.folder(system);
  await recover(out);
  const today = pacificDate(o.now);
  // A week back: for last night's trips after midnight, and so that near the end of a timetable every kind of day is still there. Without
  // weekdays, some stations would have no trains.
  const network = await networks[system](o, gtfs, addDays(today, -7));
  if (!network.trips.length) throw new Error(`the timetable has no trains in the last week or later: it has ended`);
  const packed = pack(network, new Date(o.now * 1000).toISOString());
  const { index, stations, timetables } = packed;
  addComplexes(system, stations);
  checkStations(stations);
  const isEnding = Boolean(o.acceptEnding) && system === "muni" && index.lastDate < addDays(today, MUNI_DAYS);
  const stats = checkSystem(packed, isEnding && index.lastDate < today ? index.lastDate : today);

  const before = await readFile(`${out}/stats.json`, "utf8").then((s) => JSON.parse(s) as unknown).catch(() => undefined);
  // Muni's files are not kept, so there is often nothing to compare with. The figures in EXPECTED still hold. Its file covers weeks, and one
  // that ends within days may be cut off.
  const found = isStats(before) ? drops(system, before, stats)
    : system === "muni" ? (index.lastDate < addDays(today, MUNI_DAYS) && !isEnding ? [{ key: "muni.short", message: `it ends on ${index.lastDate}, so it may be cut off. Accept it if SFMTA has no newer one, or publish without Muni` }] : []) : [{ key: `${system}.no-baseline`, message: "there is no whole stats.json to compare with" }];
  const refused = found.filter((d) => !o.accept.has(d.key));
  if (refused.length) {
    throw new Error(`Less data than expected:\n${refused.map((d) => `  ${d.key}: ${d.message}`).join("\n")}\n`
      + `If this is real, run: npm run build -w @train-time/bayarea -- --only=${system} --accept=${refused.map((d) => d.key).join(",")}`);
  }

  const tmp = `${out}.tmp`;
  await rm(tmp, { recursive: true, force: true });
  await mkdir(`${tmp}/stations`, { recursive: true });
  const files = [...timetables].map(([id, t]) => [id, JSON.stringify(t)] as const).sort((a, b) => a[1].length - b[1].length);
  const list = `{"version":1,"generatedAt":"${index.generatedAt}","stations":[\n${stations.map((s) => JSON.stringify(s)).join(",\n")}\n]}\n`;
  for (const [id, content] of files) await writeFile(`${tmp}/stations/${id}.json`, content);
  await writeFile(`${tmp}/index.json`, JSON.stringify(index));
  await writeFile(`${tmp}/stations.json`, list);
  await writeFile(`${tmp}/stats.json`, `${JSON.stringify(stats, null, 2)}\n`);
  await writeFile(`${tmp}/NOTICE.md`, notice(system));
  await publish(tmp, out);

  const size = (name: string, content: string) => `  ${name}: ${Buffer.byteLength(content)} bytes, ${gzipSync(content).length} gzipped`;
  const [largest, content] = files.at(-1)!;
  for (const d of found) o.log(`Accepted ${d.key}: ${d.message}`);
  o.log([`${system}: ${files.length} stations, ${index.firstDate} to ${index.lastDate}, ${files.reduce((n, f) => n + f[1].length, 0)} bytes in total`,
    size("stations.json", list), size("index.json", JSON.stringify(index)), size(`largest, ${largest}`, content)].join("\n"));
  for (const day of oddDays(index, today)) o.log(`  Warning: ${day}. Compare with the agency's holiday page`);
  const parts = partHolidays(network, today);
  for (const { date, weekend, usual } of parts) {
    o.log(`  Warning: on ${date}, ${weekend.join(", ")} have a weekend's timetable, but ${usual.join(", ")} a usual weekday's. Compare with the agency's holiday page`);
  }
  for (const { date, usual, other } of mixedHolidays(network, today)) {
    if (parts.some((p) => p.date === date)) continue;
    o.log(`  Warning: on the holiday ${date}, ${usual.join(", ")} have trains of a usual weekday, but ${other.join(", ")} none. Compare with the agency's holiday page`);
  }
  if (isEnding) {
    o.log(`  WARNING: MUNI'S TIMETABLE ${index.lastDate < today ? "HAS ENDED" : "IS ABOUT TO END"}: its last day is ${index.lastDate}. Built all the same because of --accept-ending. `
      + "After that day the app says that the timetable has ended. Look for a newer file from SFMTA");
    return;
  }
  const left = (utcDay(index.lastDate) - utcDay(today)) / 86_400;
  if (left < 21) o.log(`  Warning: this timetable ends ${left > 1 ? `in ${left} days` : left === 1 ? "tomorrow" : "today"}`);
}

/** Builds each system by itself, so that a problem with one keeps only its own old files. Rejects at the end if any failed. */
export async function build(o: BuildOptions): Promise<void> {
  const gtfs: Read = async (url) =>
    Object.fromEntries(Object.entries(unzip(await o.download(url), GTFS_FILES)).map(([name, bytes]) => [name, text(bytes)]));
  const failed: string[] = [];
  for (const system of o.systems) {
    const out = o.folder(system);
    try {
      await mkdir(dirname(out), { recursive: true });
      await withLock(out, () => buildSystem(system, o, gtfs));
    } catch (error) {
      failed.push(`${system}: ${(error as Error).message}`);
    }
  }
  if (failed.length) throw new Error(failed.join("\n"));
}

/** Reads a reply up to `most` bytes, so that a broken server cannot fill the memory. */
export async function readUpTo(response: Response, most: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > most) throw new Error(`${response.url}: more than ${most} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const SYSTEMS: BayAreaSystem[] = ["bart", "caltrain", "muni"];

/** Refuses what it does not know, so that a misspelt option is not taken for a normal build. */
export function parseArguments(args: readonly string[]) {
  const options: { only: BayAreaSystem[]; accept: Set<string>; acceptEnding?: boolean; out?: string } = { only: SYSTEMS, accept: new Set() };
  for (const arg of args) {
    if (arg === "--accept-ending") {
      options.acceptEnding = true;
      continue;
    }
    const [, name, value] = /^--(only|accept|out)=(.+)$/.exec(arg) ?? [];
    if (name === "only") {
      options.only = value!.split(",") as BayAreaSystem[];
      if (options.only.some((s) => !SYSTEMS.includes(s))) throw new Error(`Unknown system in ${arg}`);
    } else if (name === "accept") for (const key of value!.split(",")) options.accept.add(key);
    else if (name === "out") options.out = value;
    else throw new Error(`Unknown option ${arg}. Use --only=bart,caltrain,muni, --out=<folder>, --accept=<keys> or --accept-ending`);
  }
  return options;
}
