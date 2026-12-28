/** Checks the files in data/, as the app gets them. Muni's are not kept there: SFMTA's licence does not allow it. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { nearestStations, type Station, type StationResult } from "@train-time/shared";
import { kindOf } from "../scripts/pack.ts";
import { isStats } from "../scripts/validate.ts";
import { createTimetableProvider } from "../src/providers.ts";
import { rowsBetween, type BayAreaSystem, type LoadTimetable, type StationTimetable, type TimetableIndex } from "../src/timetable.ts";
import { addDays, serviceDayStart } from "../src/time.ts";
import { context, departures, pacific } from "./helpers.ts";

const data = new URL("../data/", import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, data), "utf8"));
const load: LoadTimetable = async (path) => read(path);
const SYSTEMS = ["bart", "caltrain"] as const;
const stations = SYSTEMS.flatMap((s) => read(`${s}/stations.json`).stations as Station[]);
const index = Object.fromEntries(SYSTEMS.map((s) => [s, read(`${s}/index.json`)])) as Record<BayAreaSystem, TimetableIndex>;

test("nothing made from Muni's file is kept, here or in the fixtures", () => {
  assert.deepEqual(readdirSync(data).filter((f) => !/\.(tmp|lock|old)$/.test(f)).sort(), ["bart", "caltrain"]);
  for (const path of ["gtfs/muni", "timetable/muni"]) assert.ok(!existsSync(new URL(`fixtures/${path}`, import.meta.url)));
});

test("every station has its file, there are no others, and the notice and figures are there", () => {
  for (const system of SYSTEMS) {
    assert.deepEqual(readdirSync(new URL(`${system}/stations`, data)).sort(),
      stations.filter((s) => s.system === system).map((s) => `${s.id.split(":")[1]}.json`).sort());
    assert.deepEqual([...index[system].stations].sort(), stations.filter((s) => s.system === system).map((s) => s.id.split(":")[1]).sort());
    assert.ok(isStats(read(`${system}/stats.json`)) && existsSync(new URL(`${system}/NOTICE.md`, data)));
  }
});

test("every station has departures in the first week, with colours, and never where it is", async () => {
  for (const system of SYSTEMS) {
    // Some stations have trains only on weekdays, or only at weekends. The files begin a week before the build, so a whole week is always there.
    const { firstDate, lastDate } = index[system];
    assert.ok(addDays(firstDate, 6) <= lastDate);
    const mine = stations.filter((s) => s.system === system);
    const provider = createTimetableProvider(system, { load });
    const week: StationResult[][] = [];
    for (let i = 0; i < 7; i++) week.push(await provider.departures(mine, context(serviceDayStart(addDays(firstDate, i)) + 4 * 3600)));
    mine.forEach((_, i) => {
      const list = week.flatMap((results) => departures(results[i]!));
      assert.ok(list.length, mine[i]!.id);
      for (const d of list) {
        assert.match(`${d.color} ${d.textColor}`, /^[0-9A-F]{6} (000000|FFFFFF)$/);
        assert.ok(d.destination && d.destination !== mine[i]!.name, `${mine[i]!.id} ${d.destination}`);
        assert.match(d.direction ?? "", system === "bart" ? /^(Platform \d)?$/ : /^(North|South)bound$/);
        assert.equal(d.track, undefined);
      }
      assert.ok(mine[i]!.routes.every((r) => index[system].routes.some((x) => x.name === r)));
    });
  }
});

/** Stations without trains on some kind of day, from Caltrain's file of November 2026. Every other station has trains on all of them. */
const NO_TRAINS: Record<string, readonly string[]> = {
  "caltrain:broadway": ["weekday"],
  ...Object.fromEntries(["blossom_hill", "capitol", "college_park", "gilroy", "morgan_hill", "san_martin"].map((id) => [`caltrain:${id}`, ["saturday", "sunday"]])),
};

