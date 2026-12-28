import assert from "node:assert/strict";
import { test } from "node:test";
import { readRailAlerts as readAt } from "../src/rail-alerts.ts";
import { LINES, RAIL_STATIONS, type RailLine } from "../src/rail-network.ts";
import { fixture, sgTime } from "./helpers.ts";

const readRailAlerts = (value: unknown) => readAt(value, sgTime("2026-12-27T23:59:00"));
const guide = fixture("train-alerts-annex-c.json");
const ALL = Object.keys(LINES) as RailLine[];
const msg = (time: string, text: string) => ({ Content: `${time}hrs: ${text}`, CreatedDate: `2026-12-27 ${time.slice(0, 2)}:${time.slice(2)}:00` });
const seg = (Line: string, Stations: string, Direction = "Both") => ({ Line, Stations, Direction });
const read = (Message: object[], AffectedSegments: object[] = [], Status: unknown = 1) => readRailAlerts({ Status, AffectedSegments, Message })!;
type Alerts = ReturnType<typeof read>;
const step = (name: string) => readRailAlerts(guide[name].value)!;
const shown = (alerts: Alerts) => ALL.filter((l) => alerts.forLine(l).alert !== undefined);
const status = (alerts: Alerts, line: RailLine) => alerts.forLine(line).alertStatus;

const NEL_FAULT = "NEL - Additional travelling time of 12 minutes between Woodleigh and Farrer Park stations.";
const NEL_SEGMENT = seg("NEL", "NE11,NE10,NE9,NE8", "HarbourFront");
const NEL_SENTENCE = "Train service disrupted between Woodleigh and Farrer Park towards HarbourFront.";

const NEL_OLD = msg("1623", NEL_FAULT);
const NEL_CLEAR = msg("1708", "NEL - Train service resumes.");

test("whatever LTA sends, each message reaches its lines word for word, newest first, after the segments", () => {
  for (const [name, { value }] of Object.entries<{ value: { AffectedSegments: { Line: string; Stations: string }[]; Message: { Content: string }[] } }>(guide)) {
    const alerts = readRailAlerts(value)!;
    for (const line of ALL) {
      const mine = value.Message.map((m) => m.Content).filter((c) => /All train service/.test(c) || LINES[line].aliases.some((a) => c.includes(`${a} -`)));
      const parts = alerts.forLine(line).alert?.split("\n") ?? [];
      const segments = value.AffectedSegments.filter((s) => s.Line === line && s.Stations).length;
      assert.deepEqual(parts.slice(segments), mine, `${name} ${line}`);
      assert.ok(parts.slice(0, segments).every((p) => p.startsWith("Train service disrupted between")), `${name} ${line}`);
    }
  }
});

test("guide scenario 1, step by step", () => {
  const steps: [string, "disrupted" | "recovered" | undefined, number][] = [
    ["one-1", "disrupted", 1], ["one-2", "disrupted", 2], ["one-4", "disrupted", 3],
    ["one-5", "disrupted", 2], // Listed without stations, but no all-clear yet.
    ["one-6", "recovered", 3], ["one-7", undefined, 0],
  ];
  for (const [name, expected, parts] of steps) {
    const { alert, alertStatus } = step(name).forLine("NEL");
    assert.deepEqual([alertStatus, alert?.split("\n").length ?? 0], [expected, parts], name);
    assert.deepEqual(shown(step(name)), expected ? ["NEL"] : [], name);
  }
  assert.equal(step("one-1").forLine("NEL").alert, "Train service disrupted between Little India and Serangoon towards Punggol.");
});

test("guide scenario 2: other lines are down, then everything recovers", () => {
  assert.deepEqual(shown(step("many-5")), ["NSL", "EWL", "DTL"]);
  // EWL and NSL are back in step 6, but Status is still 2.
  for (const line of ["NSL", "EWL", "DTL"] as const) assert.equal(status(step("many-6"), line), "disrupted");
  for (const name of ["many-7", "many-8"]) for (const line of ALL) assert.equal(status(step(name), line), "recovered", `${name} ${line}`);
});

test("guide train delay", () => {
  assert.deepEqual(shown(step("delay-1")), ["SLRT"]);
  assert.equal(status(step("delay-1"), "SLRT"), "disrupted");
});

test("with an active segment no message hides it, or another message", () => {
  for (const text of [
    "NEL - Trains are running normally between Woodleigh and Farrer Park stations.",
    "NEL - Train service towards Punggol resumes.",
    "NEL - Lift service has been restored.",
    "NEL - Train service has progressively returned to normal.",
    "NEL - Lift fault at Woodleigh and Farrer Park stations.",
    "NEL - Train service resumes.",
    "All train service resume.",
  ]) {
    const { alert, alertStatus } = read([msg("1708", text), msg("1623", NEL_FAULT)], [NEL_SEGMENT], 2).forLine("NEL");
    assert.equal(alert, `${NEL_SENTENCE}\n1708hrs: ${text}\n1623hrs: ${NEL_FAULT}`);
    assert.equal(alertStatus, "disrupted");
    assert.equal(status(read([msg("1708", text)], [NEL_SEGMENT]), "NEL"), "disrupted"); // Even with Status 1.
  }
});

