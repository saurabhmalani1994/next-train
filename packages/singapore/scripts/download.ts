/**
 * Rebuilds the station files from LTA open data. No key is needed. With an account key it also fills in the
 * services at each bus stop. Any problem throws and leaves the current files as they were.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { StationsFile } from "@train-time/shared";
import { isUsableKey } from "../src/datamall.ts";
import { LICENCE_URL } from "../src/attribution.ts"; // Not index.ts: it loads the files this script repairs.
import { buildBus, buildRail, busStopNames, LIMITS, stopNamesModule, unzipEntry, validate } from "./build.ts";

const EXITS = "d_b39d3a0871985372d7e1637193335da5"; // LTA MRT Station Exit
const STOPS = "d_3f172c6feb3f4f92a2f47d93eed2908a"; // LTA Bus Stop
const DATAMALL = "https://datamall.lta.gov.sg";
const ROUTES = "https://datamall2.mytransport.sg/ltaodataservice/BusRoutes";
const PAGE = 500;
/** About 26,000 rows are expected, which is 52 pages. */
const MAX_PAGES = 150;
const MIN_ROUTE_ROWS = 22_000;

export interface RefreshOptions {
  fetch: typeof fetch;
  dir: string;
  accountKey?: string | undefined;
  /** Skip the comparison with the current files, after checking that a reported change is real. */
  acceptChanges?: boolean;
  now?: Date;
  limits?: typeof LIMITS;
  minRouteRows?: number;
}

export async function refresh(options: RefreshOptions): Promise<string> {
  const { dir, acceptChanges = false, now = new Date(), limits = LIMITS, minRouteRows = MIN_ROUTE_ROWS } = options;
  const request = options.fetch;
  const key = options.accountKey?.trim();
  if (key && !isUsableKey(key)) throw new Error("LTA_ACCOUNT_KEY contains characters that no key has. Copy it again.");

  const [exits, stops, zip, routes] = await Promise.all([
    openData(request, EXITS), openData(request, STOPS), busStopZip(request), key ? busRoutes(request, key, minRouteRows) : undefined,
  ]);
  const file: StationsFile = {
    version: 1,
    generatedAt: now.toISOString(),
    stations: [...buildRail(exits), ...buildBus(stops, busStopNames(unzipEntry(zip, ".dbf")), routes)],
  };
  const current = join(dir, "stations-sg.json");
  const previous = !acceptChanges && existsSync(current) ? JSON.parse(readFileSync(current, "utf8")) as StationsFile : undefined;
  validate(file, previous, limits);

  const json = JSON.stringify(file);
  replaceAll(dir, {
    "stations-sg.json": json,
    "stop-names.ts": stopNamesModule(file.stations),
    "NOTICE.md": notice(now, routes !== undefined),
  });
  const rail = file.stations.filter((s) => s.system === "sgrail").length;
  return `${rail} rail stations, ${file.stations.length - rail} bus stops${routes ? "" : " (without services: LTA_ACCOUNT_KEY is not set)"}\n` +
    `${Buffer.byteLength(json)} bytes, ${gzipSync(json, { level: 9 }).length} gzipped`;
}

