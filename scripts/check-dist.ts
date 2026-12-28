/** Checks a production build of the web app. Usage: node scripts/check-dist.ts <folder> */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { builtNjtProblem } from "../packages/data/src/built.ts";
import type { StationsFile } from "../packages/shared/src/index.ts";
import { appFiles, NEWEST, WHOLE } from "../packages/web/scripts/whole.ts";
import { type BayAreaSystem, folderOf, gaps } from "./check-bayarea.ts";

const root = fileURLToPath(new URL("../packages", import.meta.url));
const built = join(root, "data/dist-built");
const NJT_BUILT = () => !builtNjtProblem(join(root, "data"));
const MUNI_BUILT = () => existsSync(folderOf("muni"));
/** Demanded, forbidden, or as the web build does: with it if it was built here. */
export const wanted = (setting: string | undefined, isBuilt: () => boolean) => setting === "on" || (setting !== "off" && isBuilt());
/**
 * The data every build must have, and the file or folder each must be a copy of. NJ Transit and Muni are not in the
 * repository. NJ_TRANSIT=on and MUNI=on demand them, off forbids them.
 */
export const sourcesOf = ({ njt = false, muni = false }): Record<string, string> => ({
  "stations.json": join(njt ? built : join(root, "data/dist-data"), "stations.json"),
  "stations-sg.json": join(root, "singapore/data/stations-sg.json"),
  ...(njt && { njt: join(built, "njt") }),
  "bayarea/bart": folderOf("bart"),
  "bayarea/caltrain": folderOf("caltrain"),
  ...(muni && { "bayarea/muni": folderOf("muni") }),
});
const SOURCES = () => sourcesOf({ njt: wanted(process.env.NJ_TRANSIT, NJT_BUILT), muni: wanted(process.env.MUNI, MUNI_BUILT) });
/** The name a file is published under. The agency's notice goes with its data, and the build's own figures do not. */
const publicName = (folder: string, name: string) => (!folder.startsWith("bayarea/") ? name : name === "NOTICE.md" ? "LICENSE" : name === "stats.json" ? undefined : name);

/** The app reads the subway through the Worker, so no build may hold an address of the MTA's servers. */
const MTA_SERVER = /\bapi[\w-]*\.mta\.info|mtagtfsfeeds|rrgtfsfeeds|\bobanyc\.com/i;

/** Text that only sample data contains. No real station has such a name. */
const SAMPLE = /fixture|Northern terminal|Southern terminal/i;

