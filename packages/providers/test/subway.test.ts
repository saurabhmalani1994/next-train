import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { ProviderContext, Station, StationId, StationResult } from "@train-time/shared";
import { subwayProvider } from "../src/index.ts";
import { LATER_TIME, SAMPLE_TIME, SAMPLES } from "../scripts/make-samples.ts";
import { unknownRoutes } from "../scripts/check-routes.ts";
import { feed } from "./feeds.ts";

const file = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url));
const NAMES: Record<string, string> = JSON.parse(file("stop-names.json").toString());
/** The time that the samples are made for. */
const NOW = SAMPLE_TIME;

/** Stations asked for in these tests, besides those in stop-names.json. */
const ASKED = new Set<string>();
const station = (id: string, ...routes: string[]): Station => (ASKED.add(`subway:${id}`), { id: `subway:${id}`, system: "subway", name: id, lat: 0, lon: 0, routes });
const feedOf = (url: unknown) => String(url).match(/^https:\/\/api-endpoint\.mta\.info\/Dataservice\/mtagtfsfeeds\/nyct%2Fgtfs(?:-(\w+))?(?:\?again=1)?$/)?.[1] ?? "main";
assert.equal(feedOf("https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-g?again=1"), "g");

function setup(override: Record<string, () => Response | Promise<Response>> = {}, now = NOW) {
  const fetched: string[] = [];
  const ctx: ProviderContext = {
    now,
    stationName: (id: StationId) => NAMES[id.slice(7)] ?? (ASKED.has(id) ? id : undefined),
    fetch: async (url) => {
      const name = feedOf(url);
      fetched.push(name);
      return override[name]?.() ?? new Response(file(`nyct-${name}.pb`));
    },
  };
  return { ctx, fetched };
}
async function one(s: Station, ctx: ProviderContext) {
  const [result] = await subwayProvider.departures([s], ctx);
  assert.equal(result?.status, "ok");
  return result as Extract<StationResult, { status: "ok" }>;
}
const unavailable = (id: string) => ({ stationId: `subway:${id}`, status: "error", error: "upstream_unavailable" });
const TIMES_SQ = station("127", "1", "2", "3");
const JAY_ST = station("A41", "A", "C", "F", "R");

test("the samples are what the script writes", () => {
  for (const [name, made] of Object.entries(SAMPLES)) assert.ok(file(name).equals(made), name);
});

test("lists both directions in time order, late ones first", async () => {
  const { ctx, fetched } = setup();
  const result = await one(TIMES_SQ, ctx);
  assert.deepEqual(fetched, ["main"]);
  assert.equal(result.feedUpdatedAt, 1798407750);
  assert.deepEqual(result.departures.map((d) => [d.route, d.direction, d.destination, d.departsAt - 1798407750]), [
    ["1", "Northbound", "Van Cortlandt Park-242 St", -40],
    ["3", "Southbound", "New Lots Av", -30],
    ["1", "Southbound", "South Ferry", -20],
    ["3", "Northbound", "Harlem-148 St", 150],
    ["1", "Southbound", "South Ferry", 210],
    ["2", "Southbound", "Flatbush Av-Brooklyn College", 240],
    ["1", "Northbound", "Van Cortlandt Park-242 St", 270],
    ["3", "Southbound", "New Lots Av", 420],
    ["1", "Southbound", "South Ferry", 620],
    ["3", "Northbound", "Harlem-148 St", 665],
    ["2", "Northbound", "Wakefield-241 St", 820],
    ["3", "Southbound", "New Lots Av", 1030],
  ]);
  // The 3 was due exactly 30 s before the feed was made, which is not yet late.
  assert.deepEqual(result.departures.map((d) => d.overdue), [true, ...Array(11).fill(undefined)]);
  assert.equal(result.departures[0]?.color, "D82233");
  assert.equal(result.departures[0]?.textColor, "FFFFFF");
});

test("on numbered lines and the L, a late train stays while the feed lists the stop", async () => {
  // As seen in a real feed: the 1 due at 127N 300 s before this one was made is still on its way.
  const now = LATER_TIME - 8;
  const main = (time: number) => setup({ main: () => new Response(file("nyct-main-old.pb")), si: () => new Response(feed(now)) }, time).ctx;
  const late = async (time: number) => (await one(station("127", "1", "2"), main(time))).departures.filter((d) => d.departsAt === now - 300);
  assert.deepEqual(await late(now), [{
    route: "1", color: "D82233", textColor: "FFFFFF", destination: "Van Cortlandt Park-242 St", direction: "Northbound",
    departsAt: now - 300, overdue: true, source: "live",
  }]);

  const at = async (feedName: string, id: string, route: string, trip: object = {}) => {
    const made = feed(NOW, [{ route, assigned: true, stops: [[`${id}N`, NOW - 31], ["L01N", NOW + 600]], ...trip }]);
    return (await one(station(id, route), setup({ [feedName]: () => new Response(made) }).ctx)).departures.map((d) => d.overdue);
  };
  assert.deepEqual(await at("l", "L06", "L"), [true]);
  // Up to 15 minutes, after which the trip is taken to be abandoned.
  const lateBy = (seconds: number) => at("l", "L06", "L", { stops: [["L06N", NOW - seconds], ["L01N", NOW + 600]] });
  assert.deepEqual([await lateBy(0), await lateBy(900), await lateBy(901)], [[undefined], [true], []]);
  // Without a train it never left, so it is not running.
  assert.deepEqual(await at("l", "L06", "L", { assigned: false }), []);
  // The other feeds keep a stop until the train reaches the next one.
  for (const [name, id, route] of [["ace", "A41", "A"], ["bdfm", "A41", "F"], ["g", "G22", "G"], ["jz", "M16", "J"], ["nqrw", "R16", "N"], ["si", "S31", "SIR"]] as const) {
    assert.deepEqual(await at(name, id, route), [], name);
  }
});