test("the segment is described in full, whatever the message covers", () => {
  const cases: [object, string, RailLine, string][] = [
    [seg("NEL", "NE11,NE10,NE9,NE8,NE7,NE6,NE5,NE4,NE3,NE1", "HarbourFront"), NEL_FAULT, "NEL", "Train service disrupted between Woodleigh and HarbourFront towards HarbourFront."],
    [seg("NEL", "NE1,NE3,NE4,NE5,NE6,NE7,NE8,NE9,NE10,NE11"), "NEL - No train service between HarbourFront and Woodleigh.", "NEL", "Train service disrupted between HarbourFront and Woodleigh in both directions."],
    [seg("NEL", "NE11,NE10,NE9,NE8"), NEL_FAULT, "NEL", "Train service disrupted between Woodleigh and Farrer Park in both directions."],
    [seg("TEL", "TE2"), "TEL - Lift works at Woodlands North.", "TEL", "Train service disrupted at Woodlands in both directions."],
    [seg("NEL", "NE11", ""), NEL_FAULT, "NEL", "Train service disrupted at Woodleigh."],
  ];
  for (const [segment, text, line, sentence] of cases) {
    assert.equal(read([msg("1623", text)], [segment], 2).forLine(line).alert, `${sentence}\n1623hrs: ${text}`);
  }
  const two = read([], [NEL_SEGMENT, seg("NEL", "NE17,NE18")], 2).forLine("NEL").alert!;
  assert.deepEqual(two.split("\n"), [NEL_SENTENCE, "Train service disrupted between Punggol and Punggol Coast in both directions."]);
});

test("a message reaches every line it names, also as an alternative", () => {
  const cases: [string, RailLine[]][] = [
    ["NSL - No train service between Bishan and Ang Mo Kio due to a track switch fault. EWL is not affected.", ["NSL", "EWL"]],
    ["NEL - No train service between Woodleigh and Kovan, passengers may use free shuttle buses. NSL and EWL are running normally.", ["NSL", "EWL", "NEL"]],
    ["DTL - No train service. Passengers may use NSL or NEL instead.", ["NSL", "NEL", "DTL"]],
    ["JRL - Fault at one-north.", ALL], // A code we do not know.
    ["BPL - Delay. Use the North-South and East-West Lines.", ["NSL", "EWL", "BPL"]],
    ["BPL - Delay. NSEWL is not affected.", ["NSL", "EWL", "BPL"]],
    ["BPL - Delay. Use the North East Line.", ["NEL", "BPL"]],
    ["BPL - Delay. Use the Circle and Downtown Lines.", ["CCL", "DTL", "BPL"]],
    ["BPL - Delay. Use the Thomson–East Coast Line.", ["TEL", "BPL"]],
    ["NSL - Delay. So is the Bukit Panjang LRT.", ["NSL", "BPL"]],
    ["NEL - Delay. So is the Sengkang-Punggol LRT.", ["NEL", "SLRT", "PLRT"]],
    ["NSL - Delay. LRT services are not affected.", ["NSL", "BPL", "SLRT", "PLRT"]],
    ["EWL - No train service between Gul Circle and Tuas Link.", ["EWL"]],
    ["NEL - No train service between NS9 and NS17.", ["NSL", "NEL"]],
    ["NEL - Delay. Tel: 1800 225 5582.", ["NEL"]],
    ["NEL - Delay. TEL: 1800 225 5582.", ["NEL"]],
    ["NEL - All MRT and LRT lines are delayed by a power fault.", ALL],
    ["NEL - Delay. 1720hrs: EWL - Delay.", ["EWL", "NEL"]],
    ["NEL - Delay. 1720hrs: Changi service is down.", ALL],
    ["NEL – Delay.", ["NEL"]],
    // Not in LTA's form: it may name the affected line in words we do not know, so it goes to every line.
    ["No train service between Woodleigh and Farrer Park stations. DTL is not affected.", ALL],
    ["No train service between Tanah Merah and Changi Airport stations. Passengers may use DTL to Expo.", ALL],
    ["Northeast Line - No train service. NSL is not affected.", ALL],
    ["LRT services at Sengkang and Choa Chu Kang are delayed.", ALL],
    ["Island-wide power failure. All stations closed. NEL shuttle buses available.", ALL],
    ["Delay on the North East Line.", ALL],
    ["NEL is delayed.", ALL],
    ["NE9 - Lift works.", ALL],
    ["Trains are delayed.", ALL],
  ];
  for (const [text, lines] of cases) {
    const alerts = read([msg("1720", text)]);
    assert.deepEqual(shown(alerts), lines, text);
    for (const line of lines) assert.deepEqual(alerts.forLine(line), { alert: `1720hrs: ${text}`, alertStatus: "disrupted" }, text);
  }
});

test("a fault at an interchange stays on the line it names", () => {
  // Little India is also on the DTL, and Serangoon on the CCL.
  assert.deepEqual(shown(step("one-2")), ["NEL"]);
});

