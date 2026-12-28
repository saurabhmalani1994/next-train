/**
 * Keeps the Muni timetable that is online if the one just built ends earlier, because SFMTA's file may have been cut short.
 * Usage: node scripts/keep-muni.ts <address of the published app>
 * On GitHub it sets the output `note`, which is empty unless somebody should look: the old timetable was kept, it is
 * damaged, or the one to be published ends within a week. `kind` says which of these, in a word.
 * If the published one is damaged, the new one replaces it if it lasts a week, and else this fails. It also fails if the
 * site does not answer: a published timetable is never taken for missing.
 * The published one is judged by the same check with which installed apps judge it.
 */
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { StationsFile } from "../packages/shared/src/index.ts";
import { checkWhole, isUsable } from "../packages/web/src/updates.ts";
import { checkBayArea, folderOf, gaps } from "./check-bayarea.ts";

const NEED_DAYS = 7;
const AT_ONCE = 8;
/** The whole of Muni has 300,000 bytes in 240 files. */
const MOST_BYTES = 5_000_000;
const MOST_STATIONS = 1000;
/** With fewer of the new one's number of stations than this, the published one is cut short itself. */
const LEAST_STATIONS = 0.8;
/** Phones and GitHub keep published files for ten minutes. */
const WAY_OUT = "publish with the variable MUNI off, and a quarter of an hour later with MUNI on";

interface Index { version: number; build: string; generatedAt: string; firstDate: string; lastDate: string }
export interface Options { fetch?: typeof fetch; now?: Date; pause?: number }

const indexOf = (dir: string) => JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as Index;

const stationCount = (dir: string) => (JSON.parse(readFileSync(join(dir, "stations.json"), "utf8")) as StationsFile).stations.length;

export interface Told { note: string; kind: string }
/** The published timetable is there, but is no use. */
class Damaged extends Error {}

