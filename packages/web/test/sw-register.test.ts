/** A new service worker left waiting is told to take over. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { takeOverNow } from "../src/sw-register.ts";

test("a worker still waiting after a moment is asked again to take over, and not for ever", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: unknown[] = [];
  const worker = Object.assign(new EventTarget(), { state: "installing", postMessage: (m: unknown) => void sent.push(m) });
  const registration = Object.assign(new EventTarget(), { installing: null as typeof worker | null, waiting: null as typeof worker | null });
  takeOverNow(registration as never);
  registration.installing = worker;
  registration.dispatchEvent(new Event("updatefound"));
  worker.state = "installed";
  [registration.installing, registration.waiting] = [null, worker];
  worker.dispatchEvent(new Event("statechange"));
  t.mock.timers.tick(999);
  assert.deepEqual(sent, [], "given a moment first");
  for (let i = 0; i < 20; i++) t.mock.timers.tick(1000);
  assert.deepEqual(sent, ["skip", "skip", "skip", "skip", "skip"]);
  // Found waiting at the start, and gone by itself.
  sent.length = 0;
  takeOverNow(registration as never);
  registration.waiting = null;
  t.mock.timers.tick(1000);
  assert.deepEqual(sent, []);
});
