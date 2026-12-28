/** Checks the generated files that are committed. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { distanceMeters, type StationsFile } from "@train-time/shared";
import { isStats, stationsHash, type Stats } from "../src/stats.ts";
import { checkCounts, checkStations } from "../src/validate.ts";
import { pathSource, read } from "./helpers.ts";

const json = <T>(path: string) => JSON.parse(read(`../dist-data/${path}`)) as T;
const { stations } = json<StationsFile>("stations.json");
const stats = json<Stats>("stats.json");

test("stations.json passes the build's checks and is what the build wrote", () => {
  checkStations(stations);
  checkCounts(stations, ["subway", "path"]);
  assert.ok(isStats(stats));
  assert.equal(stationsHash(stations), stats.stationsHash, "stations.json was changed without a rebuild");
});

/** Its permission can be withdrawn, and a public git history cannot. */
test("nothing made from NJ Transit's file is committed", () => {
  assert.deepEqual(stations.filter((s) => s.system !== "subway" && s.system !== "path"), []);
  assert.equal(existsSync(new URL("../dist-data/njt", import.meta.url)), false);
  assert.equal("njt" in stats, false);
  assert.deepEqual(pathSource().stations.filter((s) => /NJ Transit|njtransit/i.test(`${s.source} ${s.url}`)), []);
});

test("well-known stations are where they should be", () => {
  for (const [id, lat, lon] of [["subway:127", 40.7553, -73.9875], ["path:WTC", 40.7118, -74.0124], ["subway:S09", 40.5128, -74.252]] as const) {
    const s = stations.find((x) => x.id === id)!;
    assert.ok(distanceMeters(s.lat, s.lon, lat, lon) < 200, id);
  }
});

test("routes that run the other way round have their own labels", () => {
  const found = stations.filter((s) => s.routeDirections).map((s) => `${s.id.slice(7)} ${Object.keys(s.routeDirections!).join("")}`);
  assert.deepEqual(found, ["A42 CG", "B08 NQR", "M11 M", "M12 M", "M13 M", "M14 M", "M16 M", "M18 M"]);
  assert.deepEqual(stations.find((s) => s.id === "subway:M16")!.routeDirections!.M, { N: "Manhattan", S: "Middle Village" });
});

test("PATH stations match path-stations.json", () => {
  const path = stations.filter((s) => s.system === "path");
  assert.deepEqual(path, pathSource().stations.map((s) => ({ id: `path:${s.code}`, system: "path", name: s.name, lat: s.lat, lon: s.lon, routes: s.routes })));
});

/**
 * The whole repository, not only this package: everything git has or would take. The one exception, decided until the
 * developer login arrives, is packages/njt/src/station-codes.ts (stop IDs and station codes by hand).
 */
const EXCEPTIONS = new Set(["packages/njt/src/station-codes.ts"]);
const root = fileURLToPath(new URL("../../../", import.meta.url));
/** A copy without git has no list of its files, so only the search is skipped there. */
const noGit = existsSync(root + ".git") ? false : "no .git folder here: the repository is not searched";
const repository = () =>
  execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter((path) => path && !EXCEPTIONS.has(path) && existsSync(root + path));

test("no NJ Transit timetable file is anywhere in the repository", { skip: noGit }, () => {
  const found = repository().filter((path) => {
    if (/(^|\/)rail_data\.zip$|(^|\/)njt\/(index|stations\/\d+)\.json$/.test(path)) return true;
    if (!path.endsWith(".json")) return false;
    const text = readFileSync(root + path, "utf8");
    return /"stationId"\s*:\s*"njt:/.test(text) || (/"maxTime"/.test(text) && /"destinations"/.test(text));
  });
  assert.deepEqual(found, []);
});

/** The exact points are only known here once NJ Transit is built; a number typed in by hand is found then. */
const built = new URL("../dist-built/stations.json", import.meta.url);
test("no exact NJ Transit coordinates are anywhere in the repository", { skip: noGit || (existsSync(built) ? false : "not built here") }, () => {
  const points = (JSON.parse(readFileSync(built, "utf8")) as StationsFile).stations
    .filter((s) => s.system === "njt")
    // Latitude and longitude as whole numbers, not parts of longer ones.
    .map((s) => ({ id: s.id, both: [s.lat, s.lon].map((n) => new RegExp(`(?<![\\d.])${String(n).replace(".", "\\.")}0*(?!\\d)`)) }));
  const found: string[] = [];
  for (const path of repository()) {
    const text = readFileSync(root + path, "utf8");
    for (const { id, both } of points) if (both.every((number) => number.test(text))) found.push(`${path}: ${id}`);
  }
  assert.deepEqual(found, []);
});