test("recovered needs LTA's plain all-clear for the whole line, as the newest message", () => {
  const after = (text: string, line: RailLine = "NEL", fault = NEL_FAULT) => status(read([msg("1730", text), msg("1623", fault)]), line);
  for (const text of [
    "NEL - Train service resumes.",
    "NEL - Train service resumes. Free bus rides available at designated stops towards HarbourFront station.",
    "All train service resume. Free bus rides are still available island-wide.",
    "All train service resume. Free bus rides island-wide have ceased.",
  ]) assert.equal(after(text), "recovered", text);
  for (const text of [
    "NEL - Train service resumes towards HarbourFront.",
    "NEL - Train service towards Punggol resumes.",
    "NEL - Escalator service resumes.",
    "NEL - Free bus service resumes.",
    "NEL - Train service between Woodleigh and Farrer Park resumes.",
    "NEL - Train service resumes. Additional travelling time of 10 minutes.",
    "NEL - Train service resumes. Free bus rides available due to a fault at Kovan.",
    "NEL - Train service will resume at 1830hrs.",
    "NEL - Lift service has been restored.",
    "NEL - Service has progressively returned to normal.",
    "JRL - Train service resumes.", // A line we do not know goes to every line, but clears none.
    "NSL - Train service resumes. 1730hrs: NEL - No train service.",
    "Train service resumes.",
  ]) assert.equal(after(text), "disrupted", text);
  // A branch or loop is not the line, whichever comes first.
  const pairs: [RailLine, string, string][] = [["SLRT", "SEL", "SWL"], ["EWL", "EWL", "CGL"], ["EWL", "CGL", "EWL"], ["PLRT", "PEL", "PWL"], ["SLRT", "SWL", "STL"], ["CCL", "CCL", "CEL"]];
  for (const [line, fault, clear] of pairs) {
    assert.equal(after(`${clear} - Train service resumes.`, line, `${fault} - No train service.`), "disrupted", `${fault} then ${clear}`);
  }
  assert.equal(after("STL - Train service resumes.", "SLRT", "STL - No train service."), "recovered");
  assert.equal(after("All train service resume.", "SLRT", "SEL - No train service."), "disrupted"); // Nothing names the loop.
});

test("an all-clear does not count while LTA reports a disruption elsewhere", () => {
  const clear = [msg("1708", "NEL - Train service resumes.")];
  assert.equal(status(read(clear), "NEL"), "recovered");
  assert.equal(status(read(clear, [seg("DTL", "DT5,DT6")], 2), "NEL"), "disrupted");
  assert.equal(status(read(clear, [seg("JRL", "JS1,JS2")]), "NEL"), "disrupted"); // Status 1, but on a line we cannot place.
});

test("a line that LTA lists without stations still needs an all-clear", () => {
  const back = (Line: string, messages: object[], line: RailLine = "NEL", more: object[] = [], s = 1) => status(read(messages, [seg(Line, ""), ...more], s), line);
  const cases: [string, object[], RailLine, "recovered" | "disrupted"][] = [
    ["NEL", [NEL_OLD], "NEL", "disrupted"], // Step 5 of the guide.
    ["NEL", [msg("1740", "NEL - No train service between Sengkang and Punggol.")], "NEL", "disrupted"],
    ["NEL", [NEL_CLEAR, NEL_OLD], "NEL", "recovered"],
    ["NEL", [msg("1800", NEL_FAULT), NEL_CLEAR, NEL_OLD], "NEL", "disrupted"], // A new fault since the all-clear.
    ["NEL", [NEL_CLEAR, { Content: `1623hrs: ${NEL_FAULT}`, CreatedDate: "" }], "NEL", "disrupted"],
    ["NEL", [msg("1650", "Trains are delayed.")], "NEL", "disrupted"],
    ["EWL", [msg("1700", "CGL - No train service.")], "EWL", "disrupted"],
    ["EWL", [msg("1700", "EWL - No train service on the Changi Airport branch.")], "EWL", "disrupted"],
    ["EWL", [msg("1700", "EWL - No train service.")], "EWL", "disrupted"],
    ["EWL", [msg("1710", "EWL - Train service resumes."), msg("1700", "EWL - No train service.")], "EWL", "recovered"],
    ["CGL", [msg("1700", "EWL - No train service.")], "EWL", "disrupted"], // Only the branch is back.
    ["", [NEL_OLD], "NEL", "disrupted"],
  ];
  for (const [listed, messages, line, expected] of cases) assert.equal(back(listed, messages, line), expected, JSON.stringify([listed, messages]));
  assert.equal(back("NEL", [NEL_OLD], "NEL", [seg("NEL", "NE16,NE17")]), "disrupted");
  assert.equal(back("NEL", [NEL_OLD], "NEL", [seg("DTL", "DT5")], 2), "disrupted");
});

test("an all-clear counts only if every earlier message is about the whole line, in LTA's form", () => {
  const after = (text: string, line: RailLine, code: string = line) => status(read([msg("1730", `${code} - Train service resumes.`), msg("1623", text)]), line);
  assert.equal(after("EWL - No train service.", "EWL"), "recovered");
  assert.equal(after("NEL - No train service. 1623hrs: EWL - No train service.", "EWL"), "recovered");
  for (const text of ["No train service between Tanah Merah and Changi Airport stations.", "EWL - Changi branch closed.", "EWL - No train service. CGL is closed too.", "NSL - No train service. EWL is not affected."]) {
    assert.equal(after(text, "EWL"), "disrupted", text);
  }
  assert.equal(after("SLRT - No trains on the west loop.", "SLRT", "STL"), "disrupted");
  const later = read([msg("1740", "No train service between Woodleigh and Kovan stations. EWL is not affected."), NEL_CLEAR]);
  assert.deepEqual([shown(later), status(later, "NEL")], [ALL, "disrupted"]);
  // The documented form has to start the message.
  assert.deepEqual(shown(read([{ Content: "No trains at Kovan. 1740hrs: DTL - Not affected.", CreatedDate: "" }])), ALL);
});

