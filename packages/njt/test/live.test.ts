import assert from "node:assert/strict";
import test from "node:test";
import { createNjtLiveProvider } from "../src/live.ts";
import { parseBoard } from "../src/board.ts";
import { mayBeSameLine } from "../src/lines.ts";
import { parseFeedTime } from "../src/time.ts";
import type { Station } from "@train-time/shared";
import { at, ctx, files, loader, NEWARK, NY, ok, station } from "./helpers.ts";
import { H, HOBOKEN, item, liveOnly, memory, NOON, server, setup, sources, split, TIMETABLE, type Reply } from "./live-helpers.ts";

test("live board: delay, track, line, clean destination, order", async () => {
  const { get } = setup(() => [
    item({ SEC_LATE: "2400" }),
    item({ TRAIN_ID: "32", SCHED_DEP_DATE: "05-Jan-2026 01:00:00 PM", LINECODE: "NC", TRACK: " ", DESTINATION: "Long Branch", SEC_LATE: "-60" }),
  ]);
  assert.deepEqual(liveOnly(await get(NOON)), [
    { route: "NJCL", color: "03A3DF", textColor: "000000", destination: "Long Branch", departsAt: NOON + H, source: "live" },
    { route: "NEC", color: "DD3439", textColor: "000000", destination: "New York", track: "4", departsAt: NOON + 1800 + 2400, source: "live" },
  ]);
});

test("a late train stays as long as the board lists it, as overdue at its predicted time, and goes when the board drops it", async () => {
  // Like a real train that was 42 minutes late and on the board throughout.
  const { get } = setup((_, n) => (n < 3 ? [item({ TRAIN_ID: "78", STATUS: "Delayed", SEC_LATE: "120", SCHED_DEP_DATE: "05-Jan-2026 11:16:00 AM" }), item()] : [item()]));
  for (const t of [0, 60]) {
    const [first, second] = liveOnly(await get(NOON + t));
    assert.deepEqual([first.departsAt, first.overdue, second.departsAt, second.overdue], [NOON - 42 * 60, true, NOON + 1800, undefined]);
  }
  assert.deepEqual(liveOnly(await get(NOON + 120)).map((d) => d.overdue), [undefined]);
});

test("only a cancelled or departed train goes once its time has passed", async () => {
  const past = { SCHED_DEP_DATE: "05-Jan-2026 11:50:00 AM" };
  const board = [item({ ...past, TRAIN_ID: "1", STATUS: "CANCELLED" }), item({ ...past, TRAIN_ID: "2", STATUS: "Departed", LINECODE: "NC" }), item()];
  assert.deepEqual(liveOnly(await setup(() => board).get(NOON)).map((d) => d.departsAt), [NOON + 1800]);
});

test("a delay is believed up to twelve hours", async () => {
  const at11 = "05-Jan-2026 01:00:00 AM";
  const times = async (seconds: number) => liveOnly(await setup(() => [item({ SEC_LATE: String(seconds), SCHED_DEP_DATE: at11 }), item({ TRAIN_ID: "5" })]).get(NOON)).map((d) => d.departsAt - NOON);
  assert.deepEqual(await times(12 * H), [1800, H]);
  assert.deepEqual(await times(12 * H + 1), [1800]);
});

test("two late trains due together stay two, and a cancelled one never replaces a running one", async () => {
  const early = { SCHED_DEP_DATE: "05-Jan-2026 12:10:00 PM" };
  const late = liveOnly(await setup(() => [item({ ...early, TRAIN_ID: "1", SEC_LATE: "1200", TRACK: "1" }), item({ TRAIN_ID: "2", TRACK: "2" })]).get(NOON));
  assert.deepEqual(late.map((d) => [d.departsAt - NOON, d.track]), [[1800, "1"], [1800, "2"]]);
  const mixed = split(liveOnly(await setup(() => [item({ TRAIN_ID: "1", STATUS: "CANCELLED" }), item({ ...early, TRAIN_ID: "2", SEC_LATE: "1200" })]).get(NOON)));
  assert.deepEqual(mixed, { runs: [1800], cancelled: [1800] });
});

