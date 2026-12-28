/** Small cuts of BART's and Caltrain's real GTFS files, in fixtures/gtfs, and a made-up one for Muni. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { bart, caltrain, correctHoliday, muni, muniDestination, muniLastDate, muniName } from "../scripts/agencies.ts";
import { bartLinks } from "../scripts/build.ts";
import { colors, minutes, textColor, type GtfsFiles } from "../scripts/gtfs.ts";
import { isHoliday, pack, usableCalls, type Network, type Packed } from "../scripts/pack.ts";
import { correctAirportLine, mixedHolidays, partHolidays } from "../scripts/part-holidays.ts";
import { addComplexes, checkStations, checkSystem, drops, oddDays, type Stats } from "../scripts/validate.ts";
import { csvRecords } from "@train-time/data/csv";
import type { Station } from "@train-time/shared";
import { rowsBetween } from "../src/timetable.ts";
import { addDays, weekday } from "../src/time.ts";
import { fixtureText, pacific } from "./helpers.ts";
import { madeUpMuni, muniPacked as packMuni } from "./made-up-muni.ts";

const gtfs = (name: string): GtfsFiles =>
  Object.fromEntries(readdirSync(new URL(`./fixtures/gtfs/${name}`, import.meta.url)).map((f) => [f, fixtureText(`gtfs/${name}/${f}`)]));
const FROM = "20261226";
const packed = (net: Network) => pack(net, "2026-12-27T00:00:00Z");
const day = (p: Packed, station: string, date: string) => {
  // The cuts have few trips, so some dates have none. A real timetable with such a gap is refused.
  const dates = Object.fromEntries(Array.from({ length: 220 }, (_, i) => addDays(FROM, i)).map((d) => [d, p.index.dates[d] ?? []]));
  const start = pacific(`${date}T03:00:00`);
  return rowsBetween({ ...p.index, dates }, p.timetables.get(station)!, start, start + 86_400);
};
const edit = (files: GtfsFiles, name: string, from: string | RegExp, to: string) => {
  const text = files[name]!.replace(from, to);
  assert.notEqual(text, files[name], "the edit did nothing");
  return { ...files, [name]: text };
};

const august = gtfs("bart-august");
const january = gtfs("bart-january");
const bartPacked = packed(bart([august, january], FROM));

test("BART: a trip is named after where it really ends, whatever its headsign says", () => {
  // Headsign "SFO / SF / Antioch", from Millbrae to the airport.
  const row = day(bartPacked, "MLBR", "2026-12-27").find((r) => r.trip === "1973301")!;
  assert.deepEqual([row.route.name, row.destination, row.platform, row.ends], ["Yellow", "SFO Airport", "3", false]);
});

test("BART: Millbrae trains have one name everywhere, and one departure from the airport", () => {
  const to = (station: string) => day(bartPacked, station, "2026-12-27").find((r) => r.trip === "1973605")!.destination;
  assert.deepEqual([to("EMBR"), to("SBRN"), to("SFIA")], ["Millbrae", "Millbrae", "Millbrae"]);
  // The train calls twice at the airport's platform, and is listed once, at the time it leaves.
  assert.equal(day(bartPacked, "SFIA", "2026-12-27").filter((r) => r.trip === "1973605").length, 1);
});

test("BART: bus bridges are left out, and one line covers both directions", () => {
  assert.deepEqual(bartPacked.index.routes.map((r) => r.name).sort(), ["Green", "OAK", "Red", "Yellow"]);
});

test("BART: each timetable is used until the next begins", () => {
  const { dates } = bartPacked.index;
  assert.ok(dates["20270110"] && dates["20270111"] && !Object.keys(dates).some((d) => d < FROM));
  // The old timetable's Sundays would run on 10 January and the new one's on the 17th: never both.
  assert.deepEqual(day(bartPacked, "RICH", "2027-01-10").map((r) => r.trip), ["1973605"]);
  assert.deepEqual(day(bartPacked, "RICH", "2027-01-17").map((r) => r.trip), ["2062723"]);
  const overlapping = edit(august, "calendar.txt", "20260823,20270110", "20260823,20270131");
  assert.deepEqual(day(packed(bart([overlapping, january], FROM)), "RICH", "2027-01-17").map((r) => r.trip), ["2062723"]);
  assert.throws(() => bart([january, august], FROM), /date order/);
});

test("BART: on the night the timetable changes, trains after midnight come from the old one", () => {
  // Made up: the Sunday train of 10 January moved to run after midnight. The new timetable's first is at 04:38 on the 11th.
  const late = { ...august, "stop_times.txt": august["stop_times.txt"]!.replace(/^(1973605),(\d\d):/gm, (_, id, hour) => `${id},${Number(hour) + 10}:`) };
  const p = packed(bart([late, january], FROM));
  const night = (station: string) => day(p, station, "2027-01-10").map((r) => `${r.trip} ${new Date((r.time - 8 * 3600) * 1000).toISOString().slice(5, 16)}`);
  assert.deepEqual(night("RICH"), ["1973605 01-11T00:31"]);
  // At a station of both trains, neither is lost and neither runs twice.
  const dates = { 20270108: [], 20270109: [], 20270110: p.index.dates["20270110"]!, 20270111: p.index.dates["20270111"]! };
  const from = pacific("2027-01-10T23:00:00");
  const all = [...p.timetables.values()].flatMap((t) => rowsBetween({ ...p.index, dates }, t, from, from + 8 * 3600));
  assert.deepEqual([...new Set(all.map((r) => r.trip))].sort(), ["1973605", "2105941"]);
  assert.ok(all.filter((r) => r.trip === "1973605").every((r) => r.time < pacific("2027-01-11T02:00:00")));
});

test("BART: Christmas and New Year run the Sunday timetable", () => {
  assert.deepEqual(day(bartPacked, "RICH", "2027-01-01").map((r) => r.trip), ["1973605"]);
});

test("BART: the placeholder platform 0 is not shown", () => {
  assert.deepEqual(bartPacked.timetables.get("COLS")!.stops.filter(([id]) => id.startsWith("H")), [["H10", "3"]]);
  const placeholder = packed(bart([edit(august, "stops.txt", /^(H10,.*),3$/m, "$1,0")], FROM));
  assert.deepEqual(placeholder.timetables.get("COLS")!.stops, [["H10", ""]]);
});

test("BART's page gives the files' addresses, and a changed page stops the build", () => {
  // The two links as on the page on 27 December 2026, with one repeated.
  const link = (path: string) => `<a href="${path}">zip</a>`;
  const old = "/sites/default/files/2026-12/google_transit_20260810-20270108_v06.zip";
  assert.deepEqual(bartLinks(link(old) + link(`https://www.bart.gov${old}`)), [`https://www.bart.gov${old}`]);
  assert.throws(() => bartLinks("<html>"), /layout/);
  assert.throws(() => bartLinks(link("https://elsewhere.test/sites/default/files/google_transit_1.zip")), /layout/);
});

const ct = gtfs("caltrain");

/** Made up: two lines, each with services of its own. New Year's Day 2027 is a Friday, the 3rd a Sunday. */
const network = (changes: Record<string, string> = {}, lines = ["Red", "OAK"]) => {
  const dates = new Map<string, Set<string>>();
  const trips = lines.flatMap((route) => ["week", "week2", "sat", "sun", "extra"].map((s) => ({ route, service: `${route} ${s}` }))) as Network["trips"];
  for (const t of trips) dates.set(t.service, new Set());
  for (let i = 0; i < 28; i++) {
    const date = addDays("20261221", i);
    for (const route of lines) {
      const kinds = changes[`${route} ${date}`] ?? ["sun", "week", "week", "week", "week", "week", "sat"][weekday(date)]!;
      if (kinds !== "none") for (const kind of kinds.split("+")) dates.get(`${route} ${kind}`)!.add(date);
    }
  }
  return { trips, dates };
};

