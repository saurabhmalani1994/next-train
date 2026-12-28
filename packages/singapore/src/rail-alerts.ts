import type { LineInfo } from "@train-time/shared";
import { STOP_NAMES } from "../data/stop-names.ts";
import { isRecord, parseSgTime } from "./datamall.ts";
import { LINES, RAIL_STATIONS, railNameByCode, type RailLine } from "./rail-network.ts";

/**
 * Reads LTA's TrainServiceAlerts (API guide 2.11 and Annex C).
 *
 * No message ever hides, clears or replaces anything. A missed disruption is serious, an extra notice is minor.
 * 1. A status other than 1 or 2, or a Status 1 reply that cannot be fully read, is no answer: the caller then
 *    says that disruptions are unknown.
 * 2. Every active segment (one that lists stations) is shown on its lines, as "disrupted".
 * 3. Every message is shown word for word, newest first; only exact duplicates are dropped. A message in LTA's
 *    documented form ("0905hrs : NEL - ...") goes to every line it names. Any other goes to all lines, because
 *    it may describe the affected line in words this code does not know.
 *    Only a notice that is certainly about public buses alone is left out, as if it had not been sent: see isBusNotice.
 * 4. "recovered" needs Status 1, no active segment, and nothing that casts doubt on it: see isRecovered.
 *    Everything else is "disrupted".
 * 5. Status 2 without an active segment on a line we know puts a general notice on every line, whatever
 *    messages there are. A line that is listed without stations while another is down gets it too.
 * 6. Limits far above real use keep the reading time and the reply small. A visible line says when they cut.
 */
export interface RailAlerts {
  forLine(line: RailLine): Pick<LineInfo, "alert" | "alertStatus">;
  /** LTA reports a disruption that could not be fully read or placed. For the operator's log. */
  unclear: boolean;
  /** Notices that start like one about buses but have a word that is not known. They are shown on every line. */
  unknownBusNotices: number;
}

interface Message {
  text: string;
  /** Unix seconds, or undefined when LTA gives no usable time. */
  at: number | undefined;
  lines: ReadonlySet<RailLine>;
}

/** The guide's longest message has 430 characters, and its largest reply four messages and three segments. */
export const ALERT_LIMITS = { messages: 100, messageChars: 5_000, totalChars: 20_000, segments: 50, stationsChars: 1_000, nameChars: 60 };

const CUT = "LTA sent more notices than fit here. Some are shortened or left out.";
const UNPLACED = "LTA reports a train disruption but does not say clearly where.";
const PART_READ = "LTA reports a train disruption. Some of its details could not be read.";
const ALL_LINES: ReadonlySet<RailLine> = new Set(Object.keys(LINES) as RailLine[]);

