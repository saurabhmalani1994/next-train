/** Turns the downloaded LTA files into stations. No network here, so it can be tested on fixtures. */
import { inflateRawSync } from "node:zlib";
import type { Station, StationsFile } from "@train-time/shared";
import { RAIL_STATIONS } from "../src/rail-network.ts";

/** Singapore, plus the Causeway and Johor Bahru checkpoint stops that LTA's list includes. */
export const BOUNDS = { minLat: 1.2, maxLat: 1.48, minLon: 103.59, maxLon: 104.1 };
/** Stops of cross-border services further inside Johor Bahru. Needed as destination names. */
export const JOHOR_STOPS = new Set(["46239"]);
/**
 * Names for stops that LTA's table leaves blank; LTA's own name wins once it has one. 66019 is across the
 * road from 66011, "Aft Braddell Rd", and https://landtransportguru.net/?p=577 lists it as "Bef Braddell Rd".
 */
const MISSING_NAMES: Record<string, string> = { "66019": "Bef Braddell Rd" };
/** Built but not in service: LTA lists exits, and trains do not stop. */
const NOT_OPEN = new Set(["MARINA SOUTH"]);
/** A station whose exits are further apart than this has probably been matched wrongly. */
const MAX_EXIT_SPREAD_M = 1200;

interface Point { lat: number; lon: number }
interface Feature { geometry: { coordinates: number[] }; properties: Record<string, unknown> }

const fail = (message: string): never => { throw new Error(message); };
const round = (n: number) => Math.round(n * 1e5) / 1e5; // About 1 m.

function features(text: string, label: string): Feature[] {
  const list = (JSON.parse(text) as { features?: Feature[] }).features;
  return Array.isArray(list) && list.length ? list : fail(`${label}: no features`);
}

function point(f: Feature, label: string): Point {
  const [lon, lat] = f.geometry?.coordinates ?? [];
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat: lat!, lon: lon! } : fail(`${label}: bad coordinates`);
}

function metres(a: Point, b: Point): number {
  return Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 111_320;
}

export function buildRail(exitsGeoJson: string): Station[] {
  const byKey = new Map(RAIL_STATIONS.flatMap((s) => [s.name.toUpperCase(), ...s.codes].map((k) => [k, s.id] as const)));
  const exits = new Map<string, Point[]>();
  const unknown = new Set<string>();
  for (const f of features(exitsGeoJson, "MRT exits")) {
    // Mostly "ANG MO KIO MRT STATION", but newer exits use codes: "CC30", "DT37 / TE31".
    const raw = String(f.properties.STATION_NA ?? "").trim().toUpperCase();
    const label = raw.replace(/ (MRT|LRT) STATION$/, "");
    if (NOT_OPEN.has(label)) continue;
    const ids = new Set([label, ...label.split("/").map((c) => c.trim())].map((k) => byKey.get(k)).filter((id) => id !== undefined));
    if (ids.size !== 1) { unknown.add(raw || "(blank)"); continue; }
    const [id] = ids as Set<string>;
    exits.set(id!, [...(exits.get(id!) ?? []), point(f, raw)]);
  }
  if (unknown.size) fail(`MRT exits for stations not in src/rail-network.ts: ${[...unknown].join(", ")}. Add them if they are open.`);
  const missing = RAIL_STATIONS.filter((s) => !exits.has(s.id)).map((s) => s.name);
  if (missing.length) fail(`No exits found for: ${missing.join(", ")}`);

  return RAIL_STATIONS.map((s) => {
    const points = exits.get(s.id)!;
    const lat = points.reduce((n, p) => n + p.lat, 0) / points.length;
    const lon = points.reduce((n, p) => n + p.lon, 0) / points.length;
    if (points.some((p) => metres(p, points[0]!) > MAX_EXIT_SPREAD_M)) fail(`${s.name}: exits are too far apart`);
    return { id: `sgrail:${s.id}`, system: "sgrail", name: s.name, lat: round(lat), lon: round(lon), routes: [...s.lines], codes: [...s.codes] };
  });
}

