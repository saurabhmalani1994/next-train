/** File name (e.g. "stops.txt") to contents. */
export type GtfsFiles = Record<string, string>;

export function file(files: GtfsFiles, name: string): string {
  const text = files[name];
  if (!text) throw new Error(`GTFS feed has no ${name}, or it is empty`);
  return text;
}

export const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
