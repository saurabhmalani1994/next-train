/**
 * Newer timetables for the Android app, from the app's own site. The app carries timetables with it; without this, only a
 * new version of the app would bring newer ones. The web app does not use this file.
 *
 * Only data comes this way, from one address that is fixed when the app is built. A timetable is used only if it is
 * whole and the app's own readers accept every station of it. Each is saved as one entry, so no two builds can mix.
 */
import { createTimetableProvider } from "@train-time/bayarea";
import { createNjtTimetableProvider } from "@train-time/njt";
import { distanceMeters, SYSTEM_REGION, type Station } from "@train-time/shared";
import { REGIONS } from "./regions.ts";
import { sameTrains, summaryOf, textsOf, type Summary } from "./summary.ts";

export type TimetableSystem = "njt" | "bart" | "caltrain" | "muni";

const FOLDERS: Record<TimetableSystem, string> = { njt: "njt/", bart: "bayarea/bart/", caltrain: "bayarea/caltrain/", muni: "bayarea/muni/" };
const zoneOf = (system: TimetableSystem) => (system === "njt" ? "America/New_York" : "America/Los_Angeles");

const HOUR = 3600;
const DAY = 86_400;
/** The largest today has 5,900. */
const NEWEST_BYTES = 60_000;
/** The largest today, BART's, has about 530,000. */
const WHOLE_BYTES = 2_500_000;
const NEWEST_MS = 15_000;
const WHOLE_MS = 60_000;
/** Reading what was saved may not hold up the times. */
const SAVED_MS = 1500;
/** No agency publishes further ahead. A later end can only be a mistake, and would keep out every correct timetable. */
const MOST_DAYS = 400;
const MOST_STATIONS = 1000;
/**
 * Reading takes time for each of these, so a file with far more would stop the app. Four to five times the most that any
 * of the four systems had in December 2026: 10 services on a day and 22 in all, 486 rows and 4,195 times at a station,
 * 15,895 rows and 89,374 times in all, 18 groups, 4 stops, 41 letters.
 */
const MOST = { daily: 40, services: 100, rows: 2000, times: 20_000, allRows: 80_000, allTimes: 450_000, groups: 100, stops: 40, listed: 2000, letters: 80 };
/** A station does not move, but its entrance on the map may. */
const MOVED_METERS = 2000;
/** Fewer of the stations known now than this is a file cut short. */
const LEAST_KEPT = 0.8;
/** One that ends earlier is taken if it still covers this much: agencies do cut a timetable short. */
const ENOUGH_DAYS = 7;
/** The same trains for longer are worth a download only when what is here runs out within this. */
const SOON_DAYS = 30;
/** Last night's trains run until then, and belong to the day before. */
const NIGHT_HOURS = 4;
const REGION_METERS = 300_000;

/** What both kinds of index have. */
interface Index {
  version: number;
  system?: string;
  build: string;
  generatedAt: string;
  firstDate: string;
  lastDate: string;
  dates: Record<string, unknown[]>;
  routes: { color?: string; textColor?: string }[];
}

export interface Whole {
  index: Index;
  stations: Station[];
  files: Record<string, unknown>;
  /** As published, for comparing: `stations` can lack one that this version of the app does not know. */
  listed: Station[];
}

/** Keeps one text per system. May fail at any time. */
export interface SavedTimetables {
  read(system: TimetableSystem): Promise<string | undefined>;
  write(system: TimetableSystem, text: string): Promise<void>;
  remove(system: TimetableSystem): Promise<void>;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isDate = (x: unknown): x is string => typeof x === "string" && /^\d{8}$/.test(x);

/** Date at `now`, YYYYMMDD. */
const dayAt = (now: number, system: TimetableSystem) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: zoneOf(system), year: "numeric", month: "2-digit", day: "2-digit" }).format(now * 1000).replaceAll("-", "");
/** Date of the trains running now. */
const serviceDay = (now: number, system: TimetableSystem) => dayAt(now - NIGHT_HOURS * HOUR, system);
const utc = (date: string, hour = 0) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6), hour) / 1000;