test("BART: only a clear mistake about the airport line's holiday is corrected (made up)", () => {
  const after = (changes: Record<string, string>, date: string, lines?: string[]) => {
    const n = network(changes, lines);
    const before = structuredClone(n.dates);
    correctAirportLine(n, "OAK");
    const runs = [...n.dates].filter(([, set]) => set.has(date)).map(([s]) => s).sort().join();
    for (const [s, set] of n.dates) { set.delete(date); before.get(s)!.delete(date); }
    assert.deepEqual(n.dates, before); // no other day changes
    return runs;
  };
  assert.equal(after({ "Red 20270101": "sun" }, "20270101"), "OAK sun,Red sun");
  assert.equal(after({ "Red 20270101": "sat" }, "20270101"), "OAK sat,Red sat");
  // Right already, or not changed at all.
  assert.equal(after({ "Red 20270101": "sun", "OAK 20270101": "sun" }, "20270101"), "OAK sun,Red sun");
  assert.equal(after({}, "20270101"), "OAK week,Red week");
  // No holiday, or not clear.
  assert.equal(after({ "Red 20270107": "sun" }, "20270107"), "OAK week,Red sun");
  assert.equal(after({ "Red 20270101": "sun", "OAK 20270101": "extra" }, "20270101"), "OAK extra,Red sun");
  assert.equal(after({ "Red 20270101": "sun", "OAK 20270101": "none" }, "20270101"), "Red sun");
  assert.equal(after({ "Red 20270101": "extra" }, "20270101"), "OAK week,Red extra");
  assert.equal(after({ "Red 20270101": "sun", "OAK 20261227": "extra" }, "20270101"), "OAK week,Red sun");
  assert.equal(after({ "Red 20270101": "sun", "OAK 20261227": "none", "OAK 20270103": "none" }, "20270101"), "OAK week,Red sun");
  // All other lines must have changed.
  assert.equal(after({ "Red 20270101": "sun" }, "20270101", ["Blue", "Red", "OAK"]), "Blue week,OAK week,Red sun");
  assert.equal(after({ "Red 20270101": "sun", "Blue 20270101": "extra" }, "20270101", ["Blue", "Red", "OAK"]), "Blue extra,OAK week,Red sun");

  // The warning that is left for such days. A line that runs the same every day says nothing.
  const changes = { "Red 20270101": "sun", "Red 20270106": "sat" };
  assert.deepEqual(partHolidays(network(changes), "20261221"), [{ date: "20270101", weekend: ["Red"], usual: ["OAK"] }, { date: "20270106", weekend: ["Red"], usual: ["OAK"] }]);
  assert.deepEqual(partHolidays(network(changes), "20270102").map((d) => d.date), ["20270106"]);
  const daily = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`OAK ${addDays("20261221", i)}`, "week"]));
  assert.deepEqual(partHolidays(network({ ...changes, ...daily }), "20261221"), []);
  // Saturdays and Sundays are not looked at.
  assert.deepEqual(partHolidays(network({ "OAK 20270102": "week" }), "20261221"), []);
  // Holidays nearby do not show what is usual: here they would be the most frequent.
  const few = { "Red 20261224": "sun", "Red 20261225": "sun", "Red 20270101": "sun", "Red 20261228": "extra", "Red 20261229": "extra", "Red 20270104": "none", "Red 20270105": "none", "Red 20261231": "sun" };
  assert.ok(partHolidays(network(few), "20261221").some((d) => d.date === "20261231"));
});

