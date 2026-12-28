import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { judge, testAll } from "../test-all.ts";
import { put, tempDir } from "./repo.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const typescript = (dir: string) =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", dir], { cwd: root, encoding: "utf8" })
    .split("\n").filter((file) => /\.(?:ts|tsx|mts)$/.test(file) && existsSync(join(root, file)));

test("the type check reads every TypeScript file of every package", () => {
  const read = new Set(
    execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "--listFilesOnly", "-p", root], { cwd: root, encoding: "utf8" })
      .split("\n").map((file) => file.replaceAll("\\", "/").replace(root.replaceAll("\\", "/"), "")),
  );
  const parts = [...readdirSync(join(root, "packages")).map((name) => `packages/${name}`), "scripts", "e2e"];
  for (const part of parts) assert.deepEqual(typescript(part).filter((file) => !read.has(file)), [], `${part}: files that are not type checked`);
  assert.ok(read.has("scripts/test/typecheck.test.ts"));
});

test("npm test covers every package and fails when one fails, has no tests, or runs none", async (t) => {
  assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.test, "node scripts/test-all.ts");
  assert.equal(judge("x", 0, "ok 1 - a\n# tests 3\n# pass 3\n").problem, undefined);
  assert.equal(judge("x", 0, "\u001b[34m\u2139 tests 3\u001b[39m\n").tests, 3);
  assert.equal(judge("x", 0, "# tests 0\n").problem, "ran no tests");
  assert.equal(judge("x", 0, "").problem, "ran no tests");
  assert.equal(judge("x", 1, "# tests 3\n").problem, "failed");

  const dir = tempDir(t);
  const one = 'import { test } from "node:test"; test("a", () => {});';
  put(dir, "scripts/test/a.test.ts", one);
  for (const [name, script, file] of [["good", 'node --test "test/*.test.mjs"', one], ["bad", 'node --test "test/*.test.mjs"', "throw 1"], ["empty", 'node --test "no/*.test.mjs"', one], ["none", undefined, one]] as const) {
    put(dir, `packages/${name}/package.json`, JSON.stringify({ name, scripts: script ? { test: script } : {} }));
    put(dir, `packages/${name}/test/a.test.mjs`, file);
  }
  const results = Object.fromEntries((await testAll(dir)).map((r) => [r.name, r.problem]));
  assert.deepEqual(results, { scripts: undefined, "packages/good": undefined, "packages/bad": "failed", "packages/empty": "ran no tests", "packages/none": "has no test script" });
});