test("for any mix of segments and messages, everything appears and no affected line is left blank", () => {
  const segments = [NEL_SEGMENT, seg("NEL", "NE1,NE3"), seg("DTL", "DT5,DT17"), seg("CGL", "CG1,CG2"), seg("JRL", "JS1,JS2"), seg("NEL", ""), seg("", "")];
  const messages = [NEL_OLD, NEL_CLEAR, msg("1730", "All train service resume."), msg("1740", "NEL - Lift fault at Woodleigh and Farrer Park stations."),
    msg("1745", "NSL - No train service. EWL is not affected."), msg("1750", "Trains are delayed."), msg("1755", "SWL - Train service resumes."), { Content: NEL_FAULT, CreatedDate: "" }];
  const pick = <T,>(all: T[], bits: number) => all.filter((_, i) => bits & (1 << i));
  for (const Status of [1, 2]) for (let a = 0; a < 1 << segments.length; a++) for (let b = 0; b < 1 << messages.length; b++) {
    const some = pick(segments, a), said = pick(messages, b);
    const alerts = read(said, some, Status);
    const where = `status ${Status}, segments ${a}, messages ${b}`;
    const texts = ALL.map((l) => alerts.forLine(l).alert ?? "");
    for (const m of said) assert.ok(texts.some((t) => t.split("\n").includes(m.Content)), where);
    const active = some.filter((s) => s.Stations);
    for (const [line, codes] of [["NEL", ["NEL"]], ["DTL", ["DTL"]], ["EWL", ["CGL"]]] as [RailLine, string[]][]) {
      const own = active.filter((s) => codes.includes(s.Line)).length;
      const { alert = "", alertStatus } = alerts.forLine(line);
      assert.equal(alert.split("\n").filter((t) => t.startsWith("Train service disrupted")).length, own, where);
      if (own) assert.equal(alertStatus, "disrupted", where);
    }
    if (active.some((s) => s.Line === "JRL")) assert.ok(texts.every((t) => t.includes("JRL: Train service disrupted between JS1 and JS2")), where);
    if (Status === 2) for (const line of ALL) if (alerts.forLine(line).alert) assert.equal(status(alerts, line), "disrupted", where);
    if (Status === 2 && !active.some((s) => s.Line !== "JRL")) assert.ok(alerts.unclear && texts.every((t) => t.includes("LTA reports a train disruption")), where);
  }
});

test("newer or undated faults are not hidden by an all-clear", () => {
  const clear = msg("1708", "NEL - Train service resumes.");
  const newer = read([clear, msg("1800", NEL_FAULT)]).forLine("NEL");
  assert.deepEqual([newer.alertStatus, newer.alert], ["disrupted", `1800hrs: ${NEL_FAULT}\n1708hrs: NEL - Train service resumes.`]);
  for (const CreatedDate of ["", "soon", undefined]) assert.equal(status(read([clear, { Content: NEL_FAULT, CreatedDate }]), "NEL"), "disrupted");
  assert.equal(status(read([clear, { ...msg("1708", NEL_FAULT) }]), "NEL"), "disrupted"); // Same time.
  assert.equal(status(read([{ ...clear, CreatedDate: "" }]), "NEL"), "disrupted");
  const downtown = read([msg("1800", "DTL - Additional travelling time of 5 minutes between Downtown and Bugis."), msg("1700", "DTL - No train service on the whole line.")]);
  assert.equal(downtown.forLine("DTL").alert!.split("\n").length, 2);
});

test("a full day of messages is kept, and identical ones are shown once", () => {
  const day = Array.from({ length: 60 }, (_, i) => msg(`${String(6 + Math.floor(i / 4)).padStart(2, "0")}${["00", "15", "30", "45"][i % 4]}`, NEL_FAULT));
  assert.equal(read(day).forLine("NEL").alert!.split("\n").length, 60);
  assert.equal(read([day[0]!, day[0]!]).forLine("NEL").alert, day[0]!.Content);
});