test("trains that have left since an old copy was made do not look late", async () => {
  // Made 60 s before to 60 s after the feed's time, a train every 5 s, and one that was late then already.
  for (const [name, id, route] of [["main", "127", "1"], ["l", "L06", "L"]] as const) {
    for (const age of [0, 28, 56, 85, 113]) {
      const made = NOW - age;
      const times = [-200, ...Array.from({ length: 25 }, (_, i) => i * 5 - 60)];
      const copy = feed(made, times.map((t) => ({ route, assigned: true, stops: [[`${id}N`, made + t], ["101N", NOW + 900]] })));
      const { departures } = await one(station(id, route), setup({ [name]: () => new Response(copy) }).ctx);
      const shown = departures.map((d) => [d.departsAt - made, d.overdue]);
      // Late at the feed's time, or at most 60 s past their own now.
      assert.deepEqual(shown, times.filter((t) => t < -30 || t >= age - 60).map((t) => [t, t < -30 ? true : undefined]), `${name} ${age}`);
    }
  }
});

test("combines feeds, fetching each once however many stations need it", async () => {
  const { ctx, fetched } = setup();
  const jay = station("A41", "A", "C", "F");
  const results = await subwayProvider.departures([jay, station("L06", "L"), station("H04", "A", "S"), jay], ctx);
  assert.deepEqual(fetched.sort(), ["ace", "bdfm", "l"]);
  assert.deepEqual(results.map((r) => [r.stationId, r.status]), [["subway:A41", "ok"], ["subway:L06", "ok"], ["subway:H04", "ok"], ["subway:A41", "ok"]]);
  assert.ok(results[0]?.status === "ok");
  assert.deepEqual(new Set(results[0].departures.map((d) => d.route)), new Set(["A", "C", "F"]));
  // The older of its two feeds, not the newest.
  assert.equal(results[0].feedUpdatedAt, 1798407740);
});

test("uses the L feed's delayed departure times as they are", async () => {
  const { departures } = await one(station("L06", "L"), setup().ctx);
  // The first train is reported 45 s late and its time already includes that; arrival is 15 s earlier.
  assert.deepEqual(departures.map((d) => [d.destination, d.departsAt - 1798407750]), [
    ["8 Av", 37], ["Canarsie-Rockaway Pkwy", 157], ["8 Av", 352], ["Canarsie-Rockaway Pkwy", 457], ["Canarsie-Rockaway Pkwy", 977],
  ]);
  assert.deepEqual(departures.map((d) => d.source), ["live", "live", "live", "live", "scheduled"]);
});

test("marks a trip with no train assigned yet as scheduled", async () => {
  const { departures } = await one(station("Q05", "Q"), setup().ctx);
  assert.deepEqual(departures.map((d) => [d.route, d.source]), [["Q", "scheduled"], ["F", "scheduled"]]);
  assert.equal((await one(TIMES_SQ, setup().ctx)).departures[0]?.source, "live");
});

test("shows a rerouted train found in a fetched feed, once even if two feeds list it", async () => {
  const f = async (...routes: string[]) => {
    const { ctx, fetched } = setup();
    return { fetched, f: (await one(station("Q05", ...routes), ctx)).departures.filter((d) => d.route === "F") };
  };
  const usual = await f("Q");
  assert.deepEqual(usual.fetched, ["nqrw"]);
  assert.deepEqual(usual.f.map((d) => d.destination), ["2 Av"]);
  assert.equal((await f("Q", "M")).f.length, 1);
});

test("leaves out trains that end at the station", async () => {
  // Two northbound Q trains in the sample terminate at 96 St.
  const q = await one(station("Q05", "Q"), setup().ctx);
  assert.ok(q.departures.every((d) => d.direction === "Southbound"));
  // Rockaway Park shuttles end at Broad Channel, then run empty to a turning point listed as H19.
  const broadChannel = await one(station("H04", "A", "S"), setup().ctx);
  assert.deepEqual(broadChannel.departures.filter((d) => d.route === "S").map((d) => d.destination), [
    "Rockaway Park-Beach 116 St", "Rockaway Park-Beach 116 St",
  ]);
});

test("leaves out track, because the feed has internal codes and not platform signs", async () => {
  assert.ok((await one(station("L06", "L"), setup().ctx)).departures.every((d) => !("track" in d)));
});

const directionsOf = async (s: Station) => new Set((await one(s, setup().ctx)).departures.map((d) => `${d.route} ${d.direction}`));

test("uses the station's own direction labels where it has them", async () => {
  const labels = async (directions?: Station["directions"]) =>
    new Set((await one({ ...TIMES_SQ, directions }, setup().ctx)).departures.map((d) => d.direction));
  assert.deepEqual(await labels({ N: "Uptown", S: "Downtown" }), new Set(["Uptown", "Downtown"]));
  assert.deepEqual(await labels({ N: "Uptown" }), new Set(["Uptown", "Southbound"]));
  assert.deepEqual(await labels(), new Set(["Northbound", "Southbound"]));
});

test("a route listed in routeDirections uses only its own labels", async () => {
  const directions = { N: "Uptown", S: "Downtown" };
  const routeDirections = { "2": { N: "Downtown", S: "Uptown" }, "3": { N: "Harlem" } };
  assert.deepEqual(await directionsOf({ ...TIMES_SQ, directions, routeDirections }), new Set([
    "1 Uptown", "1 Downtown", "2 Downtown", "2 Uptown", "3 Harlem", "3 Southbound",
  ]));
});

test("express variants follow their line, unless listed themselves", async () => {
  const fx = feed(NOW, [{ route: "FX", stops: [["A41N", NOW + 60], ["F01N", NOW + 600]] }]);
  const label = async (s: Partial<Station>) =>
    (await one({ ...station("A41", "F"), directions: { N: "Manhattan" }, ...s }, setup({ bdfm: () => new Response(fx) }).ctx)).departures.map((d) => [d.route, d.direction]);
  assert.deepEqual(await label({}), [["FX", "Manhattan"]]);
  assert.deepEqual(await label({ routeDirections: { F: { N: "Queens" } } }), [["FX", "Queens"]]);
  assert.deepEqual(await label({ routeDirections: { F: { N: "Queens" }, FX: { N: "Jamaica" } } }), [["FX", "Jamaica"]]);
});

