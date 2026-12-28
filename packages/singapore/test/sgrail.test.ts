import assert from "node:assert/strict";
import { test } from "node:test";
import type { LineInfo } from "@train-time/shared";
import { TIMEOUT_MS } from "../src/datamall.ts";
import { createSgRailProvider } from "../src/index.ts";
import { LINES, railNameByCode, railStation } from "../src/rail-network.ts";
import { CROWD_TIMEOUT_MS } from "../src/sgrail.ts";
import { SAMPLE_TIMES } from "../scripts/make-samples.ts";
import { fakeContext, fixture, sgTime, station } from "./helpers.ts";

const NOW = sgTime("2026-12-27T18:05:00");
const NORMAL = { value: { Status: 1, AffectedSegments: [], Message: [] } };
const provider = createSgRailProvider({ accountKey: "test-key" });
const crowd = (Station: string, CrowdLevel: string, EndTime = "2026-12-27T18:10:00+08:00") => ({ Station, CrowdLevel, EndTime });

async function lines(id: string, alerts: object, crowds: Record<string, object[]> = {}): Promise<LineInfo[]> {
  const { ctx } = fakeContext(NOW, (e, url) =>
    e === "TrainServiceAlerts" ? alerts : { value: crowds[url.searchParams.get("TrainLine")!] ?? [] });
  const [result] = await provider.departures([station(id)], ctx);
  assert.ok(result!.status === "info");
  assert.ok(!("departures" in result!));
  return result!.lines;
}
const alertsBy = async (id: string, alerts: object) => Object.fromEntries((await lines(id, alerts)).map((l) => [l.route, l.alert]));

test("an interchange lists every line with its own crowding, and no frequency", async () => {
  const result = await lines("sgrail:NS24", NORMAL, { NSL: [crowd("NS24", "h")], NEL: [crowd("NE6", "m")], CCL: [crowd("CC1", "l")] });
  assert.deepEqual(result.map((l) => [l.route, l.crowding]), [["NSL", "high"], ["NEL", "moderate"], ["CCL", "low"]]);
  assert.ok(result.every((l) => /^[0-9A-F]{6}$/.test(l.color!) && !("frequency" in l) && !("alert" in l)));
});

test("a line's crowding, and NA, stale or missing readings", async () => {
  const sample = fixture("crowd-bpl.json").value;
  const { ctx } = fakeContext(sgTime(SAMPLE_TIMES.crowd), (e) => (e === "TrainServiceAlerts" ? NORMAL : { value: sample }));
  const results = await provider.departures(["BP8", "DT1", "NS4", "BP13"].map((code) => station(`sgrail:${code}`)), ctx);
  assert.deepEqual(results.map((r) => r.status === "info" && r.lines.find((l) => l.route === "BPL")?.crowding), ["low", "moderate", "high", undefined]);

  for (const row of [crowd("BP8", "NA"), crowd("BP8", "h", "2026-12-27T17:44:00+08:00"), crowd("BP8", ""), crowd("BP9", "h")]) {
    assert.ok(!("crowding" in (await lines("sgrail:BP8", NORMAL, { BPL: [row] }))[0]!));
  }
});

test("a crowding window that ended up to 20 minutes ago still counts", async () => {
  const [line] = await lines("sgrail:BP8", NORMAL, { BPL: [crowd("BP8", "h", "2026-12-27T17:46:00+08:00")] });
  assert.equal(line!.crowding, "high");
});

test("every line has its colours", async () => {
  const styles = new Map((await Promise.all(["NS1", "NE16", "NE17", "DT2", "TE1", "CC2", "BP2"].map((c) => lines(`sgrail:${c}`, NORMAL))))
    .flat().map((l) => [l.route, `${l.color} ${l.textColor}`]));
  assert.deepEqual(Object.fromEntries(styles), {
    NSL: "E1261C FFFFFF", EWL: "00953B FFFFFF", NEL: "9E28B5 FFFFFF", CCL: "FF9F19 000000", DTL: "0056B8 FFFFFF",
    TEL: "9D5A18 FFFFFF", BPL: "718473 000000", SLRT: "718473 000000", PLRT: "718473 000000",
  });
});