test("holidays on which only some lines have trains of a usual weekday are named (made up)", () => {
  // Every weekday's trains are two services, such as one for each direction.
  const usual = Object.fromEntries(Array.from({ length: 28 }, (_, i) => addDays("20261221", i)).filter((d) => weekday(d) % 6)
    .flatMap((d) => ["Red", "OAK"].map((line) => [`${line} ${d}`, d === "20261225" ? "sun" : "week+week2"])));
  const find = (red: string, oak: string, date = "20270101", more = {}) => mixedHolidays(network({ ...usual, [`Red ${date}`]: red, [`OAK ${date}`]: oak, ...more }), "20261226");
  const found = [{ date: "20270101", usual: ["OAK"], other: ["Red"] }];
  assert.deepEqual(find("sun", "week+sun"), found); // one direction only
  assert.deepEqual(find("extra", "week+week2"), found); // the others have a service of their own
  assert.deepEqual(find("sun", "week+week2+sun"), found); // both run
  assert.deepEqual(find("none", "week+week2"), found);
  assert.deepEqual([find("sun", "sun"), find("extra", "sun"), find("week+week2", "week+week2"), find("week", "week2+sun"), find("sun", "none")], [[], [], [], [], []]);
  // No holiday, or past.
  assert.deepEqual(find("extra", "week+week2", "20270106"), []);
  assert.deepEqual(find("sun", "sun", "20270101", { "Red 20261225": "sun", "OAK 20261225": "week+week2" }), []);
  // A line that runs the same every day says nothing, and neither does one without trains on usual weekdays.
  for (const kind of ["week", "none"]) {
    const same = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`OAK ${addDays("20261221", i)}`, kind]));
    assert.deepEqual([find("sun", kind, "20270101", same), find("week+week2", kind, "20270101", same)], [[], []]);
  }
  // Another holiday nearby does not show what is usual, and an odd day does not either.
  assert.deepEqual(find("extra", "week+week2", "20270101", { "Red 20270104": "extra" }), found);
});

test("Caltrain: names, directions and types as riders know them; train numbers as trip IDs", () => {
  const p = packed(caltrain(ct, FROM));
  assert.deepEqual(p.index.routes.map((r) => r.name).sort(), ["Express", "Limited", "Local", "South County"]);
  assert.ok(p.stations.some((s) => s.name === "Palo Alto") && p.stations.every((s) => !/Station|Caltrain$/.test(s.name)));
  assert.deepEqual(day(p, "palo_alto", "2026-12-27").filter((r) => ["626", "627"].includes(r.trip!)).map((r) => [r.trip, r.route.name, r.direction, r.destination]),
    [["627", "Local", "Northbound", "San Francisco"], ["626", "Local", "Southbound", "Tamien"]]);
});

