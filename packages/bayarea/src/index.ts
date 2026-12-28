/** For the browser: published timetables. Live data is in ./live-index.ts, for the Worker. */
export { BAY_AREA_ATTRIBUTION } from "./attribution.ts";
export { createTimetableProvider } from "./providers.ts";
export { httpTimetable, type BayAreaSystem, type LoadTimetable } from "./timetable.ts";
