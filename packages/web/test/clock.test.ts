import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createClock } from "../src/clock.ts";
import { workerSource } from "../src/sources.ts";

// AbortSignal.timeout does not keep Node alive on its own.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

const TRUE = 1_800_000_000;
const reply = (unix: number, age?: number): typeof fetch => async (input, init) => {
  assert.equal(init?.method, "HEAD");
  assert.match(String(input), /\?clock=\d+$/);
  return new Response(null, { headers: { date: new Date(unix * 1000).toUTCString(), ...(age !== undefined && { age: String(age) }) } });
};
const phone = (skew: number, fetch: typeof globalThis.fetch) => createClock({ device: () => TRUE + skew, monotonic: () => 0, fetch });

for (const skew of [-600, -240, -40, 300, 900]) {
  test(`a phone clock ${skew} seconds out is corrected once a feed agrees`, async () => {
    const clock = phone(skew, reply(TRUE));
    await clock.sync();
    clock.evidence(TRUE - 5);
    assert.equal(clock.now(), TRUE);
    assert.equal(clock.suspect(), false);
  });
}

test("a right clock is never made wrong by any mix of Date and Age", async () => {
  for (const date of [-86_400, -3600, -600, -121, -90, -11, 0, 11, 600, 86_400]) {
    for (const age of [undefined, 0, 3, 6, 600]) {
      for (const lag of [0, 45]) {
        const clock = phone(0, reply(TRUE + date, age));
        await clock.sync();
        clock.evidence(TRUE - lag);
        assert.equal(clock.now(), TRUE, `Date ${date}, Age ${age}, feed ${lag} s old`);
      }
    }
  }
});

test("one Date header alone moves nothing, but is warned about", async () => {
  const clock = phone(300, reply(TRUE));
  await clock.sync();
  assert.equal(clock.now(), TRUE + 300);
  assert.equal(clock.suspect(), true);
});

test("a reply that sat in a cache is not used, and Age is never added", async () => {
  const clock = phone(-300, reply(TRUE, 120));
  await clock.sync();
  clock.evidence(TRUE);
  assert.equal(clock.now(), TRUE - 300);
});

test("a few seconds' difference is ignored, and so is being offline", async () => {
  const near = phone(4, reply(TRUE));
  await near.sync();
  near.evidence(TRUE);
  assert.equal(near.now(), TRUE + 4);
  const offline = phone(300, async () => Promise.reject(new TypeError("offline")));
  await offline.sync();
  assert.equal(offline.now(), TRUE + 300);
});

test("the Worker and the site agreeing is enough; either alone is not", async () => {
  const clock = phone(-300, reply(TRUE));
  clock.worker(TRUE);
  assert.equal(clock.now(), TRUE - 300);
  assert.equal(clock.suspect(), true);
  await clock.sync();
  assert.equal(clock.now(), TRUE);
});

test("a feed dated after the corrected time disproves the correction", async () => {
  const clock = phone(0, reply(TRUE - 300));
  await clock.sync();
  clock.worker(TRUE - 300);
  assert.equal(clock.now(), TRUE - 300, "two sources agreeing move it");
  clock.evidence(TRUE);
  assert.equal(clock.now(), TRUE);
});

test("a confirmed correction stays through late feeds and a failed check, until contradicted", async () => {
  let device = TRUE - 300;
  let mono = 0;
  let answer = TRUE as number | undefined;
  const clock = createClock({
    device: () => device,
    monotonic: () => mono,
    fetch: async () => (answer === undefined ? Promise.reject(new TypeError("offline")) : new Response(null, { headers: { date: new Date(answer * 1000).toUTCString() } })),
  });
  const pass = (seconds: number) => ((device += seconds), (mono += seconds));
  await clock.sync();
  clock.evidence(TRUE - 5);
  assert.equal(clock.offset(), 300);
  for (let i = 0; i < 12; i++) {
    pass(60);
    for (let station = 0; station < 9; station++) clock.evidence(TRUE - 5 + i * 60 + 60 - 45);
  }
  assert.equal(clock.offset(), 300, "feeds read 45 s late contradict nothing");
  answer = undefined;
  await clock.sync();
  assert.equal(clock.offset(), 300, "a failed check contradicts nothing");
  answer = device;
  await clock.sync();
  assert.equal(clock.offset(), 0, "the site now agreeing with the phone does");
});