test("does not give a rerouted train the usual lines' borough", async () => {
  // The F does not normally stop at 96 St.
  const at96 = { ...station("Q05", "Q"), directions: { N: "Uptown", S: "Downtown" } };
  assert.deepEqual(await directionsOf(at96), new Set(["Q Downtown", "F Southbound"]));
  assert.deepEqual(await directionsOf({ ...at96, routeDirections: { F: { S: "Brooklyn" } } }), new Set(["Q Downtown", "F Brooklyn"]));
});

test("shows where a train ends, not where it stops next", async () => {
  const { ctx } = setup();
  const result = await one(TIMES_SQ, { ...ctx, stationName: (id) => NAMES[id.slice(7)] ?? `stop ${id}` });
  assert.ok(result.departures.length > 5);
  for (const { destination } of result.departures) assert.doesNotMatch(destination, /^stop /);
});

test("falls back to the last stop that has a name, then to the direction", async () => {
  const { ctx } = setup();
  const named = (names: Record<string, string>) => one(TIMES_SQ, { ...ctx, stationName: (id) => names[id.slice(7)] ?? (id === "subway:127" ? "Times Sq" : undefined) });
  assert.equal((await named({ "302": "145 St" })).departures.find((d) => d.route === "3" && d.direction === "Northbound")?.destination, "145 St");
  assert.equal((await named({})).departures[0]?.destination, "Northbound");
});

const FAILURES: Record<string, () => Response | Promise<Response>> = {
  "server error": () => new Response("no", { status: 503 }),
  "network error": () => Promise.reject(new TypeError("offline")),
  "empty body": () => new Response(new Uint8Array()),
  "web page": () => new Response("<html>Maintenance</html>"),
  json: () => new Response('{"message":"Forbidden"}'),
  "cut short": () => new Response(file("nyct-bdfm.pb").subarray(0, 3000)),
};

test("lists what it has and names the missing routes when some feeds fail", async () => {
  for (const [name, fail] of Object.entries(FAILURES)) {
    const [jay, timesSq] = await subwayProvider.departures([station("A41", "A", "C", "F"), TIMES_SQ], setup({ bdfm: fail }).ctx);
    assert.ok(jay?.status === "ok" && timesSq?.status === "ok", name);
    assert.deepEqual(jay.missingRoutes, ["F"], name);
    assert.deepEqual(new Set(jay.departures.map((d) => d.route)), new Set(["A", "C"]), name);
    assert.ok(!("missingRoutes" in timesSq), name);
  }
});

test("is unavailable only when every feed it needs fails", async () => {
  const fail = FAILURES["server error"]!;
  assert.deepEqual(await subwayProvider.departures([station("A41", "A", "C", "F")], setup({ ace: fail, bdfm: fail }).ctx), [unavailable("A41")]);
  // The shuttle and the A share a feed here.
  assert.deepEqual(await subwayProvider.departures([station("H04", "A", "S")], setup({ ace: fail }).ctx), [unavailable("H04")]);
});

test("names every affected route for a station with an unknown route or none listed", async () => {
  const missing = async (...routes: string[]) => (await one(station("127", ...routes), setup({ g: FAILURES["server error"], jz: () => new Response(file("nyct-l.pb")), si: () => new Response(file("nyct-l.pb")) }).ctx)).missingRoutes;
  assert.deepEqual(await missing("1", "T"), ["T"]);
  assert.deepEqual(await missing(), ["G"]);
});

/** A sample with its time changed: the last header in a feed wins. */
const at = (name: string, timestamp: number) => () => new Response(new Uint8Array([...file(`nyct-${name}.pb`), ...feed(timestamp)]));
const JAY = station("A41", "A", "C", "F");

test("a feed that has fallen behind the others counts as failed", async () => {
  const missing = async (behind: number) => (await one(JAY, setup({ ace: at("ace", NOW - behind), bdfm: at("bdfm", NOW) }).ctx)).missingRoutes;
  assert.equal(await missing(180), undefined);
  assert.deepEqual(await missing(181), ["A", "C"]);
});

test("a feed dated well ahead counts as failed, and does not make the others look old", async () => {
  for (const ahead of [181, 500, 1000]) {
    assert.deepEqual((await one(JAY, setup({ ace: at("ace", NOW + ahead), bdfm: at("bdfm", NOW) }).ctx)).missingRoutes, ["A", "C"]);
  }
  // On its own it is compared with another feed.
  const run = async (ahead: number, si: number) => {
    const { ctx } = setup({ main: at("main", NOW + ahead), si: () => new Response(feed(NOW + si)) });
    return (await subwayProvider.departures([TIMES_SQ], ctx))[0]!.status;
  };
  assert.deepEqual([await run(300, 0), await run(300, 295), await run(601, 601)], ["error", "ok", "error"]);
});

test("a single old feed is checked against another one", async () => {
  const run = async (si: () => Response | Promise<Response>, now: number) => {
    const { ctx, fetched } = setup({ main: at("main", NOW), si }, now);
    const [result] = await subwayProvider.departures([TIMES_SQ], ctx);
    return [result!.status, fetched.join()];
  };
  const header = (timestamp: number) => () => new Response(feed(timestamp));
  assert.deepEqual(await run(header(0), NOW + 180), ["ok", "main"]);
  // The other feed is current, so this one is frozen.
  assert.deepEqual(await run(header(NOW + 181), NOW + 181), ["error", "main,si"]);
  // Both show the same time, so it is the phone's clock that is fast.
  assert.deepEqual(await run(header(NOW - 5), NOW + 600), ["ok", "main,si"]);
  assert.deepEqual(await run(FAILURES["server error"]!, NOW + 181), ["error", "main,si"]);
  // All feeds may be frozen together, so agreement is only believed up to 10 minutes.
  assert.deepEqual(await run(header(NOW), NOW + 601), ["error", "main,si"]);
});

test("a phone clock 5 minutes fast does not make trains overdue or gone", async () => {
  const si = () => new Response(feed(NOW));
  const right = (await one(TIMES_SQ, setup({ main: at("main", NOW) }).ctx)).departures;
  const fast = (await one(TIMES_SQ, setup({ main: at("main", NOW), si }, NOW + 300).ctx)).departures;
  assert.deepEqual(fast, right);
});