/** What somebody should know, if anything. Replaces the files in `dir` if the published ones are better. */
export async function keepMuni(site: string, dir: string, { fetch: get = fetch, now, pause = 5000 }: Options = {}): Promise<Told> {
  const folder = new URL("bayarea/muni/", site.endsWith("/") ? site : `${site}/`);
  let bytes = 0;
  /** The whole answer, unless all of them together become too large. */
  const textOf = async (response: Response, name: string): Promise<string> => {
    const parts: Uint8Array[] = [];
    for await (const part of response.body ?? []) {
      bytes += part.length;
      if (bytes > MOST_BYTES) throw new Damaged(`${name} makes it too large`);
      parts.push(part);
    }
    return Buffer.concat(parts).toString("utf8");
  };
  /** Undefined if there is no such file. Anything else than an answer is tried again, and then an error. */
  const read = async (name: string): Promise<string | undefined> => {
    for (let tries = 1; ; tries++) {
      try {
        const response = await get(new URL(name, folder), { signal: AbortSignal.timeout(30_000), cache: "no-store" });
        if (response.status === 404) return undefined;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await textOf(response, name);
      } catch (error) {
        if (error instanceof Damaged) throw error;
        if (tries === 3) throw new Error(`the published ${name} of Muni cannot be read: ${(error as Error).message}. Publish again later`);
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    }
  };

  const parse = <T>(name: string, text: string): T => {
    try {
      const value = JSON.parse(text) as T | null;
      if (value && typeof value === "object") return value;
    } catch {
      /* said below */
    }
    throw new Damaged(`${name} is damaged`);
  };
  const built = indexOf(dir);
  const { problems, days: newDays } = checkBayArea(dir, "muni", { now });
  if (problems.length) throw new Error(problems.join("; "));

  /** Puts the published timetable in `dir` if it ends later. Returns its last day then. */
  const keepLater = async (): Promise<string | undefined> => {
    const text = await read("index.json");
    if (text === undefined) return undefined;
    const online = parse<Index>("index.json", text);
    if (!/^\d{8}$/.test(online.lastDate)) throw new Damaged("index.json is damaged");
    if (online.lastDate <= built.lastDate) return undefined;
    if (online.version !== built.version) throw new Damaged(`index.json has format ${online.version}, which this version of the app cannot read`);
    // One that has ended is no better than the new one, which ended before it.
    const today = (now ?? new Date()).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }).replaceAll("-", "");
    if (online.lastDate < today) return undefined;
    const seconds = (now ?? new Date()).getTime() / 1000;
    if (!isUsable(online, built, seconds, "muni")) throw new Damaged("index.json has impossible dates, or does not cover today");
    const old = mkdtempSync(join(tmpdir(), "muni-"));
    try {
      const save = async (name: string, to = name) => {
        const content = name === "index.json" ? text : await read(name);
        if (content === undefined) throw new Damaged(`${name} is missing`);
        writeFileSync(join(old, to), content);
        return content;
      };
      mkdirSync(join(old, "stations"));
      await save("index.json");
      await save("LICENSE", "NOTICE.md");
      const { stations } = parse<StationsFile>("stations.json", await save("stations.json"));
      const names = Array.isArray(stations) ? stations.map((s) => String(s?.id ?? "").replace(/^muni:/, "")) : [];
      if (!names.length || names.some((name) => !/^[A-Za-z0-9_-]+$/.test(name))) throw new Damaged("stations.json is damaged");
      const least = Math.ceil(stationCount(dir) * LEAST_STATIONS);
      if (names.length < least || names.length > MOST_STATIONS) throw new Damaged(`stations.json has ${names.length} stations`);
      const ids = [...names];
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let name = names.pop(); name !== undefined; name = names.pop()) await save(`stations/${name}.json`);
      }));
      const wrong = gaps(old, "muni");
      if (wrong.length) throw new Damaged(wrong.slice(0, 5).join("; "));
      const file = (name: string) => JSON.parse(readFileSync(join(old, name), "utf8")) as unknown;
      const whole = { version: 1, system: "muni", index: file("index.json"), stations, files: Object.fromEntries(ids.map((id) => [id, file(`stations/${id}.json`)])) };
      await checkWhole(whole, "muni", seconds).catch((error: Error) => {
        throw new Damaged(`the app would refuse it (${error.message})`);
      });
      rmSync(dir, { recursive: true });
      cpSync(old, dir, { recursive: true });
      return online.lastDate;
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  };

  const told: [kind: string, note: string][] = [];
  try {
    const kept = await keepLater();
    if (kept) told.push(["kept", `SFMTA's new file ends on ${built.lastDate}, before the timetable that is online, so that one stays until ${kept}. If the new one is right, ${WAY_OUT}.`]);
  } catch (error) {
    if (!(error instanceof Damaged)) throw error;
    const what = `Muni's timetable online is damaged: ${error.message}.`;
    if (newDays < NEED_DAYS) throw new Error(`${what} The new one ends on ${built.lastDate}, which may be too early, so nothing was published. To go on, ${WAY_OUT}`);
    told.push(["damaged", `${what} The new one, which lasts until ${built.lastDate}, replaces it.`]);
  }
  const { days } = checkBayArea(dir, "muni", { now });
  if (days < NEED_DAYS) told.push([days < 0 ? "ended" : "ending", `Muni's timetable ${days < 0 ? "has ended" : `ends in ${days} days`}. Look for a newer file from SFMTA, or set MUNI to off.`]);
  return { note: told.map(([, note]) => note).join(" ").replace(/\s+/g, " "), kind: told.map(([kind]) => kind).join(", ") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [site, ...rest] = process.argv.slice(2);
  if (!site || rest.length) throw new Error("Usage: node scripts/keep-muni.ts <address of the published app>");
  try {
    const { note, kind } = await keepMuni(site, folderOf("muni"));
    if (note) console.log(`${process.env.GITHUB_ACTIONS ? "::warning::" : "WARNING "}${note}`);
    else console.log("Muni's timetable is new enough.");
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `note=${note}\nkind=${kind}\n`);
  } catch (error) {
    console.log(`${process.env.GITHUB_ACTIONS ? "::error::" : "FAIL "}${(error as Error).message}`);
    process.exitCode = 1;
  }
}