type Expected = "unknown" | "normal" | "every line" | RailLine[];
/** Status, segments, messages, then: who sees an alert, how NEL's alert starts, and whether the operator is told. */
const CASES: [string, unknown, unknown, unknown, Expected, RegExp | undefined, boolean][] = [
  ["normal", 1, [], [], "normal", undefined, false],
  ["minor delay", 1, [], [NEL_OLD], ["NEL"], /^1623hrs/, false],
  ["numbers as text", "2", [NEL_SEGMENT], [], ["NEL"], /^Train service disrupted between/, false],
  ["recovered, no message", 1, [seg("NEL", "")], [], "normal", undefined, false],
  ["another line down, this one recovered", 2, [seg("NEL", ""), seg("DTL", "DT5,DT6")], [], ["NEL", "DTL"], /^LTA reports a train disruption but[^\n]*$/, false],
  ["another line down, only a branch listed", 2, [seg("CGL", ""), NEL_SEGMENT], [], ["EWL", "NEL"], /^Train service disrupted/, false],
  ["status 2, nothing else", 2, [], [], "every line", /^LTA reports a train disruption but/, true],
  ["status 2, message only", 2, [], [NEL_OLD], "every line", /^LTA reports a train disruption but[^\n]*\n1623hrs/, true],
  ["status 2, lift notice only", 2, [], [msg("1700", "NEL - Lift works at Kovan station.")], "every line", /^LTA reports a train disruption but[^\n]*\n1700hrs/, true],
  ["status 2, all-clear only", 2, [], [NEL_CLEAR], "every line", /^LTA reports a train disruption but/, true],
  ["status 2, line without stations", 2, [seg("NEL", "")], [], "every line", /^LTA reports a train disruption but/, true],
  ["unknown line", 2, [seg("JRL", "JS1,JS2")], [], "every line", /^LTA reports[^\n]*\nJRL: Train service disrupted between JS1 and JS2/, true],
  ["unknown line next to a known one", 2, [NEL_SEGMENT, seg("JRL", "JS1")], [], "every line", /^JRL: [^\n]*\nTrain service disrupted between Woodleigh/, true],
  ["blank line, known stations", 2, [seg("", "NE11,NE10")], [], ["NEL"], /Woodleigh/, false],
  ["one part active, another listed as back", 2, [seg("NEL", ""), NEL_SEGMENT], [], ["NEL"], /^Train service disrupted[^\n]*$/, false],
  ["blank line, interchange", 2, [seg("", "NS1|EW24")], [], ["NSL", "EWL"], undefined, false],
  ["known line, interchange", 2, [seg("NSL", "NS1|EW24")], [], ["NSL"], undefined, false],
  ["line and stations disagree", 2, [seg("NEL", "NS1,NS2")], [], ["NSL", "NEL"], /Jurong East/, false],
  ["renamed field in a segment", 2, [{ Lines: "NEL", Stations: "NE9" }], [], "every line", /^LTA reports a train disruption\. Some/, true],
  ["renamed lists", 2, undefined, undefined, "every line", /^LTA reports a train disruption\. Some/, true],
  ["object instead of a list", 2, NEL_SEGMENT, [], "every line", /Some[^\n]*\nTrain service disrupted between Woodleigh/, true],
  ["message without text", 2, [NEL_SEGMENT], [{ Text: "x" }], "every line", /Some[^\n]*\nTrain service disrupted between Woodleigh/, true],
  ["status 1, renamed lists", 1, undefined, [], "unknown", undefined, true],
  ["status 1, messages missing", 1, [], undefined, "unknown", undefined, true],
  ["status 1, message without text", 1, [], [{ Text: "x" }], "unknown", undefined, true],
  ["status 1, unreadable segment", 1, ["x"], [], "unknown", undefined, true],
  ...[undefined, null, "", "ok", 0, 3, true, [1]].map((s) => [`status ${JSON.stringify(s)}`, s, [NEL_SEGMENT], [NEL_OLD], "unknown", undefined, true] as (typeof CASES)[number]),
];

test("table of cases", () => {
  for (const [name, Status, AffectedSegments, Message, expected, nel, unclear] of CASES) {
    const alerts = readRailAlerts({ Status, AffectedSegments, Message });
    if (expected === "unknown") {
      assert.equal(alerts, undefined, name);
      continue;
    }
    assert.ok(alerts, name);
    assert.deepEqual(shown(alerts), expected === "normal" ? [] : expected === "every line" ? ALL : expected, name);
    for (const line of shown(alerts)) assert.equal(status(alerts, line), "disrupted", name);
    if (nel) assert.match(alerts.forLine("NEL").alert!, nel, name);
    assert.equal(alerts.unclear, unclear, name);
  }
  for (const value of [undefined, null, [], "x", {}]) assert.equal(readRailAlerts(value), undefined);
});

test("LTA's other codes for a line", () => {
  const codes: Record<string, RailLine> = {
    NSL: "NSL", EWL: "EWL", CGL: "EWL", NEL: "NEL", CCL: "CCL", CEL: "CCL", DTL: "DTL", TEL: "TEL", BPL: "BPL", BP: "BPL",
    STL: "SLRT", SLRT: "SLRT", SK: "SLRT", SWL: "SLRT", SEL: "SLRT", PTL: "PLRT", PLRT: "PLRT", PG: "PLRT", PWL: "PLRT", PEL: "PLRT",
  };
  for (const [code, line] of Object.entries(codes)) {
    assert.deepEqual(shown(read([], [seg(code, "XX1")], 2)), [line], code);
    assert.deepEqual(shown(read([msg("0900", `${code} - Delay.`)])), [line], code);
  }
});

