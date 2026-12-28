import type { ProviderContext, Station, StationResult } from "@train-time/shared";
import type { LoadTimetable } from "../src/index.ts";

/** Unix seconds from an ISO time with an offset. */
export const at = (iso: string) => Date.parse(iso) / 1000;

export const station = (id: string, name = "Test"): Station =>
  ({ id: `njt:${id}`, system: "njt", name, lat: 40.7, lon: -74, routes: [] });
export const NY = station("105", "New York Penn Station");
export const NEWARK = station("107", "Newark Penn Station");

export const noFetch: typeof fetch = async () => { throw new Error("the network must not be used"); };
export const ctx = (now: number, fetch = noFetch, client?: string): ProviderContext =>
  ({ fetch, now, stationName: () => undefined, ...(client === undefined ? {} : { client }) });

export const ok = (r: StationResult) => {
  if (r.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r;
};

type Row = [number, number, number, string];
/** Route 0 is MNBN, 1 is NJCLL. Service 1 runs on the given dates. */
export function files(rows: Record<string, Row[]>, dates: string[], more: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {
    "index.json": {
      version: 1, build: "a", generatedAt: "2026-01-01T00:00:00Z", timezone: "America/New_York",
      firstDate: dates[0], lastDate: dates.at(-1), maxTime: 97_980,
      routes: [{ shortName: "MNBN", name: "x", color: "FFD411", textColor: "000000" }, { shortName: "NJCLL", name: "y" }],
      destinations: ["Suffern", "Long Branch"],
      dates: Object.fromEntries(dates.map((d) => [d, [1]])),
      ...more,
    },
  };
  for (const [id, list] of Object.entries(rows)) {
    out[`stations/${id}.json`] = { version: 1, build: "a", stationId: `njt:${id}`, services: { 1: list } };
  }
  return out;
}

export function loader(from: Record<string, unknown>) {
  const calls: { path: string; reload: boolean }[] = [];
  const load: LoadTimetable = async (path, _ctx, { reload }) => {
    calls.push({ path, reload });
    const value = from[path];
    if (value instanceof Error) throw value;
    return structuredClone(value);
  };
  return { load, calls };
}
