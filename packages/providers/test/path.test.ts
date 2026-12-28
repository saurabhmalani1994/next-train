import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Station, StationId } from "@train-time/shared";
import { pathProvider } from "../src/index.ts";

const FEED = readFileSync(new URL("fixtures/ridepath.json", import.meta.url), "utf8");
const NOW = Date.parse("2026-12-27T21:42:34Z") / 1000;
const at = (iso: string) => Date.parse(iso) / 1000;

const station = (id: string): Station => ({ id: `path:${id}` as StationId, system: "path", name: id, lat: 0, lon: 0, routes: [] });
const run = (ids: string[], body: string = FEED, now = NOW) => {
  let calls = 0;
  const fetch = async () => (calls++, new Response(body));
  return pathProvider.departures(ids.map(station), { fetch, now, stationName: () => undefined }).then((results) => ({ results, calls }));
};
const edit = (change: (feed: any) => void) => {
  const feed = JSON.parse(FEED);
  change(feed);
  return JSON.stringify(feed);
};
const unavailable = (id: string) => [{ stationId: `path:${id}`, status: "error", error: "upstream_unavailable" }];

test("counts seconds from the message's lastUpdated, not from now", async () => {
  const { results } = await run(["NWK"]);
  assert.deepEqual(results, [{
    stationId: "path:NWK",
    status: "ok",
    feedUpdatedAt: at("2026-12-27T21:40:50Z"),
    departures: [
      // 21:40:50 + 550 s, and + 1750 s.
      { route: "NWK-WTC", color: "D93A30", textColor: "FFFFFF", destination: "World Trade Center", direction: "To New York", departsAt: at("2026-12-27T21:50:00Z"), source: "live" },
      { route: "NWK-WTC", color: "D93A30", textColor: "FFFFFF", destination: "World Trade Center", direction: "To New York", departsAt: at("2026-12-27T22:10:00Z"), source: "live" },
    ],
  }]);
  // The same cached feed read later gives the same absolute times.
  assert.deepEqual((await run(["NWK"], FEED, NOW + 25)).results, results);
});

test("merges both directions in time order and drops departed trains", async () => {
  const { results } = await run(["JSQ"]);
  assert.ok(results[0]?.status === "ok");
  // The older of its two directions.
  assert.equal(results[0].feedUpdatedAt, at("2026-12-27T21:41:00Z"));
  // The feed also has trains 0 s and 20 s after 21:41:10, which have gone by 21:42:34.
  assert.deepEqual(results[0].departures.map((d) => [d.route, d.direction, d.destination]), [
    ["JSQ-33", "To New York", "33rd Street"],
    ["NWK-WTC", "To New Jersey", "Newark"],
    ["NWK-WTC", "To New York", "World Trade Center"],
    ["NWK-WTC", "To New Jersey", "Newark"],
  ]);
});

test("labels a two-colour train JSQ-33", async () => {
  // The sample has single colours only; this is that data with the second colour added.
  for (const lineColor of ["4D92FB,FF9900", "#ff9900, #4d92fb"]) {
    const { results } = await run(["NWK"], edit((f) => (f.results[0].destinations[0].messages[0].lineColor = lineColor)));
    assert.ok(results[0]?.status === "ok");
    assert.equal(results[0].departures[0]?.route, "JSQ-33");
    assert.equal(results[0].departures[0]?.color, "FF9900");
  }
});

test("keeps a train whose colour is unknown or missing", async () => {
  const { results } = await run(["NWK"], edit((f) => {
    f.results[0].destinations[0].messages[0].lineColor = "123456";
    delete f.results[0].destinations[0].messages[1].lineColor;
  }));
  assert.ok(results[0]?.status === "ok");
  assert.deepEqual(results[0].departures.map((d) => [d.route, d.color]), [["PATH", "123456"], ["PATH", undefined]]);
});

test("drops a train with negative seconds and keeps the rest", async () => {
  const { results } = await run(["NWK"], edit((f) => (f.results[0].destinations[0].messages[0].secondsToArrival = "-5")));
  assert.ok(results[0]?.status === "ok");
  assert.deepEqual(results[0].departures.map((d) => d.departsAt), [at("2026-12-27T22:10:00Z")]);
  assert.ok(!("missingRoutes" in results[0]));
});

test("names all four lines", async () => {
  const { results } = await run(["HOB", "33S", "NWK"]);
  const lines = new Set(results.flatMap((r) => (r.status === "ok" ? r.departures.map((d) => `${d.route} ${d.color} ${d.textColor}`) : [])));
  assert.deepEqual(lines, new Set(["HOB-WTC 65C100 000000", "HOB-33 4D92FB 000000", "JSQ-33 FF9900 000000", "NWK-WTC D93A30 FFFFFF"]));
});

