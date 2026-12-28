/**
 * Two files for the Android app beside each timetable. `newest.json` is small and says what the timetable has;
 * `whole.json` is all of it, from one build. The web app reads the other files and never asks for these.
 */
import { createHash } from "node:crypto";
import type { Station } from "@train-time/shared";
import { summaryOf, textsOf } from "../src/summary.ts";

export const WHOLE = "whole.json";
export const NEWEST = "newest.json";

/** The Android app makes the same hash of the copy it holds. */
const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** `read` gives a file of the system's folder, `list` is the station list that it belongs to. */
export function appFiles(system: string, read: (name: string) => unknown, list: Station[]): Record<string, string> {
  const stations = list.filter((s) => s.system === system);
  const files = Object.fromEntries(stations.map((s) => s.id.slice(system.length + 1)).map((id) => [id, read(`stations/${id}.json`)]));
  const parts = { system, index: read("index.json") as Parameters<typeof textsOf>[0]["index"], stations, files };
  const texts = textsOf(parts);
  return {
    [NEWEST]: JSON.stringify(summaryOf(parts, hash(texts.stations), hash(texts.rest), Object.fromEntries(Object.entries(texts.services).map(([n, text]) => [n, hash(text)])))),
    [WHOLE]: JSON.stringify({ version: 1, ...parts }),
  };
}
