import assert from "node:assert/strict";
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { LIMITS } from "../scripts/build.ts";
import { refresh, replaceAll, type RefreshOptions } from "../scripts/download.ts";
import { fixture, fixtureBytes, fixtureText } from "./helpers.ts";

const KEY = "secret-key";
const SMALL = { ...LIMITS, minBus: 10, maxBus: 20, minServices: 3 };
const STOPS: string[] = fixture("bus-stops.geojson").features.map((f: { properties: { BUS_STOP_NUM: string } }) => f.properties.BUS_STOP_NUM);
const rows = STOPS.flatMap((BusStopCode) => ["2", "15", "155"].map((ServiceNo) => ({ ServiceNo, BusStopCode })));

function setup(t: TestContext, over: { answer?: (url: URL) => Response | undefined; options?: Partial<RefreshOptions> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "refresh-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls: { url: URL; init: RequestInit }[] = [];
  const fake = async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const special = over.answer?.(url);
    if (special) return special;
    const id = /datasets\/(\w+)\/poll-download/.exec(url.pathname)?.[1];
    if (id) return Response.json({ data: { url: `https://files.example/${id}?token=signed` } });
    if (url.pathname === "/d_b39d3a0871985372d7e1637193335da5") return new Response(fixtureText("mrt-exits.geojson"));
    if (url.pathname === "/d_3f172c6feb3f4f92a2f47d93eed2908a") return new Response(fixtureText("bus-stops.geojson"));
    if (url.pathname.endsWith("static-data.html")) return new Response('<a href="/content/dam/datamall/datasets/Geospatial/BusStopLocation_Sep2026.zip">');
    if (url.pathname.endsWith(".zip")) return new Response(fixtureBytes("bus-stops.zip"));
    if (url.pathname.endsWith("/BusRoutes")) return Response.json({ value: url.searchParams.get("$skip") === "0" ? rows : [] });
    throw new Error(`Unexpected address ${url}`);
  };
  const run = (options: Partial<RefreshOptions> = {}) =>
    refresh({ fetch: fake as typeof fetch, dir, limits: SMALL, minRouteRows: 1, now: new Date("2026-12-27T20:00:00Z"), ...over.options, ...options });
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  return { dir, calls, run, read, files: () => readdirSync(dir).sort() };
}
const routes = (answer: (skip: number) => Response) => (url: URL) =>
  url.pathname.endsWith("/BusRoutes") ? answer(Number(url.searchParams.get("$skip"))) : undefined;

