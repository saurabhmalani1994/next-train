import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

export const ME = { name: "saurabhmalani1994", email: "29530680+saurabhmalani1994@users.noreply.github.com" };

// The machine's own git settings and hooks must not take part.
const clean = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
export const git = (dir: string, args: string[], env: Record<string, string> = {}) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...clean, ...env } }).trim();

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "tt-scripts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function repo(t: TestContext): string {
  const dir = tempDir(t);
  git(dir, ["init", "-q", "-b", "main"]);
  return dir;
}

export function put(dir: string, path: string, content: string | Uint8Array) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

export function commit(dir: string, message: string, who: { name: string; email: string } = ME): string {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", message], {
    GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email,
  });
  return git(dir, ["rev-parse", "HEAD"]);
}

const root = fileURLToPath(new URL("../../", import.meta.url));
/** A repository with this project's hook, as a clone is set up. */
export function withHook(t: TestContext, options: { who?: { name: string; email: string }; also?: string } = {}): string {
  const who = options.who ?? ME;
  const dir = repo(t);
  cpSync(join(root, ".githooks"), join(dir, ".githooks"), { recursive: true });
  for (const file of ["check-commits.sh", "messages.txt"]) cpSync(join(root, "scripts", file), join(dir, "scripts", file));
  if (options.also) cpSync(join(root, options.also), join(dir, options.also), { recursive: true });
  for (const [key, value] of [["user.name", who.name], ["user.email", who.email], ["core.hooksPath", ".githooks"]]) git(dir, ["config", key!, value!]);
  return dir;
}
export const write = (dir: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync("git", ["commit", "-q", "--allow-empty", ...args], { cwd: dir, encoding: "utf8", env: { ...clean, RULES: "", ...env } });
