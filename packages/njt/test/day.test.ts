/** Whole days, minute by minute. In a file of its own because node runs files side by side. */
import assert from "node:assert/strict";
import test from "node:test";
import type { Station } from "@train-time/shared";
import { ctx, NEWARK, NY, ok } from "./helpers.ts";
import { EVENING, EVERY, H, HOBOKEN, item, memory, MIDNIGHT, NOON, setup, soon, sources, TOMORROW, type Reply } from "./live-helpers.ts";

test("quota: thirty clients polling every station all day cannot spend it, nor take live data from real riders", async () => {
  let now = MIDNIGHT;
  const { p, log, fetch } = setup(() => soon(now));
  let live = 0, asked = 0, before17 = 0;
  for (let minute = 0; minute < 1440; minute++, now += 60) {
    if (minute === 17 * 60) before17 = log.boards;
    const group = EVERY.slice((minute % 5) * 33, (minute % 5) * 33 + 33);
    for (let i = 0; i < group.length; i += 6) await p.departures(group.slice(i, i + 6), ctx(now, fetch, `c${minute % 5} ${i}`));
    asked++; // one real rider, at a station the poller asks for as well
    if (sources(ok((await p.departures([NY], ctx(now + 5, fetch, "rider")))[0]).departures)[0] === "live") live++;
  }
  assert.ok(log.boards <= 30_000 && log.boards > 25_000, String(log.boards));
  assert.ok(log.boards - before17 > 8_000, `the evening got ${log.boards - before17}`);
  assert.ok(live / asked > 0.99, `live ${live} of ${asked}`);
});

test("quota: a whole day's outage spends almost nothing, and recovery is noticed", async () => {
  let now = MIDNIGHT, down = false;
  const { p, log, fetch } = setup(() => (down ? 500 : soon(now)));
  const worked = 3; // stations, before it goes down
  await p.departures([NY, NEWARK, HOBOKEN], ctx(now, fetch));
  down = true;
  now += 60;
  for (let i = 0; now < MIDNIGHT + 20 * H; now += 60, i += 6) await p.departures([NY, ...EVERY.slice(i % 165, i % 165 + 5)], ctx(now, fetch));
  assert.ok(log.boards - worked < 2_000, String(log.boards));
  down = false;
  const back = now;
  while (sources(ok((await p.departures([NY], ctx(now, fetch)))[0]).departures)[0] !== "live") now += 60;
  assert.ok(now - back <= 2 * H, String(now - back));
});

test("quota: a small limit is kept and starts again after New York midnight", async () => {
  let now = NOON;
  const { get, log, problems } = setup(() => soon(now), { dailyCalls: 50 });
  for (; now < MIDNIGHT + 24 * H; now += 60) await get(now);
  const spent = log.boards;
  assert.ok(spent <= 50 && spent > 30, String(spent));
  assert.ok(problems.includes("quota_spent"));
  for (; now < MIDNIGHT + 36 * H; now += 60) await get(now);
  assert.ok(log.boards > spent + 15, String(log.boards - spent));
});

test("token: stray refusals cost no logins", async () => {
  const { get, log } = setup((_, n) => (n % 20 === 0 ? 401 : [EVENING]));
  for (let t = 0; t < 11 * H; t += 60) await get(NOON + t, t % 120 ? NEWARK : NY);
  assert.ok(log.boards > 500, String(log.boards));
  assert.equal(log.logins, 1);
});

test("token: a station that always refuses is set aside and does not end live data for the others", async () => {
  const { get, log } = setup((code) => (code === "NP" ? 401 : [EVENING]));
  for (let t = 0; t < 11 * H; t += 60) {
    await get(NOON + t, NEWARK);
    assert.deepEqual(sources(await get(NOON + t)), ["live"], String(t));
  }
  assert.equal(log.logins, 1);
});

test("logins: a wrong password is tried four times over eight hours; refusals leave one login for expiry", async () => {
  const wrong = setup(() => [item()], {}, () => ({ Authenticated: "False", UserToken: "" }));
  const refused = setup(() => 401);
  const times: number[] = [];
  for (let t = 0; t < 11.9 * H; t += 60) {
    const before = wrong.log.logins;
    await wrong.get(NOON + t);
    if (wrong.log.logins > before) times.push(t / H);
    await refused.p.departures([NY, NEWARK, HOBOKEN, ...EVERY.slice(0, 3)], ctx(NOON + t, refused.fetch));
  }
  assert.deepEqual(times, [0, 0.5, 2.5, 8.5]);
  assert.equal(wrong.log.boards, 0);
  assert.ok(wrong.problems.includes("login_failed"));
  assert.ok(refused.log.logins <= 3, String(refused.log.logins));
});