test("a phone clock 5 minutes fast or slow does not hide the subway", async () => {
  for (const error of [300, -300]) {
    const result = await one(JAY, setup({}, NOW + error).ctx);
    assert.equal(result.missingRoutes, undefined);
    assert.ok(result.departures.length > 0);
  }
});

test("a valid feed with no trips means no departures", async () => {
  const { ctx } = setup({ main: () => new Response(feed(NOW)) });
  assert.deepEqual(await one(TIMES_SQ, ctx), { stationId: "subway:127", status: "ok", feedUpdatedAt: NOW, departures: [] });
});

test("sends each shuttle to its own feed, and an unknown route to all of them", async () => {
  const feeds = async (s: Station) => {
    const { ctx, fetched } = setup({}, NOW);
    await subwayProvider.departures([s], { ...ctx, fetch: (url) => (fetched.push(feedOf(url)), Promise.reject(new Error("unused"))) });
    return fetched.sort();
  };
  assert.deepEqual(await feeds(station("901", "S")), ["main"]);
  assert.deepEqual(await feeds(station("H12", "S")), ["ace"]);
  assert.deepEqual(await feeds(station("S01", "S")), ["bdfm"]);
  assert.deepEqual(await feeds(station("S31", "SIR")), ["si"]);
  assert.equal((await feeds(station("127", "T"))).length, 8);
  assert.equal((await feeds(station("127"))).length, 8);
});

test("calls fetch without a receiver, as browsers require", async () => {
  const { ctx } = setup();
  const strict = function (this: unknown, ...args: Parameters<typeof fetch>) {
    assert.equal(this, undefined);
    return ctx.fetch.call(undefined, ...args);
  } as typeof fetch;
  await one(TIMES_SQ, { ...ctx, fetch: strict });
});

test("a station that does not exist is unknown, not empty", async () => {
  const { ctx, fetched } = setup();
  const nowhere: Station = { ...TIMES_SQ, id: "subway:ZZZ" };
  assert.deepEqual(await subwayProvider.departures([nowhere], ctx), [{ stationId: "subway:ZZZ", status: "error", error: "unknown_station" }]);
  assert.deepEqual(fetched, []);
});

/** Runs without the real wait before a feed is asked for again, and records it. The time limits of requests stay as they are. */
async function withoutWaiting<T>(t: TestContext, work: () => Promise<T>): Promise<[T, number[]]> {
  const waits: number[] = [];
  const real = setTimeout;
  const mock = t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => (ms === 8_000 ? real(run, ms) : (waits.push(ms), queueMicrotask(run))));
  try {
    return [await work(), waits];
  } finally {
    mock.mock.restore();
  }
}

test("when a feed has only old trips for a route, asks again a little later", async (t) => {
  // As seen 8 seconds apart: every 3 and 4 train in the first finished 8 hours before.
  const copies = [file("nyct-main-old.pb"), file("nyct-main-after.pb")];
  const all = station("127", "1", "2", "3");
  const { ctx, fetched } = setup({ main: () => new Response(copies.shift()) }, LATER_TIME);
  const queries: string[] = [];
  const [result, waits] = await withoutWaiting(t, () => one(all, { ...ctx, fetch: (url) => (queries.push(new URL(String(url)).search), ctx.fetch(url)) }));
  // An address of its own, for a fetch that reuses replies.
  assert.deepEqual(queries, ["", "?again=1"]);
  assert.deepEqual([fetched, waits], [["main", "main"], [2500]]);
  assert.equal(result.missingRoutes, undefined);
  assert.equal(result.departures.filter((d) => d.route === "3").length, 2);
});

test("names a route whose trips are all old, if asking again does not help", async (t) => {
  const old = () => new Response(file("nyct-main-old.pb"));
  const run = async (s: Station, again: () => Response | Promise<Response> = old) => {
    let calls = 0;
    const { ctx } = setup({ main: () => (calls++ ? again() : old()) }, LATER_TIME);
    const [[result]] = await withoutWaiting(t, () => subwayProvider.departures([s], ctx));
    return [result!.status === "ok" ? result!.missingRoutes : result!.status, calls];
  };
  assert.deepEqual(await run(station("127", "1", "2", "3")), [["3"], 2]);
  assert.deepEqual(await run(station("127", "1", "2", "3"), FAILURES["server error"]), [["3"], 2]);
  // Nothing usable is left here.
  assert.deepEqual(await run(station("301", "3")), ["error", 2]);
  // Stations without those routes do not wait.
  assert.deepEqual(await run(station("127", "1", "2")), [undefined, 1]);
});

test("trips left over at the end of service do not make a route old", async (t) => {
  const over = (stops: [string, number][]) => ({ route: "3", assigned: true, stops });
  const long: [string, number][] = [["127N", NOW - 9000], ["301N", NOW - 8000]];
  const run = async (...trips: { route: string; stops: [string, number][] }[]) => {
    const { ctx, fetched } = setup({ main: () => new Response(feed(NOW, trips)) });
    const [[result]] = await withoutWaiting(t, () => subwayProvider.departures([station("301", "3")], ctx));
    return [result!.status, fetched.length];
  };
  assert.deepEqual(await run(over(long)), ["ok", 1]);
  assert.deepEqual(await run(over(long), over(long)), ["error", 2]);
  assert.deepEqual(await run(over(long), over(long), over([["127N", NOW + 60], ["301N", NOW + 600]])), ["ok", 1]);
  // Trains at their last stop, however many.
  assert.deepEqual(await run(over(long), over([["301N", NOW - 8000]]), over([["301N", NOW - 7000]])), ["ok", 1]);
});

test("a shuttle that runs counts for its public name, whichever of its codes the old trips have", async (t) => {
  const old = { route: "GS", assigned: true, stops: [["901N", NOW - 9000], ["902N", NOW - 8000]] as [string, number][] };
  const { ctx, fetched } = setup({ main: () => new Response(feed(NOW, [old, old, { route: "GS", stops: [["901N", NOW + 60], ["902N", NOW + 120]] }])) });
  const [result] = await withoutWaiting(t, () => one(station("901", "S"), ctx));
  assert.deepEqual([fetched, result.missingRoutes, result.departures.length], [["main"], undefined, 1]);
});

