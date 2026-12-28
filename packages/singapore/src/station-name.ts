import { STOP_NAMES } from "../data/stop-names.ts";
import { railStation } from "./rail-network.ts";

/**
 * Name of a bus stop or station, for ProviderContext.stationName in the Worker. It searches one sorted
 * string, so nothing is parsed at start-up and the 560 KB stations file is not needed.
 */
export function stationName(id: string): string | undefined {
  const code = /^sgbus:(\d{5})$/.exec(id)?.[1];
  if (!code) return railStation(id)?.name;
  // Each line is a five-digit code and then the name. Binary search over the lines.
  let low = 0, high = STOP_NAMES.length;
  while (low < high) {
    const start = STOP_NAMES.lastIndexOf("\n", ((low + high) >> 1) - 1) + 1;
    const end = STOP_NAMES.indexOf("\n", start);
    const found = STOP_NAMES.slice(start, start + 5);
    if (found === code) return STOP_NAMES.slice(start + 5, end);
    if (found < code) low = end + 1;
    else high = start;
  }
  return undefined;
}
