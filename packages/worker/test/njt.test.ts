/** The real NJ Transit entry, from the address to the answer, with a pretend NJ Transit and a made-up timetable. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeparturesResponse } from "@train-time/shared";
import { item, NOON, server, soon, TIMETABLE } from "../../njt/test/live-helpers.ts";
import { createApp } from "../src/app.ts";
import { createSharedObject, SHARED } from "../src/shared.ts";

const FILES = "https://app.example/njt/";
/** Hoboken, which the made-up timetable lacks, gets Newark's trains. */
const PUBLISHED: Record<string, unknown> = { ...TIMETABLE, "stations/63.json": { ...TIMETABLE["stations/107.json"] as object, stationId: "njt:63" } };

function setup(reply: Parameters<typeof server>[0] = () => [item()], login?: Parameters<typeof server>[1]) {
  const state = { now: NOON + 0.5 };
  const api = server(reply, login);
  const files: string[] = [];
  const saved = new Map<string, unknown>();
  const logged: unknown[] = [];
  const upstream: typeof fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith(FILES)) return api.fetch(input, init);
    files.push(url.slice(FILES.length));
    const file = PUBLISHED[url.slice(FILES.length).split("?")[0]!];
    return file ? Response.json(file) : new Response(null, { status: 404 });
  };
  const SharedSystem = createSharedObject(SHARED, upstream, () => state.now, (entry) => logged.push(entry));
  const secrets = { NJT_USERNAME: "rider", NJT_PASSWORD: "secret", TIMETABLE_URL: "https://app.example/njt" };
  const storage = { get: async (key: string) => structuredClone(saved.get(key)), put: async (key: string, value: unknown) => void saved.set(key, structuredClone(value)) };
  const object = new SharedSystem({ storage }, secrets);
  const env = { ...secrets, SHARED_SYSTEM: { idFromName: () => 0, get: () => ({ fetch: (url: string, init: RequestInit) => object.fetch(new Request(url, init)) }) } };
  const app = createApp({ now: () => state.now, log: (entry) => logged.push(entry), fetch: () => assert.fail("only the object calls NJ Transit") });
  const ask = async (stations: string, address = "192.0.2.1") => {
    const response = await app(new Request(`https://worker.example/v1/departures?stations=${stations}`, { headers: { "CF-Connecting-IP": address } }), env);
    const text = await response.text();
    assert.doesNotMatch(text, /secret|token-/);
    return (JSON.parse(text) as DeparturesResponse).results.map((r) => (r.status === "ok" ? r.departures.filter((d) => d.departsAt < state.now + 7200).map((d) => [d.route, d.source, d.departsAt - NOON]) : r.status));
  };
  /** The key's calls as saved, a little ahead. */
  const counted = () => (saved.get("calls") as { used: number } | undefined)?.used ?? 0;
  return { state, api, files, saved, logged, ask, counted };
}

test("riders get live trains, and only calls to NJ Transit are counted", async () => {
  const { api, files, logged, ask, counted } = setup();
  const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => ask("njt:105,njt:107", `192.0.2.${i}`)));
  for (const [newYork, newark] of answers) {
    assert.deepEqual((newYork as unknown[][])[0], ["NEC", "live", 1800]);
    assert.equal((newark as unknown[][])[0]![1], "live");
  }
  // One of each for all 40.
  assert.deepEqual([api.log.logins, api.log.boards], [1, 2]);
  assert.deepEqual([...files].sort(), ["index.json", "stations/105.json", "stations/107.json"]);
  // One login and two boards, and one saved ahead.
  assert.equal(counted(), 4);
  assert.deepEqual(logged, []);
});

test("when NJ Transit fails, riders get the timetable and the log a fixed word", async () => {
  for (const [status, reply, login] of [["http_error", () => 500, undefined], ["login_failed", () => 500, () => ({ Authenticated: "False", UserToken: "" })]] as const) {
    const { logged, ask } = setup(reply, login);
    const [newYork] = await ask("njt:105");
    assert.deepEqual((newYork as unknown[][]).map((d) => d[1]), ["scheduled", "scheduled", "scheduled"], status);
    assert.deepEqual(logged, [{ system: "njt", status }]);
  }
});

test("four riders at home, two hours at 30 seconds, stay live and within their share", async () => {
  const { state, api, logged, ask, counted } = setup(() => soon(state.now));
  for (let second = 0; second < 7200; second += 30) {
    for (let rider = 0; rider < 4; rider++) {
      // Not all at the same moment.
      state.now = NOON + second + rider * 7;
      const stations = ["njt:105", "njt:107", "njt:63"];
      for (const times of await ask(stations.join())) assert.ok((times as unknown[][]).some((d) => d[1] === "live"), `${second} ${rider} ${JSON.stringify(times)} ${JSON.stringify(logged)}`);
    }
  }
  assert.deepEqual(logged, []);
  // Each board at most twice a minute, whoever asks.
  assert.ok(api.log.boards <= 3 * 240 && counted() < 1000, `${api.log.boards}`);
});

test("the key's day has at most 30,000 calls, and one client a tenth of them", () => {
  const { maxDailyCalls, maxDailyCallsPerClient, timeZone } = SHARED.njt!;
  assert.deepEqual([maxDailyCalls, maxDailyCallsPerClient, timeZone], [30_000, 3_000, "America/New_York"]);
});