test("status words seen on real boards", async () => {
  const one = async (over: Record<string, unknown>) => liveOnly(await setup(() => [item(over)]).get(NOON))[0];
  for (const STATUS of ["", " ", "BOARDING", "All Aboard", "ALL ABOARD", "Delayed", null]) {
    const d = await one({ STATUS });
    assert.deepEqual([d.departsAt, d.cancelled, d.overdue], [NOON + 1800, undefined, undefined], String(STATUS));
  }
  assert.equal((await one({ STATUS: "CANCELLED" })).cancelled, true);
  // "in N Min" wins when it disagrees with the delay, and does not blur it when they agree.
  assert.equal((await one({ STATUS: "in 45 Min", SEC_LATE: "0" })).departsAt, NOON + 45 * 60);
  assert.equal((await one({ STATUS: "in 31 Min", SEC_LATE: "90" })).departsAt, NOON + 1890);
  assert.equal((await one({ STATUS: "in 30 Min", SEC_LATE: "1800" })).departsAt, NOON + 1800);
  assert.equal((await one({ STATUS: "in 5 Min" })).departsAt, NOON + 1800, "never before its scheduled time");
});

test("a board whose trains are all long gone has stopped being updated", async () => {
  const old = Array.from({ length: 6 }, (_, i) => item({ TRAIN_ID: String(i + 1), SCHED_DEP_DATE: `05-Jan-2026 11:3${i}:00 AM` }));
  const { get, problems } = setup(() => old);
  assert.deepEqual([sources(await get(NOON)), problems], [["scheduled"], ["malformed"]]);
});

test("Amtrak and SEPTA are left out; an unknown line is shown as the feed names it", async () => {
  const board = [item({ LINECODE: "AM", TRAIN_ID: "1" }), item({ LINE: "Amtrak", LINECODE: "", TRAIN_ID: "2" }), item({ LINECODE: "SP", TRAIN_ID: "3" }),
    item({ LINE: "SEPTA", LINECODE: "", TRAIN_ID: "4" }), item({ LINECODE: "ZZ", LINEABBREVIATION: "NEW1" })];
  assert.deepEqual(liveOnly(await setup(() => board).get(NOON)).map((d) => d.route), ["NEW1"]);
});

test("tracks: shown as given, left out when they may be wrong", async () => {
  const track = async (TRACK: unknown, id = "105") => liveOnly(await setup(() => [item({ TRACK })]).get(NOON, station(id)))[0].track;
  for (const [raw, shown] of [["4", "4"], ["a", "A"], ["12", "12"], ["BC 1", "BC 1"], [7, "7"], ["", undefined], [" ", undefined], [null, undefined],
    ["Single", undefined], ["Si", undefined], ["<b>", undefined], ["platform", undefined]]) assert.equal(await track(raw), shown, String(raw));
  // Secaucus Lower, Newark Airport, Metropark and Montclair State use other names than riders see.
  for (const [id, raw] of [["38174", "1"], ["38174", "4"], ["37953", "0"], ["83", "2"], ["38081", "B"]]) assert.equal(await track(raw, id), undefined, id);
  assert.deepEqual([await track("G", "38174"), await track("4", "83"), await track("2", "105")], ["G", "4", "2"]);
});

test("cancelled trains are marked in place live, and still marked after live fails", async () => {
  for (const STATUS of ["CANCELLED", "Canceled", "cancelled "]) {
    const { get } = setup((_, n) => (n === 1 ? [item({ STATUS, SEC_LATE: "600" }), item({ TRAIN_ID: "32", SCHED_DEP_DATE: "05-Jan-2026 01:00:00 PM" })] : 500));
    const live = await get(NOON);
    assert.deepEqual(liveOnly(live).map((d) => [d.departsAt - NOON, d.cancelled, d.source]), [[1800, true, "live"], [H, undefined, "live"]]);
    const later = await get(NOON + 200);
    assert.deepEqual(sources(later), ["scheduled"]);
    assert.deepEqual([later[0].departsAt, split(later).cancelled], [NOON + 1800, [1800]]);
    assert.deepEqual(split(await get(NOON + 200, NEWARK)).cancelled, [0.75 * H]); // nothing newer is known
    // The next day's run of the same train is not affected.
    const next = split(await get(NOON + 7 * H));
    assert.deepEqual([next.cancelled, next.runs[0]], [[], 1800 + 86_400]);
  }
});