/** `names` comes from the DataMall shapefile's table, `routes` from the BusRoutes API when a key is available. */
export function buildBus(stopsGeoJson: string, names: ReadonlyMap<string, string>, routes?: ReadonlyMap<string, Set<string>>): Station[] {
  let unnamed = 0;
  const stations = features(stopsGeoJson, "Bus stops").map((f): Station => {
    const code = String(f.properties.BUS_STOP_NUM ?? "");
    if (!/^\d{5}$/.test(code)) fail(`Bus stop code "${code}" is not five digits`);
    const name = names.get(code) || MISSING_NAMES[code];
    if (!name) unnamed++;
    // Names end up in the app and in generated code, so accept plain text only.
    if (name && (/[<>{}`\\\p{C}\u2028\u2029]/u.test(name) || name.length > 80)) fail(`Bus stop ${code} has an unexpected name`);
    const { lat, lon } = point(f, `Bus stop ${code}`);
    return {
      id: `sgbus:${code}`, system: "sgbus", name: name || `Stop ${code}`, lat: round(lat), lon: round(lon),
      routes: [...(routes?.get(code) ?? [])].sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
    };
  });
  if (unnamed > stations.length * 0.01) fail(`${unnamed} of ${stations.length} bus stops have no name`);
  return stations.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export function busStopNames(dbf: Uint8Array): Map<string, string> {
  const rows = readDbf(dbf);
  if (!rows.length || !("BUS_STOP_N" in rows[0]!) || !("LOC_DESC" in rows[0]!)) fail("Bus stop table: expected columns missing");
  return new Map(rows.map((r) => [r.BUS_STOP_N!, r.LOC_DESC!.replace(/\s+/g, " ")]));
}

/** Contents of data/stop-names.ts, read by src/station-name.ts. */
export function stopNamesModule(stations: readonly Station[]): string {
  const lines = stations.filter((s) => s.system === "sgbus").map((s) => `${s.id.slice("sgbus:".length)}${s.name}\n`).sort();
  return `// Generated by scripts/refresh.ts. Do not edit.\nexport const STOP_NAMES = ${JSON.stringify(lines.join(""))};\n`;
}

/** LTA has about 580 bus services. */
export const LIMITS = { minBus: 4800, maxBus: 6500, maxDrop: 0.05, maxMoveM: 300, minServed: 0.9, minServices: 500 };

const SERVICE_NO = /^[0-9A-Z]{1,6}$/i;
const served = (f: StationsFile) => f.stations.filter((s) => s.system === "sgbus" && s.routes.length > 0);
const allServices = (f: StationsFile) => new Set<unknown>(served(f).flatMap((s) => s.routes));
const pairs = (f: StationsFile) => served(f).reduce((n, s) => n + s.routes.length, 0);

/** Throws a list of every problem found. */
export function validate(file: StationsFile, previous?: StationsFile, limits = LIMITS): void {
  const problems: string[] = [];
  const bus = file.stations.filter((s) => s.system === "sgbus");
  const rail = file.stations.filter((s) => s.system === "sgrail");
  if (bus.length < limits.minBus || bus.length > limits.maxBus) problems.push(`implausible number of bus stops: ${bus.length}`);
  if (rail.length !== RAIL_STATIONS.length) problems.push(`expected ${RAIL_STATIONS.length} rail stations, got ${rail.length}`);

  const seen = new Set<string>();
  for (const s of file.stations) {
    if (seen.has(s.id)) problems.push(`duplicate ID ${s.id}`);
    seen.add(s.id);
    if (!s.name.trim()) problems.push(`${s.id} has no name`);
    const inside = s.lat >= BOUNDS.minLat && s.lat <= BOUNDS.maxLat && s.lon >= BOUNDS.minLon && s.lon <= BOUNDS.maxLon;
    if (!inside && !JOHOR_STOPS.has(s.id.slice("sgbus:".length))) problems.push(`${s.id} is outside Singapore: ${s.lat}, ${s.lon}`);
  }

  // Bus services are all or nothing: a half-filled list would look complete.
  const withServices = served(file);
  if (withServices.length) {
    const services = allServices(file);
    const odd = [...services].filter((r) => typeof r !== "string" || !SERVICE_NO.test(r));
    if (odd.length) problems.push(`${odd.length} unexpected bus service numbers`);
    if (services.size < limits.minServices) problems.push(`only ${services.size} different bus services`);
    if (withServices.length < bus.length * limits.minServed) problems.push(`only ${withServices.length} of ${bus.length} bus stops have services`);
  }

  if (previous) {
    const gone = previous.stations.filter((s) => !seen.has(s.id)).length;
    if (gone > previous.stations.length * limits.maxDrop) problems.push(`${gone} stations of the current file would disappear`);
    const before = new Map(previous.stations.map((s) => [s.id, s]));
    for (const s of file.stations) {
      const old = before.get(s.id);
      const moved = old ? Math.round(metres(old, s)) : 0;
      if (moved > limits.maxMoveM) problems.push(`${s.id} (${s.name}) moved ${moved} m`);
    }
    const now = new Set(withServices.map((s) => s.id));
    const lost = served(previous).filter((s) => !now.has(s.id)).length;
    if (lost > served(previous).length * limits.maxDrop) problems.push(`${lost} bus stops would lose their services`);
    // A list that was cut off can still reach most stops, so also count what it holds.
    for (const [what, count] of [["bus services", (f) => allServices(f).size], ["services at bus stops", pairs]] as [string, (f: StationsFile) => number][]) {
      const [was, is] = [count(previous), count(file)];
      if (is < was * (1 - limits.maxDrop)) problems.push(`only ${is} ${what}, the current file has ${was}`);
    }
  }
  if (problems.length) fail(`Refusing to write the station files:\n- ${problems.slice(0, 20).join("\n- ")}`);
}

/** dBASE III table: text fields only, which is all we need. */
export function readDbf(b: Uint8Array): Record<string, string>[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = (from: number, length: number) => new TextDecoder().decode(b.subarray(from, from + length));
  const count = v.getUint32(4, true), headerSize = v.getUint16(8, true), rowSize = v.getUint16(10, true);
  const fields: { name: string; offset: number; length: number }[] = [];
  for (let at = 32, offset = 1; b[at] !== 0x0d; at += 32) {
    if (at >= headerSize) fail("dbf: malformed header");
    fields.push({ name: text(at, 11).split("\0")[0]!, offset, length: b[at + 16]! });
    offset += b[at + 16]!;
  }
  if (b.length < headerSize + count * rowSize) fail("dbf: file is cut short");
  const rows: Record<string, string>[] = [];
  for (let i = 0; i < count; i++) {
    const at = headerSize + i * rowSize;
    if (b[at] === 0x2a) continue; // Deleted.
    rows.push(Object.fromEntries(fields.map((f) => [f.name, text(at + f.offset, f.length).trim()])));
  }
  return rows;
}

/** Reads the first entry whose name ends with `suffix`, using the archive's central directory. */
export function unzipEntry(zip: Uint8Array, suffix: string): Uint8Array {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) fail("zip: not a zip archive");
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    const nameLength = v.getUint16(at + 28, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    if (name.endsWith(suffix)) {
      const method = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true), local = v.getUint32(at + 42, true);
      const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const data = zip.subarray(from, from + size);
      return method === 0 ? data : method === 8 ? inflateRawSync(data) : fail(`zip: unsupported method ${method}`);
    }
    at += 46 + nameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return fail(`zip: no ${suffix} inside`);
}
