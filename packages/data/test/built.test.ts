/** Checks what `npm run build:njt` made here. Those files are never committed, so this is skipped without them. */
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { distanceMeters, type StationsFile } from "@train-time/shared";
import { timetableBuild } from "../src/njt.ts";
import type { NjtIndex, NjtStationFile } from "../src/njt-lookup.ts";
import { departuresPerDate, isNjtStats, type NjtStats } from "../src/stats.ts";
import { checkCounts, checkDates, checkNjtLines, checkNjtSize, checkPathAgainstNjt, checkStations } from "../src/validate.ts";
import { read } from "./helpers.ts";

const absent = !existsSync(new URL("../dist-built/stations.json", import.meta.url));

describe("NJ Transit, as built", { skip: absent && "not built here: npm run build:njt -w @train-time/data" }, () => {
  if (absent) return;
  const json = <T>(path: string) => JSON.parse(read(`../${path}`)) as T;
  const { stations } = json<StationsFile>("dist-built/stations.json");
  const index = json<NjtIndex>("dist-built/njt/index.json");
  const stats = json<NjtStats>("dist-built/njt-stats.json");
  const files = new Map(
    readdirSync(new URL("../dist-built/njt/stations", import.meta.url))
      .map((name) => [name.replace(".json", ""), json<NjtStationFile>(`dist-built/njt/stations/${name}`)]),
  );
  const rail = stations.filter((s) => s.system === "njt");

  test("its stations.json is the committed one with NJ Transit added", () => {
    checkStations(stations);
    checkCounts(stations, ["subway", "path", "njt"]);
    checkPathAgainstNjt(stations);
    assert.deepEqual(
      stations.filter((s) => s.system !== "njt"),
      json<StationsFile>("dist-data/stations.json").stations,
      "out of date: run npm run build:njt -w @train-time/data",
    );
    const penn = stations.find((s) => s.id === "njt:105")!;
    assert.ok(distanceMeters(penn.lat, penn.lon, 40.75, -73.993) < 200);
  });

  test("NJ Transit stops at one point share a complex", () => {
    for (const [i, a] of rail.entries()) {
      for (const b of rail.slice(i + 1)) {
        if (distanceMeters(a.lat, a.lon, b.lat, b.lon) < 100) assert.ok(a.complex && a.complex === b.complex, `${a.id} and ${b.id}`);
      }
    }
    assert.deepEqual(rail.filter((s) => s.complex).map((s) => `${s.id} ${s.complex}`), ["njt:38174 njt:secaucus", "njt:38187 njt:secaucus"]);
  });

  test("timetable files are complete and consistent", () => {
    assert.deepEqual([...files.keys()].map((id) => `njt:${id}`).sort(), rail.map((s) => s.id).sort());
    checkDates(index);
    for (const [id, file] of files) {
      assert.equal(file.stationId, `njt:${id}`);
      assert.equal(file.build, index.build);
      for (const rows of Object.values(file.services)) {
        rows.forEach(([time, route, destination], i) => {
          assert.ok(time >= (rows[i - 1]?.[0] ?? 0) && time <= index.maxTime, `njt:${id} times`);
          assert.ok(index.routes[route] && index.destinations[destination], `njt:${id} references`);
        });
      }
    }
    const times = [...files.values()].flatMap((f) => Object.values(f.services).flat().map((r) => r[0]));
    assert.equal(index.maxTime, Math.max(...times), "maxTime decides how far back the lookup searches");
    assert.deepEqual([index.firstDate, index.lastDate], [Object.keys(index.dates).sort()[0], Object.keys(index.dates).sort().at(-1)]);
    const { build, ...content } = index;
    assert.equal(timetableBuild(content, files), build);
    assert.ok(isNjtStats(stats));
    checkNjtSize(stats.njt);
    checkNjtLines(stats.njt.routes);
    const perDate = departuresPerDate(index, files.values());
    assert.equal(perDate.weekdayDepartures, stats.njt.weekdayDepartures);
    assert.equal(perDate.weekendDepartures, stats.njt.weekendDepartures);
  });
});
