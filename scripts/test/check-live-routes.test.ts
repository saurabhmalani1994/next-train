import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { feed } from "../../packages/providers/test/feeds.ts";
import { checkLiveRoutes } from "../check-live-routes.ts";
import { put, tempDir } from "./repo.ts";

const BASE = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs";
const trains = (...routes: string[]) => new Response(feed(1_800_000_000, routes.map((route) => ({ route, stops: [["S20N", 1_800_000_300]] }))));
/** `answer` stands in for a feed's answer, by its name and how often it was asked before. */
async function check(answer: (name: string, before: number) => Response | undefined) {
  const asked: string[] = [];
  const log: string[] = [];
  const get = (async (url: string) => {
    assert.ok(url.startsWith(BASE), url);
    const name = url.slice(BASE.length + 1) || "main";
    asked.push(name);
    return answer(name, asked.filter((a) => a === name).length - 1) ?? trains("A");
  }) as typeof fetch;
  return { kind: await checkLiveRoutes({ fetch: get, pause: 0, log: (line) => log.push(line) }), asked, log };
}
const gone = () => new Response("busy", { status: 503 });

test("live routes: every feed is read once, and known codes are fine", async () => {
  const { kind, asked, log } = await check(() => undefined);
  assert.deepEqual([kind, asked.sort(), log], ["", ["ace", "bdfm", "g", "jz", "l", "main", "nqrw", "si"], []]);
});

test("live routes: unknown codes are named, in one order", async () => {
  assert.equal((await check((name) => (name === "si" ? trains("SI", "SQ", "SQ") : name === "main" ? trains("9", "2") : undefined))).kind, "unknown route codes: 9, SQ");
});

test("live routes: a feed that fails twice is no problem, and only that one is asked again", async () => {
  for (const bad of [gone, () => new Response("<html>"), () => trains(), () => { throw new Error("no answer"); }]) {
    const { kind, asked, log } = await check((name, before) => (name === "g" && before < 2 ? bad() : undefined));
    assert.deepEqual([kind, asked.length, asked.filter((a) => a === "g").length, log.length], ["", 10, 3, 2]);
  }
});

test("live routes: a feed that stays away is told, and does not hide an unknown code", async () => {
  assert.equal((await check((name) => (name === "ace" ? gone() : undefined))).kind, "feeds that could not be read: ace");
  assert.equal((await check((name) => (name === "main" ? gone() : name === "l" ? trains("LX") : undefined))).kind, "unknown route codes: LX; feeds that could not be read: main");
});

test("live routes: a strange code cannot write into the issue or the outputs", async () => {
  const { kind } = await check((name) => (name === "l" ? trains("@you\nkind=", "--><b>", "https://x.example") : undefined));
  assert.match(kind, /^unknown route codes: [A-Za-z0-9?]{1,10}(, [A-Za-z0-9?]{1,10}){2}$/);
  const many = await check((name) => (name === "l" ? trains(...Array.from({ length: 50 }, (_, i) => `X${i}`)) : undefined));
  assert.ok(many.kind.endsWith(" and more") && many.kind.length < 150);
});

test("live routes: the command's exit code and output", (t) => {
  const dir = tempDir(t);
  const run = (route: string) => {
    put(dir, "output", "");
    const bytes = JSON.stringify([...feed(1_800_000_000, [{ route, stops: [["S20N", 1_800_000_300]] }])]);
    const standIn = `data:text/javascript,globalThis.fetch=async()=>new Response(new Uint8Array(${bytes}))`;
    const { status, stdout } = spawnSync(process.execPath, ["--import", standIn, fileURLToPath(new URL("../check-live-routes.ts", import.meta.url))], {
      encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: join(dir, "output") },
    });
    return [status, stdout, readFileSync(join(dir, "output"), "utf8")];
  };
  assert.deepEqual(run("A"), [0, "The app knows every route code in the subway's live feeds.\n", "kind=\n"]);
  // The words by which the workflow chooses the issue.
  assert.deepEqual(run("LX"), [1, "::error::Subway: unknown route codes: LX.\n", "kind=unknown route codes: LX\n"]);
});