const field = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Undefined when the reply does not tell whether trains are running. `now` is in Unix seconds. */
export function readRailAlerts(value: unknown, now: number): RailAlerts | undefined {
  if (!isRecord(value)) return undefined;
  const { Status, AffectedSegments, Message } = value;
  const disrupted = Status === 2 || Status === "2";
  if (!disrupted && Status !== 1 && Status !== "1") return undefined;

  const messageRows = rows(Message);
  const segmentRows = rows(AffectedSegments);
  const readable = Array.isArray(Message) && Array.isArray(AffectedSegments)
    && messageRows.length === Message.length && segmentRows.length === AffectedSegments.length
    && messageRows.every((m) => field(m.Content) !== "")
    && segmentRows.every((s) => typeof s.Line === "string" && typeof s.Stations === "string");
  if (!disrupted && !readable) return undefined;

  /** Sentences for the active segments of each line, and those that belong to no line we know. */
  const active = new Map<RailLine, string[]>();
  const general: string[] = [];
  /** Lines that LTA lists without stations: trains are back, but free buses still run. */
  const listed = new Set<RailLine>();
  const segments = new Set<string>();
  let someCut = false;
  for (const row of segmentRows) {
    const code = field(row.Line), stations = field(row.Stations), direction = field(row.Direction);
    if (!stations) {
      for (const line of ALL_LINES) if (LINES[line].aliases.includes(code)) listed.add(line);
      continue;
    }
    if (stations.length > ALERT_LIMITS.stationsChars || code.length > ALERT_LIMITS.nameChars || direction.length > ALERT_LIMITS.nameChars) {
      someCut = true;
      continue;
    }
    const key = [code, stations, direction].join("\n");
    if (segments.has(key)) continue;
    if (segments.size === ALERT_LIMITS.segments) {
      someCut = true;
      break;
    }
    segments.add(key);
    const lines = segmentLines(code, stations);
    const sentence = describe(stations, direction);
    for (const line of lines) active.set(line, [...(active.get(line) ?? []), sentence]);
    if (!lines.size) general.push([code, sentence].filter(Boolean).join(": "));
  }
  const affected = [...active.keys()].flatMap((line) => [`\\b(?:${LINES[line].aliases.join("|")})\\b`, IN_WORDS[line]]);
  const { messages, cut } = readMessages(messageRows, affected.length ? new RegExp(affected.join("|"), "i") : undefined, now);
  if (someCut || cut) general.unshift(CUT);
  if (disrupted && !readable) general.unshift(PART_READ);
  else if (disrupted && !active.size) general.unshift(UNPLACED);

  return {
    unclear: general.length > 0,
    unknownBusNotices: messages.filter((m) => BUS_START.test(m.text)).length,
    forLine(line) {
      const own = messages.filter((m) => m.lines.has(line));
      const uncertain = disrupted && listed.has(line) && !active.has(line) ? [UNPLACED] : [];
      const parts = [...new Set([...general, ...uncertain, ...(active.get(line) ?? []), ...own.map((m) => m.text)])];
      if (!parts.length) return {};
      const recovered = !disrupted && !general.length && !active.has(line) && isRecovered(line, own);
      return { alert: parts.join("\n"), alertStatus: recovered ? "recovered" : "disrupted" };
    },
  };
}

const rows = (value: unknown) => (Array.isArray(value) ? value : [value]).filter(isRecord);

/** A message dated further ahead than this counts as undated. */
const MAX_AHEAD_SECONDS = 600;

/**
 * Newest first, without exact duplicates. A message without a usable time counts as the newest.
 * When there are too many, those that match `first` are kept, then the newest, and undated ones last. They are
 * picked by comparing LTA's dates as text, so that only the few that are kept have to be read in full.
 */
function readMessages(messageRows: Record<string, unknown>[], first: RegExp | undefined, now: number): { messages: Message[]; cut: boolean } {
  const latest = new Date((now + MAX_AHEAD_SECONDS + 8 * 3600) * 1000).toISOString();
  const end = latest.slice(0, 10) + latest.slice(11, 19);
  /** Best first, each text once. `date` is the latest of its copies, or "" once any copy has no usable date. */
  const kept: { rank: string; date: string; text: string }[] = [];
  const texts = new Set<string>();
  let cut = false;
  for (const row of messageRows) {
    const text = field(row.Content), sent = field(row.CreatedDate);
    if (!text || isBusNotice(text)) continue;
    const sortable = /^\d{4}-\d\d-\d\d[T ]\d\d:/.test(sent) ? sent.slice(0, 10) + sent.slice(11) : "";
    let date = sortable.slice(0, 18) <= end ? sortable : "";
    const urgent = first?.test(text) ? "1" : "0";
    if (kept.length === ALERT_LIMITS.messages && urgent + date <= kept.at(-1)!.rank && (cut || !texts.has(text))) {
      cut = true;
      continue;
    }
    if (texts.has(text)) {
      const at = kept.findIndex((k) => k.text === text), other = kept[at]!.date;
      if (other === date) continue;
      date = other && date && (other > date ? other : date);
      kept.splice(at, 1);
    }
    const rank = urgent + date;
    let from = 0, to = kept.length;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (kept[middle]!.rank >= rank) from = middle + 1;
      else to = middle;
    }
    kept.splice(from, 0, { rank, date, text });
    texts.add(text);
    if (kept.length > ALERT_LIMITS.messages) {
      texts.delete(kept.pop()!.text);
      cut = true;
    }
  }

  const messages: Message[] = [];
  let left = ALERT_LIMITS.totalChars;
  for (const { date, text: full } of kept) {
    if (left <= 0) {
      cut = true;
      break;
    }
    const size = Math.min(ALERT_LIMITS.messageChars, left);
    const short = full.length > size;
    const text = short ? `${full.slice(0, size)}…` : full;
    left -= text.length;
    cut ||= short;
    const at = parseSgTime(`${date.slice(0, 10)}T${date.slice(10)}`);
    // The part that was cut could name another line.
    messages.push({ text, at, lines: short ? ALL_LINES : linesOf(text) });
  }
  const time = (m: Message) => m.at ?? Infinity;
  return { messages: messages.sort((a, b) => (time(a) === time(b) ? 0 : time(b) - time(a))), cut };
}

