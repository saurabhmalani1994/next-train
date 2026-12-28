import { readFileSync } from "node:fs";
import type { Departure, LineInfo, Region, Station, StationResult, System } from "@train-time/shared";
import { Window } from "happy-dom";
import { createApp, type AppDeps } from "../src/app.ts";
import { LocationError, type LocationProblem, type LocationSource } from "../src/location.ts";
import { timetableSource, type DepartureSource, type Sources } from "../src/sources.ts";
import { parseStations } from "../src/stations.ts";
import { memoryStore } from "../src/storage.ts";

export const stations = parseStations(JSON.parse(readFileSync(new URL("./fixtures/stations.json", import.meta.url), "utf8")));
const sg = (id: string, name: string, lat: number, lon: number, routes: string[], system: "sgbus" | "sgrail" = "sgbus"): Station => ({
  id: `${system}:${id}`, system, name, lat, lon, routes,
});
/** Invented but plausible Orchard Road stops and stations. */
export const sgStations: Station[] = [
  sg("NS22", "Orchard", 1.30398, 103.83223, ["NS", "TE"], "sgrail"),
  sg("09047", "Orchard Stn/Tang Plaza", 1.30534, 103.83309, ["7", "14", "16"]),
  sg("09022", "Opp Orchard Stn/ION", 1.30437, 103.83262, ["7", "14", "36"]),
  sg("09023", "Opp Orchard Stn/ION", 1.30425, 103.83200, ["502"]),
  sg("09037", "Orchard Stn Exit 13", 1.30372, 103.83310, ["174"]),
  sg("09048", "Orchard Stn/Tang Plaza", 1.30560, 103.83290, ["190"]),
  sg("09219", "Wheelock Pl", 1.30470, 103.83100, ["124"]),
];
export const ORCHARD = { lat: 1.3044, lon: 103.8326 };
export const NOW = 1_798_400_000;
export const TIMES_SQ = { lat: 40.7553, lon: -73.9873 };

export const train = (over: Partial<Departure> = {}): Departure => ({
  route: "Q",
  destination: "96 St",
  direction: "Uptown",
  departsAt: NOW + 4 * 60 + 5,
  source: "live",
  ...over,
});

export type Answer = (station: Station, now: number) => StationResult;

export const ok =
  (departures: (station: Station, now: number) => Departure[] = (s, now) => [train({ route: s.routes[0], departsAt: now + 245 })]): Answer =>
  (s, now) => ({ stationId: s.id, status: "ok", feedUpdatedAt: now, departures: departures(s, now) });

export const info =
  (over: Partial<LineInfo> = {}): Answer =>
  (s, now) => ({ stationId: s.id, status: "info", updatedAt: now, lines: s.routes.map((route) => ({ route, ...over })) });

export interface World {
  now: number;
  online: boolean;
  permission: "granted" | "denied" | "prompt" | "unknown";
  /** A position, or the way reading it fails. */
  position: { lat: number; lon: number; accuracy?: number } | LocationProblem;
  answers: Partial<Record<System, Answer | Error>>;
  /** The subway's wider second look. */
  more?: (wanted: readonly Station[], now: number) => Promise<StationResult[]>;
}

export function setup(over: Partial<World> = {}, options: { saved?: Record<string, string>; loadStations?: (region: Region) => Promise<Station[]> } = {}, extra: { timetable?: System[]; sources?: Sources; deps?: Partial<AppDeps> } = {}) {
  const window = new Window();
  Object.assign(globalThis, { window, document: window.document });
  const root = window.document.createElement("div") as unknown as HTMLElement;
  window.document.body.append(root as never);
  const world: World = {
    now: NOW,
    online: true,
    permission: "granted",
    position: TIMES_SQ,
    answers: { subway: ok(), path: ok(), njt: ok(), sgbus: ok(), sgrail: info() },
    ...over,
  };
  const reads: { fresh: boolean }[] = [];
  let held: Promise<void> | undefined;
  const asked: string[][] = [];
  const loadedRegions: Region[] = [];
  const location: LocationSource = {
    permission: async () => world.permission,
    async read(options) {
      reads.push(options);
      await held;
      const p = world.position;
      if (typeof p === "string") throw new LocationError(p);
      return { lat: p.lat, lon: p.lon, accuracyMeters: p.accuracy ?? 10 };
    },
  };
  const sources: Sources = {};
  for (const system of ["subway", "path", "njt", "sgbus", "sgrail"] as const) {
    if (!(system in world.answers)) continue;
    const source: DepartureSource = {
      async departures(wanted) {
        asked.push(wanted.map((s) => s.id));
        const answer = world.answers[system]!;
        if (answer instanceof Error) throw answer;
        const { more } = world;
        return {
          generatedAt: world.now,
          results: wanted.map((s) => answer(s, world.now)),
          ...(more && system === "subway" && { more: async () => ({ generatedAt: world.now, results: await more(wanted, world.now) }) }),
        };
      },
    };
    sources[system] = extra.timetable?.includes(system) ? timetableSource(source) : source;
  }
  Object.assign(sources, extra.sources);
  const store = memoryStore(options.saved);
  const app = createApp({
    root,
    location,
    store,
    sources,
    loadStations: async (region) => {
      loadedRegions.push(region);
      return options.loadStations ? options.loadStations(region) : region === "nynj" ? stations : sgStations;
    },
    now: () => world.now,
    online: () => world.online,
    ...extra.deps,
  });

  /** What is on screen: the words spoken only to screen readers for each row are left out. */
  const text = () => {
    const copy = root.firstElementChild?.cloneNode(true) as HTMLElement | undefined;
    for (const spoken of copy?.querySelectorAll(".say") ?? []) spoken.remove();
    return (copy?.textContent ?? "").replace(/\s+/g, " ");
  };
  const find = (selector: string) => root.querySelector<HTMLElement>(selector);
  /** Waits for click handlers, which run asynchronously, to finish. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const click = async (selector: string) => {
    const el = find(selector);
    if (!el) throw new Error(`nothing matches ${selector}`);
    el.click();
    await settle();
  };
  const findAll = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
  const type = async (value: string, field = "#station-search") => {
    const input = find(field) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    await settle();
  };
  /** The page title, with the non-breaking spaces that keep names tidy read as plain ones. */
  const title = () => (find("h1")?.textContent ?? "").replace(/\s/g, " ");
  /** Keeps the next location reading waiting. */
  const hold = (until: Promise<void>) => void (held = until);
  return { hold, title, app, world, root, store, reads, asked, loadedRegions, text, find, findAll, click, type, settle };
}