test("a correction is dropped when the phone's clock is set, even if the next check fails", async () => {
  let device = TRUE - 300;
  let online = true;
  const clock = createClock({
    device: () => device,
    monotonic: () => 0,
    fetch: async (input, init) => (online ? reply(TRUE)(input, init) : Promise.reject(new TypeError("offline"))),
  });
  await clock.sync();
  clock.evidence(TRUE);
  assert.equal(clock.now(), TRUE);
  online = false;
  device = TRUE;
  assert.equal(clock.now(), TRUE);
});

// ---- The Android app: no site Date, so the Worker and a feed it passed on are the two sources.

function inApp(skew: number) {
  let asked = 0;
  const clock = createClock({ device: () => TRUE + skew, monotonic: () => 0, local: true, fetch: async () => (asked++, new Response(null, { headers: { date: new Date((TRUE + skew) * 1000).toUTCString() } })) });
  return { clock, asked: () => asked };
}

test("in the app a slow and a fast phone are corrected by the Worker and a feed together", async () => {
  for (const skew of [-300, 300]) {
    const { clock, asked } = inApp(skew);
    await clock.sync();
    clock.worker(TRUE);
    assert.equal(clock.offset(), 0, "one source alone changes nothing");
    assert.equal(clock.suspect(), true);
    clock.evidence(TRUE - 5);
    assert.ok(Math.abs(clock.now() - TRUE) <= 1, `${skew}: ${clock.now() - TRUE}`);
    await clock.sync();
    assert.ok(Math.abs(clock.now() - TRUE) <= 1, "the local page does not undo it");
    assert.equal(asked(), 0);
  }
});

test("a held-back feed, two feeds or two Worker answers correct nothing", () => {
  const held = inApp(-300).clock;
  held.worker(TRUE);
  held.evidence(TRUE - 120);
  assert.equal(held.offset(), 0);
  const feeds = inApp(-300).clock;
  feeds.evidence(TRUE);
  feeds.evidence(TRUE - 1);
  assert.equal(feeds.offset(), 0);
  const answers = inApp(-300).clock;
  answers.worker(TRUE);
  answers.worker(TRUE + 1);
  assert.equal(answers.offset(), 0);
});

test("a Worker whose time is wrong only raises the notice", () => {
  const { clock } = inApp(0);
  clock.worker(TRUE + 600);
  clock.evidence(TRUE - 5);
  assert.equal(clock.offset(), 0);
  assert.equal(clock.suspect(), true);
});

test("a cached Worker answer is not used as the time", async () => {
  const told: number[] = [];
  const body = JSON.stringify({ generatedAt: TRUE, results: [] });
  for (const age of ["120", "0"]) {
    await workerSource("https://worker.test", { fetch: async () => new Response(body, { headers: { age } }), onTime: (at) => told.push(at) }).departures([{ id: "path:HOB" } as never]);
  }
  assert.equal(told.length, 1);
});

test("the site agreeing with the phone settles it, whatever the Worker and a feed say together", async () => {
  const clock = createClock({ device: () => NOW_, monotonic: () => 0, local: false, fetch: async () => new Response("", { headers: { date: new Date(NOW_ * 1000).toUTCString() } }) });
  await clock.sync();
  clock.worker(NOW_ + 600);
  clock.evidence(NOW_ + 600);
  assert.equal(clock.offset(), 0);
});
const NOW_ = 1_798_000_000;