test("a cancellation that drops off the board is remembered; a reinstated train returns", async () => {
  const dropped = setup((_, n) => (n === 1 ? [item({ STATUS: "CANCELLED" }), item({ TRAIN_ID: "32", LINECODE: "NC" })] : n === 2 ? [item({ TRAIN_ID: "32", LINECODE: "NC" })] : 500));
  await dropped.get(NOON); await dropped.get(NOON + 60);
  assert.deepEqual(split(await dropped.get(NOON + 300)).cancelled, [1800]);

  const back = setup((_, n) => (n === 1 ? [item({ STATUS: "CANCELLED" }), item({ TRAIN_ID: "32", LINECODE: "NC" })] : n === 2 ? [item()] : 500));
  await back.get(NOON); await back.get(NOON + 60);
  const list = split(await back.get(NOON + 300));
  assert.deepEqual([list.cancelled, list.runs[0]], [[], 1800]);
});

const TRENTON = station("148");
/** Which stations mark train 31 after a fallback, once each of these has reported in turn. */
async function marked(reports: [Station, string][], quiet = 0): Promise<boolean[]> {
  let status = "";
  const api = { failing: false };
  const { get } = setup((code) => (api.failing ? 500 : [item({ STATUS: status, SCHED_DEP_DATE: `05-Jan-2026 12:${code === "NY" ? 30 : 45}:00 PM` })]));
  for (const [i, [s, word]] of reports.entries()) { status = word; await get(NOON + 60 * i, s); }
  api.failing = true;
  const later = NOON + 60 * reports.length + 130 + quiet;
  return [split(await get(later)).cancelled.includes(1800), split(await get(later, NEWARK)).cancelled.includes(0.75 * H)];
}

test("a station's own last report holds there; a cancellation counts elsewhere until it is taken back", async () => {
  const [NO, YES] = ["CANCELLED", ""];
  assert.deepEqual(await marked([[NY, NO]]), [true, true]);
  // Cancelled for part of its route, in either order.
  assert.deepEqual(await marked([[NY, NO], [NEWARK, YES]]), [true, false]);
  assert.deepEqual(await marked([[NEWARK, YES], [NY, NO]]), [true, false]);
  assert.deepEqual(await marked([[NEWARK, YES], [NY, NO], [NEWARK, NO]]), [true, true]);
  // Reinstated: a station that has not reported hears of it, one that has does not (see README).
  assert.deepEqual(await marked([[NY, NO], [NY, YES]]), [false, false]);
  assert.deepEqual(await marked([[HOBOKEN, NO], [HOBOKEN, YES]]), [false, false]);
  // Running at a third station does not take it back.
  assert.deepEqual(await marked([[HOBOKEN, NO], [NY, YES]]), [false, true]);
  assert.deepEqual(await marked([[HOBOKEN, NO], [TRENTON, NO], [NY, YES]]), [false, true]);
  // One of two takes it back: the other has just said that it is cancelled, or has not been heard for a quarter of an hour.
  assert.deepEqual(await marked([[HOBOKEN, NO], [TRENTON, NO], [HOBOKEN, YES]]), [true, true]);
  const often = (s: Station, word: string) => Array.from({ length: 15 }, (): [Station, string] => [s, word]);
  assert.deepEqual(await marked([[TRENTON, NO], ...often(HOBOKEN, NO), [HOBOKEN, YES]]), [false, false]);
  assert.deepEqual(await marked([[TRENTON, NO], [HOBOKEN, NO], ...often(TRENTON, NO), [HOBOKEN, YES]]), [true, true]);
  // Judged when the rider asks: ten minutes after the other one was last heard, the train is taken as reinstated.
  assert.deepEqual(await marked([[HOBOKEN, NO], [TRENTON, NO], [HOBOKEN, YES], ...often(HOBOKEN, YES)]), [false, false]);
  assert.deepEqual(await marked([[HOBOKEN, NO], [TRENTON, NO], [HOBOKEN, YES]], 700), [false, false]);
  assert.deepEqual(await marked([[HOBOKEN, NO], [TRENTON, NO], ...often(NY, YES)], 550), [true, true]); // nobody took it back
  // The other one went on saying so for a quarter of an hour after that: it counts until that one takes it back.
  const after: [Station, string][] = [[HOBOKEN, NO], [TRENTON, NO], [HOBOKEN, YES], ...often(TRENTON, NO)];
  for (const quiet of [0, 550]) assert.deepEqual(await marked(after, quiet), [true, true]);
  assert.deepEqual(await marked([...after, [TRENTON, YES]]), [false, false]);
  // A later withdrawal is news again.
  assert.deepEqual(await marked([[NY, NO], ...after, [NY, YES]], 400), [false, false]);
  // Cancelled again.
  assert.deepEqual(await marked([[HOBOKEN, NO], [TRENTON, NO], [HOBOKEN, YES], [HOBOKEN, NO]], 700), [true, true]);
  // New York goes on saying that it runs for a quarter of an hour, and is then asked again within ten minutes.
  assert.deepEqual(await marked([[HOBOKEN, NO], ...often(NY, YES)]), [false, true]);
  assert.deepEqual(await marked([[NY, YES], [HOBOKEN, NO]]), [false, true]);
});

