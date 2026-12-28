/**
 * The two data builds, with downloading and the clock passed in so that tests can run them offline. `build` makes
 * the committed data (subway and PATH). `buildNjt` adds NJ Transit in a folder that is never committed.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { gzipSync } from "node:zlib";
import { addRouteDirections, checkDirections } from "./directions.ts";
import type { GtfsFiles } from "./gtfs.ts";
import { addMtaDetails, mtaRows } from "./mta-stations.ts";
import { njtData } from "./njt.ts";
import type { Station, StationsFile } from "@train-time/shared";
import { checkPathNames, pathStations, type PathStationsSource } from "./path.ts";
import { publish, recover, withLock } from "./publish.ts";
import {
  acceptArgument, departuresPerDate, drops, isAccepted, isNjtStats, isStats, njtDrops, stationsHash, tripFigures,
  type Accepted, type Drop, type NjtStats, type Stats,
} from "./stats.ts";
import { subwayData } from "./subway.ts";
import { unzip } from "./zip.ts";
import { checkCounts, checkDates, checkMtaDetails, checkNjtLines, checkNjtSize, checkNjtWeek, checkPathAgainstNjt, checkStations, checkTimetable } from "./validate.ts";

export const SOURCES = {
  subway: "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip",
  mtaStations: "https://data.ny.gov/resource/39hk-dx4f.json?$limit=5000",
  njt: "https://www.njtransit.com/rail_data.zip",
  // PATH's published timetable file, read for station names only. Its live feed is never asked by a build.
  pathGtfs: "https://data.trilliumtransit.com/gtfs/path-nj-us/path-nj-us.zip",
};

export interface BuildOptions {
  download(url: string): Promise<Uint8Array>;
  /** The dist-data directory, or dist-built for NJ Transit. */
  out: string;
  /** Falls that the person running the build has checked. Never set this in a scheduled job. */
  accept: Accepted;
  /** Unix seconds. */
  now: number;
  log(message: string): void;
  warn(message: string): void;
}

