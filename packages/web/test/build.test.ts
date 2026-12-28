/** Guarantees about what ships. Builds into a temporary folder; no network. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "vite";
import { newYorkData, noFixtures, STATION_FILES, stationFiles } from "../vite.config.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "tt-build-"));
const read = (name: string) => readFileSync(join(out, name), "utf8");
const scripts = () => readdirSync(join(out, "assets")).filter((f) => f.endsWith(".js")).map((f) => read(`assets/${f}`)).join("");

before(async () => {
  process.env.NODE_ENV = "production";
  await build({ root, logLevel: "silent", build: { outDir: out, emptyOutDir: true } });
});
after(() => rmSync(out, { recursive: true, force: true }));

test("no fixture data is in the production bundle", () => {
  assert.doesNotMatch(scripts(), /Van Cortlandt|Northern terminal|SAMPLE DATA.*fixtureSource/);
});

test("the build fails if fixture code is imported", async () => {
  await assert.rejects(
    build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [noFixtures()],
      build: { write: false, lib: { entry: "src/dev/fixture-source.ts", formats: ["es"] } },
    }),
    /fixture code must not ship/,
  );
});

test("the subway provider is in the bundle without the MTA's address, and Singapore stop names are not", () => {
  assert.match(scripts(), /\/v1\/subway-feeds/);
  assert.doesNotMatch(scripts(), /api-endpoint|mta\.info\/Dataservice|mtagtfsfeeds/);
  assert.doesNotMatch(scripts(), /Opp Natl Lib/);
});

const { missing } = newYorkData();

test("the NJ Transit timetable ships", { skip: missing ?? false }, () => {
  assert.ok(read("njt/index.json").length > 100);
  assert.ok(read("njt/stations/107.json").length > 100);
});

test("without the NJ Transit data, neither its stations nor its timetable ship", { skip: missing ? false : "it is built" }, () => {
  assert.equal(existsSync(join(out, "njt")), false);
  assert.doesNotMatch(read("stations.json"), /"njt:/);
});

/** Runs only the data plugin, over a made-up data package. */
const dataBuild = (data: string, required: boolean, warnings: string[] = []) =>
  build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [stationFiles(newYorkData(data), required)],
    build: { write: false, rollupOptions: { onwarn: (w) => void warnings.push(w.message) }, lib: { entry: "src/dev/fixture-source.ts", formats: ["es"] } },
  });

test("a build for publishing fails without a whole NJ Transit set; any other only warns", async (context) => {
  const data = mkdtempSync(join(tmpdir(), "tt-data-"));
  context.after(() => rmSync(data, { recursive: true, force: true }));
  const write = (path: string, value: unknown) => {
    mkdirSync(join(data, path, ".."), { recursive: true });
    writeFileSync(join(data, path), typeof value === "string" ? value : JSON.stringify(value));
  };
  const list = (ids: string[]) => ({ stations: ids.map((id) => ({ id, system: id.split(":")[0] })) });
  const index = { build: "b", lastDate: "20990101", dates: { "20990101": [0] }, routes: [], destinations: [] };
  const file = (id: string, build = "b") => ({ build, stationId: `njt:${id}`, services: {} });
  /** A whole set, then one thing wrong with it. */
  const set = (path?: string, value?: unknown) => {
    rmSync(data, { recursive: true, force: true });
    write("dist-data/stations.json", list(["subway:1"]));
    write("dist-built/stations.json", list(["subway:1", "njt:2", "njt:3"]));
    write("dist-built/njt/index.json", index);
    for (const id of ["2", "3"]) write(`dist-built/njt/stations/${id}.json`, file(id));
    if (path) value === undefined ? rmSync(join(data, path), { recursive: true }) : write(path, value);
  };

  set();
  await dataBuild(data, true);

  const cases: [string, unknown, RegExp][] = [
    ["dist-built", undefined, /stations\.json is missing/],
    ["dist-built/njt/index.json", undefined, /index\.json is missing/],
    ["dist-built/njt/index.json", JSON.stringify(index).slice(0, 30), /index\.json is damaged/],
    ["dist-built/njt/stations/3.json", undefined, /3\.json is missing/],
    ["dist-built/njt/stations", undefined, /2\.json is missing/],
    ["dist-built/njt/stations/3.json", file("3", "other"), /another build/],
    ["dist-built/njt/stations/3.json", file("2"), /is not njt:3/],
    ["dist-built/stations.json", list(["subway:1"]), /no NJ Transit stations/],
    ["dist-built/stations.json", list(["subway:1", "njt:2"]), /lacks 1 stations that have a timetable, such as 3\.json/],
    ["dist-built/njt/index.json", { ...index, lastDate: "20200101" }, /ended on 20200101/],
    ["dist-data/stations.json", list(["subway:1", "subway:4"]), /older than the committed stations/],
  ];
  for (const [path, value, message] of cases) {
    set(path, value);
    await assert.rejects(dataBuild(data, true), (e: Error) => /needs NJ Transit/.test(e.message) && message.test(e.message), `${path}: ${message}`);
    const warnings: string[] = [];
    await dataBuild(data, false, warnings);
    assert.ok(warnings.some((w) => /NJ Transit is left out/.test(w)), warnings.join());
  }
});