test("Caltrain: the wrong date of Martin Luther King Jr. Day is corrected", () => {
  const p = packed(caltrain(ct, FROM));
  const count = (date: string) => day(p, "san_antonio", date).length;
  const [holiday, normal] = [day(p, "san_antonio", "2027-01-18"), day(p, "san_antonio", "2027-01-27")];
  assert.deepEqual(holiday.map((r) => r.trip), ["101"]); // "M101" of the modified schedule
  assert.ok(normal.length > 1 && count("2027-01-19") === normal.length);
});

test("Caltrain: once its file changes, the correction does nothing or stops the build, but never guesses", () => {
  const fixed = { ...ct, "calendar_dates.txt": ct["calendar_dates.txt"]!.replaceAll("20270127", "20270118") };
  assert.equal(correctHoliday(fixed, FROM), fixed);
  assert.equal(correctHoliday(ct, "20270128"), ct); // past
  assert.throws(() => correctHoliday(edit(ct, "calendar_dates.txt", "20270127", "20270125"), FROM), /holiday/);
  const without = edit(ct, "calendar_dates.txt", /.*20270127.*\n/g, "");
  assert.throws(() => correctHoliday(without, FROM), /holiday/);
  assert.throws(() => correctHoliday(without, "20270118"), /holiday/);
  assert.equal(correctHoliday(without, "20270119"), without); // past dates are left out of the file
});

const sf = madeUpMuni();
const muniPacked = packMuni();

test("Muni: light rail and cable cars, no buses", () => {
  assert.deepEqual(muniPacked.index.routes.map((r) => r.name), ["F", "K", "M", "N", "PH", "T"]);
  assert.deepEqual(muniPacked.index.routes.find((r) => r.name === "N"), { name: "N", color: "005B95", textColor: "FFFFFF" });
});

test("Muni: both platforms are one stop; the T runs north and south, the others in and out", () => {
  const embarcadero = muniPacked.stations.filter((s) => s.name === "Harbor");
  assert.equal(embarcadero.length, 1);
  const directions = new Set(muniPacked.stations.flatMap(({ id }) => [...muniPacked.timetables.get(id.slice(5))!.groups]
    .map(([route, , direction]) => `${muniPacked.index.routes[route]!.name} ${muniPacked.index.directions[direction]}`)));
  assert.deepEqual([...directions].sort(), ["F Inbound", "F Outbound", "K Inbound", "K Outbound", "M Inbound", "M Outbound", "N Inbound", "N Outbound", "PH Inbound", "T Northbound", "T Southbound"]);
});