test("storage: the worst day stays far below the 100,000 rows that Cloudflare's free plan may write", async () => {
  let now = NOON + 5 * H, writes = 0, calls = 0;
  const store = memory();
  const { put } = store;
  store.put = async (key, value) => { if (!key.startsWith("board:")) writes++; await put(key, value); };
  // Every station watched in the evening peak. One call in ten fails, a train is cancelled for part of its route, so reports disagree
  // all the time, and every ten minutes another train is cancelled everywhere.
  const { p, log, fetch } = setup((code, n) => (n % 10 === 0 ? 500 : [
    ...soon(now), { ...soon(now)[0], TRAIN_ID: "50", STATUS: code < "M" ? "CANCELLED" : "" },
    { ...soon(now)[0], TRAIN_ID: String(1000 + Math.floor((now - MIDNIGHT) / 600)), LINECODE: "NC", STATUS: "CANCELLED" },
  ]), { store });
  for (let minute = 0; minute < 90; minute++, now += 60) {
    const group = EVERY.slice((minute % 5) * 33, (minute % 5) * 33 + 33);
    for (let i = 0; i < group.length; i += 6) await p.departures(group.slice(i, i + 6), ctx(now + i, fetch, `c${minute % 5} ${i}`));
  }
  calls = log.boards;
  assert.ok(calls > 1_000, String(calls));
  // The peak's pace, kept up for all of the day's calls. The Worker's own count comes on top, and one for each board, at most 10,000.
  assert.ok((writes / calls) * 30_000 < 10_000, `${writes} for ${calls} calls`);
});

test("fairness: one client asking for sixty or a hundred stations takes live data from nobody, nor from its own network", async () => {
  // Phones on one mobile network can share an address, and so a client. Sixty requests a minute, for an hour.
  for (const [start, stations] of [[12.5, 60], [17.5, 100]]) {
    const [small, own] = [EVERY.at(-1)!, EVERY.at(-2)!];
    const { p, log, fetch } = setup(() => [TOMORROW]);
    const live = { ny: 0, small: 0, own: 0 };
    let asked = 0;
    for (let s = 0; s < H; s++) {
      const ask = async (at: Station, client: string) => p.departures([at], ctx(MIDNIGHT + start * H + s, fetch, client));
      await ask(EVERY[s % stations], "greedy");
      if (s % 60 !== 30) continue;
      asked++;
      for (const [key, at, client] of [["ny", NY, "a"], ["small", small, "b"], ["own", own, "greedy"]] as const) {
        const [r] = await ask(at, client);
        if (r.status === "ok" && sources(r.departures)[0] === "live") live[key]++;
      }
    }
    assert.deepEqual([live.ny, live.small], [asked, asked], `${stations} stations`);
    assert.ok(live.own > 0.9 * asked, `same network: ${live.own} of ${asked}`);
    assert.ok(log.boards < 2_500, String(log.boards));
  }
});

test("stations that fail cannot switch the others off, whatever they answer and whether they worked before", async () => {
  const limit = { errorMessage: "Daily usage limit reached" };
  // Stations, whether they worked for ten minutes first, their answer after that, and the least that New York must be live.
  const cases: [number, boolean, Reply, number][] = [
    [3, true, 500, 0.98], [3, true, 401, 0.98], [3, true, 403, 0.98], [1, true, 403, 0.98], [1, true, 429, 0.98], [10, true, 500, 0.9],
    [3, false, 500, 1], [3, false, 401, 1], [3, false, 403, 1], [3, false, "<html>", 1], [1, false, 429, 1], [1, false, limit, 1],
  ];
  for (const [count, worked, answer, least] of cases) {
    const bad = EVERY.filter((s) => s.id !== NY.id).slice(0, count);
    let broken = false, live = 0;
    const { p, fetch } = setup((code) => (code === "NY" || (worked && !broken) ? [TOMORROW] : answer));
    // Someone asks for them every second. New York is asked for once a minute, just after one of them.
    for (let t = 0; t < 600 + 2 * H; t++) {
      broken = t >= 600;
      await p.departures([bad[t % count]], ctx(NOON + t, fetch, "greedy"));
      if (t % 60 !== 31) continue;
      const r = ok((await p.departures([NY], ctx(NOON + t, fetch, "a")))[0]);
      if (broken && sources(r.departures)[0] === "live") live++;
    }
    assert.ok(live >= least * 120, `${count} ${worked} ${JSON.stringify(answer)}: ${live} of 120`);
  }
});

