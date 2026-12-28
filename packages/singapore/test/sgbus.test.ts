import assert from "node:assert/strict";
import { test } from "node:test";
import { attribution, createSgBusProvider, type DataMallFailure } from "../src/index.ts";
import { parseSgTime, TIMEOUT_MS } from "../src/datamall.ts";
import { SAMPLE_TIMES } from "../scripts/make-samples.ts";
import { fakeContext, fixture, sgTime, station } from "./helpers.ts";

const NOW = sgTime("2026-11-19T11:26:00");
const NAMES = { "sgbus:77009": "Pasir Ris Int", "sgbus:82009": "Eunos Int", "sgbus:84009": "Bedok Int" };
const STOP = station("sgbus:83139");
const provider = createSgBusProvider({ accountKey: "test-key" });

async function run(body: object | string | Error | Response, now = NOW, stop = STOP) {
  const failures: [DataMallFailure, number | undefined][] = [];
  const { ctx, calls } = fakeContext(now, () => body, NAMES);
  const p = createSgBusProvider({ accountKey: "test-key", onFailure: (f, _e, status) => failures.push([f, status]) });
  const [result] = await p.departures([stop], ctx);
  return { result: result!, failures, calls };
}
const bus = (over: object = {}) => ({
  OriginCode: "52009", DestinationCode: "84009", EstimatedArrival: "2026-11-19T11:30:00+08:00", Monitored: 1, Load: "SEA", ...over,
});
const oneService = (...buses: object[]) =>
  ({ BusStopCode: "83139", Services: [{ ServiceNo: "155", NextBus: buses[0], NextBus2: buses[1], NextBus3: buses[2] }] });
async function departures(...buses: object[]) {
  const { result } = await run(oneService(...buses));
  assert.ok(result.status === "ok");
  return result.departures;
}

