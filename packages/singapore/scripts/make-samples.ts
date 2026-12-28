/**
 * Writes five samples in test/fixtures: `node packages/singapore/scripts/make-samples.ts`.
 * All times, positions, crowding and disruptions are made up. The fields, the codes and the odd cases are those of LTA's
 * API User Guide 6.11: blank and untracked buses, stations out of order, a misspelt name, and messages that say several things.
 */
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** When the samples are read, in the tests. The web app's browser check and the Worker's tests repeat these times. */
export const SAMPLE_TIMES = { bus83139: "2026-12-28T09:20:00", bus20251: "2026-12-28T17:05:00", crowd: "2026-12-28T08:45:00" };

const DAY = "2026-12-28";
/** Earlier than the time of every test that reads them. */
const ALERT_DAY = "2026-12-21";
const SERVICE = "http://datamall2.mytransport.sg/ltaodataservice/";

interface Bus {
  from: string;
  to: string;
  at: string;
  /** Where the bus is. Left out when it is not tracked: LTA then gives its planned time, and still a load. */
  place?: [lat: string, lon: string];
  load?: "SEA" | "SDA" | "LSD";
  type?: "SD" | "DD" | "BD";
}

/** LTA fills the places of buses that do not exist with blanks. */
const NO_BUS = {
  OriginCode: "", DestinationCode: "", EstimatedArrival: "", Monitored: 0, Latitude: "", Longitude: "", VisitNumber: "", Load: "", Feature: "", Type: "",
};
const nextBus = (bus: Bus | undefined) => (bus ? {
  OriginCode: bus.from, DestinationCode: bus.to, EstimatedArrival: `${DAY}T${bus.at}+08:00`, Monitored: bus.place ? 1 : 0,
  Latitude: bus.place?.[0] ?? "0.0", Longitude: bus.place?.[1] ?? "0.0", VisitNumber: "1", Load: bus.load ?? "SEA", Feature: "WAB", Type: bus.type ?? "SD",
} : NO_BUS);
const buses = (BusStopCode: string, services: [number: string, operator: string, ...Bus[]][]) => ({
  "odata.metadata": "https://datamall2.mytransport.sg/ltaodataservice/v3/BusArrival",
  BusStopCode,
  Services: services.map(([ServiceNo, Operator, ...next]) => ({ ServiceNo, Operator, NextBus: nextBus(next[0]), NextBus2: nextBus(next[1]), NextBus3: nextBus(next[2]) })),
});

interface Segment { Line: string; Direction: string; Stations: string; FreePublicBus: string; FreeMRTShuttle: string; MRTShuttleDirection: string }
/** `help` are the stations with free buses and shuttle trains. */
const segment = (Line: string, Direction: string, Stations: string, help = "", MRTShuttleDirection = help && Direction): Segment =>
  ({ Line, Direction, Stations, FreePublicBus: help, FreeMRTShuttle: help, MRTShuttleDirection });
const message = (time: string, Content: string) => ({ Content, CreatedDate: `${ALERT_DAY} ${time}` });
const alerts = (Status: 1 | 2, AffectedSegments: Segment[], ...Message: object[]) => ({ value: { Status, AffectedSegments, Message } });

// Scenario one: one line has a fault, gets slower, and recovers. Its messages have a space before the colon.
const PART = "NE7,NE8,NE9,NE10,NE11,NE12";
const slower = (minutes: number) => `NEL - Additional travelling time of ${minutes} minutes between Little India and Serangoon stations towards Punggol station due to a signal fault.`;
const FREE = "Free bus rides available at designated stops towards Punggol station.";
const first = message("10:12:08", `1012hrs : ${slower(10)}`);
const second = message("10:31:44", `1031hrs : ${slower(25)} ${FREE}`);
const back = message("10:49:20", `1049hrs : NEL - Train service resumes. ${FREE}`);

// Scenario two: three lines at once. A message covers all of them, one of which can have an earlier time.
const SHUTTLES = "EW24|NS1,EW23,EW21|CC22;NS17|CC15,NS16,NS13;EW8|CC9,EW4;NS1|EW24,BP1|NS4";
const island = (Line: string, Direction: string, Stations: string): Segment =>
  ({ Line, Direction, Stations, FreePublicBus: "Free bus service island-wide", FreeMRTShuttle: SHUTTLES, MRTShuttleDirection: "Both" });
const DTL = "DTL - No train service between Bugis and Ubi stations in both direction due to power fault.";
const EWL = "EWL - Additional travelling time of 15 minutes between Clementi and Boon Lay stations due to a train fault at Jurong East station.";
const NSL = "NSL - No train service between Ang Mo Kio and Marsiling stations towards Jurong East station due to a track fault.";
const AT_STOPS = "Free bus rides are available at designated bus stops.";
const down = [island("DTL", "Both", "DT14,DT15,DT16,DT17,DT18,DT19,DT20,DT21,DT22,DT23,DT24,DT25,DT26,DT27"),
  island("EWL", "Both", "EW23,EW24,EW25,EW26,EW27"), island("NSL", "Jurong East", "NS16,NS15,NS14,NS13,NS11,NS10,NS9,NS8")];