test("a two-colour train says it goes via Hoboken, until it has passed it", async () => {
  const destination = async (code: string, label: string, headSign: string) => {
    const { results } = await run([code], edit((f) => {
      const station = f.results.at(-1);
      station.consideredStation = code;
      station.destinations = [{ label, messages: [{ ...station.destinations[0].messages.at(-1), headSign, lineColor: "4D92FB,FF9900" }] }];
      f.results = [station];
    }));
    return results[0]?.status === "ok" && results[0].departures[0]?.destination;
  };
  assert.equal(await destination("33S", "ToNJ", "Journal Square"), "Journal Square via Hoboken");
  assert.equal(await destination("33S", "ToNJ", "Journal Square via Hoboken"), "Journal Square via Hoboken");
  assert.equal(await destination("JSQ", "ToNY", "33rd Street"), "33rd Street via Hoboken");
  for (const [code, label, sign] of [["CHR", "ToNY", "33rd Street"], ["NEW", "ToNJ", "Journal Square"], ["HOB", "ToNY", "33rd Street"]] as const) {
    assert.equal(await destination(code, label, sign), sign);
  }
});

test("does not mistake built-in names for a direction or a station", async () => {
  const { results } = await run(["NWK"], edit((f) => {
    f.results[0].destinations[0].label = "__proto__";
    f.results[0].destinations[0].messages[0].headSign = "";
    f.results[0].destinations[0].messages[0].target = "constructor";
  }));
  assert.ok(results[0]?.status === "ok");
  assert.deepEqual(results[0].departures.map((d) => [d.destination, d.direction]), [["PATH", undefined], ["World Trade Center", undefined]]);
});

test("answers in order from one fetch, and does not fetch for unknown stations", async () => {
  const { results, calls } = await run(["HOB", "XXX", "33S"]);
  assert.equal(calls, 1);
  assert.deepEqual(results.map((r) => [r.stationId, r.status]), [["path:HOB", "ok"], ["path:XXX", "error"], ["path:33S", "ok"]]);
  const unknown = await run(["XXX"]);
  assert.equal(unknown.calls, 0);
  assert.deepEqual(unknown.results, [{ stationId: "path:XXX", status: "error", error: "unknown_station" }]);
});

test("a station listed with no trains has none, dated by the rest of the feed", async () => {
  const { results } = await run(["NWK"], edit((f) => (f.results[0].destinations = [])));
  assert.deepEqual(results, [{ stationId: "path:NWK", status: "ok", feedUpdatedAt: at("2026-12-27T21:41:10Z"), departures: [] }]);
});

test("reports unavailable instead of a partial or invented list", async () => {
  const first = (change: (message: any) => void) => edit((f) => change(f.results[0].destinations[0].messages[0]));
  const bad: Record<string, string> = {
    empty: "",
    "web page": "<html>",
    "null": "null",
    "no results": "{}",
    "no stations": '{"results":[]}',
    "station missing": edit((f) => f.results.shift()),
    "bad seconds": first((m) => (m.secondsToArrival = "soon")),
    "no seconds": first((m) => delete m.secondsToArrival),
    "bad time": first((m) => (m.lastUpdated = "yesterday")),
    "endless seconds": first((m) => (m.secondsToArrival = "9".repeat(400))),
    "far future": first((m) => (m.secondsToArrival = "21601")),
    "updated in the future": first((m) => (m.lastUpdated = "2026-12-27T17:40:48-05:00")),
    "headsign not text": first((m) => (m.headSign = { a: 1 })),
    "headsign too long": first((m) => (m.headSign = "x".repeat(101))),
    "colour not text": first((m) => (m.lineColor = 5)),
    "time without zone": first((m) => (m.lastUpdated = "2026-12-27T16:40:48.107131")),
  };
  for (const [name, body] of Object.entries(bad)) assert.deepEqual((await run(["NWK"], body)).results, unavailable("NWK"), name);
  // One bad entry does not affect other stations.
  assert.equal((await run(["HOB"], bad["bad seconds"])).results[0]?.status, "ok");
});

test("drops trains whose time is frozen and names their routes", async () => {
  // JSQ's messages: 33S and WTC at 21:41:10, NWK at 21:41:00.
  const newest = at("2026-12-27T21:41:10.345678Z");
  const partial = await run(["JSQ"], FEED, Math.floor(newest) + 300);
  assert.ok(partial.results[0]?.status === "ok");
  assert.deepEqual(partial.results[0].missingRoutes, ["NWK-WTC"]);
  assert.ok(partial.results[0].departures.every((d) => d.direction === "To New York"));
  assert.deepEqual((await run(["JSQ"], FEED, Math.ceil(newest) + 300)).results, unavailable("JSQ"));
  // Also when the station itself lists no trains.
  assert.deepEqual((await run(["NWK"], edit((f) => (f.results[0].destinations = [])), NOW + 900)).results, unavailable("NWK"));
});

test("reports unavailable when the upstream fails", async () => {
  for (const fetch of [async () => new Response(FEED, { status: 502 }), async () => Promise.reject(new TypeError("offline"))]) {
    assert.deepEqual(await pathProvider.departures([station("NWK")], { fetch, now: NOW, stationName: () => undefined }), unavailable("NWK"));
  }
});
