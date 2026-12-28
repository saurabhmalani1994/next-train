/**
 * Compares this package's assumptions with the real API, using the owner's own key.
 *   npm run check-live -w @train-time/njt -- --contact-real-api NY
 * Only for a real key: every made-up login counts as a failed one at NJ Transit.
 * Asks for the username and password, so they do not end up in the shell history, and stores nothing.
 */
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { existsSync, readFileSync } from "node:fs";
import { parseBoard } from "./board.ts";
import { matchCodes } from "./match-codes.ts";
import { createRailData } from "./rail-data.ts";
import { STATION_CODES } from "./station-codes.ts";
import { isObject } from "./timetable.ts";

/** Upstream text must not be able to control the terminal. */
const show = (x: unknown) => JSON.stringify(x, null, 1)?.replace(/[^\x20-\x7e\n]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const REAL = "--contact-real-api";
if (!process.argv.includes(REAL)) {
  console.error(`This logs in to NJ Transit's real API. If you have your own key and mean to, add ${REAL}. Never try a made-up login.`);
  process.exit(1);
}
if (!process.stdin.isTTY) {
  console.error("Run this in a terminal: piped input could show the password.");
  process.exit(1);
}
console.log("This uses one of the account's few logins today and four requests.\nIt may also end the token the live service is using, which then has to log in again. Press Ctrl+C to stop.");
let hidden = false;
const output = new Writable({ write(chunk, _encoding, done) { if (!hidden) process.stdout.write(chunk); done(); } });
const terminal = createInterface({ input: process.stdin, output, terminal: true });
const username = (await terminal.question("Username: ")).trim();
const asked = terminal.question("Password (not shown): ");
hidden = true;
const password = await asked;
terminal.close();
console.log();

const code = (process.argv.slice(2).find((x) => x !== REAL) ?? "NY").toUpperCase();
const now = Math.floor(Date.now() / 1000);
const ctx = { fetch, now, stationName: () => undefined };
let logins = 0;
const store = { get: async () => undefined, put: async () => {}, callsToday: async () => 0, reserve: async () => logins++ === 0, loginFetch: fetch };
// Waits longer than the live service does, to see how long NJ Transit takes.
const api = createRailData({ username, password, store, dailyLogins: 1, timeoutMs: 30_000 });

try {
  const list = await api.call("getStationList", "list", {}, ctx, (x) => x);
  const official = new Map((Array.isArray(list) ? list : []).filter(isObject).map((s) => [String(s.STATION_2CHAR).trim(), s.STATIONNAME]));
  console.log("Our codes missing from the official list:", show(Object.values(STATION_CODES).filter((c) => !official.has(c))));
  console.log("Compare these names by eye:", show(Object.entries(STATION_CODES).map(([id, c]) => [id, c, official.get(c)].join(" "))));

  // To replace station-codes.ts by the official list.
  const file = ["dist-built", "dist-data"].map((folder) => new URL(`../../data/${folder}/stations.json`, import.meta.url)).find((url) => existsSync(url));
  if (!file) throw new Error("Build the timetable first: npm run build:njt -w @train-time/data");
  const stations = (JSON.parse(readFileSync(file, "utf8")).stations as { id: string; name: string; system: string }[]).filter((s) => s.system === "njt");
  const { codes, unmatched } = matchCodes(list, stations);
  console.log("Lines for station-codes.ts:", show(codes));
  console.log("To be matched by hand:", show(unmatched));
  console.log("Different from ours:", show(Object.keys(codes).filter((id) => codes[id] !== STATION_CODES[id])));

  const seconds: number[] = [];
  let board: unknown;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    board = await api.call("getTrainSchedule19Rec", code, { station: code, line: "" }, ctx, (x) => x);
    seconds.push(Math.round((performance.now() - start) / 100) / 10);
  }
  console.log(`Seconds for each board: ${seconds.join(", ")}. The live service gives up after 4: if these come near it, see the README.`);
  const items = isObject(board) && Array.isArray(board.ITEMS) ? board.ITEMS.filter(isObject) : [];
  for (const field of ["LINECODE", "LINEABBREVIATION", "LINE", "STATUS", "SEC_LATE", "TRACK", "DESTINATION", "SCHED_DEP_DATE", "TRAIN_ID", "INLINEMSG"]) {
    console.log(field, show([...new Set(items.map((item) => item[field]))]));
  }
  console.log("Read as:", show(parseBoard(board, code, now)));
} catch (error) {
  console.error("Failed:", error instanceof Error ? show(error.message) : "unknown");
  process.exitCode = 1;
}