async function get(request: typeof fetch, url: string, init: RequestInit = {}): Promise<Response> {
  // Signed links carry tokens in the query, so errors show the address without it.
  const address = url.split("?")[0];
  let response: Response;
  try {
    response = await request(url, { ...init, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error(`No usable answer from ${address}`);
  }
  if (!response.ok) throw new Error(`${response.status} from ${address}`);
  return response;
}

async function openData(request: typeof fetch, id: string): Promise<string> {
  const reply = parse(await (await get(request, `https://api-open.data.gov.sg/v1/public/api/datasets/${id}/poll-download`)).text(), "data.gov.sg") as { data?: { url?: string } } | null;
  if (!reply?.data?.url) throw new Error(`data.gov.sg gave no download link for ${id}`);
  return (await get(request, reply.data.url)).text();
}

/** The engine's own error quotes the text, which could hold the key or a signed link. */
function parse(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}: the answer is not JSON`);
  }
}

/** The file name carries its month, so the current link is read from the page. */
async function busStopZip(request: typeof fetch): Promise<Uint8Array> {
  const page = await (await get(request, `${DATAMALL}/content/datamall/en/static-data.html`)).text();
  const path = /\/content\/dam\/datamall\/datasets\/Geospatial\/BusStopLocation[^"/]*\.zip/.exec(page)?.[0];
  if (!path) throw new Error("No bus stop download found on the DataMall static data page");
  return new Uint8Array(await (await get(request, DATAMALL + encodeURI(path))).arrayBuffer());
}

/** Not tested live: needs an account key. */
async function busRoutes(request: typeof fetch, key: string, minRows: number): Promise<Map<string, Set<string>>> {
  const routes = new Map<string, Set<string>>();
  const pages = new Set<string>();
  let total = 0;
  let ended = false;
  for (let page = 0; ; page++) {
    if (page === MAX_PAGES) throw new Error(`Bus routes did not end after ${MAX_PAGES} pages`);
    // A redirect would send the key to another address, so it is an error.
    const response = await get(request, `${ROUTES}?$skip=${total}`, { headers: { AccountKey: key, accept: "application/json" }, redirect: "error" });
    const text = await response.text();
    if (pages.has(text)) throw new Error("Bus routes returned the same page twice");
    pages.add(text);
    const rows = (parse(text, "Bus routes") as { value?: unknown } | null)?.value;
    if (!Array.isArray(rows)) throw new Error("Bus routes: unexpected reply");
    // Only an empty page is the end. A short page may be a list that was cut off.
    if (!rows.length) break;
    if (ended) throw new Error("Bus routes: more rows after a short page");
    for (const row of rows as ({ ServiceNo?: unknown; BusStopCode?: unknown } | null)[]) {
      const { ServiceNo: service, BusStopCode: stop } = row ?? {};
      if (typeof service !== "string" || !service.trim() || typeof stop !== "string" || !stop.trim()) throw new Error("Bus routes: a row has no service or stop");
      routes.set(stop, (routes.get(stop) ?? new Set()).add(service.trim()));
    }
    total += rows.length;
    ended = rows.length < PAGE;
  }
  if (total < minRows) throw new Error(`Implausibly few bus route rows: ${total}, expected at least ${minRows}`);
  return routes;
}

/** Replaces every file, or none: if a step fails, the earlier contents are put back. */
export function replaceAll(dir: string, files: Record<string, string>): void {
  const names = Object.keys(files);
  const path = (name: string) => join(dir, name);
  const before = names.map((name) => [name, existsSync(path(name)) ? readFileSync(path(name)) : undefined] as const);
  try {
    for (const name of names) writeFileSync(`${path(name)}.tmp`, files[name]!);
    for (const name of names) renameSync(`${path(name)}.tmp`, path(name));
  } catch (error) {
    for (const [name, contents] of before) {
      try {
        if (contents) writeFileSync(path(name), contents);
        else rmSync(path(name), { force: true });
      } catch { /* Keep restoring the others; the first error is reported. */ }
    }
    throw error;
  } finally {
    for (const name of names) rmSync(`${path(name)}.tmp`, { force: true, recursive: true });
  }
}

/** The notice the licence asks for, one line per dataset. */
export function notice(now: Date, withRoutes: boolean): string {
  const today = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Singapore" }).format(now);
  const copied = "28 December 2026"; // When the code list and the message were copied into this repo, Singapore date.
  const sources: [string, string, string][] = [
    ["LTA MRT Station Exit", today, "data.gov.sg"],
    ["LTA Bus Stop", today, "data.gov.sg"],
    ["Bus Stop Location", today, "LTA DataMall"],
    ...(withRoutes ? [["Bus Routes", today, "LTA DataMall"] as [string, string, string]] : []),
    ["Train Station Codes and Chinese Names", copied, "LTA DataMall"],
    ["Train Service Alerts (one message, a test fixture)", copied, "LTA DataMall"],
  ];
  return `<!-- Generated by scripts/refresh.ts. Do not edit. -->\n# Data notice\n\nThis covers the files in this folder, \`src/rail-network.ts\` and \`test/fixtures\`.\n\n` +
    sources.map(([name, date, source]) => `- Contains information from ${name} accessed on ${date} from ${source} which is made available ` +
      `under the terms of the [Singapore Open Data Licence version 1.0](${LICENCE_URL}).`).join("\n") +
    `\n\nThe data has been combined and shortened. LTA does not endorse this project.\n`;
}
