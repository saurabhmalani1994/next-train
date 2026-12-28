import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { build, parseArguments, readUpTo } from "./build.ts";

/** Muni's file is about 9 MB. */
const MAX_DOWNLOAD = 64 * 1024 * 1024;

const { only, accept, acceptEnding, out } = parseArguments(process.argv.slice(2));
const inPackage = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
try {
  await build({
    systems: only,
    // Nothing made from Muni's file is committed, so it goes to a folder that git ignores.
    folder: (system) => (out ? resolve(out, system) : inPackage(system === "muni" ? "dist-data/muni" : `data/${system}`)),
    accept,
    acceptEnding,
    now: Math.floor(Date.now() / 1000),
    log: console.log,
    async download(url) {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      return readUpTo(response, MAX_DOWNLOAD);
    },
  });
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