test("without a key: writes the three files", async (t) => {
  const { run, read, files, calls } = setup(t);
  assert.match(await run(), /187 rail stations, 12 bus stops \(without services/);
  assert.deepEqual(files(), ["NOTICE.md", "stations-sg.json", "stop-names.ts"]);
  assert.equal(JSON.parse(read("stations-sg.json")).stations.length, 199);
  assert.match(read("stop-names.ts"), /83139Aft Joo Chiat Pl\\n/);
  assert.ok(!calls.some((c) => c.url.pathname.endsWith("/BusRoutes")));
});

test("the notice names each dataset with its date in Singapore", async (t) => {
  const { run, read } = setup(t);
  await run({ accountKey: KEY });
  assert.match(read("NOTICE.md"), /Contains information from LTA Bus Stop accessed on 28 December 2026 from data\.gov\.sg which is made available under the terms of the \[Singapore Open Data Licence version 1\.0\]\(https:/);
  assert.match(read("NOTICE.md"), /from Bus Routes accessed/);
});

test("with a key: fills in services, and sends the key to LTA only, without following redirects", async (t) => {
  const { run, read, calls } = setup(t);
  await run({ accountKey: ` ${KEY}\n` });
  assert.deepEqual(JSON.parse(read("stations-sg.json")).stations.at(-1).routes, ["2", "15", "155"]);
  const withKey = calls.filter((c) => new Headers(c.init.headers).has("AccountKey"));
  assert.deepEqual(withKey.map((c) => [c.url.host, c.init.redirect]), [["datamall2.mytransport.sg", "error"], ["datamall2.mytransport.sg", "error"]]);
  assert.ok(!["NOTICE.md", "stations-sg.json", "stop-names.ts"].some((f) => read(f).includes(KEY)));
});

test("bus routes are read page by page", async (t) => {
  const filler = Array.from({ length: 500 }, () => ({ ServiceNo: "2", BusStopCode: "E0001" }));
  const { run, calls } = setup(t, { answer: routes((skip) => Response.json({ value: skip === 0 ? filler : skip === 500 ? rows : [] })) });
  await run({ accountKey: KEY });
  assert.deepEqual(calls.filter((c) => c.url.pathname.endsWith("/BusRoutes")).map((c) => c.url.searchParams.get("$skip")), ["0", "500", "536"]);
});

test("a bad download stops the refresh and leaves the files alone", async (t) => {
  const page = (n: number) => Array.from({ length: 500 }, () => ({ ServiceNo: "2", BusStopCode: String(n) }));
  const cases: [string, (url: URL) => Response | undefined, RegExp][] = [
    ["same page again", routes(() => Response.json({ value: page(1) })), /same page twice/],
    ["pages never end", routes((skip) => Response.json({ value: page(skip) })), /did not end after 150 pages/],
    ["no list", routes(() => Response.json({ value: null })), /unexpected reply/],
    ["null service", routes(() => Response.json({ value: [...rows, { ServiceNo: null, BusStopCode: "83139" }] })), /no service or stop/],
    ["null row", routes(() => Response.json({ value: [...rows, null] })), /no service or stop/],
    ["part of the stops", routes((skip) => Response.json({ value: skip ? [] : rows.slice(0, 18) })), /only 6 of 12 bus stops have services/],
    ["more after a short page", routes((skip) => Response.json({ value: skip ? rows.slice(18) : rows.slice(0, 18) })), /more rows after a short page/],
    ["error after a short page", routes((skip) => (skip ? new Response("", { status: 500 }) : Response.json({ value: rows }))), /^Error: 500 from/],
    ["reply quoting the key", routes(() => new Response(`${KEY} is not valid`)), /^Error: Bus routes: the answer is not JSON$/],
    ["null reply", routes(() => new Response("null")), /unexpected reply/],
    ["key as a service", routes((skip) => Response.json({ value: skip ? [] : [...rows, { ServiceNo: KEY, BusStopCode: "83139" }] })), /1 unexpected bus service numbers/],
    ["request fails, quoting the key", routes(() => { throw new Error(`bad header ${KEY}`); }), /^Error: No usable answer from https:\/\/datamall2\.mytransport\.sg\/ltaodataservice\/BusRoutes$/],
    ["link quoting a token", (url) => (url.pathname.endsWith("/poll-download") ? new Response("token=signed") : undefined), /^Error: data\.gov\.sg: the answer is not JSON$/],
    ["rejected key", routes(() => new Response("", { status: 401 })), /^Error: 401 from https:\/\/datamall2/],
    ["empty stops", (url) => (url.pathname === "/d_3f172c6feb3f4f92a2f47d93eed2908a" ? new Response('{"features":[]}') : undefined), /no features/],
    ["expired link", (url) => (url.pathname.startsWith("/d_") ? new Response("", { status: 403 }) : undefined), /^Error: 403 from https:\/\/files\.example\/\w+$/],
  ];
  for (const [name, answer, message] of cases) {
    const { dir, run, read, files, calls } = setup(t, { answer });
    writeFileSync(join(dir, "stations-sg.json"), '{"stations":[]}');
    await assert.rejects(run({ accountKey: KEY }), (error) => {
      assert.match(String(error), message, name);
      assert.ok(!String(error).includes(KEY.slice(0, 6)) && !String(error).includes("token"), name);
      return true;
    });
    assert.ok(calls.length <= 160, name);
    assert.deepEqual([files(), read("stations-sg.json")], [["stations-sg.json"], '{"stations":[]}'], name);
  }
});

test("too few rows, implausible totals and changes from the current file are refused", async (t) => {
  const { dir, run, read } = setup(t);
  await assert.rejects(run({ accountKey: KEY, minRouteRows: 100 }), /few bus route rows: 36, expected at least 100/);
  await assert.rejects(run({ limits: { ...SMALL, minBus: LIMITS.minBus } }), /implausible number of bus stops: 12/);
  await run({ accountKey: KEY });
  await assert.rejects(run(), /12 bus stops would lose their services/);
  const file = JSON.parse(read("stations-sg.json"));
  file.stations[0].lat += 0.045;
  writeFileSync(join(dir, "stations-sg.json"), JSON.stringify(file));
  await assert.rejects(run({ accountKey: KEY }), /sgrail:NS1 \(Jurong East\) moved \d+ m/);
  await run({ accountKey: KEY, acceptChanges: true });
});

test("the real minimum: a first fill needs 22,000 route rows", async (t) => {
  const all = [...rows, ...Array.from({ length: 22_000 - rows.length }, (_, i) => ({ ServiceNo: "2", BusStopCode: `E${i}` }))];
  const fill = (total: number) => {
    const { run } = setup(t, { answer: routes((skip) => Response.json({ value: all.slice(skip, Math.min(skip + 500, total)) })) });
    return run({ accountKey: KEY, minRouteRows: undefined as unknown as number });
  };
  await assert.rejects(fill(21_999), /few bus route rows: 21999, expected at least 22000/);
  assert.match(await fill(22_000), /12 bus stops\n/);
});

test("a malformed key is refused before any download, without printing it", async (t) => {
  const { run, calls } = setup(t);
  await assert.rejects(run({ accountKey: "secret\u200bkey" }), (e) => /LTA_ACCOUNT_KEY/.test(String(e)) && !String(e).includes("secret"));
  assert.equal(calls.length, 0);
});

test("files are replaced together or not at all", (t) => {
  const { dir, read, files } = setup(t);
  writeFileSync(join(dir, "a"), "old a");
  // The third rename fails, after a and b were already replaced.
  const { renameSync } = fs;
  let renames = 0;
  const mock = t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (++renames === 3) throw new Error("disk full");
    renameSync(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  assert.throws(() => replaceAll(dir, { a: "new a", b: "new b", c: "new c" }), /disk full/);
  assert.equal(renames, 3);
  assert.deepEqual([read("a"), files()], ["old a", ["a"]]);
  replaceAll(dir, { a: "new a", b: "new b" });
  assert.deepEqual([read("a"), read("b"), files()], ["new a", "new b", ["a", "b"]]);
});
