import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFeed } from "../src/gtfs-realtime.ts";
import { getOk } from "../src/http.ts";

test("gives up on a server that never answers", async (t) => {
  // Shortens the wait only: the code's own timeout is still what ends the request.
  const wait = setTimeout;
  const asked: number[] = [];
  const cleared: unknown[] = [];
  let timer: unknown;
  const hang = ((_url, init) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => (asked.push(ms), (timer = wait(run, 10))));
  const clear = clearTimeout;
  t.mock.method(globalThis, "clearTimeout", (id: NodeJS.Timeout) => (cleared.push(id), clear(id)));
  await assert.rejects(Promise.race([getOk(hang, "https://x.example", (r) => r.text()), new Promise((resolve) => wait(resolve, 500))]), { name: "TimeoutError" });
  assert.deepEqual(asked, [8000]);
  // Nothing runs on after an answer: it would keep a shared object of the Worker active.
  assert.equal(await getOk(async () => new Response("yes"), "https://x.example", (r) => r.text()), "yes");
  assert.deepEqual([asked.length, cleared.length, cleared.at(-1) === timer], [2, 2, true]);
});

test("rejects a field that claims to be longer than the feed", () => {
  // A valid header, then an entity that says it has 100 bytes and has 2.
  const header = [0x0a, 7, 0x0a, 3, 0x31, 0x2e, 0x30, 0x18, 5];
  assert.equal(decodeFeed(new Uint8Array(header)).timestamp, 5);
  assert.throws(() => decodeFeed(new Uint8Array([...header, 0x12, 100, 0x0a, 0])), /Malformed/);
  assert.throws(() => decodeFeed(new Uint8Array([...header, 0x12])), /Malformed/);
});