function indexOf(x: unknown, system: TimetableSystem): Index | undefined {
  if (!isObject(x) || x.version !== 1 || typeof x.build !== "string" || !x.build || !isDate(x.firstDate) || !isDate(x.lastDate)) return undefined;
  if (system !== "njt" && x.system !== system) return undefined;
  if (!Number.isFinite(Date.parse(String(x.generatedAt))) || !isObject(x.dates) || !Array.isArray(x.routes)) return undefined;
  return x as unknown as Index;
}

type Dated = Pick<Index, "build" | "generatedAt" | "firstDate" | "lastDate">;
/** Unix seconds. */
const builtAt = (t: Pick<Dated, "generatedAt">) => Date.parse(t.generatedAt) / 1000;

/**
 * Whether the site's timetable can be used. The site is always right, whatever the age of what it has: BART's and
 * Caltrain's are not built anew for each publication, so what repairs a mistake may be older than the mistake. It must run
 * now, and for a while yet, or as long as the one inside the app: then the site has no better.
 */
export function isUsable(theirs: Dated, packed: Pick<Dated, "lastDate"> | undefined, now: number, system: TimetableSystem): boolean {
  if (theirs.firstDate > serviceDay(now, system) || theirs.lastDate < dayAt(now, system)) return false;
  if (utc(theirs.lastDate) > now + MOST_DAYS * DAY || builtAt(theirs) > now + DAY) return false;
  return !packed || theirs.lastDate >= dayAt(now + ENOUGH_DAYS * DAY, system) || theirs.lastDate >= packed.lastDate;
}

/**
 * Whether to start with a saved timetable or the one inside the app. If this is still the app that took it, the site was
 * right. A new version of the app may have a later one. Whatever is chosen, the next check follows the site.
 */
function isStillBetter(saved: Pick<Taken, "index" | "takenAt" | "instead">, packed: Index | undefined, today: string): boolean {
  if (!packed) return true;
  if ((saved.index.lastDate < today) !== (packed.lastDate < today)) return packed.lastDate < today;
  return saved.instead === packed.build || Math.min(builtAt(saved.index), saved.takenAt) >= builtAt(packed);
}

/** The same summary as the site's, made from the timetable itself, so that a wrong one cannot stand in the way of a right one. */
async function summarize(system: TimetableSystem, whole: Whole): Promise<Summary | undefined> {
  const hash = async (text: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  try {
    const parts = { system, index: whole.index as Parameters<typeof textsOf>[0]["index"], stations: whole.listed, files: whole.files };
    const texts = textsOf(parts);
    const services = await Promise.all(Object.entries(texts.services).map(async ([n, text]) => [n, await hash(text)] as const));
    return summaryOf(parts, await hash(texts.stations), await hash(texts.rest), Object.fromEntries(services));
  } catch {
    return undefined;
  }
}

const isHash = (x: unknown) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x);

function checkSummary(x: unknown, system: TimetableSystem): Summary | undefined {
  if (!isObject(x) || x.version !== 1 || x.system !== system || typeof x.build !== "string" || !x.build || !isDate(x.firstDate) || !isDate(x.lastDate)) return undefined;
  if (!Number.isFinite(Date.parse(String(x.generatedAt))) || !isHash(x.stations) || !isHash(x.rest) || !isObject(x.services) || !isObject(x.dates)) return undefined;
  const services = Object.values(x.services);
  const dates = Object.entries(x.dates);
  if (services.length > MOST.services || !services.every(isHash) || dates.length > 2 * MOST_DAYS) return undefined;
  if (!dates.every(([date, running]) => isDate(date) && Array.isArray(running) && running.length <= MOST.daily && running.every(Number.isInteger))) return undefined;
  return x as unknown as Summary;
}

/** Nothing would change for a rider: the same trains, for as long as now matters. */
function addsNothing(theirs: Summary, ours: Summary | undefined, now: number, system: TimetableSystem): boolean {
  if (!ours || theirs.lastDate < ours.lastDate || !sameTrains(theirs, ours, serviceDay(now, system))) return false;
  return theirs.lastDate === ours.lastDate || ours.lastDate > dayAt(now + SOON_DAYS * DAY, system);
}