test("a cancellation that outlasts its withdrawal elsewhere is saved, and holds after a restart", async () => {
  const store = memory();
  let saves = 0;
  const { put } = store;
  store.put = async (key, value) => { if (key === "gone") saves++; await put(key, value); };
  let status = "CANCELLED";
  const first = setup(() => [item({ STATUS: status })], { store });
  await first.get(NOON, HOBOKEN); await first.get(NOON + 60, TRENTON);
  status = ""; await first.get(NOON + 120, HOBOKEN);
  status = "CANCELLED";
  for (let t = 180; t <= 720; t += 60) await first.get(NOON + t, TRENTON);
  const before = saves;
  for (let t = 780; t <= 1200; t += 60) await first.get(NOON + t, TRENTON);
  // Once for this, and every five minutes for the repeats.
  assert.ok(saves > before && saves <= before + 3, String(saves - before));
  const second = setup(() => 500, { store });
  assert.deepEqual(split(await second.get(NOON + 1500)).cancelled, [1800]);
});

test("reports that say nothing new are not saved again", async () => {
  const store = memory();
  let saves = 0;
  const { put } = store;
  store.put = async (key, value) => { if (key === "gone") saves++; await put(key, value); };
  // One train cancelled everywhere, one cancelled in New York only.
  const { get } = setup((code) => [item({ STATUS: "CANCELLED" }), item({ TRAIN_ID: "32", LINECODE: "NC", STATUS: code === "NY" ? "CANCELLED" : "" })], { store });
  const round = async (now: number) => { for (const s of [NEWARK, HOBOKEN, NY]) await get(now, s); };
  await round(NOON);
  await get(NOON + 60, NEWARK); await get(NOON + 60, HOBOKEN);
  const before = saves;
  await get(NOON + 120, NEWARK); await get(NOON + 120, HOBOKEN);
  assert.equal(saves, before);
  assert.ok(JSON.stringify(store.data.gone).includes("running"));
});

test("a station's own report that a train runs counts for ten minutes; after that a cancellation from elsewhere does", async () => {
  // As at Rahway: it lists a train as running, then has no live board, while Newark says again and again that it is cancelled.
  const evening = (time: string, STATUS = "") => item({ TRAIN_ID: "52", STATUS, SCHED_DEP_DATE: `05-Jan-2026 ${time}:00 PM` });
  const table = files({ 105: [[18.15 * H, 0, 0, "0052"]], 107: [[18 * H, 0, 0, "0052"]] }, ["20260104", "20260105", "20260106"]);
  const five = NOON + 5 * H;
  for (const own of [-3 * H, -300, 120]) { // when New York was read, from the first report of the cancellation
    for (const newarkFirst of [false, true]) {
      let down = false;
      const { get } = setup((code) => (code === "NP" ? [evening("06:00", "CANCELLED")] : down ? 500 : [evening("06:09")]), { load: loader(table).load });
      if (newarkFirst && own > 0) await get(five, NEWARK);
      await get(five + own);
      down = true;
      for (let t = Math.max(0, own); t < 3300; t += 60) await get(five + t, NEWARK);
      const mark = async (at: number) => (await get(at)).find((d) => d.departsAt === NOON + 6.15 * H)?.cancelled ?? false;
      if (own > -H) assert.equal(await mark(five + own + 590), false, `${own} ${newarkFirst}`);
      assert.equal(await mark(five + Math.max(0, own) + 610), true, `${own} ${newarkFirst}`);
      assert.equal(await mark(five + 3600), true, `${own} ${newarkFirst}`);
    }
  }
});