test("letters stand out from their line's colour", () => {
  const light = (hex: string) => [0.2126, 0.7152, 0.0722].reduce((sum, share, i) => {
    const c = parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255;
    return sum + share * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0.05);
  const low = Object.entries(LINES).filter(([, { color, textColor }]) => {
    const [a, b] = [light(color), light(textColor)];
    return Math.max(a, b) / Math.min(a, b) < 4.5;
  });
  assert.deepEqual(low.map(([line]) => line), ["EWL"]); // White on the map's green: 3.92.
});

test("Tanah Merah's map code CG asks LTA for nothing more, and has a name", async () => {
  const { ctx, calls } = fakeContext(NOW, (e) => (e === "TrainServiceAlerts" ? NORMAL : { value: [crowd("EW4", "m")] }));
  const [result] = await provider.departures([station("sgrail:EW4")], ctx);
  assert.deepEqual(calls.map((c) => c.url.searchParams.get("TrainLine")), [null, "EWL"]);
  assert.ok(result!.status === "info");
  assert.deepEqual(result!.lines.map((l) => [l.route, l.crowding]), [["EWL", "moderate"]]);
  assert.deepEqual([railNameByCode("CG"), railNameByCode("EW4"), railStation("sgrail:EW4")!.codes], ["Tanah Merah", "Tanah Merah", ["EW4", "CG"]]);
});

test("Bayfront and Marina Bay accept old and new Circle Line codes", async () => {
  for (const [line, code] of [["CEL", "CE1"], ["CCL", "CC34"]] as const) {
    const result = await lines("sgrail:CC34", NORMAL, { [line]: [crowd(code, "h")] });
    assert.equal(result.find((l) => l.route === "CCL")!.crowding, "high");
  }
});

test("a disruption reaches its line only", async () => {
  const alerts = await alertsBy("sgrail:NS24", fixture("train-alerts-nel.json"));
  assert.match(alerts.NEL!, /Additional travelling time of 15 minutes/);
  const nel = (await lines("sgrail:NS24", fixture("train-alerts-nel.json"))).find((l) => l.route === "NEL")!;
  assert.equal(nel.alertStatus, "disrupted");
  assert.deepEqual([alerts.NSL, alerts.CCL], [undefined, undefined]);
});

test("a failed call leaves its part out; alerts are marked unavailable, never silently missing", async () => {
  const down = (failing: string) => fakeContext(NOW, (e) =>
    e === failing ? new Response("", { status: 500 }) : e === "TrainServiceAlerts" ? NORMAL : { value: [crowd("EW1", "h")] }).ctx;
  const [noCrowd] = await provider.departures([station("sgrail:EW1")], down("PCDRealTime"));
  assert.ok(noCrowd!.status === "info" && !("crowding" in noCrowd!.lines[0]!));
  assert.ok(!("alertsUnavailable" in noCrowd!));
  // The second reply is a crowding list where alerts should be.
  for (const ctx of [down("TrainServiceAlerts"), fakeContext(NOW, () => ({ value: [crowd("EW1", "h")] })).ctx]) {
    const [noAlerts] = await provider.departures([station("sgrail:EW1")], ctx);
    assert.ok(noAlerts!.status === "info" && noAlerts!.alertsUnavailable === true && noAlerts!.updatedAt === NOW);
    assert.deepEqual([noAlerts!.lines[0]!.crowding, noAlerts!.lines[0]!.alert], ["high", undefined]);
  }
  const everythingDown = fakeContext(NOW, () => new Response("", { status: 503 })).ctx;
  assert.deepEqual(await provider.departures([station("sgrail:EW1")], everythingDown),
    [{ stationId: "sgrail:EW1", status: "error", error: "upstream_unavailable" }]);
});

test("missing and rejected keys", async () => {
  const { ctx, calls } = fakeContext(NOW, () => new Response(null, { status: 401 }));
  const [missing] = await createSgRailProvider({ accountKey: undefined }).departures([station("sgrail:EW1")], ctx);
  assert.deepEqual([missing!.status, calls.length], ["error", 0]);
  const [rejected] = await provider.departures([station("sgrail:EW1")], ctx);
  assert.ok(rejected!.status === "error" && rejected!.error === "upstream_unavailable");
});

test("order is kept, unknown stations are reported, and each line is fetched once", async () => {
  const { ctx, calls } = fakeContext(NOW, (e) => (e === "TrainServiceAlerts" ? NORMAL : { value: [] }));
  const results = await provider.departures(["sgrail:EW2", "sgrail:XX1", "sgrail:EW1"].map(station), ctx);
  assert.deepEqual(results.map((r) => r.status), ["info", "error", "info"]);
  assert.deepEqual(calls.map((c) => c.url.searchParams.get("TrainLine")).sort(), ["DTL", "EWL", null]);
});

/** Every endpoint call answered by hand, and what reached the log. */
async function ask(ids: string[], answer: (key: string) => object) {
  const log: string[] = [];
  const { ctx } = fakeContext(NOW, (e, url) => answer(url.searchParams.get("TrainLine") ?? e));
  const p = createSgRailProvider({ accountKey: "k", onFailure: (failure, endpoint) => log.push(`${failure} ${endpoint}`) });
  return { results: await p.departures(ids.map(station), ctx), log };
}
const down = () => new Response("", { status: 500 });

test("a status that says nothing leaves the alerts unknown, and is logged", async () => {
  for (const Status of [null, "ok", 3]) {
    const { results, log } = await ask(["sgrail:EW1"], (k) => (k === "TrainServiceAlerts" ? { value: { Status, AffectedSegments: [], Message: [] } } : { value: [] }));
    assert.ok(results[0]!.status === "info" && results[0]!.alertsUnavailable === true);
    assert.deepEqual(log, ["bad_payload TrainServiceAlerts"]);
  }
});

test("a disruption that matches no line is shown on every line, and logged", async () => {
  const { results, log } = await ask(["sgrail:NS24"], (k) => (k === "TrainServiceAlerts" ? { value: { Status: 2, AffectedSegments: [], Message: [] } } : { value: [] }));
  assert.ok(results[0]!.status === "info" && !("alertsUnavailable" in results[0]!));
  assert.deepEqual([results[0]!.lines.length, results[0]!.lines.every((l) => /LTA reports a train disruption/.test(l.alert!))], [3, true]);
  assert.deepEqual(log, ["bad_payload TrainServiceAlerts"]);
});

test("a station counts only its own lines as an answer, and the oldest of them", async () => {
  const { results } = await ask(["sgrail:NE8", "sgrail:EW3"], (k) => (k === "EWL" ? { value: [] } : down()));
  assert.deepEqual(results.map((r) => r.status), ["error", "info"]);

  const aged = (seconds: number) => new Response('{"value":[]}', { headers: { date: new Date((NOW - seconds) * 1000).toUTCString() } });
  const { results: [oldest] } = await ask(["sgrail:NS24"], (k) => (k === "TrainServiceAlerts" ? down() : aged({ NSL: 10, NEL: 300, CCL: 60 }[k]!)));
  assert.ok(oldest!.status === "info" && oldest!.updatedAt === NOW - 300);
});

test("unreadable crowding is logged, and is not an answer", async () => {
  const good = crowd("EW1", "h");
  const cases: [object, "h" | undefined, boolean][] = [
    [{ value: {} }, undefined, false], [{ rows: [] }, undefined, false],
    [{ value: [null] }, undefined, false], [{ value: [{ ...good, CrowdLevel: "__proto__" }] }, undefined, false],
    [{ value: [{ ...good, CrowdLevel: 3 }] }, undefined, false], [{ value: [{ ...good, EndTime: "soon" }] }, undefined, false],
    [{ value: [{ ...good, Station: 1 }] }, undefined, false],
    [{ value: [good, null] }, "h", true], // The rest is still good.
  ];
  for (const [body, level, answered] of cases) {
    const up = await ask(["sgrail:EW1"], (k) => (k === "TrainServiceAlerts" ? NORMAL : body));
    assert.ok(up.results[0]!.status === "info");
    assert.equal(up.results[0]!.lines[0]!.crowding, level && "high", JSON.stringify(body));
    assert.deepEqual(up.log, ["bad_payload PCDRealTime"], JSON.stringify(body));
    const alertsDown = await ask(["sgrail:EW1"], (k) => (k === "TrainServiceAlerts" ? down() : body));
    assert.equal(alertsDown.results[0]!.status, answered ? "info" : "error", JSON.stringify(body));
  }
});

test("crowding gets less time than alerts", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  await ask(["sgrail:EW1"], (k) => (k === "TrainServiceAlerts" ? NORMAL : { value: [] }));
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments[0]), [TIMEOUT_MS, CROWD_TIMEOUT_MS]);
  assert.ok(CROWD_TIMEOUT_MS <= 3000);
});

