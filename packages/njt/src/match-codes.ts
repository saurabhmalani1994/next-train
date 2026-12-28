/** Matches the API's official station list to the timetable's stations by name, to replace station-codes.ts. */
import { isObject } from "./timetable.ts";

const plain = (name: string) => name.toLowerCase().replace(/&/g, "and").replace(/\b(station|terminal|rail)\b/g, "").replace(/[^a-z0-9]/g, "");

export interface MatchedCodes {
  /** Code by stop_id. */
  codes: Record<string, string>;
  /** To be matched by hand: no official name is the same, or several are. */
  unmatched: string[];
}

export function matchCodes(list: unknown, stations: readonly { id: string; name: string }[]): MatchedCodes {
  const official = new Map<string, string[]>();
  for (const item of Array.isArray(list) ? list.filter(isObject) : []) {
    const [code, name] = [item.STATION_2CHAR, item.STATIONNAME].map((x) => (typeof x === "string" ? x.trim() : ""));
    if (/^[A-Z0-9]{2}$/.test(code) && plain(name)) official.set(plain(name), [...(official.get(plain(name)) ?? []), code]);
  }
  const codes: Record<string, string> = {};
  const unmatched: string[] = [];
  for (const { id, name } of stations) {
    const found = official.get(plain(name)) ?? [];
    if (found.length === 1) codes[id.replace(/^njt:/, "")] = found[0];
    else unmatched.push(id);
  }
  return { codes, unmatched };
}