test("a full board can end between two trains of the same minute", async () => {
  const table = files({ 105: [[12.5 * H, 0, 0, "0041"], [12.5 * H, 1, 1, "0032"], [12.5 * H, 0, 1, "0034"], [12.5 * H, 1, 0, "0036"], [12.5 * H + 30, 0, 0, "0069"], [12.4 * H, 1, 1, "0030"]] }, ["20260104", "20260105", "20260106"]);
  const row = item({ TRAIN_ID: "41", LINECODE: "ML", DESTINATION: "Suffern" });
  const list = (await setup(() => [row], { load: loader(table).load }).get(NOON)).filter((d) => d.departsAt < NOON + H);
  // 32, 34 and 36 differ in line, place or both, so the board has not covered them. 69 is 41 again, and 30 should have been on the board.
  assert.deepEqual(list.map((d) => `${d.route} ${d.destination} ${d.source}`).sort(),
    ["M/B Long Branch scheduled", "MAIN Suffern live", "NJCL Long Branch scheduled", "NJCL Suffern scheduled"].sort());
});

test("the fallback remembers a train for six hours either side", async () => {
  const table = files({ 105: [[17 * H, 0, 0, "0031"], [18.1 * H, 1, 1, "0031"]] }, ["20260104", "20260105", "20260106"]);
  const { get } = setup((_, n) => (n === 1 ? [item({ STATUS: "CANCELLED", SCHED_DEP_DATE: "05-Jan-2026 12:05:00 PM" })] : 500), { load: loader(table).load });
  await get(NOON);
  assert.deepEqual(split((await get(NOON + 200)).filter((d) => d.departsAt < NOON + 7 * H)), { runs: [6.1 * H], cancelled: [5 * H] });
});

test("Gladstone Branch trains count as Morris & Essex; other lines are kept apart", () => {
  assert.ok(mayBeSameLine("GLAD", "M&E") && mayBeSameLine("BERG", "MAIN"));
  assert.ok(!mayBeSameLine("GLAD", "NEC") && !mayBeSameLine("M/B", "M&E"));
});

test("the repeated hour: \"in 20 Min\" beats the second 1:30", async () => {
  const now = at("2027-11-07T01:50:00-04:00");
  const [row] = parseBoard({ STATION_2CHAR: "NY", ITEMS: [item({ SCHED_DEP_DATE: "07-Nov-2027 01:30:00 AM", STATUS: "in 20 Min", SEC_LATE: "0" })] }, "NY", now);
  assert.deepEqual([row.scheduledAt, row.scheduledAt + row.delay], [now - 1200, now + 1200]);
});

test("a cancellation is matched by time, line and place when the numbers differ, as they do after midnight", async () => {
  const early = files({ 105: [[24.5 * H, 0, 0, "0069"], [24.75 * H, 0, 0, "0071"], [24.5 * H, 1, 1, "0073"], [24.5 * H, 1, 0, "0075"], [24.5 * H, 0, 1, "0077"]] }, ["20260104", "20260105", "20260106"]);
  const night = at("2026-01-05T23:50:00-05:00");
  const { get } = setup((_, n) => (n === 1 ? [item({ TRAIN_ID: "41", STATUS: "CANCELLED", LINECODE: "ML", DESTINATION: "Suffern", SCHED_DEP_DATE: "06-Jan-2026 12:30:00 AM" })] : 500), { load: loader(early).load });
  await get(night);
  const list = (await get(night + 200)).filter((d) => d.departsAt < night + 2 * H);
  assert.deepEqual(list.map((d) => [d.route, d.departsAt - night, d.cancelled]).sort(), [["M/B", 2400, true], ["M/B", 3300, undefined], ["M/B", 2400, undefined], ["NJCL", 2400, undefined], ["NJCL", 2400, undefined]].sort());
});