test("Muni: stops of one name are kept apart if they are far apart, or one is underground", () => {
  const embarcaderos = (files: GtfsFiles) => packed(muni(files, FROM)).stations.filter((s) => /^Harbor( \(|$)/.test(s.name)).length;
  assert.equal(embarcaderos(edit(sf, "stops.txt", /^(1001,.*?),37\.\d+/m, "$1,37.770000")), 2);
  assert.equal(embarcaderos(edit(sf, "stops.txt", /^(1001,\d+),[^,]*/m, "$1,Harbor")), 2);
});

test("Muni: the N on King Street and the T on 4th Street are two stops", () => {
  const routes = (name: string) => muniPacked.stations.filter((s) => s.name === name).map((s) => s.routes);
  assert.deepEqual([routes("King St & 4th St"), routes("4th St & King St")], [[["N"]], [["T"]]]);
});

test("Muni: trips have no IDs in the files, and the last stop is no departure", () => {
  for (const [id, t] of muniPacked.timetables) {
    assert.ok(t.groups.every((g) => g[4] === 0) && Object.values(t.services).every((s) => s.every((c) => c.length === 2)), id);
  }
  // The M ends at Harbor, except one that goes on.
  assert.deepEqual(day(muniPacked, "1001", "2027-01-04").filter((r) => r.route.name === "M" && r.direction === "Inbound").length, 1);
});

test("Muni: headsigns for places a trip does not reach are corrected", () => {
  assert.equal(muniDestination("23rd St & Third", "4th St & King"), "Caltrain/Ballpark");
  assert.equal(muniDestination("Third St & 23rd St", "The Quay & Rope St"), "The Quay & Rope St");
  assert.equal(muniDestination("", "Hook St & Pier St"), "Hook St & Pier St");
  assert.equal(muniDestination("Harbor Station", "x"), "Harbor");
  assert.equal(muniDestination("Sailor`s Wharf", "x"), "Sailor's Wharf");
});

test("Muni: a train that goes on past the place on its sign has its last stop as destination there", () => {
  const m = (id: string) => new Set(day(muniPacked, id, "2027-01-04").filter((r) => r.route.name === "M" && r.direction === "Inbound").map((r) => r.destination));
  assert.deepEqual([m("1003"), m("1001")], [new Set(["Harbor"]), new Set(["The Quay & Rope St"])]);
});

test("Muni: a sign that names this place and a way there gives the last stop instead", () => {
  // The M "to Balboa Park via College" goes on one stop beyond Balboa Park.
  assert.deepEqual([...new Set(day(muniPacked, "1008", "2027-01-04").filter((r) => r.direction === "Outbound").map((r) => `${r.route.name} ${r.destination}`))], ["M Elm Ave & Fir St"]);
});

test("Muni: stops that belong together are joined although their names differ", () => {
  const stops = (id: string) => muniPacked.timetables.get(id)?.stops.map(([stop]) => stop).sort();
  assert.ok(muniPacked.stations.some((s) => s.id === "muni:1008" && s.name === "Balboa Park"));
  assert.deepEqual(stops("1008"), ["1009", "1010"]); // nothing leaves from the platform where the K ends
  assert.deepEqual(stops("1040"), ["1041"]); // "Quay & Rope St" with "The Quay & Rope St", where the F ends
  assert.deepEqual([stops("1060"), stops("1061")], [["1060"], undefined]);
  // Too far apart for that.
  const apart = packed(muni(edit(sf, "stops.txt", /^(1009,.*?),37\.\d+/m, "$1,37.690000"), FROM));
  assert.ok(apart.stations.some((s) => s.id === "muni:1009" && s.name.startsWith("San Jose Ave & Geneva Ave")));
});

test("Muni: two stops with one name, too far apart to be one, get different names", () => {
  assert.deepEqual(muniPacked.stations.filter((s) => s.name.startsWith("Oak Ave")).map((s) => [s.id, s.name]),
    [["muni:1050", "Oak Ave & Fir St (Outbound)"], ["muni:1051", "Oak Ave & Fir St"]]);
});

test("Muni: stop names", () => {
  for (const [from, to] of [
    ["Metro Bell Tower Station/Downtn", "Bell Tower"], ["Metro Harbor Station", "Harbor"], ["Right Of Way/20th St", "Right of Way/20th St"],
    ["Balboa Park BART/Mezzanine Level", "Balboa Park"], ["Third Street & Oak St", "3rd St & Oak St"], ["Fir St & 9th Ave", "Fir St & 9th Ave"],
  ]) assert.equal(muniName(from!), to);
});

test("Muni: a stop number that breaks the rule the live provider relies on stops the build", () => {
  assert.throws(() => muni(edit(sf, "stops.txt", "1022,11022", "1022,21022"), FROM), /has the code/);
});

test("feeds that break an assumption stop the build", () => {
  assert.throws(() => bart([edit(august, "stop_times.txt", /(1973605,[\d:]+,\S+?,0,)/, "$12")], FROM), /pickup_type/);
  assert.throws(() => bart([edit(august, "stop_times.txt", /1973605,14:31:00/, "1973605,23:31:00")], FROM), /backwards/);
  assert.throws(() => bart([edit(august, "stop_times.txt", /1973605,14:31:00/, "1973605,soon")], FROM), /Bad GTFS time/);
  assert.throws(() => bart([edit(august, "routes.txt", "Red-S", "RED")], FROM), /route name/);
  const reused = edit(edit(january, "trips.txt", "2062723", "1973605"), "stop_times.txt", /^2062723/gm, "1973605");
  assert.throws(() => bart([august, reused], FROM), /share trip IDs/);
  assert.throws(() => caltrain(edit(ct, "directions.txt", "North", "Up"), FROM), /direction/);
  assert.throws(() => bart([{ ...august, "trips.txt": "" }], FROM), /no trips.txt/);
  assert.throws(() => bart([edit(august, "directions.txt", /^Red-S,.*\n|^\d+,.*South.*\n/m, "")], FROM), /no direction/);
});

test("a date that is none, or far away, stops the build instead of keeping it busy", () => {
  for (const end of ["99991231", "20991231", "end", "20270230", ""]) assert.throws(() => muni(edit(sf, "calendar.txt", "20270115", end), FROM), /Bad GTFS date|runs from/, end);
  assert.throws(() => muni({ ...sf, "calendar_dates.txt": "service_id,date,exception_type\ndaily,2027-01-01,1\n" }, FROM), /Bad GTFS date/);
});

test("colours: the operator's text colour if it can be read, otherwise black or white", () => {
  assert.equal(textColor("005B95", "FFFFFF"), "FFFFFF");
  assert.equal(textColor("FFFF33", "FFFFFF"), "000000");
  assert.equal(textColor("0099CC", "FFFFFF"), "FFFFFF"); // BART blue, 3.3:1
  assert.equal(textColor("000000", ""), "FFFFFF");
  assert.deepEqual(colors("942D83 ", "FFFFFF"), { color: "942D83", textColor: "FFFFFF" });
  assert.deepEqual(colors("", ""), {});
});

test("the holidays on which agencies run other timetables", () => {
  const list = (year: number) => Array.from({ length: 365 }, (_, i) => addDays(`${year}0101`, i)).filter(isHoliday);
  assert.deepEqual(list(2027), [
    "20270101", "20270118", "20270215", "20270531", "20270704", "20270705", "20270906", "20271125", "20271126", "20271224", "20271225", "20271231",
  ]);
  // Christmas on a Friday; Independence Day on a Saturday, observed on Friday.
  assert.deepEqual(list(2026), ["20260101", "20260119", "20260216", "20260525", "20260703", "20260704", "20260907", "20261126", "20261127", "20261224", "20261225"]);
  assert.ok(isHoliday("20271227") === false && isHoliday("20281225"));
});

test("weekdays that look like a mistake about a holiday are named, from today on (made up)", () => {
  // Weekday, Saturday, Sunday and one of its own. Memorial Day is 31 May.
  const find = (changes: Record<string, number[]>, today = "20270510") => {
    const usual = Array.from({ length: 70 }, (_, i) => addDays("20270503", i)).map((d) => [d, d === "20270531" || d === "20270705" ? [3] : [[2], [0], [0], [0], [0], [0], [1]][weekday(d)]!]);
    return oddDays({ dates: { ...Object.fromEntries(usual), ...changes }, lastDate: "20270711" }, today);
  };
  assert.deepEqual(find({}), []);
  const early = { 20270524: [2], 20270531: [0] };
  assert.deepEqual(find(early), ["20270524 is no known holiday, but has a weekend's timetable", "20270531 is a holiday, but has a usual weekday's timetable"]);
  assert.deepEqual(find(early, "20270525").length, 1);
  assert.deepEqual([find({ 20270531: [2] }), find({ 20270604: [1] }).length, find({ 20270518: [1, 2] })], [[], 1, []]);
  // Every weekday, whichever weekend is the only one with that timetable.
  for (const day of ["20270607", "20270608", "20270609", "20270610", "20270611"]) {
    for (const weekend of ["20270605", "20270606", "20270612", "20270613"]) assert.equal(find({ [day]: [9], [weekend]: [9] }).length, 1, `${day} ${weekend}`);
  }
  // Next to another holiday, the week on the other side counts. Christmas Eve is often a usual day.
  const eve = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [addDays("20271213", i), [0]]));
  assert.deepEqual(oddDays({ dates: eve, lastDate: "20271224" }, "20271213").filter((d) => d.startsWith("20271224")), []);
  const only = (days: string[]) => oddDays({ dates: Object.fromEntries(days.map((d) => [d, [0]])), lastDate: days.at(-1)! }, days[0]!).length;
  // New Year's Day 2027 is a Friday, a week after Christmas.
  assert.deepEqual([only(["20261225", "20270101"]), only(["20270101", "20270108"]), only(["20261218", "20261225"])], [0, 1, 1]);
  assert.deepEqual([only(["20271119", "20271126"]), only(["20271118", "20271125"])], [0, 1]); // the day after Thanksgiving, and Thanksgiving
});