export interface NjtOptions extends BuildOptions {
  /** The committed dist-data directory, whose stations are joined with NJ Transit's. */
  committed: string;
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");
const GTFS = ["stops.txt", "routes.txt", "trips.txt", "stop_times.txt", "calendar.txt", "calendar_dates.txt"];

const gtfs = async (o: BuildOptions, url: string, names = GTFS): Promise<GtfsFiles> =>
  Object.fromEntries(Object.entries(unzip(await o.download(url), names)).map(([name, bytes]) => [name, text(bytes)]));
const json = async (o: BuildOptions, url: string) => JSON.parse(text(await o.download(url))) as unknown;

/** The figures of the last build, if there is a whole set. */
async function previous<T>(out: string, file: string, is: (value: unknown) => value is T): Promise<T | undefined> {
  await recover(out);
  const content = await readFile(`${out}/${file}`, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const value: unknown = content === undefined ? undefined : JSON.parse(content);
  return is(value) ? value : undefined;
}

/** Refuses a large fall that nobody has checked. */
function confirm(all: readonly Drop[], script: string, o: BuildOptions): void {
  for (const d of all) if (d.expected) o.warn(`Warning: ${d.key}: ${d.message} (runs for events only)`);
  const found = all.filter((d) => !d.expected);
  const refused = found.filter((d) => !isAccepted(d, o.accept));
  for (const d of found) if (isAccepted(d, o.accept)) o.warn(`Accepted ${d.key}: ${d.message}`);
  if (!refused.length) return;
  throw new Error(
    `Much less data than the previous build, or nothing to compare with (a partial feed?):\n` +
      refused.map((d) => `  ${d.key}: ${d.message}`).join("\n") +
      `\nIf each of these is real, run: npm run ${script} -w @train-time/data -- ${acceptArgument(found)}`,
  );
}

// One station per line keeps diffs of the committed file readable.
const stationsFile = (generatedAt: string, stations: readonly Station[]) =>
  `{"version":1,"generatedAt":"${generatedAt}","stations":[\n${stations.map((s) => JSON.stringify(s)).join(",\n")}\n]}\n`;

interface Written {
  path: string;
  bytes: number;
  gzip: number;
}
const size = (f: Written) => `${f.path}: ${f.bytes} bytes (${f.gzip} gzipped)`;

/** Writes beside `out` and swaps it in, so a failed build keeps the previous files. */
async function replace(out: string, files: Iterable<[path: string, content: string]>): Promise<Written[]> {
  const tmp = `${out}.tmp`;
  await rm(tmp, { recursive: true, force: true });
  const written: Written[] = [];
  for (const [path, content] of files) {
    await mkdir(dirname(`${tmp}/${path}`), { recursive: true });
    await writeFile(`${tmp}/${path}`, content);
    written.push({ path, bytes: Buffer.byteLength(content), gzip: gzipSync(content).length });
  }
  await publish(tmp, out);
  return written;
}

/** The committed data: subway and PATH. It never downloads anything of NJ Transit's. */
export async function build(o: BuildOptions): Promise<void> {
  const [subwayFiles, pathFiles, mtaStations] = await Promise.all([
    gtfs(o, SOURCES.subway), // Only a check on a hand-kept table, so an unreachable file must not hold up the subway's data.
    gtfs(o, SOURCES.pathGtfs, ["stops.txt"]).catch((error: Error) => {
      o.warn(`Warning: PATH station names not checked: ${error.message}`);
    }), json(o, SOURCES.mtaStations).then(mtaRows),
  ]);
  const pathSource = JSON.parse(await readFile(new URL("../path-stations.json", import.meta.url), "utf8")) as PathStationsSource;

  const generatedAt = new Date(o.now * 1000).toISOString();
  if (pathFiles) checkPathNames(pathSource, pathFiles);
  const subway = subwayData(subwayFiles);
  const unmatched = addMtaDetails(subway.stations, mtaStations, subway.departing);
  addRouteDirections(subway.stations, mtaStations);
  const stations = [...subway.stations, ...pathStations(pathSource)];

  checkStations(stations);
  checkCounts(stations, ["subway", "path"]);
  checkMtaDetails(stations, unmatched);
  checkDirections(subway.stations, mtaStations, subway.patterns);

  const count = (system: string) => stations.filter((s) => s.system === system).length;
  const stats: Stats = {
    subway: {
      stations: count("subway"),
      stationRoutes: subway.stations.reduce((n, s) => n + s.routes.length, 0),
      stopTimes: subway.stopTimes,
      ...tripFigures(subwayFiles, (id) => id),
    },
    path: { stations: count("path") },
    stationsHash: stationsHash(stations),
  };
  if (unmatched.length) o.warn(`Warning: not in the MTA stations dataset: ${unmatched.join(", ")}`);

  // One build at a time from reading the baseline to replacing it.
  const written = await withLock(o.out, async () => {
    const before = await previous(o.out, "stats.json", isStats);
    confirm(before ? drops(before, stats) : [{ key: "no-baseline", message: "there is no usable stats.json to compare with" }], "build", o);
    return replace(o.out, [
      ["stations.json", stationsFile(generatedAt, stations)],
      ["stats.json", `${JSON.stringify(stats, null, 2)}\n`],
    ]);
  });

  o.log(["subway", "path"].map((s) => `${s} ${count(s)}`).join(", "));
  const inComplex = stations.filter((s) => s.complex);
  o.log(`${inComplex.length} stations in ${new Set(inComplex.map((s) => s.complex)).size} complexes, ${stations.filter((s) => s.directions).length} with direction labels, ${stations.filter((s) => s.routeDirections).length} with per-route labels`);
  o.log(size(written[0]!));
}

/** NJ Transit's timetables, and every system's stations in one file, in a folder that git ignores. */
export async function buildNjt(o: NjtOptions): Promise<void> {
  const files = await gtfs(o, SOURCES.njt);
  const committed = (JSON.parse(await readFile(`${o.committed}/stations.json`, "utf8")) as StationsFile).stations;

  const generatedAt = new Date(o.now * 1000).toISOString();
  const njt = njtData(files, generatedAt);
  const stations = [...committed.filter((s) => s.system !== "njt"), ...njt.stations];

  checkStations(stations);
  checkCounts(stations, ["subway", "path", "njt"]);
  checkPathAgainstNjt(stations);
  checkTimetable(njt, o.now);
  checkDates(njt.index);
  if (njt.undatedTrips) {
    const message = `${njt.undatedTrips} of ${njt.railTrips} NJ Transit rail trips have no service dates`;
    if (njt.undatedTrips > njt.railTrips * 0.01) throw new Error(message);
    o.warn(`Warning: ${message}`);
  }

  const railRoutes = new Map(njt.routeIds);
  const { routes } = tripFigures(files, (id) => railRoutes.get(id));
  const stats: NjtStats = {
    njt: { stations: njt.stations.length, ...departuresPerDate(njt.index, njt.timetables.values()), lastDate: njt.index.lastDate, routes },
  };
  checkNjtSize(stats.njt);
  const noEvents = checkNjtLines(routes);
  if (noEvents) o.warn(`Warning: ${noEvents}`);
  for (const warning of checkNjtWeek(njt, o.now)) o.warn(`Warning: ${warning}`);
  const lastDay = Date.parse(njt.index.lastDate.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"));
  const daysLeft = Math.floor((lastDay / 1000 - o.now) / 86_400);
  if (daysLeft < 14) o.warn(`Warning: NJ Transit timetable ends in ${daysLeft} days (${njt.index.lastDate})`);

  const written = await withLock(o.out, async () => {
    const before = await previous(o.out, "njt-stats.json", isNjtStats);
    // The folder is not committed, so a fresh machine has nothing to compare with; the fixed floors still hold.
    if (!before) o.warn("Warning: no earlier NJ Transit build here to compare with");
    else confirm(njtDrops(before, stats), "build:njt", o);
    return replace(o.out, [
      ["stations.json", stationsFile(generatedAt, stations)],
      ["njt/index.json", JSON.stringify(njt.index)],
      ...[...njt.timetables].map(([id, timetable]): [string, string] => [`njt/stations/${id}.json`, JSON.stringify(timetable)]),
      ["njt-stats.json", `${JSON.stringify(stats, null, 2)}\n`],
    ]);
  });

  const perStation = written.filter((f) => f.path.startsWith("njt/stations/")).sort((a, b) => a.bytes - b.bytes);
  o.log(`njt ${njt.stations.length}, ${stations.length} stations in all`);
  o.log(`NJ Transit service dates ${njt.index.firstDate}-${njt.index.lastDate}, build ${njt.index.build}`);
  o.log(written.slice(0, 2).map(size).join("\n"));
  o.log(`${perStation.length} station timetables, ${perStation.reduce((n, f) => n + f.bytes, 0)} bytes in total`);
  o.log(`median ${size(perStation[perStation.length >> 1]!)}\nlargest ${size(perStation.at(-1)!)}`);
}
