/** The San Francisco Bay Area, on the station lists and timetables of the bayarea package. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createTimetableProvider } from "@train-time/bayarea";
import type { Departure, Station, System } from "@train-time/shared";
import { groupPlaces, nearbyPlaces, parts } from "../src/places.ts";
import { regionAt } from "../src/regions.ts";
import { providerSource, timetableSource } from "../src/sources.ts";
import { parseStations, loadRegion } from "../src/stations.ts";
import { NOW, ok, setup, train, type Answer } from "./helpers.ts";

const data = (path: string) => new URL(`../../bayarea/data/${path}`, import.meta.url);
const real = (system: string) => parseStations(JSON.parse(readFileSync(data(`${system}/stations.json`), "utf8")));
/** Muni's stations are built when the site is published, so these are made up. */
const muni: Station[] = [
  { id: "muni:1", system: "muni", name: "Embarcadero", lat: 37.79297, lon: -122.3968, routes: ["J", "K", "L", "M", "N"], complex: "bayarea:embarcadero" },
  { id: "muni:2", system: "muni", name: "Don Chee Way/Steuart St", lat: 37.7937, lon: -122.3943, routes: ["F"] },
  { id: "muni:3", system: "muni", name: "2nd St & King St", lat: 37.7796, lon: -122.3884, routes: ["N"] },
  { id: "muni:4", system: "muni", name: "Brannan", lat: 37.7843, lon: -122.3881, routes: ["N"] },
];
const all = [...real("bart"), ...real("caltrain"), ...muni];
const EMBARCADERO = { lat: 37.7929, lon: -122.3969 };

const bartTrain = (now: number, over: Partial<Departure> = {}) => train({ route: "Yellow", destination: "Antioch", direction: "Platform 2", departsAt: now + 245, ...over });
const muniTrain = (now: number, route: string, direction: string, over: Partial<Departure> = {}) => train({ route, destination: "Balboa Park via S.F. State", direction, departsAt: now + 125, ...over });
const bart: Answer = ok((_s, now) => [bartTrain(now), bartTrain(now, { route: "Red", destination: "Dublin/Pleasanton", direction: "Platform 1" })]);
const muniAnswer: Answer = ok((s, now) => (s.id === "muni:1" ? [muniTrain(now, "N", "Inbound"), muniTrain(now, "M", "Outbound")] : [muniTrain(now, s.routes[0]!, "Outbound")]));

// The helper wires only the older systems, so sources are given here.
const open = async (answers: Partial<Record<System, Answer>> = { bart, muni: muniAnswer }, position = EMBARCADERO) => {
  const asked: string[] = [];
  const source = (system: System) => ({
    departures: async (wanted: readonly Station[]) => {
      asked.push(...wanted.map((s) => s.id));
      return { generatedAt: NOW, results: wanted.map((s) => answers[system]!(s, NOW)) };
    },
  });
  const t = setup({ position }, { loadStations: async () => all }, { sources: Object.fromEntries((Object.keys(answers) as System[]).map((s) => [s, source(s)])) });
  await t.app.start();
  return { ...t, asked };
};

test("San Francisco is in the Bay Area, and the lists of a region load as one, Muni or not", async () => {
  assert.equal(regionAt(EMBARCADERO.lat, EMBARCADERO.lon), "bayarea");
  const load = async (url: string) => {
    if (url.includes("muni")) throw new Error("404");
    return real(url.split("/")[2]!);
  };
  assert.equal((await loadRegion("bayarea", load)).length, real("bart").length + real("caltrain").length);
  await assert.rejects(loadRegion("bayarea", async () => Promise.reject(new Error("offline"))));
});

test("Embarcadero is one place with a part for each system, and Millbrae is BART and Caltrain", () => {
  const places = groupPlaces(all);
  for (const [name, systems] of [["Embarcadero", ["bart", "muni"]], ["Millbrae", ["bart", "caltrain"]]] as const) {
    const found = places.filter((p) => p.name === name);
    assert.equal(found.length, 1, name);
    assert.equal(found[0]!.system, "bart");
    assert.deepEqual(parts(found[0]!).map((p) => p.system), systems);
  }
});