/**
 * LTA also sends diversions of public buses as train alerts. Seen on 28 December 2026, but not in the guide:
 * "28/12/2026 09:08-Bus services 170 and 170X have been diverted from Woodlands Road to ply along ...".
 * True only if every part of the text is known to be about buses and roads. One unknown word, or a place
 * that is not a road, is enough to show it on every line: hiding a train disruption is far worse.
 */
function isBusNotice(text: string): boolean {
  const start = BUS_START.exec(text)?.[0];
  if (start === undefined || text.length > 2_000 || TRAIN_WORDS.test(text) || SECOND_NOTICE.test(text)) return false;
  const rest = text.slice(start.length).replaceAll("&amp;", "&").replace(/\bBS \d{5}\b/g, " ").replace(DATE_OR_TIME, " ")
    .replace(ROAD, (road, name: string, kind: string) => (isRoad(road, name.trim(), kind) ? " " : road)).replace(/\b\d{1,3}[A-Za-z]{0,2}\b/g, " ");
  return /^[A-Za-z ,.:;&()]*$/.test(rest) && (rest.match(/[A-Za-z]+/g) ?? []).every((w) => BUS_WORDS.has(w.toLowerCase()));
}
const BUS_START = /^\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}\s*[-–—]\s*bus services?\s+[A-Z]{0,3}\d{1,3}[A-Z]{0,2}\b/i;
/** "Woodlands Centre Road", "Woodlands Avenue 3", "Woodlands Checkpoint", "the Woodlands Direction". A name alone could be a station. */
const ROAD = /\b((?:[A-Z][a-z]+ ){1,4})(Road|Rd|Avenue|Ave|Street|St|Drive|Dr|Crescent|Cres|Way|Walk|Lane|Link|Boulevard|Blvd|Highway|Parkway|Expressway|Checkpoint|Direction)\b(?: \d{1,2}\b)?/g;
/** "Farrer Road" and "Tuas Crescent" are stations too, so they do not count as roads. */
const ROAD_STATIONS = RAIL_STATIONS.map((s) => s.name).filter((name) => name.replace(ROAD, "") === "");
/** Words of the names of stops and stations, so that "Services Halted Woodlands Road" is not a road. Made when first needed. */
let placeWords: ReadonlySet<string> | undefined;
function isRoad(road: string, name: string, kind: string): boolean {
  if (kind === "Direction") return RAIL_STATIONS.some((s) => s.name === name);
  placeWords ??= new Set([STOP_NAMES, ...RAIL_STATIONS.map((s) => s.name)].flatMap((names) => names.match(/[A-Z][a-z]+/g) ?? []));
  return !ROAD_STATIONS.some((station) => road.includes(station)) && name.split(" ").every((word) => placeWords!.has(word));
}
/** A time before a colon starts another notice, as in "1012hrs: ...". The first notice has a dash after its time. */
const SECOND_NOTICE = /(?:\d ?hrs?|\d[:.]\d{2} ?(?:am|pm)?)\s*:/i;
const DATE_OR_TIME = /\b(?:\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2}[:.]\d{2} ?(?:am|pm)?|\d{4} ?hrs?)\b/gi;
const BUS_WORDS = new Set(("have has been are is was were will be diverted from to ply along via and in on at of a an the due heavy traffic congestion road works "
  + "roadworks closure event entering bus buses route stop stops skip skipped until temporarily").split(" "));