test("a full reply: live, scheduled and loop services, and a place without a bus", async () => {
  const { result, calls } = await run(fixture("bus-arrival-83139.json"), sgTime(SAMPLE_TIMES.bus83139));
  assert.equal(calls[0]!.url.href, "https://datamall2.mytransport.sg/ltaodataservice/v3/BusArrival?BusStopCode=83139");
  assert.equal(new Headers(calls[0]!.init.headers).get("AccountKey"), "test-key");
  assert.equal(calls[0]!.init.redirect, "manual");
  assert.ok(result.status === "ok");
  assert.equal(result.departures.length, 8); // Three services, one empty NextBus3.
  assert.deepEqual(result.departures[0], {
    route: "15", destination: "Pasir Ris Int", direction: "Loop",
    departsAt: Date.UTC(2026, 11, 28, 1, 22, 10) / 1000, load: "seats", source: "live",
  });
  assert.deepEqual(result.departures.filter((d) => d.route === "150"), [
    { route: "150", destination: "Eunos Int", direction: "Loop", departsAt: sgTime("2026-12-28T09:38:15"), source: "scheduled" },
    { route: "150", destination: "Eunos Int", direction: "Loop", departsAt: sgTime("2026-12-28T09:58:15"), source: "scheduled" },
  ]);
  assert.deepEqual(result.departures.map((d) => [d.route, d.load]), [
    ["15", "seats"], ["155", "limited"], ["15", "standing"], ["155", "seats"], ["150", undefined], ["15", "seats"], ["155", "seats"], ["150", undefined],
  ]);
  const times = result.departures.map((d) => d.departsAt);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test("services of three operators, not in order, are read in full", async () => {
  const body = fixture("bus-arrival-20251.json");
  const { result } = await run(body, sgTime(SAMPLE_TIMES.bus20251), station("sgbus:20251"));
  assert.ok(result.status === "ok" && result.departures.length === 8 && !result.missingRoutes);
  assert.ok(result.departures.every((d) => Number.isInteger(d.departsAt) && d.destination));
});

test("crowding levels", async () => {
  const loads = async (Load: string) => (await departures(bus({ Load })))[0]!.load;
  assert.deepEqual([await loads("SEA"), await loads("SDA"), await loads("LSD")], ["seats", "standing", "limited"]);
  assert.ok(!("load" in (await departures(bus({ Load: "" })))[0]!));
});

test("only a tracked bus is live, and an untracked one has no crowding", async () => {
  const [tracked, asText, timetable, unstated] = await Promise.all(
    [1, "1", 0, undefined].map(async (Monitored) => (await departures(bus({ Monitored })))[0]!));
  assert.deepEqual([tracked, asText, timetable, unstated].map((d) => d!.source), ["live", "live", "scheduled", "scheduled"]);
  assert.equal(timetable!.load, undefined);
});

test("a bus due now stays, one long gone is dropped, empty and missing buses are skipped", async () => {
  const at = (EstimatedArrival: string) => bus({ EstimatedArrival });
  assert.deepEqual((await departures(at("2026-11-19T11:25:30+08:00"), at("2026-11-19T11:23:00+08:00"), at(""))).map((d) => d.departsAt), [NOW - 30]);
  assert.deepEqual(await departures(at("")), []);
});

test("the due-bus grace period is one minute", async () => {
  const at = (s: string) => departures(bus({ EstimatedArrival: `2026-11-19T11:${s}+08:00` })); // Now is 11:26:00.
  assert.equal((await at("25:00")).length, 1);
  assert.equal((await at("24:59")).length, 0);
});

test("a loop bus finishing its trip is not a departure", async () => {
  const loop = (VisitNumber: string) => bus({ OriginCode: "77009", DestinationCode: "77009", VisitNumber });
  const body = { BusStopCode: "77009", Services: [{ ServiceNo: "15", NextBus: loop("2"), NextBus2: loop("1") }] };
  const { result } = await run(body, NOW, station("sgbus:77009"));
  assert.ok(result.status === "ok");
  assert.deepEqual(result.departures.map((d) => d.direction), ["Loop, 1st visit to this stop"]);
});

test("two visits of one service to a stop are told apart", async () => {
  const loop = (VisitNumber: string) => bus({ OriginCode: "77009", DestinationCode: "77009", VisitNumber });
  assert.deepEqual((await departures(loop("1"), loop("2"))).map((d) => d.direction), ["Loop, 1st visit to this stop", "Loop, 2nd visit to this stop"]);
  assert.deepEqual((await departures(loop("1"))).map((d) => d.direction), ["Loop"]);
  assert.deepEqual((await departures(bus({ VisitNumber: "2" }))).map((d) => d.direction), ["2nd visit to this stop"]);
});

test("a trip that ends at this stop is not a departure, a loop is", async () => {
  assert.deepEqual(await departures(bus({ DestinationCode: "83139" })), []);
  assert.equal((await departures(bus({ OriginCode: "83139", DestinationCode: "83139" }))).length, 1);
});

test("a destination without a known name shows its stop code", async () => {
  assert.equal((await departures(bus({ DestinationCode: "99999" })))[0]!.destination, "Stop 99999");
  assert.equal((await departures(bus({ DestinationCode: "" })))[0]!.destination, "Destination not given");
});

test("no services operating is an empty result, not an error", async () => {
  for (const body of [{ BusStopCode: "83139", Services: [] }, { "odata.metadata": "x", BusStopCode: "83139" }]) {
    const { result } = await run(body);
    assert.ok(result.status === "ok");
    assert.deepEqual(result.departures, []);
  }
});

test("a missing key makes no call", async () => {
  for (const accountKey of [undefined, "", " "]) {
    const failures: string[] = [];
    const { ctx, calls } = fakeContext(NOW, () => ({}));
    const p = createSgBusProvider({ accountKey, onFailure: (f) => failures.push(f) });
    assert.deepEqual(await p.departures([STOP], ctx), [{ stationId: STOP.id, status: "error", error: "upstream_unavailable" }]);
    assert.deepEqual([calls.length, failures], [0, ["missing_key"]]);
  }
});

test("upstream failures become error results", async () => {
  const cases: [Response | Error | string | object, DataMallFailure, number | undefined][] = [
    [new Response(null, { status: 401 }), "rejected_key", 401],
    [new Response("The requested API was not found", { status: 404 }), "http", 404],
    [new Response("", { status: 503 }), "http", 503],
    [new Response(null, { status: 302, headers: { location: "https://example.com" } }), "http", 302],
    [new TypeError("connection reset"), "network", undefined],
    ["<html>maintenance</html>", "bad_payload", 200],
    ["", "bad_payload", 200],
    ["[]", "bad_payload", 200],
    [{ fault: "x" }, "bad_payload", undefined],
    [{ Services: "x" }, "bad_payload", undefined],
    [{}, "bad_payload", undefined],
    [{ "odata.metadata": "x", "odata.error": { code: "1" } }, "bad_payload", undefined],
    [{ BusStopCode: "83139", services: [] }, "bad_payload", undefined],
    [{ ...oneService(bus()), BusStopCode: "77009" }, "bad_payload", undefined],
    [{ BusStopCode: "83139", Services: {} }, "bad_payload", undefined],
    [{ BusStopCode: "83139", Services: [null, "15", {}, { ServiceNo: " ", NextBus: bus() }] }, "bad_payload", undefined],
    [{ BusStopCode: "83139", error: "x" }, "bad_payload", undefined],
    [{ "odata.metadata": "x", Buses: [oneService(bus())] }, "bad_payload", undefined],
    [{ Message: "x" }, "bad_payload", undefined],
    [{ "odata.metadata": "x", Message: "Service temporarily unavailable" }, "bad_payload", undefined],
    [{ BusStopCode: "83139", Status: "Service Unavailable" }, "bad_payload", undefined],
    [oneService(bus({ EstimatedArrival: "soon" })), "bad_payload", undefined],
    [oneService(bus({ EstimatedArrival: undefined })), "bad_payload", undefined],
    [{ BusStopCode: "83139", Services: [{ ServiceNo: "15", NextArrival: bus() }] }, "bad_payload", undefined],
    ["x".repeat(1_000_001), "bad_payload", 200],
    [JSON.stringify({ ...oneService(bus()), padding: "x".repeat(1_000_000) }), "bad_payload", 200],
    [new Response("", { status: 403 }), "rejected_key", 403],
  ];
  for (const [body, failure, status] of cases) {
    const { result, failures } = await run(body);
    assert.deepEqual(result, { stationId: STOP.id, status: "error", error: "upstream_unavailable" });
    assert.deepEqual(failures, [[failure, status]]);
  }
});

test("results keep request order when one stop fails or is unknown", async () => {
  const { ctx } = fakeContext(NOW, (_e, url) =>
    url.searchParams.get("BusStopCode") === "11111" ? new Response("", { status: 500 }) : oneService(bus()));
  const results = await provider.departures(["sgbus:11111", "sgbus:abc", "sgbus:83139", "sgbus:831390", "xsgbus:83139"].map(station), ctx);
  assert.deepEqual(results.map((r) => [r.stationId, r.status]), [["sgbus:11111", "error"], ["sgbus:abc", "error"], ["sgbus:83139", "ok"], ["sgbus:831390", "error"], ["xsgbus:83139", "error"]]);
  for (const i of [1, 3, 4]) assert.ok(results[i]!.status === "error" && results[i]!.error === "unknown_station");
});

test("a cached reply keeps its real age", async () => {
  const headers = { date: new Date((NOW - 25) * 1000).toUTCString() };
  const { result } = await run(new Response(JSON.stringify(oneService(bus())), { headers }));
  assert.ok(result.status === "ok" && result.feedUpdatedAt === NOW - 25);
  for (const date of [new Date((NOW + 500) * 1000).toUTCString(), "nonsense"]) { // A wrong clock is not the future.
    const { result: r } = await run(new Response(JSON.stringify(oneService(bus())), { headers: { date } }));
    assert.ok(r.status === "ok" && r.feedUpdatedAt === NOW);
  }
});

test("times are Singapore time", () => {
  assert.equal(parseSgTime("2026-12-31T23:59:59+08:00"), Date.UTC(2026, 11, 31, 15, 59, 59) / 1000);
  for (const text of ["2026-12-27T18:00:00.00000", "2026-12-27T18:00:00", "2026-12-27T10:00:00.0000Z", "2026-12-27T05:00:00-05:00"]) {
    assert.equal(parseSgTime(text), Date.UTC(2026, 11, 27, 10) / 1000, text); // Whatever the machine's time zone.
  }
  assert.equal(parseSgTime("2026-11-19 07:08:09"), Date.UTC(2026, 10, 18, 23, 8, 9) / 1000);
  for (const bad of ["", "soon", undefined, 5]) assert.equal(parseSgTime(bad), undefined);
});

const reply = (...Services: unknown[]) => ({ BusStopCode: "83139", Services });
const later = bus({ EstimatedArrival: "2026-11-19T11:40:00+08:00" });
const broken = bus({ EstimatedArrival: "?" });

test("an unreadable bus never hides a readable one, and its service is named as missing", async () => {
  const cases: [string, unknown[], string[], string[] | undefined][] = [
    ["another service", [{ ServiceNo: "15", NextBus: broken }, { ServiceNo: "155", NextBus: bus() }], ["155"], ["15"]],
    ["the same service", [{ ServiceNo: "15", NextBus: broken, NextBus2: later }], ["15"], ["15"]],
    ["third bus only", [{ ServiceNo: "15", NextBus: bus(), NextBus2: later, NextBus3: "x" }], ["15", "15"], ["15"]],
    ["renamed arrival", [{ ServiceNo: "15", NextBus: { Arrival: "x" }, NextBus2: later }], ["15"], ["15"]],
    ["renamed next bus", [{ ServiceNo: "15", Next: bus() }, { ServiceNo: "155", NextBus: bus() }], ["155"], ["15"]],
    ["listed twice, second unreadable", [{ ServiceNo: "15", NextBus: bus() }, { ServiceNo: "15", NextBus: broken }], ["15"], ["15"]],
    ["listed twice, first unreadable", [{ ServiceNo: "15", NextBus: broken }, { ServiceNo: "15", NextBus: bus() }], ["15"], ["15"]],
    ["listed twice, both readable", [{ ServiceNo: "15", NextBus: bus() }, { ServiceNo: "15", NextBus: later }], ["15", "15"], undefined],
  ];
  for (const [name, services, shown, missing] of cases) {
    const { result, failures } = await run(reply(...services));
    assert.ok(result.status === "ok", name);
    assert.deepEqual([result.departures.map((d) => d.route), result.missingRoutes, "incomplete" in result], [shown, missing, false], name);
    assert.deepEqual(failures, missing ? [["bad_payload", undefined]] : [], name);
  }
});

test("an entry without a service number does not take the others down, and is logged", async () => {
  for (const entry of [null, "15", {}, { ServiceNo: " ", NextBus: bus() }, { ServiceNo: null, NextBus: bus() }, { ServiceNo: "x".repeat(11), NextBus: bus() }]) {
    const { result, failures } = await run(reply({ ServiceNo: "2", NextBus: bus() }, entry));
    assert.ok(result.status === "ok");
    assert.deepEqual([result.departures.map((d) => d.route), result.incomplete, result.missingRoutes, failures], [["2"], true, undefined, [["bad_payload", undefined]]]);
  }
});

test("when something was skipped and no bus is left to show, the list is incomplete", async () => {
  const blank = { ServiceNo: "15", NextBus: { EstimatedArrival: "" }, NextBus2: {}, NextBus3: null };
  const cases: [unknown[], string[] | undefined][] = [
    [[blank, { ServiceNo: " ", NextBus: bus() }], undefined],
    [[blank, { ServiceNo: "2", NextBus: broken }], ["2"]],
    [[{ ServiceNo: "2", NextBus: bus({ EstimatedArrival: "2020-01-01T00:00:00+08:00" }), NextBus2: broken }], ["2"]], // Long gone.
  ];
  for (const [services, missing] of cases) {
    const { result } = await run(reply(...services));
    assert.ok(result.status === "ok");
    assert.deepEqual([result.departures, result.incomplete, result.missingRoutes], [[], true, missing]);
  }
  const { result } = await run(reply(blank));
  assert.ok(result.status === "ok" && !("incomplete" in result));
});

test("blank places mean no such bus", async () => {
  for (const none of [undefined, null, "", " ", {}, { EstimatedArrival: "" }, { EstimatedArrival: null }, { EstimatedArrival: " ", Load: "" }]) {
    for (const service of [{ NextBus: bus(), NextBus2: none, NextBus3: none }, ...(none === undefined ? [] : [{ NextBus: none, NextBus2: bus() }])]) {
      const { result, failures } = await run(reply({ ServiceNo: "15", ...service }));
      assert.ok(result.status === "ok");
      assert.deepEqual([result.departures.length, result.missingRoutes, failures], [1, undefined, []], JSON.stringify(service));
    }
  }
});

test("numbers for codes and unknown extra fields are fine", async () => {
  const { result, failures } = await run({ BusStopCode: 1012, Services: [{ ServiceNo: 15, NextBus: bus(), New: {} }], Extra: { a: 1 }, error_count: 0 }, NOW, station("sgbus:01012"));
  assert.ok(result.status === "ok");
  assert.deepEqual([result.departures.map((d) => d.route), failures], [["15"], []]);
});

test("a stop requested twice is fetched once", async () => {
  const { ctx, calls } = fakeContext(NOW, () => oneService(bus()));
  const results = await provider.departures([STOP, STOP], ctx);
  assert.deepEqual([calls.length, results.length, results[0]], [1, 2, results[1]]);
});

test("odd crowding values are not looked up on the object prototype", async () => {
  for (const Load of ["__proto__", "constructor", "toString"]) assert.ok(!("load" in (await departures(bus({ Load })))[0]!));
});

test("calls time out", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  const { calls } = await run(oneService(bus()));
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments), [[TIMEOUT_MS]]);
  assert.equal(calls[0]!.init.signal, timeout.mock.calls[0]!.result);
  assert.ok(TIMEOUT_MS <= 10_000);
});

