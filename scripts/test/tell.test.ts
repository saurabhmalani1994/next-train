import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const BOT = "github-actions[bot]";
const TITLE = "Trains are late";
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const said = (kind: string, days: number, login = BOT) => ({ user: { login }, created_at: ago(days), body: `Text\n\n<!-- kind: ${kind} -->` });
const issue = (kind: string, days: number, more: object = {}) => ({ number: 12, title: TITLE, ...said(kind, days), ...more });

/** Runs the script against a stand-in for GitHub. Returns what it wrote there. */
async function tell(t: TestContext, open: object[], comments: object[] = [], { status = 200, env = {} }: { status?: number; env?: Record<string, string> } = {}) {
  const wrote: [path: string, body: any][] = [];
  const methods: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const url = new URL(request.url!, "http://x");
    assert.equal(request.headers.authorization, "Bearer t");
    if (request.method !== "GET") wrote.push([url.pathname, JSON.parse(body)]);
    if (request.method !== "GET") methods.push(request.method!);
    const page = Number(url.searchParams.get("page"));
    const list = url.pathname.endsWith("/comments") ? comments : open;
    if (request.method === "GET" && list === open) assert.equal(url.searchParams.get("state"), "open");
    response.writeHead(status).end(JSON.stringify(request.method !== "GET" ? { html_url: "https://x" } : list.slice((page - 1) * 100, page * 100)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const child = spawn(process.execPath, [fileURLToPath(new URL("../tell.mjs", import.meta.url))], {
    stdio: "ignore",
    env: { GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GH_TOKEN: "t", GITHUB_REPOSITORY: "o/r", TITLE, KIND: "late", BODY: "They are late.", ...env },
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.deepEqual(methods, wrote.map(([, sent]) => (sent.state ? "PATCH" : "POST")));
  return { code, wrote };
}
const text = "They are late.\n\n<!-- kind: late -->";
const opened = { code: 0, wrote: [["/repos/o/r/issues", { title: TITLE, body: text }]] };
const commented = { code: 0, wrote: [["/repos/o/r/issues/12/comments", { body: text }]] };
const quiet = { code: 0, wrote: [] };

test("a problem opens an issue, unless Actions itself has one open with that title", async (t) => {
  assert.deepEqual(await tell(t, []), opened);
  assert.deepEqual(await tell(t, [issue("late", 1, { title: "Another" }), issue("late", 1, { user: { login: "somebody" } }), issue("late", 1, { pull_request: {} })]), opened);
  // Also if it is far down the list.
  const others = Array.from({ length: 150 }, (_, i) => issue("late", 1, { number: 100 + i, title: "Another" }));
  assert.deepEqual(await tell(t, [...others, issue("late", 1)]), quiet);
});

test("an open issue is added to when the kind of problem changes, or after a week", async (t) => {
  assert.deepEqual(await tell(t, [issue("late", 6)]), quiet);
  assert.deepEqual(await tell(t, [issue("late", 8)]), commented);
  assert.deepEqual(await tell(t, [issue("gone", 1)]), commented);
  assert.deepEqual(await tell(t, [issue("late", 20)], [said("late", 6)]), quiet);
  assert.deepEqual(await tell(t, [issue("late", 20)], [said("late", 8)]), commented);
  // The newest counts: it was late, then gone, and is late again.
  assert.deepEqual(await tell(t, [issue("late", 5)], [said("gone", 3)]), commented);
  assert.deepEqual(await tell(t, [issue("late", 5)], [said("late", 1), said("gone", 3)]), quiet);
  // Nobody else can silence it.
  assert.deepEqual(await tell(t, [issue("gone", 1)], [said("late", 0, "somebody")]), commented);
});

test("when all is well, the issues of Actions itself are closed, and nobody else's", async (t) => {
  const env = { SOLVED: "Works again.", KIND: "", BODY: "" };
  assert.deepEqual(await tell(t, [], [], { env }), quiet);
  assert.deepEqual(await tell(t, [issue("late", 1, { title: "Another" }), issue("late", 1, { user: { login: "somebody" } }), issue("late", 1, { pull_request: {} })], [], { env }), quiet);
  assert.deepEqual(await tell(t, [issue("late", 1), issue("gone", 9, { number: 7 })], [said("late", 0)], { env }), {
    code: 0,
    wrote: [12, 7].flatMap((n) => [[`/repos/o/r/issues/${n}`, { state: "closed" }], [`/repos/o/r/issues/${n}/comments`, { body: "Works again." }]]),
  });
  assert.equal((await tell(t, [], [], { env, status: 403 })).code, 1);
});

test("a problem that could not be told is a failure", async (t) => {
  assert.equal((await tell(t, [], [], { status: 403 })).code, 1);
  for (const name of ["TITLE", "KIND", "BODY"]) assert.deepEqual(await tell(t, [], [], { env: { [name]: "" } }), { code: 1, wrote: [] });
});