test("a live cancelled train is not replaced by a scheduled one with another number", async () => {
  const twins = files({ 105: [[12.5 * H, 0, 0, "0069"]] }, ["20260104", "20260105", "20260106", "20260107"]);
  const list = await setup(() => [item({ TRAIN_ID: "41", STATUS: "CANCELLED", LINECODE: "ML", DESTINATION: "Suffern" })], { load: loader(twins).load }).get(NOON);
  assert.deepEqual(split(list), { runs: [], cancelled: [1800] });
});

test("a cancellation belongs to one day's run only", async () => {
  const { get } = setup((_, n) => (n === 1 ? [item({ STATUS: "CANCELLED" })] : 500));
  await get(NOON);
  // Six hours either side counts as the same run; the next day's train does not.
  const list = split(await get(NOON + 3 * H));
  assert.deepEqual([list.cancelled, list.runs.includes(1800 + 86_400)], [[], true]);
});

test("a departed train is not offered again by the timetable at that station, but is elsewhere", async () => {
  const { get } = setup((_, n) => (n === 1 ? [item({ STATUS: "Departed" }), item({ TRAIN_ID: "32", LINECODE: "NC" })] : 500));
  await get(NOON);
  assert.ok(!(await get(NOON + 200)).some((d) => d.departsAt === NOON + 1800));
  assert.ok((await get(NOON + 200, NEWARK)).some((d) => d.departsAt === NOON + 0.75 * H));
});

test("when every listed train is cancelled, later scheduled trains are offered too", async () => {
  const list = await setup(() => [item({ STATUS: "CANCELLED" })]).get(NOON);
  assert.deepEqual(list.slice(0, 2).map((d) => [d.departsAt - NOON, d.cancelled, d.source]), [[1800, true, "live"], [H, undefined, "scheduled"]]);
  // With no timetable either, the cancellations are still worth showing.
  const alone = await setup(() => [item({ STATUS: "CANCELLED" })], { load: async () => { throw new Error("down"); } }).get(NOON);
  assert.deepEqual(alone.map((d) => [d.source, d.cancelled]), [["live", true]]);
});

test("a cancellation with an unreadable time is never shown at a made-up one, but still marks the timetable", async () => {
  const { get } = setup((_, n) => (n === 1 ? [item({ STATUS: "CANCELLED", SCHED_DEP_DATE: null }), item({ TRAIN_ID: "32", LINECODE: "NC", SCHED_DEP_DATE: "05-Jan-2026 01:00:00 PM" })] : 500));
  const list = await get(NOON);
  assert.deepEqual(split(list).cancelled, [1800]);
  assert.ok(liveOnly(list).every((d) => !d.cancelled));
  assert.deepEqual(split(await get(NOON + 200)).cancelled, [1800]);
});

test("every listed train is returned, running or not", async () => {
  const rows = Array.from({ length: 19 }, (_, i) => item({ TRAIN_ID: String(100 + i), SCHED_DEP_DATE: `05-Jan-2026 12:${10 + i}:00 PM`, STATUS: i < 8 ? "CANCELLED" : "" }));
  const list = split(liveOnly(await setup(() => rows).get(NOON)));
  assert.deepEqual([list.cancelled.length, list.runs.length], [8, 11]);
});

test("cancellations and the token survive a restart; the password is never saved", async () => {
  const store = memory();
  await setup(() => [item({ STATUS: "CANCELLED" }), item({ TRAIN_ID: "32", LINECODE: "NC" })], { store }).get(NOON);
  const second = setup(() => 500, { store });
  assert.deepEqual(split(await second.get(NOON + 60)).cancelled, [1800]);
  assert.equal(second.log.logins, 0);
  assert.equal(store.data.calls.used, 3);
  assert.doesNotMatch(JSON.stringify(store.data), /secret|rider/);
});