test("a malformed key is reported as such, makes no call, and never reaches the log", async () => {
  for (const accountKey of ["secret\nkey", "secret key", "secret\u200bkey", "s\u00e9cret"]) {
    const seen: unknown[][] = [];
    const { ctx, calls } = fakeContext(NOW, () => oneService(bus()));
    const [result] = await createSgBusProvider({ accountKey, onFailure: (...args) => seen.push(args) }).departures([STOP], ctx);
    assert.equal(result!.status, "error");
    assert.deepEqual([calls.length, seen], [0, [["malformed_key", "v3/BusArrival", undefined]]]);
  }
});

test("the log gets the failure, endpoint and status only, and may itself fail", async () => {
  const seen: unknown[][] = [];
  const { ctx } = fakeContext(NOW, () => new Response("", { status: 503 }));
  await createSgBusProvider({ accountKey: "secret", onFailure: (...args) => seen.push(args) }).departures([STOP], ctx);
  assert.deepEqual(seen, [["http", "v3/BusArrival", 503]]);

  const mixed = fakeContext(NOW, (_e, url) => (url.search.includes("11111") ? new Response("", { status: 500 }) : oneService(bus()))).ctx;
  for (const onFailure of [() => { throw new Error("log is down"); }, async () => { throw new Error("log is down"); }]) {
    const results = await createSgBusProvider({ accountKey: "k", onFailure }).departures([station("sgbus:11111"), STOP], mixed);
    assert.deepEqual(results.map((r) => r.status), ["error", "ok"]);
  }
});

test("the licence notice has the wording LTA asks for", () => {
  assert.match(attribution("28 December 2026"),
    /^Contains information from .+ accessed on 28 December 2026 from .+ which is made available under the terms of the Singapore Open Data Licence version 1\.0\.$/);
});
