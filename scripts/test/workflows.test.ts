/** The protections in the workflows. If one of these fails, a guard was removed: do not just update the test. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { ME, put, tempDir } from "./repo.ts";

interface Step { id?: string; name?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string>; "continue-on-error"?: unknown }
interface Job { "runs-on": string; "timeout-minutes": number; if?: string; needs?: string | string[]; permissions?: Record<string, string>; steps: Step[]; env?: Record<string, string>; outputs?: Record<string, string>; environment?: unknown; "continue-on-error"?: unknown }
interface Workflow { on: Record<string, any>; permissions?: Record<string, string>; concurrency?: { group: string; "cancel-in-progress": unknown }; jobs: Record<string, Job> }

const folder = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
const text = (name: string) => readFileSync(join(folder, name), "utf8");
const load = (name: string) => parse(text(name)) as Workflow;
const ci = load("ci.yml");
const pages = load("pages.yml");
const refresh = load("refresh-data.yml");
const singapore = load("singapore.yml");
const routes = load("subway-routes.yml");
const WRITE = "actions/checkout@";

const runs = (job: Job) => job.steps.map((s) => s.run ?? "");
/** The position of the only step whose command contains `part`. */
function at(job: Job, part: string): number {
  const found = runs(job).flatMap((r, i) => (r.includes(part) ? [i] : []));
  assert.equal(found.length, 1, `one step runs "${part}"`);
  return found[0]!;
}
const step = (job: Job, part: string) => job.steps[at(job, part)]!;
function inOrder(job: Job, ...parts: string[]) {
  const places = parts.map((p) => (p.startsWith("uses:") ? job.steps.findIndex((s) => s.uses?.startsWith(p.slice(5))) : at(job, p)));
  assert.ok(places.every((p) => p >= 0), `all of ${parts}`);
  assert.deepEqual(places, [...places].sort((a, b) => a - b), `order of ${parts}`);
}
/** Runs a step's own shell text, as GitHub does. */
const shell = (script: string, env: Record<string, string>, cwd?: string) =>
  spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], { cwd, encoding: "utf8", env: { PATH: process.env.PATH!, GITHUB_OUTPUT: "/dev/null", ...env } });

test("every workflow: pinned actions, limited rights and time, nothing allowed to fail quietly", () => {
  for (const name of readdirSync(folder)) {
    const workflow = load(name);
    assert.ok(workflow.permissions, `${name} states its permissions`);
    assert.deepEqual(Object.entries(workflow.permissions).filter(([, v]) => v !== "read"), [], `${name}: no write access for every job`);
    assert.equal("pull_request_target" in workflow.on || "workflow_run" in workflow.on, false, name);
    assert.doesNotMatch(text(name), /write-all|\|\| true/, name);
    // Only closing an issue may fail in a green run.
    const mayFail = Object.entries(workflow.jobs).filter(([, j]) => "continue-on-error" in j).map(([id]) => id);
    assert.deepEqual([mayFail, text(name).match(/continue-on-error/g)?.length ?? 0], "solved" in workflow.jobs ? [["solved"], 1] : [[], 0], name);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      assert.ok(job["timeout-minutes"] <= 90, `${name} ${id} has a time limit`);
      for (const s of job.steps) {
        if (name !== "android.yml" && s.uses?.startsWith("actions/setup-node@")) {
          // A cache that another workflow can write to must not feed what is published.
          assert.deepEqual(s.with, { "node-version": 22, ...(name === "ci.yml" ? { cache: "npm" } : { "package-manager-cache": false }) }, `${name} ${id}`);
        }
        if (s.uses) assert.match(s.uses, /^[\w-]+\/[\w./-]+@[0-9a-f]{40}$/, `${name}: ${s.uses} is pinned to a commit`);
        // Event text and variables reach the shell through env only.
        assert.doesNotMatch(s.run ?? "", /\$\{\{\s*(?:github\.(?:event|head_ref|ref)|inputs|vars|secrets|steps|needs)/, `${name}: ${s.name ?? s.run}`);
      }
    }
  }
  for (const name of ["ci.yml", "pages.yml", "refresh-data.yml", "singapore.yml", "subway-routes.yml"]) {
    for (const line of text(name).split("\n").filter((l) => l.includes("uses:"))) assert.match(line, /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, line);
  }
});

test("only the job that pushes data keeps the checkout's credentials", () => {
  for (const [name, workflow] of Object.entries({ ci, pages, refresh, singapore, routes })) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      assert.equal(job["runs-on"], "ubuntu-24.04"); // GitHub's own machines, and a version that does not change by itself
      for (const s of job.steps.filter((s) => s.uses?.startsWith(WRITE))) {
        const pushes = name === "refresh" && id === "publish";
        assert.equal(s.with?.["persist-credentials"], pushes ? undefined : false, `${name} ${id}`);
      }
    }
  }
});