test("riders who ask every 30 seconds cost about a call a minute, and always get live times", async () => {
  for (const riders of [1, 4, 40]) {
    // Every tenth answer takes 20 seconds to reach the rider, whose next round is then late as well.
    for (const delay of [0, 20]) {
      let now = NOON;
      const { p, log, fetch } = setup(() => soon(now));
      const asks: [number, string][] = [];
      for (let r = 0; r < riders; r++) {
        for (let t = (r * 30) / riders, n = r; t < H; n++) {
          asks.push([NOON + t, `c${r}`]);
          t += 30 + ((n * 7) % 5 - 2) / 2 + (n % 10 === 0 ? delay : 0); // a second early to a second late
        }
      }
      let oldest = 0;
      for (const [at, client] of asks.sort((a, b) => a[0] - b[0])) {
        now = at;
        const result = ok((await p.departures([NY], ctx(now, fetch, client)))[0]);
        assert.deepEqual(sources(result.departures), ["live"]);
        oldest = Math.max(oldest, now - result.feedUpdatedAt);
      }
      // Shown until the next round's answer comes, and still within the two minutes that count as live.
      assert.ok(oldest + 30 + 20 < 120, `${oldest} s`);
      assert.ok(log.boards >= 50 && log.boards <= 66, `${log.boards} calls for ${riders}`);
    }
  }
});

test("after an outage live times are back in less time than it lasted, however many stations were tried", async () => {
  // Each station whose last answer was good is tried once in a pause. Those tries must not add up.
  for (const answer of [500, 429]) {
    for (const [stations, minutes] of [[10, 10], [10, 20], [15, 20], [25, 30], [10, 40]]) {
      let isDown = false;
      const { p, fetch } = setup(() => (isDown ? answer : [TOMORROW]));
      const end = NOON + 1200 + minutes * 60;
      let back: number | undefined;
      for (let now = NOON; back === undefined; now++) {
        assert.ok(now < end + minutes * 60, `${answer}: ${stations} stations, ${minutes} minutes`);
        isDown = now >= NOON + 1200 && now < end;
        // A rider at each station asks every 30 seconds.
        for (let i = now % 30; i < stations; i += 30) {
          const [result] = await p.departures([EVERY[i * 3]], ctx(now, fetch, `c${i}`));
          if (now >= end && result.status === "ok" && sources(result.departures)[0] === "live" && result.feedUpdatedAt >= end) back = now;
        }
      }
    }
  }
});

test("a waiting time that NJ Transit asks for holds for all, also when it comes during a pause", async () => {
  let reply: () => Reply = () => [TOMORROW];
  const { p, log, fetch } = setup(() => reply());
  const ask = (t: number, i: number) => p.departures([EVERY[i]], ctx(NOON + t, fetch, "c"));
  for (let i = 0; i < 6; i++) await ask(0, i);
  reply = () => 500;
  for (let i = 0; i < 3; i++) await ask(200 + i, i);
  reply = () => new Response("", { status: 503, headers: { "retry-after": "1800" } });
  await ask(300, 3);
  const before = log.boards;
  reply = () => [TOMORROW];
  await ask(1200, 7);
  assert.equal(log.boards, before);
  await ask(2101, 7);
  assert.equal(log.boards, before + 1);
});

test("a second station's refusal is meant for the key, also when it comes during a longer pause", async () => {
  let reply: Reply = [TOMORROW];
  const { p, log, fetch } = setup(() => reply);
  const ask = (t: number, i: number) => p.departures([EVERY[i]], ctx(NOON + t, fetch, "c"));
  for (let i = 0; i < 8; i++) await ask(0, i);
  reply = 500;
  for (const [i, t] of [200, 201, 202, 262, 382].entries()) await ask(t, i); // the last one: four minutes, until 622
  reply = 403;
  await ask(442, 5); await ask(502, 6);
  assert.equal(log.boards, 15);
  reply = [TOMORROW];
  await ask(700, 9);
  assert.equal(log.boards, 15);
  await ask(502 + H, 9);
  assert.equal(log.boards, 16);
});