test("lines are counted on every date, and the worst day of each kind is kept", () => {
  // Ordinary days, a Saturday without line B, and a holiday that is the only weekday with it.
  const p = small([["A", "wx"], ["A", "wx"], ["B", "wx"]], {
    dates: new Map([["s", new Set(["20270115", "20270116", "20270118", "20270119"])], ["b", new Set(["20270118", "20270119"])]]),
    trips: [["s", "A"], ["s", "A"], ["b", "B"]].map(([service, route], i) => ({ id: String(i + 1), service: service!, route: route!, way: "N", calls: [..."wx"].map((s, j) => ({ stop: s, station: s, minute: i + j })) })),
  });
  assert.deepEqual(p.lines, [{
    "A N, weekday": { trips: 2, date: "20270115" }, "A N, saturday": { trips: 2, date: "20270116" }, "A N, holiday": { trips: 2, date: "20270118" },
    "B N, weekday": { trips: 0, date: "20270115" }, "B N, saturday": { trips: 0, date: "20270116" }, "B N, holiday": { trips: 1, date: "20270118" },
  }]);
});

test("times are rounded down to the minute and may pass 24 hours", () => {
  assert.equal(minutes("25:10:59"), 1510);
  assert.equal(minutes("5:00:00"), 300);
});

test("a stop called at twice in a row counts once", () => {
  const call = (stop: string, station: string, minute: number) => ({ stop, station, minute });
  assert.deepEqual(usableCalls([call("a", "A", 1), call("b", "B", 2), call("b", "B", 5), call("c", "C", 6), call("c2", "C", 7), call("a", "A", 9)]),
    [call("a", "A", 1), call("b", "B", 5), call("c", "C", 6), call("a", "A", 9)]);
});

