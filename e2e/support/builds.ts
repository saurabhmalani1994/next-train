/** Production builds of the web app, made with the same script as CI and Pages. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** Neither address exists, so a missing stand-in cannot reach anything. */
export const WORKER = "https://worker.test";
export const NEXT_WORKER = "https://worker-next.test";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** One folder per run, set by playwright.config.ts and shared by its workers. */
const folder = (name: string) => join(process.env.TRAIN_TIME_BUILDS!, name);

export const builds = {
  withWorker: folder("with-worker"),
  withoutWorker: folder("without-worker"),
  /** Differs from `withWorker` only in the Worker address, so it is a genuine new version. */
  next: folder("next"),
};

export async function buildAll(): Promise<void> {
  if (!existsSync(join(root, "packages/web/package.json"))) {
    throw new Error("packages/web is not merged yet. `npm run e2e -- --project=harness` runs without it.");
  }
  // One after another: two builds at once disturb each other.
  for (const [out, WORKER_URL] of [[builds.withWorker, WORKER], [builds.withoutWorker, ""], [builds.next, NEXT_WORKER]] as const) {
    // With whatever is there: these get made-up data, NJ Transit included.
    await promisify(execFile)("scripts/build-web.sh", [out], { cwd: root, env: { ...process.env, WORKER_URL, NJ_TRANSIT: "", MUNI: "" } });
  }
}