test("the timetable counts as ended only after its last date in New York", (context) => {
  const data = mkdtempSync(join(tmpdir(), "tt-data-"));
  context.after(() => rmSync(data, { recursive: true, force: true }));
  mkdirSync(join(data, "dist-data"));
  mkdirSync(join(data, "dist-built/njt/stations"), { recursive: true });
  const write = (path: string, value: unknown) => writeFileSync(join(data, path), JSON.stringify(value));
  write("dist-data/stations.json", { stations: [] });
  write("dist-built/stations.json", { stations: [{ id: "njt:2", system: "njt" }] });
  write("dist-built/njt/index.json", { build: "b", lastDate: "20270501", dates: { "20270501": [0] }, routes: [], destinations: [] });
  write("dist-built/njt/stations/2.json", { build: "b", stationId: "njt:2", services: {} });
  assert.equal(newYorkData(data, Date.parse("2027-05-01T23:00:00-04:00")).missing, undefined);
  assert.match(newYorkData(data, Date.parse("2027-05-02T00:30:00-04:00")).missing!, /ended on 20270501/);
});

test("the font licence ships", () => {
  assert.match(read("fonts/LICENSE"), /SIL OPEN FONT LICENSE/);
  assert.equal(readdirSync(join(out, "assets")).filter((f) => f.endsWith(".woff2")).length, 4);
  assert.match(read("fonts/hind/LICENSE"), /SIL OPEN FONT LICENSE/i);
});

test("asset paths are relative", () => {
  assert.doesNotMatch(read("index.html"), /(src|href)="\//);
  for (const icon of JSON.parse(read("manifest.webmanifest")).icons) assert.match(icon.src, /^\.\//);
});

test("the real station list ships, and no stand-in for a missing one", () => {
  assert.equal(read("stations.json"), readFileSync(STATION_FILES["stations.json"]!, "utf8"));
  assert.equal(read("stations.json").includes('"njt:'), !missing);
  assert.equal(read("stations-sg.json"), readFileSync(STATION_FILES["stations-sg.json"]!, "utf8"));
});

test("the service worker caches the shell and used station lists, never departures", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const stored = new Map<string, string[]>();
  const open = async (name: string) => {
    const list = stored.get(name) ?? [];
    stored.set(name, list);
    return { addAll: async (r: { url: string }[]) => void list.push(...r.map((x) => x.url)), put: async (url: string) => void list.push(url) };
  };
  const scope = {
    self: {
      location: { href: "https://x.example/app/sw.js" },
      registration: { scope: "https://x.example/app/" },
      addEventListener: (type: string, fn: (e: unknown) => void) => (handlers[type] = fn),
      skipWaiting: () => {},
    },
    caches: { match: async () => undefined, open },
    Request: class { url: string; constructor(url: string) { this.url = url; } },
    URL,
    setTimeout: () => 0,
    fetch: async () => ({ ok: true, clone: () => ({ json: async () => ({ version: 1, stations: [{}] }) }) }),
  };
  const source = read("sw.js");
  assert.doesNotMatch(source, /__VERSION__|__FILES__|__FOLDERS__/);
  vm.runInNewContext(source, scope);
  const run = async (type: string, event: object) => {
    let work: Promise<unknown> | undefined;
    handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };

  await run("install", {});
  const shell = [...stored.values()].flat();
  assert.ok(shell.includes("./index.html"));
  assert.ok(shell.every((f) => !/departures|stations/.test(f)));

  await run("message", { data: { keep: "./stations.json" } });
  await run("message", { data: { keep: "./v1/departures" } });
  assert.deepEqual(stored.get("train-time:https://x.example/app/:stations"), ["https://x.example/app/stations.json"]);

  const intercepted = (url: string, method = "GET", mode = "cors") => {
    let answered = false;
    handlers.fetch!({ request: { url, method, mode }, respondWith: () => (answered = true), waitUntil: () => {} });
    return answered;
  };
  assert.equal(intercepted("https://x.example/app/stations.json"), true);
  assert.equal(intercepted("https://x.example/app/stations-sg.json"), true);
  assert.equal(intercepted("https://x.example/app/", "GET", "navigate"), true);
  assert.equal(intercepted("https://x.example/app/v1/departures?stations=a"), false);
  assert.equal(intercepted("https://w.example/v1/departures?stations=a"), false);
  assert.equal(intercepted("https://api-endpoint.mta.info/Dataservice/gtfs"), false);
});