test("a Muni stop whose lines are all nearer is left out of the list", () => {
  const near = nearbyPlaces(EMBARCADERO.lat, EMBARCADERO.lon, groupPlaces(all)).map((n) => n.place.name);
  assert.ok(near.includes("Don Chee Way/Steuart St"));
  assert.ok(!near.includes("Brannan") && !near.includes("2nd St & King St"), String(near));
});

test("a shared station shows each system under its own heading, with platforms, Muni's words and one filter", async () => {
  const t = await open();
  assert.equal(t.title(), "Embarcadero");
  assert.match(t.find(".current .sign .meta")!.textContent!, /^BART and Muni, /);
  assert.deepEqual(t.findAll(".current .panel h2").map((h) => h.textContent), ["BART", "Muni"]);
  assert.deepEqual(t.findAll(".current .dir").map((h) => `${h.tagName} ${h.textContent}`), ["H3 Platform 1", "H3 Platform 2", "H3 Outbound", "H3 Inbound"]);
  assert.match(t.text(), /Balboa Park.*via S\.F\. State/);
  assert.equal(t.findAll(".current .sign .brk").length, 1);
  assert.equal(t.find('.current .b.word[style*="FFFF33"]')!.textContent, "Yellow");
  assert.match(t.find('.current .sign button[data-id="Yellow"]')!.getAttribute("aria-label")!, /Yellow Line/);
  await t.click('.current .sign button[data-id="N"]');
  assert.deepEqual(t.findAll(".current .panel h2").map((h) => h.textContent), ["Muni"]);
});

test("511.org is credited under live Muni and Caltrain times only, and once among the cards", async () => {
  const live = await open();
  assert.equal(live.findAll(".current a.src").length, 1);
  assert.ok(live.find('.current [data-key="part:muni"] a.src'));
  assert.equal(live.findAll(".near a.src").length, 1);
  const scheduled = await open({ bart, muni: ok((s, now) => [muniTrain(now, s.routes[0]!, "Outbound", { source: "scheduled" })]) });
  assert.equal(scheduled.findAll("a.src").length, 0);
});

test("one system failing leaves the other's panel, and the failing one can be tried again", async () => {
  const t = await open({ bart, muni: (s) => ({ stationId: s.id, status: "error", error: "upstream_unavailable" }) });
  assert.ok(t.find('.current [data-key="part:bart"] .row'));
  assert.match(t.find('.current [data-key="part:muni"]')!.textContent!, /Muni times are not available.*Try Muni again/);
});

/**
 * A morning in that system's own timetable, as it is committed: a Tuesday a week or more in, or the last one.
 * The data is refreshed over time, and the two systems' dates need not overlap.
 */
function tuesday(system: "bart" | "caltrain"): number {
  const index = JSON.parse(readFileSync(data(`${system}/index.json`), "utf8")) as { firstDate: string; lastDate: string };
  const unix = (day: string) => Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T17:00:00Z`) / 1000;
  const next = (from: number) => from + ((9 - new Date(from * 1000).getUTCDay()) % 7) * 86_400;
  const at = next(unix(index.firstDate) + 7 * 86_400);
  return at <= unix(index.lastDate) ? at : next(unix(index.lastDate) - 6 * 86_400);
}

test("without a Worker the timetable on the phone serves the Bay Area, marked as such", async () => {
  const load = async (path: string) => (existsSync(data(path)) ? JSON.parse(readFileSync(data(path), "utf8")) : undefined);
  for (const system of ["bart", "caltrain"] as const) {
    const at = tuesday(system);
    const source = timetableSource(providerSource(createTimetableProvider(system, { load }), { stationName: () => "x", now: () => at }));
    const millbrae = real(system).find((s) => s.name === "Millbrae")!;
    const t = setup({ now: at, position: { lat: millbrae.lat, lon: millbrae.lon } }, { loadStations: async () => real(system) }, { sources: { [system]: source } });
    await t.app.start();
    assert.match(t.find(".current .sign")!.textContent!, /Timetable.*delays/, system);
    assert.ok(t.findAll(".current .row").length >= 2, `${system}: ${t.text().slice(0, 200)}`);
    // As words, each piece of text apart: run together, two clock times can spell "511".
    const words = [...t.root.querySelectorAll("*")].flatMap((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent)).join(" ");
    assert.doesNotMatch(words, /Old times|\b511\b/);
  }
});