test("keeps the first copy if the second is worse", async (t) => {
  const trips = (route: string, start: number) => [0, 1].map((i) => ({ route, assigned: true, stops: [["127N", start + i], ["301N", start + 600]] as [string, number][] }));
  const copies = [[...trips("1", NOW + 60), ...trips("3", NOW - 30_000)], [...trips("1", NOW - 30_000), ...trips("3", NOW - 30_000)]];
  const { ctx } = setup({ main: () => new Response(feed(NOW, copies.shift())) });
  const [result] = await withoutWaiting(t, () => one(station("127", "1", "3"), ctx));
  assert.deepEqual([result.missingRoutes, result.departures.length], [["3"], 2]);
});

test("one old trip among current ones is not a fault", async () => {
  // As seen: a 4 that finished 3 hours before, still listed next to a current one.
  const { ctx, fetched } = setup({ main: () => new Response(file("nyct-main-after.pb")) }, LATER_TIME);
  const result = await one(station("406", "4"), ctx);
  assert.deepEqual([fetched.length, result.missingRoutes, result.departures.length], [1, undefined, 1]);
});

test("allFeeds also finds trains from lines that do not usually stop here", async () => {
  // As on 2026-12-27, when the R ran to Queensbridge past stations that list only the F and M.
  const nqrw = () => new Response(feed(NOW, [{ route: "R", assigned: true, stops: [["B06N", NOW + 60], ["G08N", NOW + 600]] }]));
  const run = async (allFeeds: boolean, override: Parameters<typeof setup>[0] = {}) => {
    const { ctx, fetched } = setup({ nqrw, bdfm: () => new Response(feed(NOW)), g: () => new Response(feed(NOW)), jz: () => new Response(feed(NOW)), si: () => new Response(feed(NOW)), ...override });
    const result = await one(station("B06", "F", "M"), { ...ctx, allFeeds });
    return { routes: result.departures.map((d) => d.route), missing: result.missingRoutes, feeds: fetched.length };
  };
  assert.deepEqual(await run(false), { routes: [], missing: undefined, feeds: 1 });
  assert.deepEqual(await run(true), { routes: ["R"], missing: undefined, feeds: 8 });
  assert.deepEqual(await run(true, { nqrw: FAILURES["server error"], l: FAILURES["network error"] }), { routes: [], missing: undefined, feeds: 8 });
});

test("allFeeds names the other routes that could not be looked for", async () => {
  const current = Object.fromEntries(["main", "ace", "bdfm", "g", "jz", "nqrw", "l", "si"].map((name) => [name, () => new Response(feed(NOW))]));
  const fail = FAILURES["server error"]!;
  const run = async (override: Parameters<typeof setup>[0], allFeeds = true) => {
    const { missingRoutes, uncheckedRoutes } = await one(station("B06", "F", "M", "Q"), { ...setup({ ...current, ...override }).ctx, allFeeds });
    return [missingRoutes, uncheckedRoutes?.sort()];
  };
  assert.deepEqual(await run({}), [undefined, undefined]);
  assert.deepEqual(await run({ l: fail, jz: fail }), [undefined, ["J", "L", "Z"]]);
  // The station's own feed: its usual route is missing, the others are unchecked.
  assert.deepEqual(await run({ nqrw: fail }), [["Q"], ["N", "R", "W"]]);
  // Too old for its trains to be shown.
  assert.deepEqual(await run({ g: () => new Response(feed(NOW - 60)) }), [undefined, undefined]);
  assert.deepEqual(await run({ g: () => new Response(feed(NOW - 61)) }), [undefined, ["G"]]);
  // A shuttle goes by its public name, and so does a route with only old trips.
  assert.deepEqual((await run({ ace: fail }))[1], ["A", "C", "E", "S"]);
  const old = { route: "3", assigned: true, stops: [["127N", NOW - 9000], ["301N", NOW - 8000]] as [string, number][] };
  assert.deepEqual(await run({ main: () => new Response(feed(NOW, [old, old])) }), [undefined, ["3"]]);
  assert.deepEqual(await run({ nqrw: fail, l: fail }, false), [["Q"], undefined]);
});

test("with allFeeds, feedUpdatedAt is that of the station's own lines", async () => {
  const other = (behind: number) => () => new Response(feed(NOW - behind, [{ route: "R", stops: [["B06N", NOW + 60], ["G08N", NOW + 600]] }]));
  const run = async (behind: number) => {
    const current = () => new Response(feed(NOW));
    const { ctx } = setup({ main: current, ace: current, bdfm: current, g: current, jz: current, l: current, si: current, nqrw: other(behind) });
    const result = await one(station("B06", "F", "M"), { ...ctx, allFeeds: true });
    return [result.feedUpdatedAt - NOW, result.departures.length];
  };
  // A train from a feed that is much older is left out, as that time would not be true of it.
  assert.deepEqual([await run(60), await run(61)], [[0, 1], [0, 0]]);
});

test("allFeeds never removes a train that is shown without it, unless it is cancelled", async () => {
  // An F on the Q line is in both feeds, and only the F's own has a train for it. That one is now 100 s old.
  const bdfm = Buffer.from(file("nyct-bdfm.pb"));
  const time = (seconds: number) => Buffer.from(feed(seconds)).subarray(-6);
  const at = bdfm.indexOf(time(1798407749));
  assert.ok(at > 0 && at < 20);
  // The Q line's own feed is from 1798407741.
  time(1798407641).copy(bdfm, at);
  const trains = async (allFeeds: boolean, override: Parameters<typeof setup>[0]) =>
    (await one(station("Q05", "Q"), { ...setup(override).ctx, allFeeds })).departures.map((d) => `${d.route} to ${d.destination}`).sort();
  const older = { bdfm: () => new Response(bdfm) };
  const shown = await trains(false, older);
  assert.ok(shown.includes("F to 2 Av"));
  assert.deepEqual(await trains(true, older), shown);

  // A copy that cannot be shown does not count either: the train is gone, or does not stop here.
  const copy = (trip: object, stops: [string, number][]) => () => new Response(feed(NOW, [{ id: "F1", route: "F", stops, ...trip }]));
  const nqrw = copy({}, [["Q05S", NOW + 60], ["F14S", NOW + 600]]);
  for (const other of [
    copy({ assigned: true }, [["Q05S", NOW - 5], ["F14S", NOW + 600]]),
    copy({ assigned: true }, [["B06S", NOW + 60], ["F14S", NOW + 600]]),
  ]) assert.ok((await trains(true, { nqrw, bdfm: other })).includes("F to 2 Av"));
});

