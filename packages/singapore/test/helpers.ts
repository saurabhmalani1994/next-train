import { readFileSync } from "node:fs";
import type { ProviderContext, Station, StationId, System } from "@train-time/shared";

export const fixtureBytes = (name: string) => new Uint8Array(readFileSync(new URL(`fixtures/${name}`, import.meta.url)));
export const fixtureText = (name: string) => new TextDecoder().decode(fixtureBytes(name));
export const fixture = (name: string) => JSON.parse(fixtureText(name));

export const sgTime = (iso: string) => Date.parse(`${iso}+08:00`) / 1000;

export const station = (id: string): Station =>
  ({ id: id as StationId, system: id.split(":")[0] as System, name: id, lat: 1.3, lon: 103.8, routes: [] });

export interface Call { url: URL; init: RequestInit }
type Answer = Response | Error | object | string;

/** A fetch that never touches the network. `answer` gets the endpoint, e.g. "PCDRealTime". */
export function fakeContext(now: number, answer: (endpoint: string, url: URL) => Answer, names: Record<string, string> = {}) {
  const calls: Call[] = [];
  const ctx: ProviderContext = {
    now,
    stationName: (id) => names[id],
    fetch: function (this: unknown, input: unknown, init: RequestInit = {}) {
      // Workers and browsers throw "Illegal invocation" here.
      if (this !== undefined && this !== globalThis) return Promise.reject(new TypeError("Illegal invocation"));
      const url = new URL(String(input));
      calls.push({ url, init });
      const reply = answer(url.pathname.replace("/ltaodataservice/", ""), url);
      if (reply instanceof Error) return Promise.reject(reply);
      if (reply instanceof Response) return Promise.resolve(reply);
      return Promise.resolve(new Response(typeof reply === "string" ? reply : JSON.stringify(reply)));
    } as typeof fetch,
  };
  return { ctx, calls };
}