/** No text may be long enough, or contain marks, to disturb the page around it. */
function hasOnlyShortTexts(x: unknown): boolean {
  if (typeof x === "string") return x.length <= MOST.letters && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(x);
  if (Array.isArray(x)) return x.every(hasOnlyShortTexts);
  return !isObject(x) || Object.entries(x).every(([key, value]) => key.length <= MOST.letters && hasOnlyShortTexts(value));
}

/** Only the fields the app knows, or undefined if one is not as it should be. */
function stationOf(x: unknown, system: TimetableSystem): Station | undefined {
  if (!isObject(x) || x.system !== system || typeof x.id !== "string" || typeof x.name !== "string" || !x.name.trim()) return undefined;
  if (!x.id.startsWith(`${system}:`) || !/^[A-Za-z0-9_-]{1,40}$/.test(x.id.slice(system.length + 1))) return undefined;
  const { lat, lon, routes, complex } = x;
  const region = REGIONS[SYSTEM_REGION[system]];
  if (typeof lat !== "number" || typeof lon !== "number" || !(distanceMeters(lat, lon, region.lat, region.lon) < REGION_METERS)) return undefined;
  if (!Array.isArray(routes) || routes.length > 50 || !routes.every((r) => typeof r === "string")) return undefined;
  if (complex !== undefined && typeof complex !== "string") return undefined;
  return { id: x.id as Station["id"], system, name: x.name, lat, lon, routes: routes as string[], ...(complex !== undefined && { complex }) };
}

/** A row is a train at NJ Transit, and a pair of group and times in the Bay Area. */
const hasTrains = (file: unknown) =>
  isObject(file) && isObject(file.services) &&
  Object.values(file.services).some((rows) => Array.isArray(rows) && rows.some((row) => Array.isArray(row) && (!Array.isArray(row[1]) || row[1].length)));

/** The last time in a station's file. In the Bay Area a list has its first time and then differences. */
function latest(services: Record<string, unknown[]>): number {
  let last = 0;
  for (const row of Object.values(services).flat()) {
    if (!Array.isArray(row)) continue;
    if (!Array.isArray(row[1])) last = Math.max(last, Number(row[0]));
    else {
      let time = 0;
      for (const step of row[1]) last = Math.max(last, (time += Number(step)));
    }
  }
  return last;
}

/** What is too much to read in it, on any day and at any station. */
function tooMuch(index: Index, files: Record<string, unknown>): string | undefined {
  const all = new Set<unknown>();
  for (const running of Object.values(index.dates)) {
    if (!Array.isArray(running) || running.length > MOST.daily) return "too many services on a day";
    if (new Set(running).size !== running.length) return "a service runs twice on a day";
    for (const service of running) all.add(service);
  }
  if (all.size > MOST.services || Object.keys(index.dates).length > 2 * MOST_DAYS) return "too many services or dates";
  if (Object.values(index).some((x) => (Array.isArray(x) ? x : isObject(x) ? Object.keys(x) : []).length > MOST.listed)) return "a list is too long";
  // Readers look no further back than this, so trains after midnight would vanish.
  const { maxMinutes, maxTime } = index as { maxMinutes?: unknown; maxTime?: unknown };
  const longest = Number(maxMinutes ?? maxTime ?? NaN);
  if (!(longest >= 0)) return "no longest day";
  let [allRows, allTimes] = [0, 0];
  for (const file of Object.values(files) as { services: Record<string, unknown[]>; groups?: unknown[]; stops?: unknown[] }[]) {
    let [rows, times] = [0, 0];
    if (Object.keys(file.services).length > MOST.services || (file.groups?.length ?? 0) > MOST.groups || (file.stops?.length ?? 0) > MOST.stops) return "too much at a station";
    for (const list of Object.values(file.services)) {
      rows += list.length;
      // Counted before it is walked through.
      if (rows > MOST.rows) return "too many trains at a station";
      for (const row of list) times += Array.isArray(row) && Array.isArray(row[1]) ? row[1].length : 1;
    }
    allRows += rows;
    allTimes += times;
    if (times > MOST.times || allRows > MOST.allRows || allTimes > MOST.allTimes) return "too many trains";
    if (!(latest(file.services) <= longest)) return "trains after the longest day that it gives";
  }
  return undefined;
}

