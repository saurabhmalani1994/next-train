import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProviderContext, Station } from "@train-time/shared";
import { packFeeds, relayFetch, RELAY_FEEDS, unpackFeeds, type RelayFeed } from "../src/relay.ts";
import { FEED_ROUTES, subwayProvider } from "../src/subway.ts";
import { feed } from "./feeds.ts";

const NOW = 1_800_000_000;
const WORKER = "https://w.example";
const MTA = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs";
const bytes = (text: string) => new TextEncoder().encode(text);

/** A phone whose Worker has these feeds. A feed that is not given has failed. */
function phone(feeds: Record<string, Uint8Array<ArrayBuffer>>, options: { reply?: () => Response | Promise<Response>; receivedAt?: () => number } = {}) {
  const asked: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const times: number[] = [];
  const fetch = relayFetch(`${WORKER}/`, {
    onTime: (time) => times.push(time),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      asked.push(url.href.replace(WORKER, ""));
      inits.push(init);
      if (options.reply) return options.reply();
      const names = url.searchParams.get("feeds")!.split(",");
      return new Response(packFeeds(NOW, names.map((name): RelayFeed => (feeds[name] ? { name, body: feeds[name], receivedAt: options.receivedAt?.() ?? NOW * 1000 } : { name }))));
    },
  });
  return { fetch, asked, inits, times };
}

test("feeds arrive as they were sent, whatever bytes they hold", () => {
  const feeds: RelayFeed[] = [{ name: "ace", body: new Uint8Array([10, 0, 255, 10]), receivedAt: 5.5 }, { name: "g" }, { name: "l", body: new Uint8Array(), receivedAt: 7 }];
  assert.deepEqual(unpackFeeds(packFeeds(NOW, feeds)), { generatedAt: NOW, feeds });
});

test("a reply that is cut short, too long or something else is refused", () => {
  const whole = packFeeds(NOW, [{ name: "g", body: bytes("abc"), receivedAt: 1 }]);
  for (const wrong of [whole.slice(0, -1), new Uint8Array([...whole, 1]), bytes("<html>\n"), bytes("{}\n"), bytes(""), bytes('{"generatedAt":1,"feeds":[{"name":"g"}]}\n'), bytes('{"generatedAt":1,"feeds":[{"name":"g","bytes":0}]}\n')]) {
    assert.throws(() => unpackFeeds(wrong));
  }
});

test("the relay knows every feed that the subway provider reads", () => {
  assert.deepEqual([...RELAY_FEEDS.values()].sort(), Object.keys(FEED_ROUTES).sort());
  assert.deepEqual([...RELAY_FEEDS.keys()], [...RELAY_FEEDS.keys()].sort());
});

test("feeds asked for together go in one request that tells the Worker only their names", async () => {
  const { fetch, asked, inits, times } = phone({ g: bytes("G"), main: bytes("M") });
  const replies = await Promise.all([fetch(MTA), fetch(`${MTA}-g`), fetch(`${MTA}-g`), fetch(`${MTA}-l`)]);
  assert.deepEqual(asked, ["/v1/subway-feeds?feeds=g,l,main"]);
  assert.deepEqual(await Promise.all(replies.map((r) => r.text())), ["M", "G", "G", ""]);
  assert.deepEqual(replies.map((r) => r.status), [200, 200, 200, 502]);
  assert.equal(Date.parse(replies[0]!.headers.get("Date")!), NOW * 1000);
  assert.deepEqual([inits[0]!.cache, inits[0]!.credentials, inits[0]!.referrerPolicy, times], ["no-store", "omit", "no-referrer", [NOW]]);
  await fetch(`${MTA}-g`);
  assert.equal(asked.length, 2);
});

test("other addresses are fetched as usual", async () => {
  const { fetch, asked } = phone({}, { reply: () => new Response("x") });
  await fetch("https://other.example/a?b=1", { method: "POST" });
  assert.deepEqual(asked, ["https://other.example/a?b=1"]);
});