test("limits far above real use keep reading fast, and a visible line on every line says when they cut", () => {
  const CUT = "LTA sent more notices than fit here. Some are shortened or left out.";
  const fill = (unit: string, size = 200_000) => `x${unit.repeat(size / unit.length)}x`;
  const units = ["a", " ", "NEL no service ", "downtown ", "all MRT ", "all train and ", "Tel ", "Tel . : ", "- ", "circle ", "1700hrs:", "1700hrs: NEL - ", "Free bus rides are available island-wide. "];
  const many = <T,>(n: number, item: (i: number) => T) => Array.from({ length: n }, (_, i) => item(i));
  const cases: [string, object[], object[], boolean][] = [
    ...units.flatMap((u): [string, object[], object[], boolean][] => [
      [`long ${u}`, [msg("1700", fill(u))], [], true],
      [`long tail ${u}`, [msg("1700", `NEL - Train service resumes.${fill(u)}`)], [], true],
      [`many ${u}`, many(300, (i) => msg("1700", `NEL - ${i}${fill(u, 3000)}`)), [], true],
    ]),
    ["copies", many(12_000, () => msg("1700", "EWL - Train service resumes.")), [], false],
    ["messages", many(12_000, (i) => msg("1700", `EWL - Delay ${i}.`)), [], true],
    ["100 messages", many(100, (i) => msg("1700", `EWL - Delay ${i}.`)), [], false],
    ["101 messages", many(101, (i) => msg("1700", `EWL - Delay ${i}.`)), [], true],
    ["5,000 characters", [{ Content: "x".repeat(5000), CreatedDate: "" }], [], false],
    ["5,001 characters", [{ Content: "x".repeat(5001), CreatedDate: "" }], [], true],
    ["20,000 in all", many(4, (i) => ({ Content: String(i).repeat(5000), CreatedDate: "" })), [], false],
    ["over 20,000 in all", many(5, (i) => ({ Content: String(i).repeat(4500), CreatedDate: "" })), [], true],
    ["one more after 20,000", many(5, (i) => ({ Content: String(i).repeat(5000), CreatedDate: "" })), [], true],
    ["segment copies", [], many(12_000, () => seg("NEL", "NE1,NE3")), false],
    ["50 segments", [], many(50, (i) => seg("NEL", `NE1,NE${i}`)), false],
    ["51 segments", [], many(51, (i) => seg("NEL", `NE1,NE${i}`)), true],
    ["long stations", [], [seg("NEL", "NE1,".repeat(300))], true],
    ["long direction", [], [seg("NEL", "NE1", "x".repeat(61))], true],
    ["long line", [], [seg("N".repeat(61), "NE1")], true],
  ];
  for (const [name, Message, AffectedSegments, cut] of cases) {
    const start = performance.now();
    const alerts = readRailAlerts({ Status: 1, Message, AffectedSegments })!;
    const texts = ALL.map((l) => alerts.forLine(l).alert ?? "");
    const ms = performance.now() - start;
    assert.ok(ms < 500, `${name} took ${Math.round(ms)} ms`);
    assert.ok(texts.every((t) => t.length < 30_000), name);
    assert.deepEqual([texts.every((t) => t.split("\n").includes(CUT)), alerts.unclear], [cut, cut], name);
    if (cut) assert.ok(ALL.every((l) => status(alerts, l) === "disrupted"), name);
  }
  // The newest are kept, and the end that was cut off may have named any line.
  const newest = read([msg("1000", `NEL - ${"a".repeat(4990)}`), ...many(5, (i) => msg(`110${i}`, `NEL - ${"b".repeat(4900)}`))]).forLine("NEL").alert!;
  assert.ok(newest.split("\n")[1]!.startsWith("1104hrs") && !newest.includes("1000hrs"));
  assert.ok(read([msg("1000", `NEL - ${"a".repeat(6000)} EWL - No service.`)]).forLine("EWL").alert!.endsWith("a…"));
});

test("when messages are cut, those about an active segment stay, then the newest, and undated or future ones go first", () => {
  const many = (n: number, prefix: string, time = "1800") => Array.from({ length: n }, (_, i) => msg(time, `${prefix} ${i}.`));
  const old = msg("0600", "NEL - No train service.");
  const dates = ["", "2026/12/27 10:00:00", "2026-12-28 09:00:00", "2099-01-01T00:00:00+08:00"];
  const unsure = dates.map((CreatedDate, i) => ({ Content: `EWL - Unsure ${i}.`, CreatedDate }));
  for (const flip of [false, true]) {
    const order = (list: object[]) => (flip ? list.toReversed() : list);
    const urgent = read(order([...many(150, "EWL - Delay"), ...unsure, old]), [NEL_SEGMENT], 2);
    assert.ok(urgent.forLine("NEL").alert!.endsWith(old.Content));
    assert.ok(!read(order([...many(150, "EWL - Delay"), old]), [seg("DTL", "DT5")], 2).forLine("NEL").alert!.includes(old.Content));
    const newest = read(order([...many(60, "EWL - Old", "0700"), ...many(98, "EWL - New"), ...unsure])).forLine("EWL").alert!;
    assert.deepEqual([newest.match(/New/g)!.length, newest.match(/Old/g)!.length, newest.includes("Unsure")], [98, 2, false]);
    const cut = (list: object[]) => read(order(list)).forLine("NEL").alert?.includes("LTA sent more") ?? false;
    const hundred = Array.from({ length: 100 }, (_, i) => msg(`10${10 + (i % 50)}`, `EWL - Delay ${i}.`));
    assert.deepEqual([cut(hundred), cut([...hundred, ...hundred]), cut([...hundred, msg("0900", "EWL - Delay.")])], [false, false, true]);
    const few = read(order([...unsure, ...many(97, "EWL - New")])).forLine("EWL").alert!;
    assert.equal(few.match(/Unsure/g)!.length, 3);
    // Also when the line is named only in words.
    const words: [string, string, RailLine][] = [
      ["NS1,NS2", "North-South Line", "NSL"], ["EW1,EW2", "East West Line", "EWL"], ["NE9,NE8", "North East Line", "NEL"], ["CC2,CC3", "Circle Line", "CCL"],
      ["DT2,DT3", "Downtown Line", "DTL"], ["TE1,TE2", "Thomson–East Coast Line", "TEL"], ["TE1,TE2", "East Coast stretch", "TEL"], ["CG1,CG2", "Changi branch", "EWL"],
      ["NS1,NS2", "North/South Line", "NSL"], ["NS1,NS2", "NSEW Lines", "NSL"], ["EW1,EW2", "NSEW Lines", "EWL"], ["BP2,BP3", "LRT", "BPL"], ["SW1,SW2", "LRT", "SLRT"], ["PE1,PE2", "LRT", "PLRT"], ["BP2,BP3", "Bukit Panjang LRT", "BPL"], ["SW1,SW2", "Sengkang LRT", "SLRT"], ["PE1,PE2", "Punggol LRT", "PLRT"],
    ];
    for (const [stations, name, line] of words) {
      const text = msg("0600", `No service on the ${name}.`);
      const kept = (segment: object) => read(order([...many(150, "Lift works"), text]), [segment], 2).forLine(line).alert!.includes(text.Content);
      assert.deepEqual([kept(seg("", stations)), kept(seg("JRL", "JS1"))], [true, false], name);
    }
    // The limit on the total length keeps the same ones.
    const long = read(order([...Array.from({ length: 5 }, (_, i) => msg("1800", `EWL - ${i}${"x".repeat(4900)}`)), old]), [NEL_SEGMENT], 2);
    assert.ok(long.forLine("NEL").alert!.endsWith(old.Content));
  }
});