test("every station has trains on weekdays, Saturdays and Sundays, in the first week and in the last", () => {
  for (const system of SYSTEMS) {
    const { firstDate, lastDate } = index[system];
    // BART's last week is from another file than the first, if there are two.
    for (const first of [firstDate, addDays(lastDate, -6)]) {
      const week = Array.from({ length: 7 }, (_, i) => addDays(first, i));
      for (const { id } of stations.filter((s) => s.system === system)) {
        const file = read(`${system}/stations/${id.split(":")[1]}.json`) as StationTimetable;
        const hasTrains = (date: string) => rowsBetween(index[system], file, serviceDayStart(date), serviceDayStart(addDays(date, 1)) + 6 * 3600).some((r) => r.date === date && !r.ends);
        // Holidays have trains of their own. A week has other weekdays too.
        for (const kind of ["weekday", "saturday", "sunday"].filter((k) => !NO_TRAINS[id]?.includes(k))) {
          assert.ok(week.some((date) => kindOf(date) === kind && hasTrains(date)), `${id} has no trains on a ${kind} from ${first}`);
        }
      }
    }
  }
});

test("files are small, and none holds a web address or a key", () => {
  for (const system of SYSTEMS) {
    for (const file of readdirSync(new URL(`${system}/stations`, data))) {
      const text = readFileSync(new URL(`${system}/stations/${file}`, data), "utf8");
      assert.ok(text.length < 40_000 && !/https?:|key/.test(text), file);
    }
  }
});

test("the stations that agencies call shared are complexes, and no others", () => {
  assert.deepEqual(stations.filter((s) => s.complex).map((s) => `${s.complex} ${s.id} ${s.name}`).sort(), [
    "bayarea:balboa-park bart:BALB Balboa Park", "bayarea:civic-center bart:CIVC Civic Center", "bayarea:embarcadero bart:EMBR Embarcadero",
    "bayarea:millbrae bart:MLBR Millbrae", "bayarea:millbrae caltrain:place_MLBR Millbrae",
    "bayarea:montgomery bart:MONT Montgomery", "bayarea:powell bart:POWL Powell",
  ]);
});

test("lines at well-known stations", () => {
  const lines = (system: string, name: string) => stations.filter((s) => s.system === system && s.name === name).map((s) => s.routes.join(" "));
  assert.deepEqual(lines("bart", "Embarcadero"), ["Blue Green Red Yellow"]);
  assert.deepEqual(lines("bart", "Antioch"), ["Yellow"]);
  assert.deepEqual(lines("caltrain", "Gilroy"), ["South County"]);
});

test("the nearest stations to a few places", () => {
  const nearest = (lat: number, lon: number) => nearestStations(lat, lon, stations, 3).map(({ station }) => `${station.system} ${station.name}`);
  assert.ok(nearest(37.7765, -122.3947).includes("caltrain San Francisco")); // 4th and King
  assert.ok(nearest(37.8045, -122.2714).includes("bart 12th Street / Oakland City Center"));
});

test("trains after midnight on New Year's Day, and the corrected holiday, while the timetables cover them", async () => {
  if (index.bart.firstDate < "20270101") {
    const [result] = await createTimetableProvider("bart", { load }).departures([stations.find((s) => s.id === "bart:EMBR")!], context(pacific("2027-01-01T00:05:00")));
    assert.ok(departures(result!)[0]!.departsAt < pacific("2027-01-01T01:30:00"));
  }
  // The line to Oakland Airport is a mistake in BART's file: the holiday has Sunday service, from 8 am.
  if (index.bart.firstDate <= "20270101") {
    assert.deepEqual(index.bart.dates["20270101"], index.bart.dates["20270103"]);
    for (const id of ["bart:OAKL", "bart:COLS"]) {
      const [result] = await createTimetableProvider("bart", { load }).departures([stations.find((s) => s.id === id)!], context(pacific("2027-01-01T04:00:00")));
      const first = departures(result!).find((d) => d.route === "OAK")!;
      assert.equal(first.departsAt, pacific("2027-01-01T07:58:00"), id);
    }
  }
  if (index.caltrain.firstDate > "20270118" || index.caltrain.lastDate < "20270127") return;
  const services = (date: string) => index.caltrain.dates[date];
  assert.notDeepEqual(services("20270118"), services("20270119"));
  assert.deepEqual(services("20270127"), services("20270120"));
});

test("live trips can be recognised", () => {
  for (const [system, id] of [["bart", "EMBR"], ["caltrain", "palo_alto"]]) {
    assert.equal(Object.values((read(`${system}/stations/${id}.json`) as StationTimetable).services)[0]![0]!.length, 3);
  }
});
