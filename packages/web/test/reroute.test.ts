/** Rerouted subway trains, through the real relay and provider, against a server that holds copies of the feeds. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { subwayProvider } from "@train-time/providers";
import { relayFetch } from "@train-time/providers/relay";
import type { Station } from "@train-time/shared";
import { feed } from "../../providers/test/feeds.ts";
import { packFeeds } from "../../providers/src/relay.ts";
import { providerSource } from "../src/sources.ts";
import { NOW, setup } from "./helpers.ts";

/** 125 St on Lenox Av, served by the 2 and 3, with a D sent its way. */
const STATION: Station = { id: "subway:227" as never, system: "subway", name: "125 St", lat: 40.807754, lon: -73.945495, routes: ["2", "3"] };

type Held = "fresh" | "failing" | "frozen" | "behind" | "gone";

async function world() {
  let t!: ReturnType<typeof setup>;
  /** What the server has of the D's feed: a new copy each time, none, or the one it got at the start. */
  let bdfm: Held = "fresh";
  const start = NOW;
  const server = (async (input: string | URL | Request) => {
    const now = t.world.now;
    const names = new URL(String(input)).searchParams.get("feeds")!.split(",");
    const bytes = names.map((name) => {
      if (name === "bdfm" && bdfm === "failing") return { name };
      const written = name !== "bdfm" ? now : bdfm === "frozen" ? start : bdfm === "behind" ? now - 40 : now;
      // The D leaves 25 minutes after the start; the 2 every quarter hour.
      const trips = name === "bdfm" && bdfm !== "gone" ? [{ id: "d", route: "D", assigned: true, stops: [["227N", start + 1500], ["301N", start + 2000]] as [string, number][] }]
        : name === "main" || name === "1234567S" ? [{ id: "two", route: "2", assigned: true, stops: [["227N", now + 900], ["301N", now + 1400]] as [string, number][] }]
        : [];
      return { name, receivedAt: written * 1000, body: feed(written, trips) };
    });
    return new Response(await new Response(packFeeds(now, bytes)).arrayBuffer());
  }) as typeof globalThis.fetch;
  const source = providerSource(subwayProvider, { stationName: (id) => (id === "subway:301" ? "Harlem" : "125 St"), now: () => t.world.now, fetch: relayFetch("https://worker.test", { fetch: server }), reroutes: true });
  t = setup({ position: { lat: STATION.lat, lon: STATION.lon } }, { loadStations: async () => [STATION] }, { sources: { subway: source } });
  await t.app.start();
  await t.settle();
  const d = () => t.findAll(".current .row").filter((row) => /^D to/.test(row.textContent!)).length;
  const after = async (seconds: number) => {
    t.world.now += seconds;
    t.app.touched();
    await t.settle();
    await t.app.poll();
    await t.settle();
    t.app.tick();
  };
  return { t, d, after, set: (next: Held) => (bdfm = next) };
}

for (const held of ["failing", "frozen"] as const) {
  test(`a rerouted train whose feed is ${held} stays only as long as its data is good, and the list then says so`, async () => {
    const { t, d, after, set } = await world();
    assert.equal(d(), 1, "found by the wider look");
    set(held);
    await after(30);
    assert.doesNotMatch(t.find(".current")!.textContent!, /may be missing/, "one old copy is no news");
    await after(30);
    assert.equal(d(), 1, "still good");
    for (let i = 0; i < 4; i++) await after(30);
    assert.equal(d(), 0, "three minutes on");
    assert.match(t.find(".current")!.textContent!, /may be missing/);
    for (let i = 0; i < 4; i++) await after(30);
    assert.equal(d(), 0);
    assert.match(t.find(".current")!.textContent!, /may be missing/, "for as long as it may still be coming");
    set("fresh");
    await after(30);
    assert.equal(d(), 1);
    assert.doesNotMatch(t.find(".current")!.textContent!, /may be missing/);
  });
}

test("hidden for ten minutes with the feed failing, the rerouted train does not come back as live", async () => {
  const { t, d, after, set } = await world();
  set("failing");
  await after(10);
  t.app.hidden();
  t.world.now += 600;
  await t.app.resumed();
  await t.settle();
  assert.equal(d(), 0);
  assert.match(t.find(".current")!.textContent!, /may be missing/);
});

test("a refresh the rider asks for waits as long as the server said, says so, and then tries by itself", async () => {
  let t!: ReturnType<typeof setup>;
  let requests = 0;
  let refuse = false;
  const server = (async (input: string | URL | Request) => {
    requests++;
    if (refuse) return new Response(null, { status: 429, headers: { "Retry-After": "90" } });
    const now = t.world.now;
    const names = new URL(String(input)).searchParams.get("feeds")!.split(",");
    const feeds = names.map((name) => ({ name, receivedAt: now * 1000, body: feed(now, name === "main" ? [{ id: "two", route: "2", assigned: true, stops: [["227N", now + 900], ["301N", now + 1400]] }] : []) }));
    return new Response(await new Response(packFeeds(now, feeds)).arrayBuffer());
  }) as typeof globalThis.fetch;
  const source = providerSource(subwayProvider, { stationName: () => "x", now: () => t.world.now, fetch: relayFetch("https://worker.test", { fetch: server }) });
  t = setup({ position: { lat: STATION.lat, lon: STATION.lon } }, { loadStations: async () => [STATION] }, { sources: { subway: source } });
  await t.app.start();
  refuse = true;
  t.world.now += 30;
  await t.app.poll();
  const before = requests;
  t.world.now += 5;
  await t.app.refresh();
  assert.equal(requests, before, "nothing is sent");
  assert.match(t.text(), /Subway: cannot refresh yet\. Trying again in 2 min/);
  assert.match(t.find('[role="status"].vh:not([data-key])')!.textContent!, /cannot refresh yet/);
  refuse = false;
  t.world.now += 90;
  t.app.touched();
  await t.settle();
  t.app.tick();
  assert.ok(requests > before, "by itself once the wait is over");
  assert.doesNotMatch(t.text(), /cannot refresh yet/);
});

test("a kept train's age counts from its own feed, to the second, and its age is shown", async () => {
  const { t, d, after, set } = await world();
  // The D's feed is 40 s behind the station's own when it is last seen.
  set("behind");
  await after(30);
  assert.equal(d(), 1);
  const itsTime = t.world.now - 40;
  set("failing");
  await after(30);
  await after(itsTime + 119 - t.world.now);
  assert.equal(d(), 1, "119 s after its own feed");
  assert.match(t.find(".current .sign")!.textContent!, /data 1 min old/);
  await after(30);
  assert.equal(d(), 0);
});

test("a train whose line was looked at and no longer has it goes at once", async () => {
  const { t, d, after, set } = await world();
  assert.equal(d(), 1);
  set("gone");
  await after(30);
  assert.equal(d(), 0, "no phantom");
  assert.doesNotMatch(t.find(".current")!.textContent!, /may be missing/);
});