test("the timetable carries on after the last train on the board, without repeating or contradicting it", async () => {
  // The board covers up to 13:00. Train 31 is late, 32 is listed; a 12:50 train is absent, so it is not offered.
  const more = files({ 105: [[12.5 * H, 0, 0, "0031"], [12 * H + 3000, 0, 0, "0040"], [13 * H, 1, 1, "0032"], [14 * H, 0, 0, "0033"]] }, ["20260104", "20260105", "20260106", "20260107"]);
  const { p, fetch } = setup(() => [item({ SEC_LATE: "5400" }), item({ TRAIN_ID: "32", SCHED_DEP_DATE: "05-Jan-2026 01:00:00 PM" })], { load: loader(more).load });
  const r = ok((await p.departures([NY], ctx(NOON, fetch)))[0]);
  assert.deepEqual(r.departures.map((d) => [d.departsAt - NOON, d.source]), [[H, "live"], [2 * H, "live"], [2 * H, "scheduled"]]);
  assert.equal(r.feedUpdatedAt, NOON);
});

test("fallback is per station", async () => {
  const { p, fetch } = setup((code) => (code === "NY" ? [item()] : 503));
  const [a, b] = await p.departures([NY, NEWARK], ctx(NOON, fetch));
  assert.deepEqual([sources(ok(a).departures), sources(ok(b).departures)], [["live"], ["scheduled"]]);
});

test("malformed answers fall back to the timetable", async () => {
  const bad: Reply[] = ["", "<html>", "null", "[]", {}, { ITEMS: [item()] }, { STATION_2CHAR: "NP", ITEMS: [item()] }, { STATION_2CHAR: "NY", ITEMS: null },
    [null, 7, "x"], [item({ SCHED_DEP_DATE: "soon" })], [item({ SCHED_DEP_DATE: "31-Feb-2026 01:00:00 PM" })], [item({ SEC_LATE: "lots" })],
    [item({ SCHED_DEP_DATE: "05-Jan-2020 12:30:00 PM" })], [], new Error("reset"), 302, 403, 500, { errorMessage: "Something new" }];
  for (const reply of bad) {
    const { get, log } = setup(() => reply);
    const list = await get(NOON);
    assert.deepEqual([sources(list), list.length > 0], [["scheduled"], true], JSON.stringify(reply));
    await get(NOON + 10);
    assert.equal(log.boards, 1, "no hammering after a failure");
  }
});

test("one unreadable row does not cost the rest of the board", async () => {
  assert.equal(liveOnly(await setup(() => [item({ SCHED_DEP_DATE: null }), item()]).get(NOON)).length, 1);
});

test("a hung upstream times out", async () => {
  const p = createNjtLiveProvider({ username: "a", password: "b", load: loader(TIMETABLE).load, store: memory({}, server(() => []).fetch), timeoutMs: 20 });
  const hang = ((_: string, init: RequestInit) => new Promise(() => void init.signal)) as typeof fetch;
  assert.deepEqual(sources(ok((await p.departures([NY], ctx(NOON, hang)))[0]).departures), ["scheduled"]);
});

test("many riders share one request and one login", async () => {
  const { p, log, fetch } = setup(() => [item()]);
  await Promise.all(Array.from({ length: 50 }, (_, i) => p.departures([NY, NEWARK], ctx(NOON + (i % 20), fetch))));
  assert.deepEqual([log.boards, log.logins], [2, 1]);
});

test("a brief failure keeps the last board with its true age", async () => {
  const { p, fetch } = setup((_, n) => (n === 1 ? [item()] : 500));
  await p.departures([NY], ctx(NOON, fetch));
  const r = ok((await p.departures([NY], ctx(NOON + 90, fetch)))[0]);
  assert.deepEqual([r.feedUpdatedAt, sources(r.departures)], [NOON, ["live"]]);
});

test("without a store live stays off, because logins could not be counted across restarts", async () => {
  const { get, log, problems } = setup(() => [item()], { store: undefined });
  assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
  assert.deepEqual([log.logins, problems], [0, ["no_store"]]);
});

test("oversized replies are refused", async () => {
  const huge = JSON.stringify({ STATION_2CHAR: "NY", ITEMS: [item()], PAD: "x".repeat(1_100_000) });
  assert.deepEqual(sources(await setup(() => huge).get(NOON)), ["scheduled"]);
  assert.deepEqual(sources(await setup(() => Array.from({ length: 201 }, () => item())).get(NOON)), ["scheduled"]);
});