/** Never in a bus notice, also not as part of a road's name or in capitals. */
const TRAIN_WORDS = new RegExp([
  "train|mrt|lrt|rail|metro|track|platform|station|\\bstns?\\b|\\blines?\\b|disrupt|fault|\\bfree\\b|shuttle|bridg|replac",
  "\\bnot?\\b|\\bclosed\\b|delay|signal|power|breakdown|suspen|between|\\bfire\\b|\\bextra\\b",
  "north\\W{0,3}south|east\\W{0,3}west|north\\W{0,3}east|circle|downtown",
].join("|"), "i");

/** The guide's all-clear, for one line or for all, with nothing after it but its free bus sentences. */
const FREE_BUS = String.raw`(?:\s+Free bus (?:rides?|shuttles?)(?: (?:is|are))?(?: still)? available(?: at designated(?: bus)? stops| island-?wide)(?: towards [\w' -]{3,30} station)?\.|\s+Free bus rides? island-?wide (?:has|have) ceased\.)*`;
const ALL_CLEAR = new RegExp(String.raw`^\d{4}\s?hrs\s*:\s*(?:([A-Z]{2,5})\s*-\s*Train service resumes?|All train services? resumes?)\.${FREE_BUS}$`);
/** Codes for a whole line. An all-clear for a branch or a loop says nothing about the rest. */
const WHOLE_LINE: Record<RailLine, readonly string[]> = {
  NSL: ["NSL"], EWL: ["EWL"], NEL: ["NEL"], CCL: ["CCL"], DTL: ["DTL"], TEL: ["TEL"], BPL: ["BPL"], SLRT: ["STL", "SLRT"], PLRT: ["PTL", "PLRT"],
};

/** One part of a message in LTA's documented form. A message can have several: "0930hrs: DTL - ... 0930hrs: EWL - ...". */
const PART = /\b\d{4}\s?hrs\s*:/g;
const CODED_PART = /\b\d{4}\s?hrs\s*:\s*([A-Z]{2,5})\s*[-–]/g;

/** The lines whose codes lead the parts of a message, or undefined when it is not in the documented form. */
function leadingCodes(text: string): string[] | undefined {
  if (!/^(?:Test\s*:\s*)?\d{4}\s?hrs\s*:/i.test(text)) return undefined;
  const codes = [...text.matchAll(CODED_PART)].map((m) => m[1]!);
  const known = codes.every((code) => [...ALL_LINES].some((line) => LINES[line].aliases.includes(code)));
  return known && codes.length === text.match(PART)?.length ? codes : undefined;
}

/**
 * Whether the messages about a line leave no doubt that it is back. Any message that may be about only a branch
 * or a loop, or is not in the documented form, leaves doubt: nothing says that this part is back too.
 * Otherwise the last all-clear must be newer than every other message. LTA listing the line without stations is
 * not enough: messages do not say whether that covers them. So step 5 of the guide's first scenario, where
 * trains are back but the all-clear is still to come, stays "disrupted".
 */
function isRecovered(line: RailLine, messages: readonly Message[]): boolean {
  let lastClear = -Infinity;
  const others: Message[] = [];
  for (const m of messages) {
    const clear = ALL_CLEAR.exec(m.text);
    if (clear && (clear[1] === undefined || WHOLE_LINE[line].includes(clear[1]))) lastClear = Math.max(lastClear, m.at ?? -Infinity);
    else others.push(m);
  }
  if (!others.every((m) => isAboutWholeLine(line, m.text))) return false;
  return lastClear > -Infinity && others.every((m) => m.at !== undefined && m.at < lastClear);
}

function isAboutWholeLine(line: RailLine, text: string): boolean {
  if (!leadingCodes(text)?.some((code) => WHOLE_LINE[line].includes(code))) return false;
  const branchCode = LINES[line].aliases.some((a) => !WHOLE_LINE[line].includes(a) && new RegExp(`\\b${a}\\b`).test(text));
  return !branchCode && !/\b(?:branch|extension|loop)\b/i.test(text);
}

