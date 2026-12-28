/**
 * Whether what `build:njt` made is whole and current, for whoever is about to ship it. A build that was cut short,
 * copied in part or left over from long ago must not reach riders.
 */
import { readdirSync, readFileSync } from "node:fs";

interface StationRow {
  id: string;
  system: string;
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Why the NJ Transit data in this data package cannot be shipped, or undefined if it can. `now` is in milliseconds. */
export function builtNjtProblem(data: string, now = Date.now()): string | undefined {
  const json = (path: string) => {
    let text: string;
    try {
      text = readFileSync(`${data}/${path}`, "utf8");
    } catch {
      throw new Error(`${path} is missing`);
    }
    try {
      const value: unknown = JSON.parse(text);
      if (object(value)) return value;
    } catch {
      // Reported below.
    }
    throw new Error(`${path} is damaged`);
  };
  try {
    const stations = (path: string) => {
      const list = json(path).stations;
      if (!Array.isArray(list)) throw new Error(`${path} is damaged`);
      return list as StationRow[];
    };
    const all = stations("dist-built/stations.json");
    const rail = all.filter((s) => s.system === "njt");
    if (!rail.length) throw new Error("dist-built/stations.json has no NJ Transit stations");
    const committed = stations("dist-data/stations.json");
    if (JSON.stringify(all.filter((s) => s.system !== "njt")) !== JSON.stringify(committed)) {
      throw new Error("dist-built is older than the committed stations");
    }
    const index = json("dist-built/njt/index.json");
    const { build, dates, lastDate } = index;
    if (typeof build !== "string" || !object(dates) || !Object.keys(dates).length || !/^\d{8}$/.test(String(lastDate))
      || !Array.isArray(index.routes) || !Array.isArray(index.destinations)) {
      throw new Error("dist-built/njt/index.json is incomplete");
    }
    // The other way round: a list that lost rows would leave timetables no station names.
    const listed = new Set(rail.map((s) => `${s.id.slice("njt:".length)}.json`));
    let files: string[] = [];
    try {
      files = readdirSync(`${data}/dist-built/njt/stations`);
    } catch {
      // Each station's file is reported as missing below.
    }
    const unlisted = files.filter((name) => !listed.has(name));
    if (unlisted.length) throw new Error(`dist-built/stations.json lacks ${unlisted.length} stations that have a timetable, such as ${unlisted[0]}`);
    for (const s of rail) {
      const path = `dist-built/njt/stations/${s.id.slice("njt:".length)}.json`;
      const file = json(path);
      if (file.build !== build) throw new Error(`${path} is from another build than index.json`);
      if (file.stationId !== s.id || !object(file.services)) throw new Error(`${path} is not ${s.id}'s timetable`);
    }
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now).replaceAll("-", "");
    if (String(lastDate) < today) throw new Error(`the timetable ended on ${String(lastDate)}`);
  } catch (error) {
    return (error as Error).message;
  }
}
