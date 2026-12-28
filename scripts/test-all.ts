/**
 * npm test: runs the tests in scripts/test and in every package at the same time, and fails if one
 * fails, has no test script, or runs no tests at all.
 */
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface Result {
  name: string;
  tests: number;
  problem?: string;
  output: string;
}

/** Reads the count that Node's test runner prints at the end. */
export function judge(name: string, status: number | null, output: string): Result {
  const counts = [...output.replace(/\x1b\[[\d;]*m/g, "").matchAll(/^(?:#|\u2139) tests (\d+)\s*$/gm)];
  const tests = counts.reduce((n, m) => n + Number(m[1]), 0);
  const problem = status !== 0 ? "failed" : tests === 0 ? "ran no tests" : undefined;
  return { name, tests, output, ...(problem && { problem }) };
}

function run(name: string, command: string, args: string[], cwd: string): Promise<Result> {
  return new Promise((resolve) => {
    let output = "";
    // A runner inside a runner would report in another format. The switches are for builds: tests set their own.
    const child = spawn(command, args, { cwd, env: { ...process.env, NODE_TEST_CONTEXT: undefined, NJ_TRANSIT: undefined, MUNI: undefined, REQUIRE_NJT: undefined }, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (output += text));
    child.on("error", (error) => resolve(judge(name, 1, String(error))));
    child.on("close", (status) => resolve(judge(name, status, output)));
  });
}

export async function testAll(root: string): Promise<Result[]> {
  const packages = readdirSync(join(root, "packages"));
  return Promise.all([
    run("scripts", process.execPath, ["--test", "scripts/{test,private}/*.test.ts"], root),
    ...packages.map((name) => {
      const { scripts } = JSON.parse(readFileSync(join(root, "packages", name, "package.json"), "utf8")) as { scripts?: Record<string, string> };
      return scripts?.test
        ? run(`packages/${name}`, "npm", ["test", "--silent"], join(root, "packages", name))
        : { name: `packages/${name}`, tests: 0, problem: "has no test script", output: "" };
    }),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await testAll(fileURLToPath(new URL("..", import.meta.url)));
  for (const { name, problem, output } of results) if (problem) console.log(`\n===== ${name} =====\n${output}`);
  for (const { name, tests, problem } of results) console.log(`${problem ? "FAIL" : "ok  "} ${name}: ${problem ?? `${tests} tests`}`);
  if (results.some((r) => r.problem)) process.exitCode = 1;
}