/** Throws unless this is a whole timetable that the app can read. */
export async function checkWhole(body: unknown, system: TimetableSystem, now: number): Promise<Whole> {
  const refuse = (why: string): never => {
    throw new Error(`${system}: ${why}`);
  };
  if (!isObject(body) || body.version !== 1 || body.system !== system || !Array.isArray(body.stations) || !isObject(body.files)) return refuse("unknown format");
  const index = indexOf(body.index, system) ?? refuse("no index");
  const { files } = body;

  const list = body.stations;
  if (!list.length || list.length > MOST_STATIONS) refuse("too few or too many stations");
  let stations = list.map((s) => stationOf(s, system) ?? refuse("a station is not as it should be"));
  if (new Set(stations.map((s) => s.id)).size !== stations.length) refuse("a station is listed twice");
  const idOf = (s: Station) => s.id.slice(system.length + 1);
  if (Object.keys(files).length !== stations.length || !stations.every((s) => Object.hasOwn(files, idOf(s)) && hasTrains(files[idOf(s)]))) refuse("not one timetable for each station");

  const much = tooMuch(index, files);
  if (much) refuse(much);
  if (!hasOnlyShortTexts([index, stations, Object.values(files)])) refuse("a text is too long");
  const isColor = (x: unknown) => x === undefined || (typeof x === "string" && /^[0-9A-Fa-f]{6}$/.test(x));
  if (!index.routes.every((r) => isObject(r) && isColor(r.color) && isColor(r.textColor))) refuse("a color is not one");
  let days = 0;
  for (let at = utc(index.firstDate); at <= utc(index.lastDate) && days <= 2 * MOST_DAYS; at += DAY, days++) {
    const date = new Date(at * 1000).toISOString().slice(0, 10).replaceAll("-", "");
    if (!Object.hasOwn(index.dates, date)) refuse(`nothing about ${date}`);
  }
  if (!days || days > 2 * MOST_DAYS) refuse("not a span of dates");

  // The app's own reader has the last word on every file. In the middle of a day that the timetable covers.
  const at = Math.min(Math.max(now, utc(index.firstDate, 20)), utc(index.lastDate, 20));
  const load = async (path: string) => {
    const name = path.replace(/^(bart|caltrain|muni)\//, "");
    return name === "index.json" ? index : files[name.slice("stations/".length, -".json".length)];
  };
  const reader = system === "njt" ? createNjtTimetableProvider({ load }) : createTimetableProvider(system, { load });
  const noNetwork = () => Promise.reject(new Error("not while checking"));
  const results = await reader.departures(stations, { now: at, fetch: noNetwork, stationName: () => undefined });
  const errors = new Map(results.map((r) => [r.stationId, r.status === "error" ? r.error : undefined]));
  // NJ Transit's reader has its own list, so a station opened since then waits for the next version of the app.
  const listed = stations;
  if (system === "njt") stations = stations.filter((s) => errors.get(s.id) !== "unknown_station");
  if (!stations.length || !stations.every((s) => errors.has(s.id) && errors.get(s.id) === undefined)) refuse("the app cannot read it");
  return { index, stations, files, listed };
}

/** Reads a reply, and gives up as soon as it is larger than allowed, whatever it said of its size. */
async function readText(response: Response, most: number): Promise<string> {
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > most) {
      void reader.cancel().catch(() => {});
      throw new Error("too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** When each system may be asked about again, how often in a row it did not answer, and whether a copy was saved. */
interface Turn {
  next: number;
  failed: number;
  saved?: boolean;
}
type Plan = Partial<Record<TimetableSystem, Turn>>;
const PLAN = "timetable-checks";
/** Stands while a saved timetable is read. Still there at the next start: the app was stopped by it, or while it was read. */
const READING = (system: TimetableSystem) => `timetable-reading:${system}`;

export interface Updates {
  /** Answers for the timetables and station lists inside the app, from a newer copy if there is one. Else a plain fetch. */
  fetch: typeof fetch;
  /** Grows whenever a system's files are replaced, so that its reader starts afresh. */
  version(system: TimetableSystem): number;
  /** Asks the site about every system that is due. Never rejects. Names those that have a new one in use. */
  check(signal: AbortSignal): Promise<TimetableSystem[]>;
}

/** A timetable from the site, when it was taken, and the build inside the app that it was taken instead of. */
type Taken = Whole & { takenAt: number; instead: string };

export function createUpdates(options: {
  /** The published site, without a final slash. */
  site: string;
  /** Those that this version of the app carries. No other is asked for or kept. */
  systems: TimetableSystem[];
  now: () => number;
  saved: SavedTimetables;
  /** Remembers when to ask again. Throws or forgets when the phone is full. */
  memory: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  fetch?: typeof fetch;
}): Updates {
  const { site, systems, now, saved, memory } = options;
  const get: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const versions = new Map<TimetableSystem, number>();
  const inUse = new Map<TimetableSystem, Promise<Taken | undefined>>();
  let running = false;

  // What an earlier version of the app was allowed to have may not stay when this one may not.
  for (const system of Object.keys(FOLDERS) as TimetableSystem[]) if (!systems.includes(system)) void drop(system);

  function drop(system: TimetableSystem): Promise<void> {
    return Promise.resolve().then(() => saved.remove(system)).catch(() => {});
  }

  const packedIndex = async (system: TimetableSystem) => {
    try {
      return indexOf(await (await get(`./${FOLDERS[system]}index.json`)).json(), system);
    } catch {
      return undefined;
    }
  };

  /** Never throws: without a mark the timetable is read all the same, as what is saved was checked before. */
  const mark = (system: TimetableSystem, reading: boolean) => {
    try {
      if (reading) memory.setItem(READING(system), "1");
      else memory.removeItem(READING(system));
    } catch {
      /* a full phone */
    }
  };
  const wasStopped = (system: TimetableSystem) => {
    try {
      return memory.getItem(READING(system)) !== null;
    } catch {
      return false;
    }
  };

  async function fromSaved(system: TimetableSystem): Promise<Taken | undefined> {
    if (wasStopped(system)) {
      // Deleted unread, and only then unmarked. If it was fine, it is fetched again: once, as the mark is gone.
      await drop(system);
      mark(system, false);
      remember(system, 0, 0);
      return undefined;
    }
    mark(system, true);
    try {
      return await readSaved(system);
    } finally {
      mark(system, false);
    }
  }

  async function readSaved(system: TimetableSystem): Promise<Taken | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), SAVED_MS); });
    try {
      const text = await Promise.race([saved.read(system), late]);
      if (text === "late") return undefined;
      if (text === undefined) {
        // The phone has cleared it.
        if (plan()[system]?.saved) remember(system, 0, 0);
        return undefined;
      }
      const end = text.indexOf("\n");
      const [time, instead = ""] = text.slice(0, end).split(" ");
      const takenAt = Number(time);
      if (end < 1 || !Number.isFinite(takenAt)) throw new Error("no time");
      const body = JSON.parse(text.slice(end + 1)) as unknown;
      // First whether it is wanted at all: a newer app must not depend on reading what an older one saved.
      const index = isObject(body) ? indexOf(body.index, system) : undefined;
      if (index && isStillBetter({ index, takenAt, instead }, await packedIndex(system), dayAt(now(), system))) return { ...(await checkWhole(body, system, now())), takenAt, instead };
    } catch {
      /* damaged, or of a format that this version does not know */
    } finally {
      clearTimeout(timer);
    }
    remember(system, 0, 0);
    void drop(system);
    return undefined;
  }

  /** The newer timetable in use, or undefined for the one inside the app. Settled once, then only replaced as a whole. */
  function current(system: TimetableSystem): Promise<Taken | undefined> {
    let whole = inUse.get(system);
    if (!whole) inUse.set(system, (whole = fromSaved(system)));
    return whole;
  }

  const plan = (): Plan => {
    try {
      const value = JSON.parse(memory.getItem(PLAN) ?? "{}") as unknown;
      return isObject(value) ? (value as Plan) : {};
    } catch {
      return {};
    }
  };
  /** False if the phone does not keep it. Then nothing is asked: it would be asked again at every opening. */
  function remember(system: TimetableSystem, wait: number, failed: number, isSaved = false): boolean {
    try {
      const text = JSON.stringify({ ...plan(), [system]: { next: now() + wait, failed, ...(isSaved && { saved: true }) } });
      memory.setItem(PLAN, text);
      return memory.getItem(PLAN) === text;
    } catch {
      return false;
    }
  }

  async function ask(name: string, most: number, ms: number, signal: AbortSignal): Promise<string> {
    const abort = new AbortController();
    const stop = () => abort.abort();
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop);
    const timer = setTimeout(stop, ms);
    try {
      // Nothing but the address is sent. A redirect could lead to another host.
      const response = await get(`${site}/${name}`, { redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: abort.signal });
      return await readText(response, most);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }

  async function update(system: TimetableSystem, signal: AbortSignal): Promise<boolean> {
    const last = plan()[system];
    const next = Number(last?.next);
    // A time further off than any wait was written while the clock was wrong.
    if (next > now() && next <= now() + DAY) return false;
    const failed = Number(last?.failed) || 0;
    const keeps = !!last?.saved;
    // Written before asking, so that nothing that goes wrong, the app being closed included, can make it ask in a loop.
    if (!remember(system, HOUR, failed, keeps)) return false;
    // The day counts only once the site's timetable was used or refused.
    let isDone = false;
    const done = (wait = DAY, isSaved = keeps) => {
      isDone = true;
      remember(system, wait, 0, isSaved);
    };
    try {
      const theirs = checkSummary(JSON.parse(await ask(`${FOLDERS[system]}newest.json`, NEWEST_BYTES, NEWEST_MS, signal)), system);
      const held = await current(system);
      const packed = await packedIndex(system);
      if (theirs && theirs.firstDate > serviceDay(now(), system)) {
        // Not begun yet. Look again on its first morning, after the last of the old trains.
        const begins = utc(theirs.firstDate, NIGHT_HOURS + (system === "njt" ? 5 : 8));
        done(Math.min(DAY, Math.max(HOUR, begins - now())));
        return false;
      }
      if (!theirs || !isUsable(theirs, packed, now(), system)) return done(), false;
      const here = held ? await summarize(system, held) : await packedSummary(system);
      // Compared by what they say, not by the build's ID, which a mistake can have too.
      if (addsNothing(theirs, here, now(), system)) return done(), false;

      const text = await ask(`${FOLDERS[system]}whole.json`, WHOLE_BYTES, WHOLE_MS, signal);
      // From here on the answer is judged, by itself: the site may have changed since the first file was read.
      done();
      const whole = await checkWhole(JSON.parse(text), system, now());
      if (!isUsable(whole.index, packed, now(), system)) return false;
      const summary = await summarize(system, whole);
      if (summary && addsNothing(summary, here, now(), system)) return false;
      // Against the list inside the app, not the one in use, which could be the mistake that this one corrects.
      const known = await packedStations(system);
      const listed = new Map(whole.listed.map((s) => [s.id, s]));
      const kept = known.flatMap((s) => (listed.has(s.id) ? [[s, listed.get(s.id)!] as const] : []));
      if (kept.length < known.length * LEAST_KEPT || kept.some(([a, b]) => distanceMeters(a.lat, a.lon, b.lat, b.lon) > MOVED_METERS)) return false;

      const taken: Taken = { ...whole, takenAt: now(), instead: packed?.build ?? "" };
      const isSaved = await Promise.resolve().then(() => saved.write(system, `${taken.takenAt} ${taken.instead}\n${text}`)).then(() => true, () => false);
      // On a full phone it serves until the app is closed, and is then fetched again, but not at every opening.
      if (isSaved) done(DAY, true);
      else {
        done(HOUR, false);
        void drop(system);
      }
      inUse.set(system, Promise.resolve(taken));
      versions.set(system, (versions.get(system) ?? 0) + 1);
      return true;
    } catch (error) {
      // An answer that is no timetable was refused above. What is left is no answer: once more in an hour, as one failure
      // may be a tunnel, then daily. Leaving the app is no failure.
      if (error instanceof SyntaxError) done();
      else if (!isDone && !signal.aborted) remember(system, failed ? DAY : HOUR, failed + 1, keeps);
      return false;
    }
  }

  async function packedSummary(system: TimetableSystem): Promise<Summary | undefined> {
    try {
      return checkSummary(await (await get(`./${FOLDERS[system]}newest.json`)).json(), system);
    } catch {
      return undefined;
    }
  }

  async function packedStations(system: TimetableSystem): Promise<Station[]> {
    const file = system === "njt" ? "stations.json" : `${FOLDERS[system]}stations.json`;
    const { stations } = (await (await get(`./${file}`)).json()) as { stations: Station[] };
    return stations.filter((s) => s.system === system);
  }

  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

  return {
    version: (system) => versions.get(system) ?? 0,

    async fetch(input, init) {
      const path = String(input instanceof Request ? input.url : input).replace(/^\.\//, "").replace(/[?#].*$/, "");
      if (path === "stations.json" && systems.includes("njt")) {
        const [response, whole] = await Promise.all([get(input, init), current("njt")]);
        if (!whole || !response.ok) return response;
        const list = (await response.json()) as { stations: Station[] };
        return json({ ...list, stations: [...list.stations.filter((s) => s.system !== "njt"), ...whole.stations] });
      }
      const system = systems.find((s) => path.startsWith(FOLDERS[s]));
      const whole = system && (await current(system));
      if (!whole) return get(input, init);
      const name = path.slice(FOLDERS[system].length);
      if (name === "index.json") return json(whole.index);
      if (name === "stations.json") return json({ version: 1, generatedAt: whole.index.generatedAt, stations: whole.stations });
      const id = /^stations\/([A-Za-z0-9_-]+)\.json$/.exec(name)?.[1];
      return id && Object.hasOwn(whole.files, id) ? json(whole.files[id]) : new Response(null, { status: 404 });
    },

    async check(signal) {
      if (running) return [];
      running = true;
      const changed: TimetableSystem[] = [];
      try {
        // All of them, wherever the rider is, so that the site cannot tell.
        for (const system of systems) {
          if (signal.aborted) break;
          if (await update(system, signal).catch(() => false)) changed.push(system);
        }
      } finally {
        running = false;
      }
      return changed;
    },
  };
}