test("the other feeds read with allFeeds do not change which time trains are compared with", async () => {
  const run = async (s: Station, ages: Record<string, number>, trips: Parameters<typeof feed>[1], now = NOW) => {
    const own = s.routes[0] === "J" ? "jz" : "ace";
    const feeds = ["main", "ace", "bdfm", "g", "jz", "nqrw", "l", "si"].map((name) =>
      [name, () => new Response(feed(NOW - (ages[name] ?? 0), name === own ? trips : []))] as const);
    const both = [];
    for (const allFeeds of [false, true]) {
      const [result] = await subwayProvider.departures([s], { ...setup(Object.fromEntries(feeds), now).ctx, allFeeds });
      both.push(result);
    }
    return both;
  };
  const trips = (route: string, stop: string) => [{ route, assigned: true, stops: [[stop, NOW + 30], ["X01N", NOW + 900]] as [string, number][] }];
  // The clock is 170 s fast. The station's own feed is just too old for it, so its time is used, whatever newer feeds say.
  const [first, second] = await run(station("J12", "J"), { jz: 15, si: 15 }, trips("J", "J12N"), NOW + 170);
  assert.ok(first?.status === "ok" && first.departures.length === 1);
  assert.deepEqual(second, first);
  // A feed that is ahead does not make the station's own look frozen.
  const [usual, all] = await run(station("A02", "A"), { ace: 100, g: -100 }, trips("A", "A02S"));
  assert.ok(usual?.status === "ok" && usual.departures.length === 1);
  // The one ahead counts as failed.
  assert.deepEqual(all, { ...usual, uncheckedRoutes: ["G"] });
  // The second opinion is the same too, also when the feed that gives it fails.
  for (const age of [0, 400]) {
    const [one, two] = await run(station("A02", "A"), { ace: 200, si: age }, trips("A", "A02S"));
    assert.equal(one!.status, age ? "ok" : "error");
    // Next to so old a feed, the others count as failed, which only the wider look says.
    const { uncheckedRoutes, ...rest } = two as Extract<StationResult, { status: "ok" }>;
    assert.equal(uncheckedRoutes?.includes("G") ?? false, age === 400);
    assert.deepEqual(rest, one);
  }
});

test("a cancellation wins over another feed's copy that is up to a minute newer", async () => {
  const f = (at: number, canceled: boolean) => () =>
    new Response(feed(NOW + at, [{ id: "F1", route: "F", canceled, assigned: !canceled, stops: [["Q05S", NOW + 60], ["F14S", NOW + 600]] }]));
  // Both are the station's own feeds, so neither is left out for its age.
  const shown = async (bdfm: () => Response, nqrw: () => Response) => (await one(station("Q05", "Q", "F"), setup({ bdfm, nqrw }).ctx)).departures.length;
  assert.deepEqual([await shown(f(0, true), f(0, false)), await shown(f(0, false), f(0, true))], [0, 0]);
  assert.deepEqual([await shown(f(-60, true), f(0, false)), await shown(f(0, true), f(-30, false))], [0, 0]);
  // An older one may have been withdrawn since.
  assert.equal(await shown(f(-61, true), f(0, false)), 1);
});

test("a trip without a train 15 minutes after its start is dropped on numbered lines and the L", async () => {
  const run = async (name: string, id: string, route: string, late: number, assigned = false) => {
    const trip = { route, assigned, stops: [["101N", NOW - late], [`${id}N`, NOW + 300], ["L01N", NOW + 600]] as [string, number][] };
    return (await one(station(id, route), setup({ [name]: () => new Response(feed(NOW, [trip])) }).ctx)).departures.map((d) => d.source);
  };
  for (const [name, id, route] of [["main", "127", "2"], ["l", "L06", "L"]] as const) {
    assert.deepEqual([await run(name, id, route, 900), await run(name, id, route, 901), await run(name, id, route, 901, true)], [["scheduled"], [], ["live"]], name);
  }
  // Elsewhere trains are not always assigned, so it stays.
  assert.deepEqual(await run("ace", "A41", "A", 5000), ["scheduled"]);
});

test("when two feeds list a trip, prefers the copy with a train", async () => {
  const copy = (assigned: boolean, time: number) => () =>
    new Response(feed(NOW, [{ id: "102000_F..S", route: "F", assigned, stops: [["Q05S", time], ["F14S", time + 600]] }]));
  for (const [bdfm, nqrw] of [[true, false], [false, true]] as const) {
    const { ctx } = setup({ bdfm: copy(bdfm, NOW + (bdfm ? 90 : 60)), nqrw: copy(nqrw, NOW + (nqrw ? 90 : 60)) });
    const { departures } = await one(station("Q05", "Q", "F"), ctx);
    assert.deepEqual(departures.map((d) => [d.departsAt - NOW, d.source]), [[90, "live"]]);
  }
});

// As in the numbered feed of 28 December 2026: two trains of the 7, one from 111 St and one from Main St, with one trip ID.
const TWO_TRAINS = [
  { id: "039450_7..S", train: "07 0634+ 111/34H", route: "7", assigned: true, stops: [["723S", NOW + 120], ["726S", NOW + 600]] as [string, number][] },
  { id: "039450_7..S", train: "07 0634+ MST/34H", route: "7", stops: [["723S", NOW + 420], ["726S", NOW + 900]] as [string, number][] },
];