test("a future date counts as no date", () => {
  assert.equal(read([NEL_CLEAR, { Content: "NEL - Undated.", CreatedDate: "" }]).forLine("NEL").alert!.split("\n")[0], "NEL - Undated.");
  const at = (CreatedDate: string) => status(read([{ ...NEL_CLEAR, CreatedDate }, NEL_OLD]), "NEL");
  assert.equal(at("2026-12-28 00:08:00"), "recovered"); // Clocks can differ a little.
  assert.equal(at("2026-12-28T00:08:00+08:00"), "recovered");
  assert.equal(at("2026-12-28 00:10:00"), "disrupted");
  const copies = [{ ...NEL_OLD, CreatedDate: "" }, NEL_CLEAR, NEL_OLD];
  for (const list of [copies, copies.toReversed()]) assert.equal(status(read(list), "NEL"), "disrupted");
});

test("a repeated message counts from its newest time", () => {
  const again = [{ ...NEL_OLD, CreatedDate: "2026-12-27 18:00:00" }, NEL_CLEAR, NEL_OLD];
  for (const list of [again, again.toReversed()]) {
    const { alert, alertStatus } = read(list).forLine("NEL");
    assert.deepEqual([alert, alertStatus], [`${NEL_OLD.Content}\n${NEL_CLEAR.Content}`, "disrupted"]);
  }
});

const BUS_NOTICE: string = fixture("train-alert-bus-notice.json").Content;
const sent = (Content: string, CreatedDate = "2026-12-27 17:20:00") => ({ Content, CreatedDate });
const busNotice = (rest: string) => sent(`27/12/2026 09:08-${rest}`);

test("a notice that is only about public buses is not a train alert", () => {
  assert.ok(BUS_NOTICE.includes(" & "));
  for (const text of [
    BUS_NOTICE,
    BUS_NOTICE.replace("&", "&amp;"), // The form of the raw reply is not known.
    "27/12/2026 09:08-Bus service 170 is diverted.",
    "27/12/2026 09:08 - Bus Services 12, 12e & 63M will skip 2 bus stops.",
    "27/12/2026 09:08-Bus service 170 is diverted from 28/12/2026 10:00 until 1800hrs, and from 7.30 pm to 9:15pm, via Kranji Walk and Tampines Lane.",
    "7/1/2027 9:08 – BUS SERVICES NR7 and 851e are diverted along Upper Thomson Road and East Coast Parkway. (BS 53019)",
    "27/12/2026 09:08-Bus services 24, 27 and 53 will skip a stop due to an event, and 3 stops along Changi Road, Punggol Field Avenue 2 and Sengkang East Way, due to road closure.",
  ]) {
    const only = read([sent(text)]);
    assert.deepEqual([shown(only), only.unclear], [[], false], text);
    // It does not hide a train message, or stand in the way of an all-clear.
    assert.deepEqual(read([sent(text), NEL_OLD]).forLine("NEL"), read([NEL_OLD]).forLine("NEL"));
    assert.equal(status(read([sent(text, ""), NEL_CLEAR, NEL_OLD]), "NEL"), "recovered");
    assert.ok(read([sent(text)], [NEL_SEGMENT], 2).forLine("NEL").alert === NEL_SENTENCE);
  }
});

