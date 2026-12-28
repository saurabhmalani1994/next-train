/** What the two build commands share. */
import { fileURLToPath } from "node:url";
import type { BuildOptions } from "./pipeline.ts";
import { parseAccept } from "./stats.ts";

export const folder = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));

export function options(out: string): BuildOptions {
  return {
    out: folder(out),
    // --accept is for a person who has checked a fall. A scheduled job must never pass it.
    accept: parseAccept(process.argv.slice(2)),
    now: Math.floor(Date.now() / 1000),
    log: console.log,
    warn: console.warn,
    async download(url) {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