test("two trains with the same trip ID are both shown, in either order", async () => {
  for (const trips of [TWO_TRAINS, TWO_TRAINS.toReversed(), TWO_TRAINS.map((t) => ({ ...t, train: undefined }))]) {
    const { departures } = await one(station("723", "7"), setup({ main: () => new Response(feed(NOW, trips)) }).ctx);
    assert.deepEqual(departures.map((d) => [d.departsAt - NOW, d.source]), [[120, "live"], [420, "scheduled"]]);
  }
});

test("a train that never moves is left out at all its stations, and one that is only held stays", async () => {
  type Stops = [string, number][];
  // The feed's age makes no difference: it is judged at the feed's own time.
  const seen = async (trips: Parameters<typeof feed>[1] & object, at = "723", made = NOW, name = "main") => {
    const { departures } = await one(station(at, at[0] === "7" ? "7" : at[0]!), setup({ [name]: () => new Response(feed(made, trips)) }).ctx);
    return departures.map((d) => [d.departsAt - NOW, d.source]);
  };
  // As trip 042450_7..S on 28 December 2026: the times of all its stops stay as they were.
  const train = (behind: number, more: object = {}) => ({ id: "042450_7..S", train: "07 0704+ 111/34H", route: "7", assigned: true, stops: [["706S", NOW - behind], ["707S", NOW - behind + 90], ["723S", NOW + 240], ["726S", NOW + 600]] as Stops, ...more });
  const real = { id: "043000_7..S", train: "07 0710+ MST/34H", route: "7", assigned: true, stops: [["712S", NOW + 30], ["723S", NOW + 400], ["726S", NOW + 800]] as Stops };
  assert.deepEqual(await seen([train(901), real]), [[400, "live"]]);
  assert.deepEqual(await seen([train(900), real]), [[240, "live"], [400, "live"]]);
  assert.deepEqual(await seen([train(901)], "723", NOW - 100), [[240, "live"]]);
  assert.deepEqual(await seen([train(1002)], "723", NOW - 100), []);
  // Held, or a stop listed that it has left: the times after it are new ones.
  const held = { stops: [["706S", NOW - 1100], ["707S", NOW + 30], ["723S", NOW + 240], ["726S", NOW + 600]] as Stops };
  assert.deepEqual(await seen([train(0, held)]), [[240, "live"]]);
  // A stop that is skipped is not its next one.
  assert.deepEqual(await seen([train(0, { stops: [{ id: "705S", departure: NOW - 2000, skipped: true }, ...train(60).stops] })]), [[240, "live"]]);
  // In the other feeds the first stop is one that the train has left.
  const a = (left: number, next: number) => ({ route: "A", assigned: true, stops: [["A24S", left], ["A25S", next], ["A27S", next + 60], ["A41S", NOW + 300], ["A55S", NOW + 900]] as Stops });
  assert.deepEqual(await seen([a(NOW - 1500, NOW - 100)], "A41", NOW, "ace"), [[300, "live"]]);
  assert.deepEqual(await seen([a(NOW - 1500, NOW - 901)], "A41", NOW, "ace"), []);
  // There a trip can run without the feed naming its train, so it stays as before.
  assert.deepEqual(await seen([{ ...a(NOW - 1500, NOW - 901), assigned: false }], "A41", NOW, "ace"), [[300, "scheduled"]]);
});

test("another feed's copy brings a train that never moves back only if it has a train there", async () => {
  const copy = (assigned: boolean, behind: number, train = "a") => () => new Response(feed(NOW, [{ id: "102000_F..S", train, route: "F", assigned, stops: [["Q03S", NOW - behind - 60], ["Q04S", NOW - behind], ["B08S", NOW - 30], ["Q05S", NOW + 90], ["F14S", NOW + 600]] }]));
  const seen = async (nqrw: () => Response) => (await one(station("Q05", "Q", "F"), setup({ bdfm: copy(true, 1000), nqrw }).ctx)).departures.map((d) => d.source);
  assert.deepEqual([await seen(copy(false, -30)), await seen(copy(true, -30)), await seen(copy(false, -30, "b"))], [[], ["live"], ["scheduled"]]);
});

test("a cancelled train does not take the one with the same trip ID with it", async () => {
  const [first, second] = TWO_TRAINS as [typeof TWO_TRAINS[number], typeof TWO_TRAINS[number]];
  const left = async (...trips: Parameters<typeof feed>[1] & object) => (await one(station("723", "7"), setup({ main: () => new Response(feed(NOW, trips)) }).ctx)).departures.map((d) => d.departsAt - NOW);
  assert.deepEqual(await left({ ...first, canceled: true }, second), [420]);
  assert.deepEqual(await left(first, { ...second, canceled: true }), [120]);
  // Without a train ID it could mean either, and a train that does not run is the worse mistake.
  assert.deepEqual(await left(first, second, { ...second, train: undefined, canceled: true }), []);
});

test("a train in two feeds is one train, also with a namesake or without a train ID in one of them", async () => {
  const at = (id: string | undefined, time: number, assigned = false) => ({ id: "102000_F..S", train: id, route: "F", assigned, stops: [["Q05S", NOW + time], ["F14S", NOW + 900]] as [string, number][] });
  const seen = async (bdfm: ReturnType<typeof at>[], nqrw: ReturnType<typeof at>[]) =>
    (await one(station("Q05", "Q", "F"), setup({ bdfm: () => new Response(feed(NOW, bdfm)), nqrw: () => new Response(feed(NOW, nqrw)) }).ctx)).departures.map((d) => [d.departsAt - NOW, d.source]);
  const both = [[60, "live"], [300, "scheduled"]];
  assert.deepEqual(await seen([at("a", 60, true), at("b", 300)], [at("b", 310), at("a", 70)]), both);
  assert.deepEqual(await seen([at("a", 60), at("b", 300)], [at("a", 60, true)]), both);
  assert.deepEqual(await seen([at("a", 60, true)], [at(undefined, 70)]), [[60, "live"]]);
  assert.deepEqual(await seen([at(undefined, 60, true), at(undefined, 300)], [at(undefined, 70), at(undefined, 310)]), both);
  // The second feed knows of one more, or says which of two has a train.
  assert.deepEqual(await seen([at(undefined, 60, true)], [at(undefined, 70), at(undefined, 300)]), both);
  assert.deepEqual(await seen([at(undefined, 60), at("b", 300)], [at("b", 300, true)]), [[60, "scheduled"], [300, "live"]]);
  // One entry listed twice.
  assert.deepEqual(await seen([at("a", 60, true), at("a", 60, true)], []), [[60, "live"]]);
});