const four = [
  message("19:36:15", `1936hrs: ${DTL} 1936hrs: ${EWL} 1936hrs: ${NSL} Free bus rides are available island-wide.`),
  message("19:33:52", `1933hrs: ${DTL} 1933hrs: ${EWL} 1933hrs: ${NSL} ${AT_STOPS}`),
  message("19:28:03", `1927hrs: ${EWL} 1910hrs: ${NSL} ${AT_STOPS}`),
  message("19:08:31", `1908hrs: ${NSL} Free bus shuttle are available at designated bus stops.`),
];
const allBack = message("19:52:26", "1952hrs: All train service resume. Free bus rides are still available island-wide.");

const STATIONS = "BP4 BP12 BP9 BP1 BP13 BP7 BP3 BP10 BP6 BP2 BP11 BP8 BP5".split(" ");

export const SAMPLES: Record<string, object> = {
  "bus-arrival-83139.json": buses("83139", [
    ["15", "GAS",
      { from: "77009", to: "77009", at: "09:22:10", place: ["1.3171305", "103.90733216666667"] },
      { from: "77009", to: "77009", at: "09:31:05", place: ["1.3342018333333333", "103.910427"], load: "SDA" },
      { from: "77009", to: "77009", at: "09:44:50", place: ["1.3512946666666667", "103.9331815"] }],
    ["150", "SBST", { from: "82009", to: "82009", at: "09:38:15" }, { from: "82009", to: "82009", at: "09:58:15" }],
    ["155", "SBST",
      { from: "52009", to: "84009", at: "09:25:40", place: ["1.3190273333333332", "103.8961245"], load: "LSD" },
      { from: "52009", to: "84009", at: "09:36:12", place: ["1.3270148", "103.88530916666667"] },
      { from: "52009", to: "84009", at: "09:52:30", place: ["1.3305526666666667", "103.8590375"] }],
  ]),
  "bus-arrival-20251.json": buses("20251", [
    ["176", "SMRT",
      { from: "10009", to: "45009", at: "17:07:21", place: ["1.3080153333333333", "103.7583905"], type: "DD" },
      { from: "10009", to: "45009", at: "17:18:06", place: ["1.2812475", "103.80214733333333"], load: "SDA", type: "DD" },
      { from: "10009", to: "45009", at: "17:33:40", place: ["1.2741266666666667", "103.8240185"] }],
    ["30", "SBST",
      { from: "84009", to: "22009", at: "17:06:48", place: ["1.3129981666666667", "103.7549013"], type: "DD" },
      { from: "84009", to: "22009", at: "17:14:32", place: ["1.3012745", "103.76833116666667"] },
      { from: "84009", to: "22009", at: "17:29:55", place: ["1.2780631666666667", "103.7991245"], load: "LSD", type: "DD" }],
    ["78", "TTS",
      { from: "29009", to: "29009", at: "17:11:19", place: ["1.3105268333333333", "103.7401275"], type: "BD" },
      { from: "29009", to: "29009", at: "17:35:02", place: ["1.3148015", "103.76610283333334"], type: "DD" }],
  ]),
  "crowd-bpl.json": {
    "odata.metadata": `${SERVICE}$metadata#PcdRealTime`,
    value: STATIONS.map((Station) => ({
      Station, StartTime: `${DAY}T08:40:00+08:00`, EndTime: `${DAY}T08:50:00+08:00`, CrowdLevel: ({ BP1: "h", BP6: "m", BP13: "NA" } as Record<string, string>)[Station] ?? "l",
    })),
  },
  // LTA's sample misspells a station too.
  "train-alerts-nel.json": {
    "odata.metadata": `${SERVICE}$metadata#TrainServicesAlerts`,
    ...alerts(2, [segment("NEL", "HarbourFront", "NE8,NE7,NE6,NE5", "NE8,NE7,NE6,NE5")],
      message("07:42:19", "0742hrs : NEL - Additional travelling time of 15 minutes between Farrer Prak and Clarke Quay stations towards HarbourFront station due to a signal fault.")),
  },
  /** The steps of the two scenarios and the delay in the guide's Annex C. */
  "train-alerts-annex-c.json": {
    "one-1": alerts(2, [segment("NEL", "Punggol", PART)]),
    "one-2": alerts(2, [segment("NEL", "Punggol", PART)], first),
    "one-4": alerts(2, [segment("NEL", "Punggol", PART, PART)], second, first),
    "one-5": alerts(1, [segment("NEL", "Punggol", "", PART)], second, first),
    "one-6": alerts(1, [segment("NEL", "Punggol", "", PART)], back, second, first),
    "one-7": alerts(1, []),
    "many-5": alerts(2, down, ...four),
    "many-6": alerts(2, down.slice(0, 1), message("19:47:39", `1947hrs: ${DTL} 1947hrs: EWL - Train service resumes. 1947hrs: NSL - Train service resumes. Free bus rides are still available island-wide.`), ...four),
    "many-7": alerts(1, [island("", "", "")], allBack),
    "many-8": alerts(1, [], message("20:05:47", "2005hrs: All train service resume. Free bus rides island-wide have ceased."), allBack),
    "delay-1": alerts(1, [], message("13:27:35", "Test : 1326hrs: SWL - Additional travelling time of 10 minutes on Seng Kang West LRT (West Loop).")),
  },
};
/** What the script puts in a file. */
export const written = (sample: object) => `${JSON.stringify(sample, null, 1)}\n`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  for (const [name, sample] of Object.entries(SAMPLES)) writeFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), written(sample));
}