test("a bus notice that could be about trains goes to every line", () => {
  assert.equal(read([sent(BUS_NOTICE), busNotice("Bus service 170 is cut."), busNotice("Bus service 171 is cut."), NEL_OLD]).unknownBusNotices, 2);
  assert.equal(read([sent(BUS_NOTICE), NEL_OLD]).unknownBusNotices, 0);
  const start = "Bus services 170 and 170X are diverted";
  const every = (text: string) => assert.deepEqual(shown(read([sent(text)])), ALL, text);
  for (const text of [
    "Bus services 170 and 170X are running extra trips between Woodlands and Yishun, as there is no service between Woodlands and Yishun.",
    "Bus services 170 and 170X will call at all stops between Kranji and Woodlands due to a signalling problem.",
    "Bus services 170 and 170X have been deployed to Kranji due to an electrical problem.",
    "Bus services 170 and 170X are extended to Yishun. Please expect 20 more minutes to Yishun.",
    "Bus services 170 and 170X run as replacement buses.", "Bus services 170 and 170X run at no charge.", "Bus services 170 and 170X are complimentary.",
    ...["NS and EW services are due.", "NE services stop.", "NS-9.", "NS9.", "TE 31.", "NSL.", "CG.", "STC.", "M.R.T.", "M R T.", "Trian.", "Tra\u00adins.", "Tra\u200bins.", "\uff34\uff52\uff41\uff49\uff4e.",
      "North&#8209;South.", "North&ndash;South.", "stop\nstop.", "It's.", "Closed.", "From 1700.", "Closure of service in the Jurong East Direction.", "Services in the Marina Bay Direction will stop.", "Closure at Woodlands Interchange.", "Kranji will close.", "Kranji Will Close.", "Kranji Close.",
      "Services Halted Kranji Direction.", "Services Unavailable Jurong East Direction.", "Nsl Halted Woodlands Direction.", "Ccl Down Marina Bay Direction.", "Red Route Down Woodlands Direction.", "Major Incident Woodlands Way.",
      "Nsl Halted Woodlands Road.", "Due to closure in the Red Direction.", "Due to closure in the Kranji Yishun Direction.", "Fire Woodlands Road.", "Extra Woodlands Road.", "No Service At Kranji.",
      // In the name of a road, or in capitals.
      "No Service Along Woodlands Road.", "Not Along Kranji Road.", "Station Closed Woodlands Road.", "Closed Woodlands Road.", "Delay Woodlands Road.", "Signal Woodlands Road.", "Power Woodlands Road.", "Breakdown Woodlands Road.",
      "Suspended Woodlands Road.", "Between Woodlands Road.", "Train Woodlands Road.", "Mrt Woodlands Road.", "Lrt Woodlands Road.", "Rail Woodlands Road.", "Metro Woodlands Road.", "Track Woodlands Road.", "Platform Woodlands Road.",
      "Station Woodlands Road.", "Stn Woodlands Road.", "Line Woodlands Road.", "Disruption Woodlands Road.", "Fault Woodlands Road.", "Free Woodlands Road.", "Shuttle Woodlands Road.", "Bridging Woodlands Road.",
      "Replacement Woodlands Road.", "North South Woodlands Road.", "East West Woodlands Road.", "Northeast Woodlands Road.", "Circle Woodlands Road.", "Downtown Woodlands Road.",
      // A second notice, in any form.
      "1012hrs: Closure in the Jurong East Direction.", "1012hrs: Kranji Close.", "Due to an accident.",
      "1012hrs: Services stop.", "1012hrs: Service closure until 1800hrs.", "1012hrs: Services stop at Dhoby Ghaut Interchange until 7.30 pm.", "1012hrs: Closure from Kranji Interchange to Yishun Interchange.",
      ...["1012hrs: ", "1012 hrs : ", "1012HRS: ", "10:12: ", "10:12 : ", "10.12am: ", "7.30 pm: ", "28/12/2026 10:12: "].map((at) => `${at}Closure until 1800hrs.`),
      ...["28/12/2026 10:12 ", "28/12/2026 10:12-", "28-12-2026 10:12: ", "28/12/2026-", "10.12am: ", "10:12 : ", "1012hrs - ", "1012hrs: ", "1012H: ", "\n1012: "].flatMap((at) => [`${at}Kranji to Yishun: no service.`, `${at}Kranji to Yishun: closed.`]),
    ].map((more) => `${start}. ${more}`),
    "Free buses 170 and 170X run.", "Bus services are diverted.", "Bus services at Woodlands 170 are diverted.", "All services 170 are diverted.", "Woodlands: Bus services 170 are diverted.",
    `${start}.${" ".repeat(2000)}`.concat("."),
  ]) every(`27/12/2026 09:08-${text}`);
  for (const text of [`${start}.`, `0908hrs: ${start}.`, `09:08-${start}.`, `27/12/2026-${start}.`, `Update: 27/12/2026 09:08-${start}.`, "Kranji shut 27/12/2026 09:08-Bus service 170 is diverted.", "Nsl 27/12/2026 09:08-Bus service 170 is diverted."]) every(text);
  // A station's name alone, for every station.
  for (const { name } of RAIL_STATIONS) every(`27/12/2026 09:08-${start} at ${name}.`);
});

test("the date form of the bus notices is not trusted for trains", () => {
  assert.deepEqual(shown(read([busNotice("NEL - No train service.")])), ALL);
  assert.equal(status(read([sent("27/12/2026 17:20-NEL - Train service resumes."), NEL_OLD]), "NEL"), "disrupted");
});

test("with status 2 a bus notice does not explain the disruption away", () => {
  const alerts = read([sent(BUS_NOTICE)], [], 2);
  assert.equal(alerts.unclear, true);
  for (const line of ALL) assert.deepEqual(alerts.forLine(line), { alert: "LTA reports a train disruption but does not say clearly where.", alertStatus: "disrupted" });
});

test("bus notices do not use up the limits, whatever their number and length", () => {
  const notices = Array.from({ length: 5000 }, (_, i) => busNotice(`Bus service ${i % 1000} is diverted. Bus stops skipped: BS ${10_000 + i}.`));
  const start = performance.now();
  for (const list of [[...notices, NEL_OLD], [NEL_OLD, ...notices]]) {
    const alerts = read(list);
    assert.deepEqual([shown(alerts), alerts.forLine("NEL").alert, alerts.unclear], [["NEL"], NEL_OLD.Content, false]);
  }
  const ms = performance.now() - start;
  assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
  const tricky = ["1234 ", "1/1/2026 10:10", "north ", "9 "].map((unit) => busNotice(`Bus service 170 ${unit.repeat(200_000 / unit.length)}`));
  for (const one of tricky) {
    const from = performance.now();
    read([one]);
    assert.ok(performance.now() - from < 500, one.Content.slice(17, 45));
  }
});