/** A made-up system. Each trip is its line and its stops, and each stop is a station. */
const small = (trips: [string, string][], more: Partial<Network> = {}) => packed({
  system: "bart", routes: new Map([["A", {}], ["B", {}]]), places: new Map([..."wxyz"].map((id) => [id, { name: id, lat: 0, lon: 0 }])), platforms: new Map(),
  trips: trips.map(([route, stops], i) => ({ id: String(i + 1), service: "s", route, way: "", calls: [...stops].map((s, j) => ({ stop: s, station: s, minute: i + j })) })),
  dates: new Map([["s", new Set(["20270101"])]]), destination: (trip) => trip.calls.at(-1)!.stop, endName: (station) => station.toUpperCase(), keepTripIds: true, omitsEnd: true, usualFrom: 3, ...more,
});

test("the last stop in a live trip tells its destination if there is one answer, or if the trip surely ends there", () => {
  const ends = (omitsEnd: boolean, trips: string[], sign?: Network["destination"]) => {
    const { index } = small(trips.map((t) => ["A", t]), { omitsEnd, ...(sign && { destination: sign }) });
    return Object.fromEntries(Object.entries(index.ends).map(([stop, n]) => [stop, index.destinations[n]]));
  };
  assert.deepEqual(ends(true, ["wxy", "wxy"]), { x: "y" });
  assert.deepEqual(ends(true, ["wxy", "wxz"]), {}); // two answers
  assert.deepEqual(ends(false, ["wxy", "wxz"]), { y: "y", z: "z" });
  // Trips with different signs end at one stop. Its own name is always true.
  assert.deepEqual(ends(false, ["wxy", "xy"], (trip) => `sign ${trip.id}`), { y: "Y" });
});

test("a line with few trains at a station is not listed for it, unless no other has more", () => {
  const routes = (...trips: [string, string][]) => small(trips).stations.find((s) => s.id === "bart:w")!.routes;
  assert.deepEqual(routes(["A", "wx"], ["A", "wx"], ["A", "wx"], ["B", "wx"], ["B", "wx"]), ["A"]);
  assert.deepEqual(routes(["A", "wx"], ["A", "wx"], ["B", "wx"]), ["A"]);
  assert.deepEqual(routes(["A", "wx"], ["B", "wx"]), ["A", "B"]);
});

test("the same input gives the same build number, whatever the time", () => {
  assert.equal(pack(muni(sf, FROM), "2030-01-01T00:00:00Z").index.build, muniPacked.index.build);
  const changed = pack(muni(edit(sf, "stop_times.txt", "06:05:00", "06:04:00"), FROM), "2026-12-27T00:00:00Z");
  assert.notEqual(changed.index.build, muniPacked.index.build);
  for (const t of muniPacked.timetables.values()) assert.equal(t.build, muniPacked.index.build);
});

test("a system with too few stations, or a timetable that does not cover today, is refused", () => {
  assert.throws(() => checkSystem(bartPacked, "20261227"), /stations, expected/);
  const full = { ...bartPacked, stations: Array.from({ length: 50 }, () => bartPacked.stations[0]!) };
  assert.throws(() => checkSystem(full, "20280101"), /covers/);
});

const place = (id: string, more: Partial<Station> = {}): Station => ({ id: id as Station["id"], system: id.split(":")[0] as Station["system"], name: "X", lat: 37.8, lon: -122.4, routes: ["N"], ...more });

test("bad stations are refused", () => {
  checkStations([place("muni:1"), place("muni:2", { name: "Y" })]);
  for (const bad of [[place("muni:1"), place("muni:1", { name: "Y" })], [place("muni:1"), place("muni:2")], [place("muni:1", { lat: 40.7 })], [place("muni:1", { lon: NaN })], [place("muni:1", { name: " " })], [place("muni:1", { routes: [] })]]) {
    assert.throws(() => checkStations(bad));
  }
});