test("an all-clear from the future does not count", async () => {
  const sent = (CreatedDate: string) => ({ value: { Status: 1, AffectedSegments: [], Message: [{ Content: "1708hrs: NEL - Train service resumes.", CreatedDate }] } });
  const day = (seconds: number) => new Date((NOW + seconds + 8 * 3600) * 1000).toISOString().slice(0, 19).replace("T", " ");
  const nel = async (seconds: number) => (await lines("sgrail:NE9", sent(day(seconds))))[0]!.alertStatus;
  assert.deepEqual([await nel(-60), await nel(3600)], ["recovered", "disrupted"]);
});

test("a bus notice with an unknown word is logged as a number, without its text", async () => {
  const log: unknown[][] = [];
  const p = createSgRailProvider({ accountKey: "test-key", onFailure: (...entry) => log.push(entry) });
  const notice = (words: string) => ({ Content: `27/12/2026 09:08-Bus service 170 is ${words}.`, CreatedDate: "2026-12-27 09:08:00" });
  const { ctx } = fakeContext(NOW, (e) => ({ value: e === "TrainServiceAlerts" ? { Status: 1, AffectedSegments: [], Message: [notice("diverted"), notice("cut"), notice("late")] } : [] }));
  await p.departures([station("sgrail:EW1")], ctx);
  assert.deepEqual(log, [["unknown_bus_notice", "TrainServiceAlerts", 2]]);
});
