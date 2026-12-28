import { BAY_AREA_ATTRIBUTION } from "../src/attribution.ts";
import type { BayAreaSystem } from "../src/timetable.ts";

const SOURCES: Record<BayAreaSystem, string> = {
  bart: "[BART's schedule files](https://www.bart.gov/schedules/developers/gtfs), under its [developer licence](https://www.bart.gov/dla)",
  caltrain: "the Peninsula Corridor Joint Powers Board's [GTFS file](https://www.caltrain.com/developer-resources), under its developer licence",
  muni: "[SFMTA's GTFS file](https://www.sfmta.com/reports/gtfs-transit-data), under its licence, which SFMTA can withdraw. Do not commit these files",
};

/** Stands beside the files wherever they are published. */
export const notice = (system: BayAreaSystem) => `# Notice for the files in this folder

Made by \`packages/bayarea/scripts\` from ${SOURCES[system]}.
They are rearranged and shortened, and some names are changed for display.

${BAY_AREA_ATTRIBUTION[system].text}
`;