test("CI: once per change, on new commits only, with every check", () => {
  assert.deepEqual(Object.keys(ci.on).sort(), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(ci.on.push, { branches: ["main"] });
  assert.equal(ci.on.pull_request, null);
  assert.deepEqual(ci.permissions, { contents: "read" });
  assert.deepEqual(ci.concurrency, { group: "ci-${{ github.event.pull_request.number || github.sha }}", "cancel-in-progress": "${{ github.event_name == 'pull_request' }}" });
  assert.deepEqual(Object.keys(ci.jobs), ["check", "browser"]);
  const browser = ci.jobs.browser!;
  assert.equal(at(browser, "npm ci"), 2);
  assert.deepEqual([browser.if, browser.permissions, browser.steps.at(-1)!.run, browser.steps.at(-1)!.env], [undefined, undefined, "npm run e2e", undefined]);
  inOrder(browser, "npm ci", "npx playwright install --only-shell chromium", "npm run e2e");
  const job = ci.jobs.check!;
  assert.equal(job.permissions, undefined);
  assert.equal(job.if, undefined);
  assert.equal(job.steps[0]!.with?.["fetch-depth"], 0);
  inOrder(job, "range=", "npm ci", "scripts/check-commits.sh", "release-check.ts --range", "npm run typecheck", "npm test", "scripts/build-web.sh");
  const range = "${{ steps.new.outputs.range }}";
  assert.equal(job.steps[at(job, "range=")]!.id, "new");
  assert.deepEqual([step(job, "scripts/check-commits.sh").run, step(job, "scripts/check-commits.sh").env], ['scripts/check-commits.sh "$RANGE"', { RANGE: range }]);
  const keys = step(job, "release-check.ts");
  assert.deepEqual([keys.run, keys.env], ['node scripts/release-check.ts --range "$RANGE"', { RANGE: range, PRIVATE_WORDS: "${{ secrets.PRIVATE_WORDS }}" }]);
  assert.equal(keys.if, "${{ !cancelled() && steps.install.outcome == 'success' }}");
  assert.equal(step(job, "npm ci").id, "install");
  for (const [where, part] of [[job, "scripts/build-web.sh"], [ci.jobs.browser!, "npm run e2e"]] as const) assert.equal(step(where, part).if, undefined, part);
  for (const part of ["range=", "npm ci", "check-commits.sh", "npm run typecheck", "npm test"]) assert.equal(step(job, part).if, undefined, part);
});

test("CI finds the right commits for each event", (t) => {
  const dir = tempDir(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
  git("init", "-q", "-b", "main");
  const commit = (m: string) => (git("-c", "user.name=x", "-c", "user.email=x@y.example", "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", m), git("rev-parse", "HEAD"));
  const [first, second] = [commit("1"), commit("2")];
  git("update-ref", "refs/remotes/origin/main", second);
  const find = step(ci.jobs.check!, "range=");
  assert.deepEqual(find.env, {
    EVENT: "${{ github.event_name }}", PR_BASE: "${{ github.event.pull_request.base.sha }}", PR_HEAD: "${{ github.event.pull_request.head.sha }}", BEFORE: "${{ github.event.before }}",
  });
  const output = join(tempDir(t), "output");
  const range = (env: Record<string, string>) => {
    writeFileSync(output, "");
    shell(find.run!, { ...env, GITHUB_OUTPUT: output }, dir);
    return /^range=(.*)\n$/.exec(readFileSync(output, "utf8"))?.[1];
  };
  assert.equal(range({ EVENT: "pull_request", PR_BASE: "a", PR_HEAD: "b" }), "a..b");
  assert.equal(range({ EVENT: "push", BEFORE: first }), `${first}..HEAD`);
  assert.equal(range({ EVENT: "push", BEFORE: "0".repeat(40) }), "HEAD");
  assert.equal(range({ EVENT: "push", BEFORE: "1".repeat(40) }), "HEAD"); // main was rewritten
  assert.equal(range({ EVENT: "workflow_dispatch" }), "HEAD~1..HEAD");
  commit("3");
  assert.equal(range({ EVENT: "workflow_dispatch" }), "origin/main..HEAD");
  git("checkout", "-q", "--detach", first);
  git("update-ref", "refs/remotes/origin/main", first);
  assert.equal(range({ EVENT: "workflow_dispatch" }), "HEAD"); // a main with one commit
});

const NJT = "${{ vars.NJ_TRANSIT }}";
const MUNI = "${{ vars.MUNI }}";
/** Before anything else is done, NJ Transit and Muni must have been switched on or off. */
function chooses(job: Job) {
  const choice = step(job, "on | off)");
  assert.ok(job.steps.indexOf(choice) < job.steps.findIndex((s) => s.uses));
  assert.deepEqual([choice.if, choice.env], [undefined, { NJ_TRANSIT: NJT, MUNI }]);
  const status = (NJ_TRANSIT: string, muni: string) => shell(choice.run!, { NJ_TRANSIT, MUNI: muni }).status;
  for (const [value, expected] of [["on", 0], ["off", 0], ["", 1], ["On", 1], ["yes", 1]] as const) {
    assert.equal(status(value, "on"), expected, value);
    assert.equal(status("off", value), expected, value);
  }
}

test("Pages: by hand only, from a public main that passed CI, after checking sources and result", () => {
  assert.deepEqual(Object.keys(pages.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.entries(pages.on.workflow_dispatch.inputs).map(([name, i]: [string, any]) => [name, i.type, i.default]), [["accept_smaller_timetable", "boolean", false]]);
  assert.deepEqual(pages.permissions, {});
  assert.deepEqual(pages.concurrency, { group: "pages", "cancel-in-progress": false });
  const { build, deploy } = pages.jobs as { build: Job; deploy: Job };
  assert.deepEqual(Object.keys(pages.jobs), ["build", "deploy", "alert", "solved"]);
  assert.deepEqual(build.permissions, { contents: "read", actions: "read", pages: "read" });
  assert.deepEqual(deploy.permissions, { pages: "write", "id-token": "write" });
  assert.equal(deploy.needs, "build");
  assert.equal(deploy.steps.length, 1);
  assert.match(deploy.steps[0]!.uses!, /^actions\/deploy-pages@/);
  assert.equal(at(build, '"$PRIVATE" = false'), 0);
  inOrder(build, '"$PRIVATE" = false', `uses:${WRITE}`, "workflows/ci.yml/runs", "npm ci", "release-check.ts --history HEAD", "last-timetable.sh", "build:njt", "check-data.ts --built --min-days 7", "--only=muni", "keep-muni.ts", "check-bayarea.ts", "scripts/build-web.sh", "npx playwright install --only-shell chromium", "npm run e2e", 'release-check.ts --dir "$RUNNER_TEMP/web"', "uses:actions/upload-artifact@", "uses:actions/upload-pages-artifact@");
  assert.deepEqual(build.steps.filter((s) => s.if).map((s) => [s.uses?.split("@")[0], s.if]), [["actions/upload-artifact", "vars.NJ_TRANSIT == 'on'"]]);
  chooses(build);
  assert.equal(build.steps.find((s) => s.uses?.startsWith(WRITE))!.with?.["fetch-depth"], 0);
  assert.equal(build.steps.at(-1)!.with?.path, "${{ runner.temp }}/web");
  assert.deepEqual(step(build, "scripts/build-web.sh").env, { WORKER_URL: "${{ vars.WORKER_URL }}", NJ_TRANSIT: NJT, MUNI });
  assert.deepEqual(step(build, "npm run e2e").env, { E2E_PUBLISHED: "${{ runner.temp }}/web", NJ_TRANSIT: NJT, MUNI, WORKER_URL: "${{ vars.WORKER_URL }}" });
  for (const part of ["--history", "release-check.ts --dir"]) assert.deepEqual(step(build, part).env, { PRIVATE_WORDS: "${{ secrets.PRIVATE_WORDS }}" });

  const guard = build.steps[0]!;
  assert.deepEqual(guard.env, { PRIVATE: "${{ github.event.repository.private }}", REF: "${{ github.ref }}" });
  const main = "refs/heads/main";
  assert.equal(shell(guard.run!, { PRIVATE: "false", REF: main }).status, 0);
  for (const [PRIVATE, REF] of [["true", main], ["", main], ["false", "refs/heads/x"], ["false", "refs/tags/main"]]) assert.notEqual(shell(guard.run!, { PRIVATE: PRIVATE!, REF: REF! }).status, 0);
});

/** A stand-in for the gh command that logs its arguments and answers with `replies`, one per call; the last one repeats. */
function fakeGh(dir: string, replies: string[]): string {
  put(dir, "replies", replies.join("\n") + "\n");
  put(dir, "gh", `#!/bin/bash\necho "$*" >> "${dir}/calls"\nn=$(wc -l < "${dir}/calls")\nt=$(wc -l < "${dir}/replies")\nprintf "%b\\n" "$(sed -n "$((n < t ? n : t))p" "${dir}/replies")"\n`);
  chmodSync(join(dir, "gh"), 0o755);
  return `${dir}:${process.env.PATH}`;
}

test("Pages asks GitHub whether CI passed on exactly this commit, not counting pull requests", (t) => {
  const { run, env } = step(pages.jobs.build!, "workflows/ci.yml/runs");
  assert.deepEqual(env, { GH_TOKEN: "${{ github.token }}" });
  assert.match(run!, /head_sha=\$GITHUB_SHA&branch=main&status=success/);
  assert.match(run!, /select\(\.event != "pull_request"\)/);
  for (const [reply, status] of [["1", 0], ["0", 1]] as const) {
    const dir = tempDir(t);
    assert.equal(shell(run!, { PATH: fakeGh(dir, [reply]), GITHUB_SHA: "abc", GITHUB_REPOSITORY: "o/r" }).status, status);
    assert.match(readFileSync(join(dir, "calls"), "utf8"), /repos\/o\/r\/actions\/workflows\/ci\.yml\/runs\?head_sha=abc&/);
  }
});

test("Pages: NJ Transit's timetable is compared with the last published one, and a failed build stops", (t) => {
  const build = pages.jobs.build!;
  const fetching = step(build, "last-timetable.sh");
  assert.deepEqual(fetching.env, { GH_TOKEN: "${{ github.token }}", SKIP: "${{ inputs.accept_smaller_timetable }}", NJ_TRANSIT: NJT });
  const run = (skip: string, ...replies: string[]) => fetch("on", skip, ...replies);
  const fetch = (njt: string, skip: string, ...replies: string[]) => {
    const [dir, temp] = [tempDir(t), tempDir(t)];
    const PATH = fakeGh(dir, replies);
    cpSync(fileURLToPath(new URL("../last-timetable.sh", import.meta.url)), join(dir, "scripts/last-timetable.sh"));
    if (replies.length === 3) put(temp, "previous/njt-stats.json", "old"); // what the download brings
    const { status } = shell(fetching.run!, { PATH, SKIP: skip, NJ_TRANSIT: njt, GITHUB_REPOSITORY: "o/r", RUNNER_TEMP: temp }, dir);
    const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
    return [status, read("calls").trim().split("\n").length, read("packages/data/dist-built/njt-stats.json"), read("calls")] as const;
  };
  const normal = run("", "77", "77", "");
  assert.deepEqual(normal.slice(0, 3), [0, 3, "old"]);
  assert.match(normal[3], /^api repos\/o\/r\/actions\/workflows\/pages\.yml\/runs\?branch=main&status=success&per_page=100 [^]*artifacts\?name=timetable&per_page=100 --jq [^\n]*select\(\.expired \| not\)[^]*run download 77 --repo o\/r --name timetable --dir /);
  assert.deepEqual(run("", "").slice(0, 3), [0, 1, ""]); // never published
  // The newest published version that has one: not 79, published without NJ Transit, nor 78, which was never online.
  assert.match(run("", "79\\n77\\n70", "78\\n77\\n70", "")[3], /run download 77 /);
  assert.deepEqual(run("", "77", "7").slice(0, 3), [1, 2, ""]); // none kept of a published one: only with the box
  assert.deepEqual(run("", "77", "").slice(0, 3), [1, 2, ""]);
  // A question that GitHub does not answer is not an answer: "nothing published before" would skip the comparison.
  for (const failing of [1, 2, 3]) {
    const dir = tempDir(t);
    const PATH = fakeGh(dir, ["77", "77", ""]);
    put(dir, "gh", readFileSync(join(dir, "gh"), "utf8") + `[ "$n" != ${failing} ]\n`);
    put(dir, "prev/njt-stats.json", "old");
    const script = fileURLToPath(new URL("../last-timetable.sh", import.meta.url));
    assert.notEqual(spawnSync("bash", [script, join(dir, "prev")], { cwd: dir, env: { PATH, GITHUB_REPOSITORY: "o/r" } }).status, 0, `call ${failing}`);
  }
  assert.equal(run("true", "77")[3], "");
  assert.equal(fetch("off", "", "77")[3], "");
  assert.notEqual(run("", "77", "77")[0], 0); // the download brought nothing

  // The command stands alone, so no fall is ever accepted by a workflow.
  const building = step(build, "build:njt");
  assert.deepEqual(building.run!.split("\n").map((l) => l.trim()).filter((l) => l.includes("build:njt")), ["npm run build:njt -w @train-time/data && exit 0"]);
  assert.match(building.run!, /\bexit 1\s*$/);
  assert.equal(JSON.parse(readFileSync(new URL("../../packages/data/package.json", import.meta.url), "utf8")).scripts["build:njt"], "node src/build-njt.ts");

  // Off: nothing is downloaded, and nothing checked. A command that ran would fail here.
  for (const part of ["build:njt", "--built"]) {
    assert.deepEqual(step(build, part).env, { NJ_TRANSIT: NJT });
    const bin = tempDir(t);
    for (const name of ["npm", "node", "sleep"]) (put(bin, name, "#!/bin/sh\nexit 9\n"), chmodSync(join(bin, name), 0o755));
    const status = (njt: string) => shell(step(build, part).run!, { PATH: `${bin}:${process.env.PATH}`, NJ_TRANSIT: njt, RUNNER_TEMP: bin }).status;
    assert.equal(status("off"), 0);
    assert.notEqual(status("on"), 0);
  }

  const check = step(build, "--built").run!;
  const called = (previous: boolean) => {
    const [bin, temp] = [tempDir(t), tempDir(t)];
    put(bin, "node", '#!/bin/sh\necho "$*"\nexit 3\n');
    chmodSync(join(bin, "node"), 0o755);
    if (previous) put(temp, "previous/x", "");
    const r = shell(check, { PATH: `${bin}:${process.env.PATH}`, NJ_TRANSIT: "on", RUNNER_TEMP: temp });
    assert.equal(r.status, 3);
    return r.stdout.trim().replace(temp, "TEMP");
  };
  assert.equal(called(false), "scripts/check-data.ts --built --min-days 7");
  assert.equal(called(true), "scripts/check-data.ts --built --min-days 7 --previous TEMP/previous");

  const by = (job: Job, action: string) => job.steps.find((s) => s.uses?.startsWith(`actions/${action}@`))!.with!;
  assert.deepEqual(by(build, "upload-artifact"), { name: "timetable", path: "packages/data/dist-built", "if-no-files-found": "error", "retention-days": 90 });
});

/** Three tries, and then the job stops: a version without Muni would delete it from phones. */
function buildsMuni(t: TestContext, building: Step, off: boolean) {
  let commands: string[] = [];
  const run = (muni: string, failures: number, accept = "false") => {
    const bin = tempDir(t);
    put(bin, "npm", `#!/bin/sh\necho "$*" >> "${bin}/calls"\n[ "$(wc -l < "${bin}/calls")" -gt ${failures} ]\n`);
    put(bin, "sleep", "#!/bin/sh\n");
    for (const name of ["npm", "sleep"]) chmodSync(join(bin, name), 0o755);
    const { status } = shell(building.run!, { PATH: `${bin}:${process.env.PATH}`, MUNI: muni, ACCEPT: accept });
    const calls = existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").trim().split("\n") : [];
    commands = [...new Set([...commands, ...calls])];
    return [status, calls.length];
  };
  assert.deepEqual([run("on", 0), run("on", 2), run("on", 3)], [[0, 1], [0, 3], [1, 3]]);
  if (off) assert.deepEqual(run("off", 0), [0, 0]);
  const usual = commands;
  commands = [];
  run("on", 0, "true");
  return { usual, accepting: commands };
}

test("a Bay Area timetable about to end holds back the Android app, but never the website; Muni's counts only if it is on", (t) => {
  const android = load("android.yml");
  const ending = android.on.workflow_dispatch.inputs.accept_ending_timetable;
  assert.deepEqual([ending.type, ending.default], ["boolean", false]);
  const ACCEPT = "${{ inputs.accept_ending_timetable }}";
  for (const [job, env, limit] of [[pages.jobs.build!, { MUNI }, ""], [android.jobs.build!, { MUNI, ACCEPT }, " --min-days 7"]] as const) {
    const check = step(job, "check-bayarea.ts");
    assert.deepEqual([check.if, check.env], [undefined, env]);
    const bin = tempDir(t);
    put(bin, "node", '#!/bin/sh\necho "$@" > "$OUT"\nexit "$STATUS"\n');
    chmodSync(join(bin, "node"), 0o755);
    const run = (muni: string, status: string, accept = "false") => {
      const result = shell(check.run!, { PATH: `${bin}:${process.env.PATH}`, OUT: join(bin, "out"), STATUS: status, MUNI: muni, ACCEPT: accept });
      return [result.status, readFileSync(join(bin, "out"), "utf8").trim()];
    };
    assert.deepEqual(run("off", "0"), [0, `scripts/check-bayarea.ts bart caltrain${limit}`]);
    assert.deepEqual(run("on", "0"), [0, `scripts/check-bayarea.ts bart caltrain muni${limit}`]);
    assert.deepEqual(run("on", "0", "true"), [0, "scripts/check-bayarea.ts bart caltrain muni"]);
    // Damaged data stops both, whatever is accepted.
    for (const accept of ["false", "true"]) assert.equal(run("on", "1", accept)[0], 1);
  }
});

test("Pages: Muni's timetable online is compared, and an issue tells of one that was cut short or ends", (t) => {
  const { build, deploy, alert } = pages.jobs as { build: Job; deploy: Job; alert: Job };
  const keep = step(build, "keep-muni.ts");
  assert.deepEqual([keep.id, keep.if, keep.env], ["muni", undefined, { MUNI, GH_TOKEN: "${{ github.token }}" }]);
  assert.deepEqual(build.outputs, { muni: "${{ steps.muni.outputs.note }}", muni_kind: "${{ steps.muni.outputs.kind }}" });
  const run = (muni: string, address: string, status = 0) => {
    const dir = tempDir(t);
    const path = fakeGh(dir, [address]);
    put(dir, "bin-node/node", `#!/bin/sh\necho "$*" > "${dir}/node-ran"\nexit ${status}\n`);
    chmodSync(join(dir, "bin-node/node"), 0o755);
    const done = shell(keep.run!, { PATH: `${join(dir, "bin-node")}:${path}`, MUNI: muni, GITHUB_REPOSITORY: "o/r" });
    return [done.status, existsSync(join(dir, "node-ran")) ? readFileSync(join(dir, "node-ran"), "utf8").trim() : ""];
  };
  assert.deepEqual(run("off", "x"), [0, ""]);
  assert.deepEqual(run("on", "https://o.example/r/"), [0, "scripts/keep-muni.ts https://o.example/r/"]);
  assert.equal(run("on", "https://o.example/r/", 1)[0], 1);
  // It neither waits for the publication nor holds it back.
  assert.deepEqual([alert.needs, alert.if, deploy.needs], ["build", "needs.build.outputs.muni != ''", "build"]);
  assert.match(alert.steps[1]!.env!.BODY!, /^\$\{\{ needs\.build\.outputs\.muni \}\} /);
  alerts(alert, "Muni's timetable needs a look", "${{ needs.build.outputs.muni_kind }}");
  closes(pages.jobs.solved!, alert, ["build", "deploy"], "needs.build.outputs.muni == ''");
});

test("Pages: Muni is built if it is on, and nothing is published without it then", (t) => {
  const building = step(pages.jobs.build!, "--only=muni");
  assert.deepEqual([building.if, building.env], [undefined, { MUNI }]);
  // Also from a file that has ended: else nothing at all could be published.
  const command = "run build -w @train-time/bayarea -- --only=muni --accept-ending";
  assert.deepEqual(buildsMuni(t, building, true), { usual: [command], accepting: [command] });
});

test("run-and-wait fails unless its own run succeeds on the right commit", (t) => {
  const script = fileURLToPath(new URL("../run-and-wait.sh", import.meta.url));
  const run = (...replies: string[]) => {
    const dir = tempDir(t);
    const r = spawnSync("sh", [script, "ci.yml", "abc"], { encoding: "utf8", env: { PATH: fakeGh(dir, replies), GITHUB_REPOSITORY: "o/r", PAUSE: "0" } });
    return [r.status, readFileSync(join(dir, "calls"), "utf8")] as const;
  };
  // Replies: newest run before, the start, newest run after (still the old one, then ours), its states.
  const [status, calls] = run("7 old", "", "7 old", "8 abc", "queued null", "in_progress null", "completed success");
  assert.equal(status, 0);
  assert.match(calls, /--method POST repos\/o\/r\/actions\/workflows\/ci\.yml\/dispatches -f ref=main/);
  assert.equal(run("7 old", "", "8 abc", "completed failure")[0], 1);
  assert.equal(run("7 old", "", "8 abc", "completed cancelled")[0], 1);
  assert.equal(run("7 old", "", "8 other", "completed success")[0], 1);
  assert.equal(run("7 old", "", "7 old")[0], 1); // never starts
  const [unfinished, asked] = run("7 old", "", "8 abc", "in_progress null"); // never ends
  assert.equal(unfinished, 1);
  assert.ok(asked.split("\n").filter((l) => l.includes("/runs/8")).length >= 140); // 35 minutes at 15 seconds each
});

/** One issue is opened, and later failures are added to it. */
function closes(solved: Job, alert: Job, needs: string | string[], condition: string, title = alert.steps[1]!.env!.TITLE) {
  // Without always(), it runs only if every job it needs succeeded.
  assert.deepEqual([solved.needs, solved.if, solved.permissions], [needs, condition, { contents: "read", issues: "write" }]);
  assert.deepEqual(solved.steps[0], alert.steps[0]);
  const { env, run } = solved.steps[1]!;
  assert.equal(run, "node scripts/tell.mjs");
  assert.deepEqual([env!.GH_TOKEN, env!.TITLE, Object.keys(env!)], ["${{ github.token }}", title, ["GH_TOKEN", "TITLE", "SOLVED"]]);
  assert.match(env!.SOLVED!, /^Works again: .*actions\/runs\/\$\{\{ github\.run_id \}\}\.$/);
}
function alerts(alert: Job, title: string, kind: string) {
  assert.deepEqual(alert.permissions, { contents: "read", issues: "write" });
  assert.equal(alert.steps.length, 2);
  assert.match(alert.steps[0]!.uses!, /^actions\/checkout@/);
  const { env, run } = alert.steps[1]!;
  assert.equal(run, "node scripts/tell.mjs");
  assert.deepEqual([env!.GH_TOKEN, env!.TITLE, env!.KIND], ["${{ github.token }}", title, kind]);
  assert.match(env!.BODY!, /actions\/runs\/\$\{\{ github\.run_id \}\}/);
}

test("data refresh: off until switched on, regular, and its rights are split between jobs", () => {
  assert.deepEqual(Object.keys(refresh.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.match(refresh.on.schedule[0].cron, /^\d+ \d+ \* \* \*$/); // daily: a new timetable must be in the app within three business days
  assert.equal(refresh.on.workflow_dispatch.inputs.commit.default, false);
  assert.deepEqual(refresh.permissions, {});
  assert.deepEqual(refresh.concurrency, { group: "refresh-data", "cancel-in-progress": false });
  assert.deepEqual(Object.fromEntries(Object.entries(refresh.jobs).map(([id, j]) => [id, j.permissions])), {
    build: { contents: "read" },
    bayarea: { contents: "read" },
    publish: { contents: "write" },
    republish: { contents: "read", actions: "write" },
    alert: { contents: "read", issues: "write" },
    solved: { contents: "read", issues: "write" },
  });
  for (const id of ["build", "bayarea"]) assert.equal(refresh.jobs[id]!.if, "github.event_name == 'workflow_dispatch' || vars.DATA_REFRESH == 'on'");
});

test("data refresh: the build is checked and tested, and never told to accept a fall", () => {
  const build = refresh.jobs.build!;
  inOrder(build, "npm ci", "cp -r packages/data/dist-data", "@train-time/data", 'check-data.ts --previous "$RUNNER_TEMP/previous"', "npm run typecheck", "npm test", "uses:actions/upload-artifact@");
  assert.deepEqual(build.steps.filter((s) => s.if || s.env), []);
  assert.equal(build.env, undefined);
  // The command stands alone, so no option of any spelling can be passed to it.
  const lines = Object.values(refresh.jobs).flatMap(runs).join("\n").split("\n").filter((l) => /@train-time\/data|build\.ts/.test(l));
  assert.deepEqual(lines.map((l) => l.trim()), ["npm run build -w @train-time/data && exit 0"]);
  const script = JSON.parse(readFileSync(new URL("../../packages/data/package.json", import.meta.url), "utf8")).scripts.build;
  assert.equal(script, "node src/build.ts");
  assert.match(step(build, "@train-time/data").run!, /\bexit 1\s*$/);
});

test("data refresh: BART and Caltrain are built apart, and what one could do is kept when the other fails", (t) => {
  const job = refresh.jobs.bayarea!;
  assert.equal(job.needs, undefined);
  inOrder(job, "npm ci", "cp -r packages/bayarea/data", "--only=bart,caltrain", "--previous", "npm run typecheck", "npm test", "uses:actions/upload-artifact@", "ready=true", "--min-days 7");
  assert.deepEqual(job.outputs, { ready: "${{ steps.ready.outputs.ready }}" });
  assert.equal(step(job, "ready=true").id, "ready");
  assert.deepEqual(job.steps.filter((s) => s.if), []);
  // No option to accept a fall can be passed in any workflow. The one for Muni's last days accepts no other fault.
  const all = readdirSync(folder).flatMap((name) => Object.values(load(name).jobs).flatMap(runs)).join("\n");
  assert.deepEqual([...new Set(all.split("\n").filter((l) => l.includes("@train-time/bayarea")).map((l) => l.trim()))].sort(), [
    'if npm run build -w @train-time/bayarea -- --only=bart,caltrain; then echo "all=true" >> "$GITHUB_OUTPUT"; exit 0; fi',
    'npm run build -w @train-time/bayarea -- "${options[@]}" && exit 0', "npm run build -w @train-time/bayarea -- --only=muni --accept-ending && exit 0"].sort());
  assert.doesNotMatch(all, /--accept(?!-ending\b)/);
  assert.equal(JSON.parse(readFileSync(new URL("../../packages/bayarea/package.json", import.meta.url), "utf8")).scripts.build, "node scripts/refresh.ts");

  const building = step(job, "--only=bart,caltrain");
  assert.equal(building.id, "built");
  const last = job.steps.at(-1)!;
  assert.deepEqual(last.env, { ALL: "${{ steps.built.outputs.all }}" });
  const run = (failures: number) => {
    const bin = tempDir(t);
    put(bin, "npm", `#!/bin/sh\necho x >> "${bin}/calls"\n[ "$(wc -l < "${bin}/calls")" -gt ${failures} ]\n`);
    for (const name of ["sleep", "node"]) put(bin, name, "#!/bin/sh\n");
    for (const name of ["npm", "sleep", "node"]) chmodSync(join(bin, name), 0o755);
    const [PATH, output] = [`${bin}:${process.env.PATH}`, join(bin, "output")];
    writeFileSync(output, "");
    assert.equal(shell(building.run!, { PATH, GITHUB_OUTPUT: output }).status, 0);
    return shell(last.run!, { PATH, ALL: readFileSync(output, "utf8").trim().replace("all=", "") }).status;
  };
  assert.deepEqual([run(0), run(2), run(3)], [0, 0, 1]);
});

test("data refresh: the job that writes installs nothing, checks again, and commits only data under the project identity", () => {
  const { publish } = refresh.jobs as { publish: Job };
  assert.deepEqual(publish.needs, ["build", "bayarea"]);
  assert.equal(publish.if, "${{ !cancelled() && (needs.build.result == 'success' || needs.bayarea.outputs.ready == 'true') }}");
  assert.doesNotMatch(runs(publish).join("\n"), /\bnpm\b|\bnpx\b/);
  inOrder(publish, `uses:${WRITE}`, 'mv packages/data/dist-data "$RUNNER_TEMP/previous"', "uses:actions/download-artifact@", 'check-data.ts --previous "$RUNNER_TEMP/previous"', "git push");
  inOrder(publish, "uses:actions/download-artifact@", 'mv packages/bayarea/data "$RUNNER_TEMP/previous-bayarea"', 'check-bayarea.ts bart caltrain --previous "$RUNNER_TEMP/previous-bayarea"', "git push");
  // Each half is replaced only by what its own job made, and that is always checked.
  const [newYork, bay] = ["needs.build.result == 'success'", "needs.bayarea.outputs.ready == 'true'"];
  assert.deepEqual(publish.steps.slice(2, -1).map((s) => [s.id, s.if]), [[undefined, newYork], [undefined, newYork], ["check", newYork], [undefined, bay], [undefined, bay], ["bayarea", bay]]);
  const commit = step(publish, "git push");
  assert.equal(commit.if, "(steps.check.outputs.changed == 'true' || steps.bayarea.outputs.changed == 'true') && (github.event_name == 'schedule' || inputs.commit)");
  assert.deepEqual(commit.env, { NEW_YORK: "${{ steps.check.outputs.changed }}", BAY_AREA: "${{ steps.bayarea.outputs.changed }}" });
  const parts = ["user.name saurabhmalani1994\n", "user.email 29530680+saurabhmalani1994@users.noreply.github.com\n", "core.hooksPath .githooks", "unexpected files.\"; exit 1", "git commit ", "scripts/check-commits.sh HEAD~1..HEAD", "git push origin HEAD:main"];
  assert.deepEqual(parts.map((p) => commit.run!.indexOf(p)), parts.map((p) => commit.run!.indexOf(p)).sort((a, b) => a - b));
  assert.ok(parts.every((p) => commit.run!.includes(p)));
  assert.doesNotMatch(commit.run!, /--force|--no-verify|\s-f\s|\+HEAD/);
});

test("data refresh: every job works on main, and hands over exactly the data folders", () => {
  for (const [id, job] of Object.entries(refresh.jobs)) for (const s of job.steps.filter((s) => s.uses?.startsWith(WRITE))) assert.equal(s.with?.ref, "main", id);
  const by = (job: Job, action: string) => job.steps.filter((s) => s.uses?.startsWith(`actions/${action}@`)).map((s) => s.with!);
  const up = ["build", "bayarea"].flatMap((id) => by(refresh.jobs[id]!, "upload-artifact"));
  assert.deepEqual(up.map((u) => [u.name, u.path, u["if-no-files-found"]]), [["dist-data", "packages/data/dist-data", "error"], ["bayarea", "packages/bayarea/data", "error"]]);
  assert.deepEqual(by(refresh.jobs.publish!, "download-artifact"), up.map(({ name, path }) => ({ name, path })));
});

test("data refresh: the commit step, run against a real repository", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const script = step(refresh.jobs.publish!, "git push").run!;
  const env = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } }).trim();
  const attempt = (change: (dir: string, server: string) => void, changed = { NEW_YORK: "true", BAY_AREA: "true" }) => {
    const server = tempDir(t);
    git(server, "init", "-q", "--bare", "-b", "main");
    const dir = join(tempDir(t), "clone");
    git(server, "clone", "-q", server, dir);
    for (const path of [".githooks", "scripts/check-commits.sh", "scripts/messages.txt"]) cpSync(join(root, path), join(dir, path), { recursive: true });
    put(dir, "packages/data/dist-data/old.json", "{}");
    for (const system of ["bart", "caltrain"]) put(dir, `packages/bayarea/data/${system}/index.json`, "{}");
    git(dir, "add", "-A");
    git(dir, "-c", `user.name=${ME.name}`, "-c", `user.email=${ME.email}`, "commit", "-qm", "First");
    git(dir, "push", "-q", "origin", "main");
    const before = git(server, "rev-parse", "main");
    change(dir, server);
    const { status } = shell(script, { ...env, ...changed }, dir);
    const after = git(server, "rev-parse", "main");
    return { status, pushed: after !== before, after, server };
  };
  const good = attempt((dir) => {
    put(dir, "packages/data/dist-data/stations.json", "[]");
    rmSync(join(dir, "packages/data/dist-data/old.json"));
    put(dir, "node_modules/x.js", "not data, and not committed");
  });
  assert.deepEqual([good.status, good.pushed], [0, true]);
  assert.equal(git(good.server, "log", "-1", "--format=%an <%ae> %cn <%ce>", "main"), `${ME.name} <${ME.email}> ${ME.name} <${ME.email}>`);
  assert.equal(git(good.server, "diff", "--name-only", "--no-renames", "main~1", "main"), "packages/data/dist-data/old.json\npackages/data/dist-data/stations.json");

  const same = attempt(() => {});
  assert.deepEqual([same.status, same.pushed], [0, false]);
  const bay = (dir: string) => {
    for (const name of ["bart/index.json", "bart/NOTICE.md", "caltrain/stations/san_jose-1.json"]) put(dir, `packages/bayarea/data/${name}`, "new");
    put(dir, "packages/data/dist-data/stations.json", "[]");
  };
  const files = (of: { server: string }) => git(of.server, "diff", "--name-only", "main~1", "main").replaceAll("packages/", "").split("\n");
  const [ny, bart] = ["data/dist-data/stations.json", ["bayarea/data/bart/NOTICE.md", "bayarea/data/bart/index.json", "bayarea/data/caltrain/stations/san_jose-1.json"]] as const;
  assert.deepEqual(files(attempt(bay)), [...bart, ny]);
  // Only what is new for riders. An empty value is a half that was not built.
  assert.deepEqual(files(attempt(bay, { NEW_YORK: "false", BAY_AREA: "true" })), bart);
  assert.deepEqual(files(attempt(bay, { NEW_YORK: "true", BAY_AREA: "" })), [ny]);
  for (const name of ["bart/run.sh", "caltrain/x/y.json", "bart/stations/.a.json"]) {
    const { status, pushed } = attempt((dir) => put(dir, `packages/bayarea/data/${name}`, "x"));
    assert.deepEqual([status, pushed], [1, false], name);
  }
  // Muni's data never gets into the repository, not even from the build's own folder.
  const muni = attempt((dir) => (bay(dir), put(dir, "packages/bayarea/data/muni/index.json", "{}")));
  assert.deepEqual(files(muni), [...bart, ny]);
  const stray = attempt((dir) => put(dir, "packages/data/dist-data/run.sh", "x"));
  assert.deepEqual([stray.status, stray.pushed], [1, false]);
  // Someone else pushed meanwhile: fail, and never overwrite it.
  const raced = attempt((dir, server) => {
    const other = join(tempDir(t), "other");
    git(server, "clone", "-q", server, other);
    git(other, "-c", "user.name=x", "-c", "user.email=x@y.example", "commit", "-q", "--allow-empty", "-m", "Moved");
    git(other, "push", "-q", "origin", "main");
    put(dir, "packages/data/dist-data/stations.json", "[]");
  });
  assert.notEqual(raced.status, 0);
  assert.equal(git(raced.server, "log", "-1", "--format=%s", "main"), "Moved");
});

test("data refresh: publishing again waits for CI and for the result, and every failure raises an alert", (t) => {
  const { republish, alert } = refresh.jobs as { republish: Job; alert: Job };
  assert.deepEqual(republish.needs, ["build", "bayarea", "publish"]);
  assert.equal(republish.if, "${{ !cancelled() && needs.build.result != 'skipped' && github.event_name == 'schedule' }}");
  assert.equal(republish.steps.length, 2);
  const publishing = step(republish, "run-and-wait.sh pages.yml");
  assert.deepEqual([publishing.if, publishing.env], [undefined, { GH_TOKEN: "${{ github.token }}" }]);

  const dir = tempDir(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
  git("init", "-q", "-b", "main");
  git("-c", "user.name=x", "-c", "user.email=x@y.example", "commit", "-q", "--allow-empty", "-m", "x");
  const head = git("rev-parse", "HEAD");
  /** `published` is the last successful publishing run, `passed` the number of CI runs that passed on main as it is. */
  const waits = (published: string, passed: string, failing = "") => {
    const log = tempDir(t);
    put(dir, "scripts/run-and-wait.sh", `#!/bin/sh\necho "$*" >> "${log}/started"\n[ "$1" != "${failing}" ]\n`);
    chmodSync(join(dir, "scripts/run-and-wait.sh"), 0o755);
    put(log, "started", "");
    const { status } = shell(publishing.run!, { PATH: fakeGh(log, [published, passed]), GITHUB_REPOSITORY: "o/r" }, dir);
    const calls = readFileSync(join(log, "calls"), "utf8").trim().split("\n");
    assert.match(calls[0]!, /^api repos\/o\/r\/actions\/workflows\/pages\.yml\/runs\?branch=main&status=success&per_page=1 /);
    if (calls[1]) assert.ok(calls[1].includes(`ci.yml/runs?head_sha=${head}&branch=main&status=success`) && calls[1].includes('.event != "pull_request"'));
    return [status, readFileSync(join(log, "started"), "utf8")];
  };
  const [tests, publication] = [`ci.yml ${head}\n`, `pages.yml ${head}\n`];
  assert.deepEqual(waits("5", "1"), [0, publication]); // every day, for a new timetable
  assert.deepEqual(waits("5", "0"), [0, tests + publication]);
  assert.deepEqual(waits("5", "0", "ci.yml"), [1, tests]);
  assert.deepEqual(waits("5", "1", "pages.yml"), [1, publication]);
  assert.deepEqual(waits("", "1"), [0, ""]); // the first time is a person's decision

  assert.deepEqual(alert.needs, ["build", "bayarea", "publish", "republish"]);
  assert.equal(alert.if, "always() && github.event_name == 'schedule' && (contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled'))");
  alerts(alert, "Scheduled data refresh failed", ["build", "bayarea", "publish", "republish"].map((id) => "${{ needs." + id + ".result }}").join(", "));
  closes(refresh.jobs.solved!, alert, ["build", "bayarea", "publish", "republish"], "github.event_name == 'schedule'");
});

test("Android: started by hand only, and only the signing job, which installs nothing, sees the key", (t) => {
  const android = load("android.yml");
  assert.deepEqual(Object.keys(android.on), ["workflow_dispatch"]);
  assert.deepEqual(android.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(android.jobs), ["build", "sign"]);
  const { build, sign } = android.jobs as { build: Job; sign: Job };
  for (const job of [build, sign]) {
    assert.equal(job["runs-on"], "ubuntu-24.04");
    const checkouts = job.steps.filter((s) => s.uses?.startsWith(WRITE));
    assert.deepEqual(checkouts.map((s) => s.with?.["persist-credentials"]), [false]);
  }
  assert.doesNotMatch(JSON.stringify(build), /secrets\b|environment/);
  assert.deepEqual([build.permissions, sign.permissions], [{ contents: "read", actions: "read" }, undefined]);
  assert.equal(sign.needs, "build");
  assert.equal(sign.if, "${{ !inputs.write_checksums }}");
  assert.doesNotMatch(runs(sign).join("\n"), /\b(?:npm|npx|gradle)\b/);
  // The key is in one step, after the check of the APK, and only on main.
  assert.deepEqual(sign.steps.flatMap((s, i) => (/secrets\./.test(JSON.stringify(s)) ? [i] : [])), [at(sign, "sign.sh")]);
  assert.ok(at(sign, "check-apk.mjs") < at(sign, "sign.sh"));
  assert.match(String(sign.environment), /github\.ref == 'refs\/heads\/main' && .*'android-signing'/);
  inOrder(build, "last-timetable.sh", "npm ci", "npm run build:njt -w @train-time/data", "--built --min-days 7", "npm run build -w @train-time/web", "npm run sync");
  chooses(build);
  // The site for newer timetables is tried before anything is built, and is the same in the program, the page's policy and the check.
  const SITE = "${{ vars.SITE_URL }}";
  inOrder(build, "scripts/site.mjs", "npm ci", "npm run build -w @train-time/web");
  assert.equal(step(build, "scripts/site.mjs").if, undefined);
  assert.deepEqual([(android.jobs.build as any).env.SITE_URL, step(build, "npm run build -w @train-time/web").env!.VITE_SITE_URL, step(sign, "check-apk.mjs").env!.SITE_URL], [SITE, SITE, SITE]);
  // Only a warning: the site may be about to get it.
  const lacks = step(build, "/newest.json");
  assert.deepEqual([lacks.if, lacks.env], ["vars.SITE_URL != ''", { NJ_TRANSIT: NJT, MUNI }]);
  inOrder(build, "scripts/site.mjs", "/newest.json", "npm ci");
  const bin = tempDir(t);
  put(bin, "curl", '#!/bin/sh\nfor last; do :; done\necho "$last" >> "$ASKED"\n[ "$last" != https://s.example/a/bayarea/muni/newest.json ]\n');
  chmodSync(join(bin, "curl"), 0o755);
  for (const [NJ_TRANSIT, MUNI, asked, warnings] of [["on", "on", ["njt", "bayarea/muni"], 1], ["on", "off", ["njt"], 0], ["off", "off", [], 0]] as const) {
    put(bin, "asked", "");
    const { status, stdout } = shell(lacks.run!, { PATH: `${bin}:${process.env.PATH}`, ASKED: join(bin, "asked"), SITE_URL: "https://s.example/a", NJ_TRANSIT, MUNI });
    assert.deepEqual([status, stdout.match(/::warning::The site has no bayarea\/muni/g)?.length ?? 0, stdout.match(/::warning::/g)?.length ?? 0], [0, warnings, warnings]);
    assert.deepEqual(readFileSync(join(bin, "asked"), "utf8").split("\n").filter(Boolean), asked.map((folder) => `https://s.example/a/${folder}/newest.json`));
  }
  for (const part of ["last-timetable.sh", "build:njt", "--built"]) assert.equal(step(build, part).if, "vars.NJ_TRANSIT == 'on'");
  // The same comparison as for the web app, and no way round it here. Only that step sees GitHub's token.
  assert.equal(step(build, "last-timetable.sh").run, 'scripts/last-timetable.sh "$RUNNER_TEMP/previous"');
  assert.equal(step(build, "--built").run, step(pages.jobs.build!, "--built").run!.replace(/^if \[ "\$NJ_TRANSIT".*\n/, ""));
  assert.deepEqual(build.steps.filter((s) => /github\.token/.test(JSON.stringify(s))), [step(build, "last-timetable.sh")]);
  const { NJ_TRANSIT, REQUIRE_NJT } = step(build, "npm run build -w @train-time/web").env!;
  assert.deepEqual([NJ_TRANSIT, REQUIRE_NJT], [NJT, "${{ vars.NJ_TRANSIT == 'on' && '1' || '' }}"]);
  const muni = step(build, "--only=muni");
  assert.equal(muni.if, "vars.MUNI == 'on'");
  // An app that was built without a site keeps what it came with, so an ending timetable needs the box ticked.
  assert.deepEqual(muni.env, { ACCEPT: "${{ inputs.accept_ending_timetable }}" });
  const command = "run build -w @train-time/bayarea -- --only=muni";
  assert.deepEqual(buildsMuni(t, muni, false), { usual: [command], accepting: [`${command} --accept-ending`] });
  inOrder(build, "--only=muni", "check-bayarea.ts", "npm run build -w @train-time/web", "check-dist.ts packages/web/dist", "npm run sync");
  assert.deepEqual(step(build, "check-dist.ts").env, { NJ_TRANSIT: NJT, MUNI });
  const { NJ_TRANSIT: njtInApk, MUNI: muniInApk } = step(sign, "check-apk.mjs").env!;
  assert.deepEqual([njtInApk, muniInApk], [NJT, MUNI]);
  // The script refuses a key other than the one whose fingerprint it is given.
  assert.deepEqual(step(sign, "sign.sh").env, {
    KEYSTORE_BASE64: "${{ secrets.ANDROID_KEYSTORE_BASE64 }}", KEYSTORE_PASSWORD: "${{ secrets.ANDROID_KEYSTORE_PASSWORD }}", KEY_ALIAS: "${{ secrets.ANDROID_KEY_ALIAS }}",
    CERT_SHA256: "${{ github.ref == 'refs/heads/main' && vars.ANDROID_CERT_SHA256 || '' }}",
  });
});

test("the subway's route codes: checked on weekday mornings in New York, reported, never committed", () => {
  assert.deepEqual([Object.keys(routes.on).sort(), routes.permissions], [["schedule", "workflow_dispatch"], {}]);
  const [, minute, hour] = /^(\d+) (\d+) \* \* 1-5$/.exec(routes.on.schedule[0].cron)!;
  // The expresses run between 7 and 9, in winter and in summer, with time left for the further tries.
  for (const day of ["2027-01-13", "2027-07-14"]) {
    const [h, m] = new Date(`${day}T${hour}:${minute}:00Z`).toLocaleTimeString("en-GB", { timeZone: "America/New_York" }).split(":").map(Number);
    assert.ok(h! * 60 + m! >= 7 * 60 && h! * 60 + m! <= 8 * 60 + 40, day);
  }
  const { check, alert, solved } = routes.jobs as { check: Job; alert: Job; solved: Job };
  assert.deepEqual([check.permissions, check.outputs], [{ contents: "read" }, { kind: "${{ steps.routes.outputs.kind }}" }]);
  assert.equal(check.if, "github.event_name == 'workflow_dispatch' || vars.DATA_REFRESH == 'on'");
  assert.equal(check.steps[0]!.with?.ref, "main");
  inOrder(check, "npm ci", "check-live-routes.ts");
  assert.deepEqual([step(check, "check-live-routes.ts").id, step(check, "check-live-routes.ts").run], ["routes", "node scripts/check-live-routes.ts"]);
  assert.equal(alert.needs, "check");
  assert.equal(alert.if, "always() && github.event_name == 'schedule' && (needs.check.result == 'failure' || needs.check.result == 'cancelled')");
  // Two issues. An unknown code is not dealt with by being absent one morning, so nothing closes that one by itself.
  const unread = "The live subway feeds could not be checked for unknown route codes";
  const words = /contains\(needs\.check\.outputs\.kind, '([^']+)'\) && '([^']+)' \|\| '([^']+)' \}\}$/.exec(alert.steps[1]!.env!.TITLE!)!;
  assert.deepEqual([words[1], words[3]], ["unknown route codes", unread]);
  assert.notEqual(words[2], unread);
  alerts(alert, alert.steps[1]!.env!.TITLE!, "${{ needs.check.outputs.kind || needs.check.result }}");
  closes(solved, alert, "check", "github.event_name == 'schedule'", unread);
});

test("Singapore's stops: checked monthly, reported, never committed", (t) => {
  assert.deepEqual(Object.keys(singapore.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.match(singapore.on.schedule[0].cron, /^\d+ \d+ \d+ \* \*$/);
  const { check, alert } = singapore.jobs as { check: Job; alert: Job };
  assert.deepEqual(check.permissions, { contents: "read" });
  assert.equal(check.if, "github.event_name == 'workflow_dispatch' || vars.DATA_REFRESH == 'on'");
  assert.equal(step(check, "npm run refresh").run, "npm run refresh -w @train-time/singapore"); // no option to accept a fall
  inOrder(check, "npm ci", "cp packages/singapore", "npm run refresh", "comm -3");
  assert.equal(alert.needs, "check");
  assert.match(alert.if!, /^always\(\) && github\.event_name == 'schedule' && \(needs\.check\.result == 'failure' \|\| .*'cancelled'.*changed != '0'\)\)$/);
  alerts(alert, "Singapore's stops have changed, or could not be checked", "${{ needs.check.result }}");
  closes(singapore.jobs.solved!, alert, "check", "github.event_name == 'schedule' && needs.check.outputs.changed == '0'");
  assert.equal(check.steps[0]!.with?.ref, "main");

  const compare = step(check, "comm -3");
  assert.deepEqual([compare.id, check.outputs], ["compare", { changed: "${{ steps.compare.outputs.changed }}" }]);
  const stops = (at: string, ...names: string[]) => JSON.stringify({ generatedAt: at, stations: names.map((name, i) => ({ id: `sgbus:${i}`, name })) });
  for (const [after, changed] of [[stops("later", "A", "B"), 0], [stops("later", "A", "C"), 2], [stops("later", "A", "B", "C"), 1]] as const) {
    const dir = tempDir(t);
    put(dir, "before.json", stops("now", "A", "B"));
    put(dir, "packages/singapore/data/stations-sg.json", after);
    assert.equal(shell(compare.run!, { RUNNER_TEMP: dir, GITHUB_OUTPUT: join(dir, "output") }, dir).status, 0);
    assert.equal(readFileSync(join(dir, "output"), "utf8"), `changed=${changed}\n`);
  }
});