test("two BART files may use one service name for different days", () => {
  // Both Sunday timetables.
  const service = (files: GtfsFiles, trip: string) => [...csvRecords(files["trips.txt"]!, ["trip_id", "service_id"])].find((t) => t.trip_id === trip)!.service_id;
  const [name, other] = [service(january, "2062723"), service(august, "1973605")];
  const same = Object.fromEntries(Object.entries(january).map(([file, text]) => [file, text.replaceAll(name, other)]));
  const count = (p: Packed) => ["2026-12-27", "2027-01-04", "2027-01-10", "2027-01-13", "2027-01-17"].map((date) => day(p, "RICH", date).map((r) => r.trip));
  assert.notEqual(name, other);
  assert.deepEqual(count(packed(bart([august, same], FROM))), count(bartPacked));
});

test("stations of one complex get one name", () => {
  const codes: [string, number, number][] = [["EMBR", 37.7928, -122.397], ["MONT", 37.7892, -122.4016], ["POWL", 37.7846, -122.4073], ["CIVC", 37.7794, -122.4138], ["BALB", 37.7217, -122.4475], ["MLBR", 37.6002, -122.3868]];
  const list = codes.map(([id, lat, lon]) => place(`bart:${id}`, { lat, lon, name: `${id} Street` }));
  addComplexes("bart", list);
  assert.deepEqual(list.map((s) => s.name), ["Embarcadero", "Montgomery", "Powell", "Civic Center", "Balboa Park", "Millbrae"]);
});

test("each system's part of a complex must be there, once, and in the right place", () => {
  const complexes = (system: "muni" | "caltrain", ...stations: Station[]) => { addComplexes(system, stations); return stations.map((s) => [s.name, s.complex]); };
  assert.deepEqual(complexes("caltrain", place("caltrain:m", { name: "Millbrae", lat: 37.6, lon: -122.3868 }), place("caltrain:x")), [["Millbrae", "bayarea:millbrae"], ["X", undefined]]);
  assert.throws(() => complexes("caltrain", place("caltrain:x")), /millbrae: found 0 caltrain/);
  assert.throws(() => complexes("caltrain", place("caltrain:m", { name: "Millbrae", lat: 37.61, lon: -122.3868 })), /too far/);
  assert.throws(() => complexes("caltrain", place("caltrain:m", { name: "Millbrae" }), place("caltrain:n", { name: "Millbrae" })), /found 2/);
  assert.throws(() => complexes("muni", place("muni:1", { name: "Embarcadero", lat: 37.793, lon: -122.397 })), /montgomery: found 0 muni/);
});

test("large falls since the last build are found, small ones are not", () => {
  const figures: Stats = { stations: 50, lastDate: "20270801", departures: { weekday: 1000, saturday: 800, sunday: 700 }, lines: { "Red North, weekday": 100, "Red North, saturday": 40 } };
  const keys = (x: Partial<Stats>) => drops("bart", figures, { ...figures, ...x }).map((d) => d.key);
  assert.deepEqual(keys({ stations: 49, departures: { weekday: 901, saturday: 721, sunday: 631 }, lines: { "Red North, weekday": 51, "Red North, saturday": 20 } }), []);
  assert.deepEqual(keys({ stations: 48, departures: { weekday: 899, saturday: 719, sunday: 629 }, lines: { "Red North, weekday": 49, "Red North, saturday": 19 }, lastDate: "20270731" }),
    ["bart.stations", "bart.weekday", "bart.saturday", "bart.sunday", "bart.Red-North-weekday", "bart.Red-North-saturday", "bart.lastDate"]);
  assert.deepEqual(keys({ lines: { "Red North, weekday": 100 } }), ["bart.Red-North-saturday"]);
  // No Saturday is left in the timetable.
  assert.deepEqual(keys({ departures: { weekday: 1000, sunday: 700 }, lines: { "Red North, weekday": 100 } }), []);
});

test("Muni's last day is that of its trains, not its buses (made up)", () => {
  const files = (services: string) => ({
    "routes.txt": "route_id,route_type\nN,0\nF,5\n22,3\n", "trips.txt": "route_id,service_id\nN,week\nF,extra\n22,bus\n",
    "calendar.txt": `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n${services}`, "calendar_dates.txt": "service_id,date,exception_type\n",
  });
  assert.equal(muniLastDate(files("week,1,1,1,1,1,0,0,20270101,20270117\nbus,1,1,1,1,1,1,1,20270101,20270201\n")), "20270115"); // a Friday
  assert.equal(muniLastDate(files("week,1,1,1,1,1,0,0,20270101,20270117\nextra,0,0,0,0,0,0,1,20270101,20270117\n")), "20270117");
  assert.throws(() => muniLastDate(files("bus,1,1,1,1,1,1,1,20270101,20270201\n")), /no days with rail service/);
});
