/** Replaces the output directory so that readers, and the next build, always find one whole build. */
import { mkdir, rename, rm, stat } from "node:fs/promises";

const exists = (path: string) => stat(path).then(() => true, () => false);

/** Holds `<out>.lock` while running, so that two builds cannot mix their files. */
export async function withLock<T>(out: string, run: () => Promise<T>): Promise<T> {
  const lock = `${out}.lock`;
  await mkdir(lock).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`Another build is writing ${out}. If none is running, delete ${lock}`);
  });
  try {
    return await run();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

/** A build stopped between the two renames in `publish` leaves only the .old directory. */
export async function recover(out: string): Promise<void> {
  if (!(await exists(out)) && (await exists(`${out}.old`))) await rename(`${out}.old`, out);
}

/** The previous build is moved aside, not deleted, until the new one is in place. */
export async function publish(tmp: string, out: string, move: typeof rename = rename): Promise<void> {
  await rm(`${out}.old`, { recursive: true, force: true });
  if (await exists(out)) await move(out, `${out}.old`);
  await move(tmp, out);
  await rm(`${out}.old`, { recursive: true, force: true });
}