test("a Staten Island express is an SIR train, in the station's own directions", async () => {
  const si: Station = { ...station("S20", "SIR"), directions: { N: "St George", S: "Tottenville" } };
  const trips = ["SI", "SS"].map((route, i) => ({ route, assigned: true, stops: [["S20N", NOW + 60 + i], ["S31N", NOW + 600]] as [string, number][] }));
  const { departures } = await one(si, setup({ si: () => new Response(feed(NOW, trips)) }).ctx);
  assert.deepEqual(departures.map((d) => [d.route, d.direction, d.color]), [["SIR", "St George", "08179C"], ["SIR", "St George", "08179C"]]);
  // It counts for the line when the other trips are old.
  const old = { route: "SI", stops: [["S20N", NOW - 9000], ["S31N", NOW - 8000]] as [string, number][] };
  const { ctx, fetched } = setup({ si: () => new Response(feed(NOW, [old, old, trips[1]!])) });
  assert.deepEqual([(await one(si, ctx)).missingRoutes, fetched], [undefined, ["si"]]);
});

test("a code that is not known yet looks like its line, and does not split the board", async () => {
  const seen = async (name: string, s: Station, route: string) => {
    const id = s.id.slice(7);
    const made = feed(NOW, [{ route, stops: [[`${id}N`, NOW + 60], ["L01N", NOW + 600]] }]);
    return (await one({ ...s, directions: { N: "Uptown", S: "Downtown" } }, setup({ [name]: () => new Response(made) }).ctx)).departures.map((d) => [d.route, d.direction, d.color]);
  };
  assert.deepEqual(await seen("si", station("S20", "SIR"), "SQ"), [["SIR", "Uptown", "08179C"]]);
  assert.deepEqual(await seen("g", station("G26", "G"), "GX"), [["G", "Uptown", "799534"]]);
  assert.deepEqual(await seen("main", station("127", "1", "2", "3"), "2X"), [["2X", "Uptown", "D82233"]]);
  assert.deepEqual(await seen("main", station("127", "1", "2", "3"), "ZZ"), [["ZZ", "Uptown", undefined]]);
  // A known line that is not usual here can go somewhere else.
  assert.deepEqual(await seen("main", station("127", "1", "2", "3"), "5"), [["5", "Northbound", "009952"]]);
});

test("leaves out cancelled trips, deleted entries and skipped stops, and falls back to the arrival time", async () => {
  const end: [string, number] = ["L01N", NOW + 600];
  const l = feed(NOW, [
    { route: "L", canceled: true, stops: [["L06N", NOW + 10], end] },
    { route: "L", deleted: true, stops: [["L06N", NOW + 20], end] },
    { route: "L", stops: [{ id: "L06N", departure: NOW + 30, skipped: true }, end] },
    { route: "L", stops: [{ id: "L06N", arrival: NOW + 40 }, end] },
    // Its last stop is skipped, so it ends here.
    { route: "L", stops: [["L06N", NOW + 50], { id: "L01N", departure: NOW + 600, skipped: true }] },
  ]);
  const { departures } = await one(station("L06", "L"), setup({ l: () => new Response(l) }).ctx);
  assert.deepEqual(departures.map((d) => d.departsAt - NOW), [40]);
});

test("reads every route from its own feed, with its public name and colour", async () => {
  const lines = [
    ["main", "D82233", "1 2 3"], ["main", "009952", "4 5 6 6X"], ["main", "9A38A1", "7 7X"],
    ["ace", "0062CF", "A C E"], ["bdfm", "EB6800", "B D F FX M"], ["g", "799534", "G"],
    ["jz", "8E5C33", "J Z"], ["nqrw", "F6BC26", "N Q R W"], ["l", "7C858C", "L"],
  ] as const;
  const check = async (feedName: string, id: string, routeId: string, name: string, color: string) => {
    const made = feed(NOW, [{ route: routeId, stops: [[`${id}N`, NOW + 60], ["L01N", NOW + 600]] }]);
    const { ctx, fetched } = setup({ [feedName]: () => new Response(made) });
    const { departures } = await one(station(id, name), ctx);
    assert.deepEqual([fetched, departures.map((d) => [d.route, d.color, d.textColor])],
      [[feedName], [[name, color, color === "F6BC26" ? "000000" : "FFFFFF"]]], `${routeId} at ${id}`);
  };
  for (const [feedName, color, routes] of lines) {
    for (const route of routes.split(" ")) await check(feedName, "R16", route, route, color);
  }
  await check("main", "901", "GS", "S", "7C858C");
  await check("bdfm", "S01", "FS", "S", "7C858C");
  await check("bdfm", "D26", "FS", "S", "7C858C");
  await check("ace", "H12", "H", "S", "7C858C");
  await check("si", "S31", "SI", "SIR", "08179C");
  await check("si", "S31", "SS", "SIR", "08179C");
});

test("rejects another system's station and handles an empty list", async () => {
  const { ctx, fetched } = setup();
  assert.deepEqual(await subwayProvider.departures([{ ...JAY_ST, id: "path:NWK" }], ctx), [{ stationId: "path:NWK", status: "error", error: "unknown_station" }]);
  assert.deepEqual(await subwayProvider.departures([], ctx), []);
  assert.deepEqual(fetched, []);
});

test("the check of the live feeds names codes that the app does not know", () => {
  const stops: [string, number][] = [["S20N", NOW]];
  assert.deepEqual([...unknownRoutes([feed(NOW, ["SI", "SS", "SQ", "SQ"].map((route) => ({ route, stops }))), feed(NOW, [{ route: "GS", stops }])])], [["SQ", 2]]);
});