/** Saved in the browser's cache storage, which takes an entry whole or not at all. */
export function cachedTimetables(): SavedTimetables {
  const open = () => caches.open("train-time:timetables");
  const key = (system: TimetableSystem) => `./saved/${system}.json`;
  return {
    read: async (system) => (await (await open()).match(key(system)))?.text(),
    write: async (system, text) => (await open()).put(key(system), new Response(text)),
    remove: async (system) => void (await (await open()).delete(key(system))),
  };
}

/** After the times are on the screen: soon enough for a glance at the app, and not in their way. */
const FIRST_MS = 2000;
/** Finding the location can take longer than a rider stays. */
const SHOWN_MS = 6000;
const EVERY_MS = 15 * 60_000;

/** Checks while the app is open and visible. Leaving the app ends a check at once. `shown` resolves once the times are there. */
export function keepUpdated(updates: Pick<Updates, "check">, shown: () => Promise<unknown>, changed: (systems: TimetableSystem[]) => void): void {
  let abort: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let visit = 0;
  const check = async () => {
    if (document.hidden) return;
    abort ??= new AbortController();
    const systems = await updates.check(abort.signal);
    if (systems.length) changed(systems);
  };
  const soon = async () => {
    const mine = ++visit;
    clearTimeout(timer);
    let limit: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([shown().catch(() => {}), new Promise((resolve) => { limit = setTimeout(() => resolve(undefined), SHOWN_MS); })]);
    clearTimeout(limit);
    if (mine === visit && !document.hidden) timer = setTimeout(() => void check(), FIRST_MS);
  };
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return void soon();
    visit++;
    clearTimeout(timer);
    abort?.abort();
    abort = undefined;
  });
  setInterval(() => void check(), EVERY_MS);
  void soon();
}