test("a slow feed is answered from the timetable in time, and its board serves the next rider", async () => {
  const quick = server(() => [item()]);
  const slow = (async (url: string, init: RequestInit) => {
    await new Promise((done) => setTimeout(done, url.endsWith("getToken") ? 0 : 150));
    return quick.fetch(url, init);
  }) as typeof fetch;
  const p = createNjtLiveProvider({ username: "rider", password: "secret", load: loader(TIMETABLE).load, store: memory({}, slow), deadlineMs: 100 });
  const ask = async (now: number) => sources(ok((await p.departures([NY], ctx(now, slow)))[0]).departures);
  assert.deepEqual(await ask(NOON), ["scheduled"]);
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual(await ask(NOON + 5), ["live"]);
  assert.equal(quick.log.boards, 1);
});

test("one train under two numbers: listed once, and cancelled when either number is, unless the other runs", async () => {
  const both = await setup(() => [item({ TRACK: "" }), item({ TRAIN_ID: "99" })]).get(NOON);
  assert.deepEqual(liveOnly(both).map((d) => d.track), ["4"]);
  const twins = files({ 105: [[12.5 * H, 0, 0, "31"], [12.5 * H, 0, 0, "99"], [14 * H, 0, 0, "33"]] }, ["20260104", "20260105", "20260106"]);
  for (const TRAIN_ID of ["31", "99"]) {
    const list = await setup(() => [item({ TRAIN_ID, STATUS: "CANCELLED" })], { load: loader(twins).load }).get(NOON);
    assert.deepEqual([split(list).cancelled, split(list).runs[0]], [[1800], 2 * H]);
  }
  const mixed = setup((_, n) => (n === 1 ? [item({ STATUS: "CANCELLED" }), item({ TRAIN_ID: "99", SEC_LATE: "300" })] : 500), { load: loader(twins).load });
  assert.deepEqual(split(liveOnly(await mixed.get(NOON))), { runs: [2100], cancelled: [] });
  assert.deepEqual(split(await mixed.get(NOON + 200)).cancelled, []);
});

test("no credentials: timetable only, no requests. Both sources down: an error", async () => {
  const { get, log } = setup(() => [item()], { username: undefined, password: undefined });
  assert.deepEqual(sources(await get(NOON)), ["scheduled"]);
  assert.equal(log.logins, 0);
  const { p, fetch } = setup(() => 500, { load: async () => { throw new Error("down"); } });
  assert.deepEqual(await p.departures([NY], ctx(NOON, fetch)), [{ stationId: "njt:105", status: "error", error: "upstream_unavailable" }]);
});

test("feed times: noon, midnight, both clock changes", () => {
  const read = (text: string, now: string) => parseFeedTime(text, at(now));
  assert.equal(read("05-Jan-2026 12:05:00 AM", "2026-01-04T23:00:00-05:00"), at("2026-01-05T00:05:00-05:00"));
  assert.equal(read("05-Jul-2026 12:05:00 PM", "2026-07-05T11:00:00-04:00"), at("2026-07-05T12:05:00-04:00"));
  // 1:30 happens twice on 1 November.
  assert.equal(read("01-Nov-2026 01:30:00 AM", "2026-11-01T01:10:00-04:00"), at("2026-11-01T01:30:00-04:00"));
  assert.equal(read("01-Nov-2026 01:30:00 AM", "2026-11-01T01:10:00-05:00"), at("2026-11-01T01:30:00-05:00"));
  // A late train from the first 1:30 is not moved to the second.
  assert.equal(parseFeedTime("01-Nov-2026 01:30:00 AM", at("2026-11-01T01:10:00-05:00"), 2700), at("2026-11-01T01:30:00-04:00"));
  // 2:30 does not exist on 8 March.
  assert.equal(read("08-Mar-2026 02:30:00 AM", "2026-03-08T01:00:00-05:00"), at("2026-03-08T03:30:00-04:00"));
  assert.equal(read("2026-01-05T12:00:00", "2026-01-05T11:00:00-05:00"), undefined);
});