/** Codes of lines ("NEL"), stations ("NE9") and what is left of a station code without its number ("NE"). */
const LINE_BY_CODE = new Map<string, RailLine>([
  ...RAIL_STATIONS.flatMap((s) => s.feedCodes.flatMap((c) => [[c.code, c.line], [c.code.replace(/\d+$/, ""), c.line]] as const)),
  ...[...ALL_LINES].flatMap((line) => LINES[line].aliases.map((a) => [a, line] as const)),
]);
const EVERY_LINE = /\ball (?:(?:MRT|LRT|rail|train|and) )*(?:lines?|trains?|services?)\b|\b(?:rail|train|MRT) network\b/i;
/** A phone number after "Tel" is not the Thomson-East Coast Line. */
const PHONE = /\bTel\b[\s.:]*\+?\d/gi;

/** Lines in words, only to choose which messages to keep when there are too many. So it can be generous. */
const IN_WORDS: Record<RailLine, string> = {
  NSL: "north[ /–-]{0,3}south|NSEW", EWL: "east[ /–-]{0,3}west|NSEW|changi", NEL: "north[ /–-]{0,3}east", CCL: "circle", DTL: "downtown",
  TEL: "thomson|east[ /–-]{0,3}coast", BPL: "bukit panjang|LRT", SLRT: "seng ?kang|LRT", PLRT: "punggol|LRT",
};

function linesOf(message: string): ReadonlySet<RailLine> {
  if (!leadingCodes(message) || EVERY_LINE.test(message)) return ALL_LINES;
  const lines = new Set<RailLine>();
  for (const code of message.replace(PHONE, "").match(/\b[A-Z]{2,5}\d{0,2}\b/g) ?? []) {
    const line = LINE_BY_CODE.get(code);
    if (line) lines.add(line);
  }
  const text = message.toLowerCase().replace(/\s*[-–/]\s*|\s+/g, " ");
  const has = (...words: string[]) => words.some((w) => text.includes(w));
  if (has("north south", "nsewl")) lines.add("NSL");
  if (has("east west", "nsewl", "changi extension", "changi airport branch", "changi branch")) lines.add("EWL");
  if (has("north east")) lines.add("NEL");
  if (has("circle") && text.replaceAll("gul circle", "").includes("circle")) lines.add("CCL");
  if (/\bdowntown\b[^.]{0,40}\blines?\b/.test(text)) lines.add("DTL");
  if (has("thomson east", "thomson line", "east coast")) lines.add("TEL");
  if (/\blrt\b/.test(text)) {
    const loops: [RailLine, boolean][] = [["BPL", has("bukit panjang")], ["SLRT", has("sengkang", "seng kang")], ["PLRT", has("punggol")]];
    const named = loops.some(([, there]) => there);
    for (const [line, there] of loops) if (there || !named) lines.add(line);
  }
  return lines;
}

/** The lines of a segment: by its code, and by its station codes in case the two disagree or one is new. */
function segmentLines(code: string, stations: string): Set<RailLine> {
  const own = LINE_BY_CODE.get(code);
  // "NS1|EW24" is one interchange. Its other line counts only when the segment does not say which line it is.
  const codes = own ? stationCodes(stations) : stations.split(/[,;|]/).map((c) => c.trim());
  return new Set([own, ...codes.map((c) => LINE_BY_CODE.get(c))].filter((line) => line !== undefined));
}

const stationCodes = (stations: string) => stations.split(/[,;]/).map((c) => c.split("|")[0]!.trim()).filter(Boolean);

function describe(stations: string, direction: string): string {
  const names = stationCodes(stations).map((c) => railNameByCode(c) ?? c);
  const where = names.length > 1 ? `between ${names[0]} and ${names.at(-1)}` : `at ${names[0] ?? stations}`;
  const towards = !direction ? "" : /^both$/i.test(direction) ? " in both directions" : ` towards ${direction}`;
  return `Train service disrupted ${where}${towards}.`;
}