export function checkDist(dir: string, sources = SOURCES()): string[] {
  const problems: string[] = [];
  for (const name of ["index.html", "sw.js", "manifest.webmanifest", ...Object.keys(sources)]) {
    if (!existsSync(join(dir, name))) problems.push(`${name} is missing`);
  }
  if (problems.length) return problems;
  if (!sources.njt) {
    if (existsSync(join(dir, "njt"))) problems.push("there is an NJ Transit timetable, which was not asked for");
    if (/"(?:system"\s*:\s*"njt"|id"\s*:\s*"njt:)/.test(readFileSync(join(dir, "stations.json"), "utf8"))) problems.push("stations.json has NJ Transit stations, which were not asked for");
  }

  const known = Object.keys(sources).filter((name) => name.startsWith("bayarea/")).map((name) => name.slice("bayarea/".length));
  for (const name of existsSync(join(dir, "bayarea")) ? readdirSync(join(dir, "bayarea")) : []) {
    if (!known.includes(name)) problems.push(`there is bayarea/${name}, which was not asked for`);
  }
  // Phones delete a saved timetable that a new version does not have. So look for what is missing from the source as well.
  for (const system of known) problems.push(...gaps(join(dir, "bayarea", system), system as BayAreaSystem));

  // The Android app takes a system's timetable from files of its own, which must say the same as the others.
  for (const folder of Object.keys(sources).filter((name) => (name === "njt" || name.startsWith("bayarea/")) && existsSync(join(dir, name)))) {
    const read = (name: string) => JSON.parse(readFileSync(join(dir, folder, name), "utf8")) as unknown;
    let expected: Record<string, string>;
    try {
      const { stations } = JSON.parse(readFileSync(join(dir, folder === "njt" ? "." : folder, "stations.json"), "utf8")) as StationsFile;
      expected = appFiles(folder.split("/").at(-1)!, read, stations);
    } catch {
      continue; // One of the small files is missing or damaged, which is said below.
    }
    for (const [name, text] of Object.entries(expected)) {
      const file = join(dir, folder, name);
      if (!existsSync(file)) problems.push(`${folder}/${name} is missing`);
      else if (readFileSync(file, "utf8") !== text) problems.push(`${folder}/${name} differs from the other files`);
    }
  }

  const compare = (name: string, source: string) => {
    if (statSync(join(dir, name)).isDirectory()) {
      // Every file on both sides, so none is left over from another build and none is missing.
      const from = new Map((existsSync(source) ? readdirSync(source) : []).flatMap((child) => (publicName(name, child) ? [[publicName(name, child)!, child]] : [])));
      for (const child of new Set([...readdirSync(join(dir, name)), ...from.keys()])) {
        if ((child === WHOLE || child === NEWEST) && Object.hasOwn(sources, name)) continue; // compared above
        if (!from.has(child)) problems.push(`${name}/${child} is not a copy of ${join(source, child)}`);
        else if (existsSync(join(dir, name, child))) compare(`${name}/${child}`, join(source, from.get(child)!));
        else problems.push(`${name}/${child} is missing`);
      }
    } else if (!existsSync(source) || !readFileSync(join(dir, name)).equals(readFileSync(source))) {
      problems.push(`${name} is not a copy of ${source}`);
    }
  };
  for (const [name, source] of Object.entries(sources)) compare(name, source);

  // The app lives under /<repository>/, so a path from the server root would miss.
  const html = readFileSync(join(dir, "index.html"), "utf8");
  const targets = [...html.matchAll(/\s(?:src|href)\s*=\s*["']?([^"'\s>]+)/g)].map((m) => m[1]!);
  if (!targets.length) problems.push("index.html loads nothing");
  for (const target of targets) {
    if (/^(?:[a-z]+:)?\/\//i.test(target)) problems.push(`index.html loads from another site: ${target}`);
    else if (target.startsWith("/")) problems.push(`index.html uses a path from the server root: ${target}`);
    else if (!/^(?:#|data:)/.test(target) && !existsSync(join(dir, target.replace(/[?#].*/, "")))) problems.push(`index.html points to a missing file: ${target}`);
  }

  const manifest = JSON.parse(readFileSync(join(dir, "manifest.webmanifest"), "utf8")) as { icons?: { src: string }[]; screenshots?: { src: string }[] };
  if (!manifest.icons?.length) problems.push("the manifest names no icons");
  for (const { src } of [...(manifest.icons ?? []), ...(manifest.screenshots ?? [])]) {
    if (/^(?:[a-z]+:|\/)/i.test(src)) problems.push(`the manifest uses a path outside the app: ${src}`);
    else if (!existsSync(join(dir, src.replace(/[?#].*/, "")))) problems.push(`the manifest points to a missing file: ${src}`);
  }

  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (statSync(join(dir, name)).isDirectory()) continue;
    if (/\.(?:map|tsx?|pb)$|(?:^|[/\\])\.|fixture/i.test(name)) problems.push(`${name} should not be published`);
    if (/\.(?:m?js|html|css|json|webmanifest|svg|txt)$/.test(name)) {
      const text = readFileSync(join(dir, name), "utf8");
      const server = MTA_SERVER.exec(text);
      if (server) problems.push(`${name} has an address of the MTA's servers ("${server[0]}")`);
      const sample = SAMPLE.exec(text);
      if (sample) problems.push(`${name} contains sample data ("${sample[0]}")`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error("Usage: node scripts/check-dist.ts <folder>");
  const problems = checkDist(resolve(process.argv[2]));
  for (const p of problems) console.error(`FAIL ${p}`);
  console.log(problems.length ? `${problems.length} problems in the build.` : "The build is fit to publish.");
  if (problems.length) process.exitCode = 1;
}