test("a refusal by the Worker reaches every caller, with how long to wait", async () => {
  const { fetch } = phone({}, { reply: () => new Response(null, { status: 429, headers: { "Retry-After": "60" } }) });
  for (const reply of await Promise.all([fetch(MTA), fetch(`${MTA}-g`)])) assert.deepEqual([reply.status, reply.headers.get("Retry-After")], [429, "60"]);
  for (const reply of [() => Promise.reject(new TypeError("offline")), () => new Response("<html>")]) {
    const broken = phone({}, { reply }).fetch;
    assert.deepEqual((await Promise.allSettled([broken(MTA), broken(`${MTA}-g`)])).map((r) => r.status), ["rejected", "rejected"]);
  }
});

test("a reply that was kept on the way says so, and does not tell the time", async () => {
  for (const [age, isTime] of [[undefined, true], ["0", true], ["5", true], ["6", false], ["180", false]] as const) {
    const { fetch, times } = phone({}, { reply: () => new Response(packFeeds(NOW, [{ name: "g", body: bytes("G"), receivedAt: 1 }]), age ? { headers: { Age: age } } : {}) });
    const reply = await fetch(`${MTA}-g`);
    assert.deepEqual([reply.headers.get("Age"), times, await reply.text()], [age ?? null, isTime ? [NOW] : [], "G"]);
  }
});

test("a caller that gives up does not end the request for others", async () => {
  let finish = () => {};
  const { fetch } = phone({}, { reply: () => new Promise((resolve) => (finish = () => resolve(new Response(packFeeds(NOW, [{ name: "g", body: bytes("G"), receivedAt: 1 }]))))) });
  const caller = new AbortController();
  const [first, second] = [fetch(`${MTA}-g`, { signal: caller.signal }), fetch(`${MTA}-g`)];
  await Promise.resolve();
  caller.abort(new Error("enough"));
  await assert.rejects(first, { message: "enough" });
  await assert.rejects(fetch(MTA, { signal: AbortSignal.abort(new Error("already")) }), { message: "already" });
  finish();
  assert.equal(await (await second).text(), "G");
});

test("asking again asks for a copy newer than the one at hand", async () => {
  let receivedAt = NOW * 1000 + 250;
  const { fetch, asked } = phone({ main: bytes("M"), ace: bytes("A") }, { receivedAt: () => receivedAt });
  await fetch(`${MTA}?again=1`);
  await fetch(MTA);
  receivedAt += 5000;
  await Promise.all([fetch(`${MTA}-ace`), fetch(`${MTA}?again=1`)]);
  // Without a copy yet, any will do.
  assert.deepEqual(asked.slice(0, 2), ["/v1/subway-feeds?feeds=main", "/v1/subway-feeds?feeds=main"]);
  assert.deepEqual(asked.slice(2).sort(), ["/v1/subway-feeds?feeds=ace", `/v1/subway-feeds?feeds=main&after=${NOW * 1000 + 250}`]);
});

test("the subway provider works through the relay, usual lines first and then the other feeds", async () => {
  const trip = (route: string) => feed(NOW, [{ id: route, route, assigned: true, stops: [["B06N", NOW + 60], ["G08N", NOW + 600]] }]);
  const all = Object.fromEntries([...RELAY_FEEDS.keys()].map((name) => [name, feed(NOW)]));
  const { fetch, asked } = phone({ ...all, bdfm: trip("F"), nqrw: trip("R") });
  const station: Station = { id: "subway:B06", system: "subway", name: "x", lat: 0, lon: 0, routes: ["F", "M"] };
  // As in the web app: a second look reuses what the first one loaded.
  const loaded = new Map<string, Promise<Response>>();
  const reused: typeof fetch = async (input, init) => {
    const url = String(input);
    if (!loaded.has(url)) loaded.set(url, fetch(input, init));
    return (await loaded.get(url)!).clone();
  };
  const routes = async (allFeeds: boolean) => {
    const ctx: ProviderContext = { now: NOW, stationName: () => "name", fetch: reused, allFeeds };
    const [result] = await subwayProvider.departures([station], ctx);
    return result!.status === "ok" ? result!.departures.map((d) => d.route) : result!.status;
  };
  assert.deepEqual([await routes(false), await routes(true)], [["F"], ["F", "R"]]);
  assert.deepEqual(asked, ["/v1/subway-feeds?feeds=bdfm", "/v1/subway-feeds?feeds=ace,g,jz,l,main,nqrw,si"]);
});
