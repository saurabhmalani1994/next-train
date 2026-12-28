// Writes the static mockups. Run: node docs/design/mockups/build.mjs   All times are sample data.
import { page, sign, board, panel, band, station, dir, pick, bar, bullet, list, I, LIVE, MIXED, LATE, FROM511 } from "./kit.mjs";

const sect = (t) => `
  <h2 class="sect">${t}</h2>`;
const note = (h, p, btns = "") => `
      <div class="note"><h3>${h}</h3><p>${p}</p>${btns && `<div class="btns">${btns}</div>`}</div>`;
const btn = (t, line) => `<button class="btn${line ? " line" : ""}">${t}</button>`;
const small = (name, meta, routes, rows, size = "md") => station(sign(name, meta, routes, { small: true }), board(list(rows, size), "small-rows"));
const TIMETABLE = `<span class="state">Timetable</span><span>delays not known</span>`;

const JAY = ["A", "C", "F", "FX", "N", "R", "W"];
const jay = station(sign("Jay St-MetroTech", `<span>Subway, 300 ft</span>${MIXED("5:42 PM")}`, JAY),
  board(dir("Manhattan", [["F", "Jamaica-179 St", 1, "then 8 min, scheduled 5:57 PM"], ["A", "Inwood-207 St", 4, "then 13 min"], ["R", "Forest Hills-71 Av", "5:48 PM", "in 6 min, then 5:56 PM"]], ["C", "FX"])
    + dir("Outbound", [["C", "Euclid Av", "!5:40 PM", "then 11 min"], ["FX", "Coney Island-Stillwell Av", 3, "then scheduled 6:05 PM"], ["A", "Far Rockaway-Mott Av", "5:49 PM", "in 7 min, then 6:09 PM"]], ["F"])
    + dir("Southbound", [["R", "Bay Ridge-95 St", 5, "then 13 min"]])));

page("01-nearest", "Nearest station", jay + `
  <h2 class="sect">Also nearby</h2>` + station(sign("Borough Hall", `<span>Subway, 0.2 mi</span>${LIVE("5:42 PM")}`, ["2", "3", "4", "5"], { small: true }),
  board(list([["4", "Crown Hts-Utica Av", 2, "Outbound, then 9 min"], ["2", "Wakefield-241 St", 3, "Manhattan, then 12 min"]], "md"), "small-rows")));

page("02-several-systems", "Several stations nearby", station(
  sign("33rd Street", `<span>PATH, 250 ft</span>${LIVE("5:42 PM")}`, ["JSQ-33", "HOB-33"]),
  board(dir("To New Jersey", [["JSQ-33", "Journal Square", 4, "then 14, 24 min"], ["HOB-33", "Hoboken", 9, "then 21 min"]])))
  + sect("Also nearby")
  + small("34 St-Herald Sq", `<span>Subway, 400 ft</span>${LIVE("5:42 PM")}`, ["B", "D", "F", "FX", "M", "N", "Q", "R", "W"], [["Q", "96 St", 1, "Uptown, then 9 min"], ["F", "Coney Island-Stillwell Av", 2, "Downtown, then 10 min"]])
  + small("New York Penn Station", `<span>NJ Transit, 0.2 mi</span>${TIMETABLE}`, ["NEC", "NJCL", "M&E", "RARV"], [["NEC", "Trenton Transit Center", "5:52 PM", "then 6:14 PM"], ["NJCL", "Long Branch", "6:07 PM", "then 7:07 PM"]], ""));

const tsq = ["1", "2", "3", "7", "7X", "A", "C", "E", "N", "Q", "R", "S", "W"];
page("03-large-station", "A large station", station(
  sign("Times Sq-42 St", `<span>Subway, 200 ft</span>${MIXED("5:42 PM")}`, tsq),
  board(dir("Uptown", [["1", "Van Cortlandt Park-242 St", 1, "then 6, 12 min"], ["Q", "96 St", 2, "then 12, 20 min"], ["3", "Harlem-148 St", "5:45 PM", "in 3 min, then 11 min live"], ["A", "Inwood-207 St", 4, "<span>then 12 min</span><span>at Port Authority</span>"]], ["2", "C", "E", "N", "R", "W"])
    + dir("Downtown", [["3", "New Lots Av", 0, "then 9, 17 min"], ["N", "Coney Island-Stillwell Av", 5, "then 16 min"], ["1", "South Ferry", 6, "then 12 min"], ["2", "Flatbush Av-Brooklyn College", "5:49 PM", "in 7 min, then 5:57 PM"]], ["A", "C", "E", "Q", "R", "W"])
    + dir("Queens", [["7X", "Flushing-Main St", 3, "then 11 min"], ["7", "Flushing-Main St", "5:47 PM", "in 5 min, then 5:51 PM"]])
    + dir("Hudson Yards", [["7", "34 St-Hudson Yards", 2, "then 5, 8 min"]])
    + dir("Grand Central", [["S", "Grand Central-42 St", 2, "then 7, 12 min"]]))));
page("04-large-station-one-line", "A large station, one line", station(
  sign("Times Sq-42 St", `<span>Subway, 200 ft</span>${LIVE("5:42 PM")}`, tsq, { on: "Q" }),
  board(dir("Uptown", [["Q", "96 St", 2, "then 12, 20 min"]]) + dir("Downtown", [["Q", "Coney Island-Stillwell Av", 8, "then 17, 25 min"]])
    + `
    <button class="more"><span>Show all lines</span></button>`)));

const search = (q, regions) => `
  <div class="search">${regions ? `
    <div class="seg" role="group" aria-label="Region"><button aria-pressed="true">NY and NJ</button><button aria-pressed="false">Bay Area</button><button aria-pressed="false">Singapore</button></div>` : ""}
    <label class="field">${I.find}<span class="vh">Station name</span><input type="search" placeholder="Station name" value="${q}" autocomplete="off"></label>
  </div>`;
const creditsLink = `
  <button class="more credits-link"><span>Data and credits</span>${I.next}</button>`;
page("05-choose-station", "Choose a station", station(sign("Choose a station", "", []), search("14", true), board(`<ul>${
  pick("14 St", "Subway", ["F", "FX", "M"], "0.1 mi") + pick("14th Street", "PATH", ["HOB-33", "JSQ-33"], "0.1 mi") + pick("14 St", "Subway", ["1", "2", "3"], "0.2 mi")
  + pick("14 St-Union Sq", "Subway", ["4", "5", "6", "6X", "L", "N", "Q", "R", "W"], "0.4 mi") + pick("14 St", "Subway", ["A", "C", "E"], "0.5 mi") + pick("149 St-Grand Concourse", "Subway", ["2", "4", "5"], "7.4 mi")}</ul>`)) + creditsLink,
  { actions: bar("Stations", "Nearest").replace(/<button>.*?Stations<\/button>/, `<button>${I.next.replace('<svg style="', '<svg style="transform:scaleX(-1);')}Back</button>`).replace(I.again, I.here) });

page("06-first-run", "First run", "", { actions: `
<div class="first"><div>
  <div class="name">Train Time</div>
  <h1>The next train, nearest you.</h1>
  <p>Your phone will ask to share your location. Train Time uses it on this phone to pick the nearest station. Your position stays on your phone; only the codes of nearby stations are sent, to fetch times.</p>
  <button class="btn">Use my location${I.next}</button>
  <button class="btn line">Choose a station instead</button>
</div></div>` });

page("07-location-denied", "Location is off", station(sign("Choose a station", `<span>Location is off</span>`), search("", true), board(`
      <h3 class="dir">Last used</h3><ul>${pick("Jay St-MetroTech", "Subway", JAY, "") + pick("33rd Street", "PATH", ["HOB-33", "JSQ-33"], "")}</ul>${
  note("Want the nearest station?", "Allow location for this site in your browser settings, then tap Try again.", btn("Try again", true))}`)) + creditsLink, { actions: "" });

const oldRow = (r, d, t, n) => [r, d, "~" + t, n];
page("08-offline-old-times", "Offline, old times", station(
  sign("Jay St-MetroTech", `<span>Subway, 300 ft</span>`, JAY, { cls: "old" }),
  band("Old times, from 5:31 PM", "You are offline. These are 11 minutes old, and trains may have changed since."),
  board(dir("Manhattan", [oldRow("F", "Jamaica-179 St", "5:43 PM", "then 5:50, 5:57"), oldRow("A", "Inwood-207 St", "5:46 PM", "then 5:55"), oldRow("R", "Forest Hills-71 Av", "5:48 PM", "then 5:56")], ["C"])
    + dir("Outbound", [oldRow("FX", "Coney Island-Stillwell Av", "5:45 PM", ""), oldRow("A", "Far Rockaway-Mott Av", "5:49 PM", "then 6:09"), oldRow("C", "Euclid Av", "5:53 PM", "")], ["F"]) + dir("Southbound", [oldRow("R", "Bay Ridge-95 St", "5:47 PM", "then 5:55")]))));

page("09-no-trains", "No trains listed", station(
  sign("Broad St", `<span>Subway, 150 ft</span>${LIVE("1:12 AM")}`, ["J", "Z"]),
  board(note("No trains listed", "The live feed is working and shows no trains leaving here. Service may have ended for the night.")))
  + sect("Trains nearby")
  + small("Wall St", `<span>Subway, 500 ft</span>${LIVE("1:12 AM")}`, ["4", "5"], [["4", "Woodlawn", 6, "Uptown, then 26 min"], ["4", "New Lots Av", 14, "Downtown"]]));

page("10-one-system-failing", "One system failing", station(
  sign("World Trade Center", `<span>PATH, 200 ft</span>`, ["NWK-WTC", "HOB-WTC"]),
  band("PATH times are not available", "Trains may still be running. Check the signs in the station."),
  board(`<div class="note" style="padding-top:.125rem">${btn("Try PATH again", true)}</div>`))
  + sect("Still working nearby")
  + small("World Trade Center", `<span>Subway, 300 ft</span>${LIVE("5:42 PM")}`, ["E"], [["E", "Jamaica Center-York College", 5, "Uptown, then 12, 20 min"]])
  + small("WTC Cortlandt", `<span>Subway, 400 ft</span>${LIVE("5:42 PM")}`, ["1"], [["1", "Van Cortlandt Park-242 St", 3, "Uptown, then 9 min"], ["1", "South Ferry", 4, "Downtown, then 11 min"]]));

page("11-scheduled", "Scheduled times", station(
  sign("Newark Penn Station", `<span>NJ Transit, 200 ft</span>${TIMETABLE}`, ["NEC", "NJCL", "RARV"]),
  board(list([["NEC", "New York Penn Station", "5:51 PM", "in 9 min, then 6:03 PM"], ["RARV", "Raritan", "5:58 PM", "<span>Raritan Valley Line</span><span>in 16 min, then 6:28 PM</span>"], ["NEC", "Trenton Transit Center", "6:04 PM", "<span>Northeast Corridor</span><span>in 22 min, then 6:32 PM</span>"], ["NJCL", "Long Branch", "6:19 PM", "<span>North Jersey Coast Line</span><span>in 37 min, then 7:19 PM</span>"]].map((x, i) => i ? x : [x[0], x[1], x[2], "<span>Northeast Corridor</span><span>" + x[3] + "</span>"]))))
  + sect("Also nearby")
  + small("Newark", `<span>PATH, 200 ft</span>${LIVE("5:42 PM")}`, ["NWK-WTC"], [["NWK-WTC", "World Trade Center", 6, "To New York, then 16 min"]]));

page("16-cancelled", "A cancelled train", station(
  sign("Newark Penn Station", `<span>NJ Transit, 200 ft</span>${LIVE("5:42 PM")}`, ["NEC", "NJCL", "RARV"]),
  board(list([["NEC", "New York Penn Station", 12, "<b>5:51 PM cancelled</b><span>Track 2, then 21 min</span>"], ["NEC", "Trenton Transit Center", 22, "Track 4, then 50 min"], ["RARV", "Raritan", "x5:58 PM", "No later train listed"]]))));

page("17-timetable-ended", "Timetable has ended", station(
  sign("Newark Penn Station", `<span>NJ Transit, 200 ft</span>`, ["NEC", "NJCL", "RARV"]),
  band("This timetable has ended", "It covers trains up to May 1. Trains may still run after that, but this app does not know their times yet."),
  board(`<div class="note" style="padding-top:.125rem">${btn("Check for a new timetable", true)}</div>`))
  + sect("Still working nearby")
  + small("Newark", `<span>PATH, 200 ft</span>${LIVE("5:42 PM")}`, ["NWK-WTC"], [["NWK-WTC", "World Trade Center", 6, "To New York, then 16 min"]]));

page("18-no-service-today", "No service in the coming day", station(
  sign("Meadowlands Rail Station", `<span>NJ Transit, 0.2 mi</span>${TIMETABLE}`, []),
  board(note("No trains in the next 24 hours", "The timetable has none for this station before Monday, 5:42 PM.")))
  + sect("Nearest station with trains")
  + small("Secaucus Upper Level", `<span>NJ Transit, 2.4 mi</span>${TIMETABLE}`, ["NEC", "NJCL"], [["NEC", "New York Penn Station", "5:49 PM", "in 7 min, then 5:58 PM"], ["NEC", "Trenton Transit Center", "6:01 PM", "in 19 min, then 6:29 PM"]], ""));

const CREDIT = `
  <p class="credit">Contains information from LTA bus and train datasets accessed on 27 December 2026 from LTA DataMall and data.gov.sg, which is made available under the terms of the <a href="https://datamall.lta.gov.sg/content/datamall/en/SingaporeOpenDataLicence.html">Singapore Open Data Licence version 1.0</a>.</p>`;
const load = (n, w) => `<span class="i"><span class="meter">${[0, 1, 2].map((i) => `<i${i < n ? ' class="on"' : ""}></i>`).join("")}</span>${w}</span>`;
const SEATS = load(1, "Seats"), STAND = load(2, "Standing"), FULL = load(3, "Limited standing");
const services = [["7", "Bedok Int", 3, SEATS + "<span>then 14, 25 min</span>"], ["14", "Bedok Int", 11, STAND + "<span>then 23 min</span>"], ["14e", "Bedok Int", 18, SEATS], ["16", "Bedok Int", 7, SEATS + "<span>then 20 min</span>"], ["36", "Changi Airport", 0, FULL + "<span>then 12 min</span>"], ["65", "Tampines Int", 5, STAND + "<span>then 16 min</span>"], ["77", "Marina Ctr Ter", 6, SEATS + "<span>then 19 min</span>"], ["106", "Shenton Way Ter", 8, STAND + "<span>then 17 min</span>"], ["111", "Ghim Moh Ter", "5:53 PM", "in 11 min, then 6:08 PM"], ["123", "Beach Stn Ter", 9, SEATS + "<span>then 21 min</span>"], ["124", "HarbourFront Int", 2, SEATS + "<span>then 13 min</span>"], ["143", "Toh Guan Rd", 13, SEATS + "<span>then 28 min</span>"], ["162", "Yio Chu Kang Int", 10, STAND + "<span>then 22 min</span>"], ["167", "Sembawang Int", "6:01 PM", "in 19 min"], ["171", "Yishun Int", 15, SEATS + "<span>then 31 min</span>"], ["174", "New Bridge Rd Ter", 9, SEATS], ["190", "New Bridge Rd Ter", 4, FULL + "<span>then 10, 16 min</span>"], ["502", "Soon Lee Bus Pk", 12, SEATS + "<span>then 27 min</span>"], ["518A", "Pasir Ris Dr 3", "6:05 PM", "in 23 min"], ["700", "Suntec City", 1, STAND + "<span>then 15 min</span>"]].map(([n, ...r]) => ["bus:" + n, ...r]);
const busNo = (v = "") => `
      <label class="field">${I.find}<span class="vh">Show one bus</span><input type="search" placeholder="Bus number" value="${v}" autocomplete="off"></label>`;
const orchard = sign("Orchard Stn/Tang Plaza", `<span>Bus stop 09047, 60 m</span>${MIXED("5:42 PM")}`);
page("12-singapore-bus", "Singapore bus stop", station(orchard, board(busNo() + list(services))) + CREDIT);
page("19-singapore-bus-one", "Singapore bus stop, one service", station(orchard, board(busNo("14") + list(services.filter((x) => x[0].startsWith("bus:14"))) + `
    <button class="more"><span>Show all buses</span></button>`)) + CREDIT);

const line = (r, name, body) => `
      <li class="row info">${bullet(r)}<div class="txt"><div class="dest">${name}</div>${body}</div></li>`;
const crowd = (n, w) => `<div class="then">${load(n, `<span>${w} crowding</span>`)}</div>`;
const noTimes = note("No train times for MRT", "There is no public live feed of them. The signs on the platform show the next train.");
const outram = sign("Outram Park", `<span>MRT, 180 m</span><span>checked 5:42 PM</span>`, ["EWL", "NEL", "TEL"]);
const sgh = sect("Buses nearby, with live times")
  + small("Outram Pk Stn/SGH", `<span>Bus stop, 120 m</span>${LIVE("5:42 PM")}`, ["bus:33", "bus:61", "bus:63", "bus:75"], [["bus:61", "Eunos Int", 2, SEATS + "<span>then 14 min</span>"], ["bus:33", "Bedok Int", 5, STAND + "<span>then 16 min</span>"]], "") + CREDIT;
page("13-singapore-mrt", "Singapore MRT station", station(outram, board(`${noTimes}
      <h3 class="dir">Lines here now</h3><ul>${
    line("EWL", "East West Line", `<p class="alert">${I.alert}<b class="long">EWL: Due to a track fault, please expect additional travelling time of 10 minutes between Queenstown and Boon Lay. Free regular bus services are available at designated bus stops between Queenstown and Boon Lay. Free bridging bus services will be available shortly.</b></p><button class="open">Read all</button>` + crowd(3, "High"))
    + line("NEL", "North East Line", `<p>No disruption reported</p>` + crowd(2, "Moderate"))
    + line("TEL", "Thomson-East Coast Line", `<p>No disruption reported</p>` + crowd(1, "Low"))}</ul>`)) + sgh);
page("20-singapore-mrt-unknown", "MRT, disruption reports not available", station(outram, board(`${noTimes}
      <h3 class="dir">Lines here now</h3><ul>${["EWL,East West Line,3,High", "NEL,North East Line,2,Moderate", "TEL,Thomson-East Coast Line,1,Low"].map((x) => x.split(",")).map(([r, n, c, w]) => line(r, n, `<p><b>Disruption status not known</b></p>` + crowd(+c, w))).join("")}</ul>`)) + sgh);

page("15-some-lines-missing", "Some lines missing", station(
  sign("14 St-Union Sq", `<span>Subway, 200 ft</span>${LIVE("5:42 PM")}`, ["4", "5", "6", "6X", "L", "N", "Q", "R", "W"]),
  band("No times for L", "Its feed is not answering. The other lines here are live."),
  board(dir("Uptown", [["6", "Pelham Bay Park", 1, "then 5, 9 min"], ["5", "Eastchester-Dyre Av", 3, "then 12 min"], ["N", "Astoria-Ditmars Blvd", 6, "then 15 min"]], ["4", "6X", "Q", "R", "W"])
    + dir("Downtown", [["4", "Crown Hts-Utica Av", 2, "then 8 min"], ["R", "Bay Ridge-95 St", 4, "then 14 min"], ["6", "Brooklyn Bridge-City Hall", 5, "then 10 min"]], ["5", "N", "Q", "W"]))));

page("14-loading", "Getting times", station(sign("Jay St-MetroTech", `<span>Subway, 300 ft</span><span class="state">Getting times</span>`, JAY, { cls: "loading" }), board(`<div style="min-height:20rem"></div>`)), { actions: bar("Stations", `<span>Refresh<span class="ing">ing</span></span>`) });

// ---- San Francisco Bay Area
const B = (x) => "bart:" + x, M = (x) => "muni:" + x, C = (x) => "cal:" + x;
const EMB = [...["Yellow", "Red", "Green", "Blue"].map(B), ...["J", "K", "L", "M", "N"].map(M)];
const embBart = board(dir("Platform 1", [[B("Yellow"), "SFO Airport", 2, "then 22, 42 min"], [B("Blue"), "Daly City", 5, "then 25 min"], [B("Red"), "Millbrae", 9, "then 29 min"], [B("Green"), "Daly City", 13, "then 33 min"]])
  + dir("Platform 2", [[B("Red"), "Richmond", 0, "then 20, 40 min"], [B("Yellow"), "Antioch", 4, "then 14, 24 min"], [B("Green"), "Berryessa", 8, "then 28 min"], [B("Blue"), "Dublin/Pleasanton", 16, "then 36 min"]]));
const embMuni = board(dir("Outbound", [[M("N"), "Ocean Beach", 1, "then 9, 18 min"], [M("L"), "S.F. Zoo", 3, "then 13 min"], [M("J"), "Balboa Park", 6, "then 16 min"], [M("M"), "Balboa Park", "5:51 PM", "<span>in 9 min</span><span>via S.F. State</span>"]], [M("K")])
  + dir("Inbound", [[M("N"), "Caltrain/Ballpark", 3, "then 12 min"]]) + FROM511);
const emb = (on) => sign("Embarcadero", "<span>BART and Muni, 200&nbsp;ft</span>", EMB, { on });
page("21-shared-station", "A station shared by BART and Muni", station(emb(), panel("BART", LIVE("5:42 PM")), embBart, panel("Muni", MIXED("5:42 PM")), embMuni)
  + sect("Also nearby")
  + small("Don Chee Way/Steuart St", `<span>Muni, 0.2&nbsp;mi</span>${LIVE("5:42 PM")}`, [M("F")], [[M("F"), "Fisherman's Wharf", 4, "Inbound, then 15 min"], [M("F"), "Castro", 7, "Outbound, then 19 min"]])
  + small("Montgomery St", `<span>BART and Muni, 0.3&nbsp;mi</span>${LIVE("5:42 PM")}`, EMB, [[B("Red"), "Richmond", 3, "Platform 2, then 23 min"], [M("N"), "Ocean Beach", 2, "Outbound, then 10 min"]]) + FROM511);
page("22-shared-station-one-line", "A shared station, one line", station(emb(M("N")), panel("Muni", LIVE("5:42 PM")),
  board(dir("Outbound", [[M("N"), "Ocean Beach", 1, "then 9, 18 min"]]) + dir("Inbound", [[M("N"), "Caltrain/Ballpark", 3, "then 12 min"]]) + `
    <button class="more"><span>Show all lines</span></button>` + FROM511)));
page("23-shared-station-one-failing", "A shared station, one system failing", station(emb(), panel("BART", ""),
  band("BART times are not available", "Trains may still be running. Check the signs in the station."),
  board(`<div class="note" style="padding-top:.125rem">${btn("Try BART again", true)}</div>`), panel("Muni", MIXED("5:42 PM")), embMuni));
page("24-bart-caltrain", "BART and Caltrain", station(
  sign("Millbrae", "<span>BART and Caltrain, 350&nbsp;ft</span>", [B("Red"), B("Yellow"), C("Local"), C("Limited"), C("Express")]),
  panel("BART", LIVE("5:42 PM")),
  board(dir("Platform 3", [[B("Red"), "Richmond", 6, "then 26, 46 min"]])),
  panel("Caltrain", LIVE("5:42 PM")),
  board(dir("Northbound", [[C("Express"), "San Francisco", 4, "then 34 min"], [C("Local"), "San Francisco", 11, "then 41 min"], [C("Limited"), "San Francisco", 19, "then 49 min"]])
    + dir("Southbound", [[C("Local"), "Tamien", 8, "then 38 min"], [C("Express"), "San Jose Diridon", 14, "then 44 min"], [C("Limited"), "San Jose Diridon", "x6:03 PM", "No later train listed"]]) + FROM511)));
page("25-caltrain-scheduled", "Caltrain, timetable only", station(
  sign("San Francisco", `<span>Caltrain, 150&nbsp;ft</span>${TIMETABLE}`, ["Local", "Limited", "Express"].map(C)),
  board(dir("Southbound", [[C("Express"), "San Jose Diridon", "5:49 PM", "in 7 min, then 6:19 PM"], [C("Local"), "San Jose Diridon", "5:55 PM", "in 13 min, then 6:25 PM"], [C("Limited"), "San Jose Diridon", "6:04 PM", "in 22 min"]])))
  + sect("Also nearby")
  + small("King St & 4th St", `<span>Muni, 300&nbsp;ft</span>${LIVE("5:42 PM")}`, [M("N")], [[M("N"), "Ocean Beach", 2, "Outbound, then 11 min"], [M("N"), "Caltrain/Ballpark", 6, "Inbound, then 16 min"]])
  + small("4th St & King St", `<span>Muni, 400&nbsp;ft</span>${LIVE("5:42 PM")}`, [M("T")], [[M("T"), "Chinatown", 5, "Northbound, then 15 min"], [M("T"), "Sunnydale", 7, "Southbound, then 17 min"]]) + FROM511);
page("27-caltrain-south-county", "Caltrain with the South County train", station(
  sign("San Jose Diridon", `<span>Caltrain, 250&nbsp;ft</span>${LIVE("5:42 PM")}`, ["Local", "Limited", "Express", "South County"].map(C)),
  board(dir("Northbound", [[C("Local"), "San Francisco", 6, "then 36 min"], [C("Express"), "San Francisco", 13, "then 43 min"], [C("Limited"), "San Francisco", 24, "then 54 min"]])
    + dir("Southbound", [[C("South County"), "Gilroy", 9, "then 69 min"], [C("Local"), "Tamien", 17, "then 47 min"]]) + FROM511)));
page("26-bart-large", "A BART station with four platforms", station(
  sign("MacArthur", `<span>BART, 400&nbsp;ft</span>${LIVE("5:42 PM")}`, ["Yellow", "Orange", "Red"].map(B)),
  board(dir("Platform 1", [[B("Orange"), "Richmond", 1, "then 21, 41 min"], [B("Red"), "Richmond", 8, "then 28 min"]])
    + dir("Platform 2", [[B("Red"), "Millbrae", 3, "then 23 min"], [B("Orange"), "Berryessa", 12, "then 32 min"]])
    + dir("Platform 3", [[B("Yellow"), "Antioch", 5, "then 15, 25 min"]]) + dir("Platform 4", [[B("Yellow"), "SFO Airport", 7, "then 27 min"]]))));

// ---- Late data, and where the data comes from
page("28-late-data", "Subway data over a minute old", station(sign("Jay St-MetroTech", `<span>Subway, 300 ft</span>${LATE(1, true)}`, JAY),
  board(dir("Manhattan", [["F", "Jamaica-179 St", 1, "then 8 min, scheduled 5:57 PM"], ["A", "Inwood-207 St", 4, "then 13 min"], ["R", "Forest Hills-71 Av", "5:48 PM", "in 6 min, then 5:56 PM"]], ["C", "FX"])
    + dir("Southbound", [["R", "Bay Ridge-95 St", 5, "then 13 min"]])))
  + sect("Also nearby") + small("Borough Hall", `<span>Subway, 0.2 mi</span>${LATE(1)}`, ["2", "3", "4", "5"], [["4", "Crown Hts-Utica Av", 2, "Outbound, then 9 min"], ["2", "Wakefield-241 St", 3, "Manhattan, then 12 min"]]));

const credits = (...items) => `<ul class="cred">${items.map(([name, text, link, url]) => `
      <li><div class="dest">${name}</div><p>${text}</p>${link ? `<a href="${url}">${link}</a>` : ""}</li>`).join("")}</ul>`;
const LTA = "https://datamall.lta.gov.sg/content/datamall/en/SingaporeOpenDataLicence.html";
page("29-data-and-credits", "Data and credits", station(sign("Data and credits", ""), board(
  note("Not an official app", "Train Time is not made, licensed or endorsed by any of the agencies below. Times may be wrong or late. Check the signs in the station."))
  + board(`
      <h2 class="dir">New York and New Jersey</h2>${credits(
    ["MTA subway", "Subway data from the MTA, delivered through this app's own server. It may not be real time."],
    ["NJ Transit", "Data from NJ Transit, redistributed by this app. It may be wrong or late."],
    ["PATH", "This app is not made or endorsed by PATH."])}
      <h2 class="dir">San Francisco Bay Area</h2>${credits(
    ["BART", "BART data provided by Bay Area Rapid Transit. This app is not made or endorsed by BART.", "BART licence", "https://www.bart.gov/dla"],
    ["Live Muni and Caltrain times", "Data provided by 511.org", "511.org", "https://www.511.org"],
    ["Caltrain", "Caltrain data provided by the Peninsula Corridor Joint Powers Board. This app is not made or endorsed by Caltrain.", "Caltrain developer page", "https://www.caltrain.com/developer-resources"],
    ["Muni", "Muni schedules: Reproduced with permission granted by the City and County of San Francisco. The information has been provided by means of a nonexclusive, limited, and revocable license granted by the City and County of San Francisco. The City and County of San Francisco does not guarantee the accuracy, adequacy, completeness or usefulness of any information. The City and County of San Francisco provides this information \"as is,\" without warranty of any kind, express or implied, including but not limited to warranties of merchantability or fitness for a particular purpose, and assumes no responsibility for anyone's use of the information.", "Muni data page", "https://www.sfmta.com/reports/gtfs-transit-data"])}
      <h2 class="dir">Singapore</h2>${credits(
    ["Land Transport Authority", "Contains information from LTA bus and train datasets accessed on 28 December 2026 from LTA DataMall and data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0.", "Singapore Open Data Licence", LTA])}
      <h2 class="dir">Typeface</h2>${credits(["Overused Grotesk", "Used under the SIL Open Font License, version 1.1.", "Font licence", "../fonts/LICENSE"])}`)),
  { actions: `
<nav class="bar" aria-label="Actions"><div><button>${I.next.replace('<svg style="', '<svg style="transform:scaleX(-1);')}Back</button></div></nav>` });

// ---- Reference sheet: every bullet shape and every kind of time, side by side.
const cell = (r, t, size) => `<li>${bullet(r, size)}<span>${t}</span></li>`;
const set = (title, items) => `<h3 class="dir">${title}</h3><ul class="cells">${items.map((i) => cell(...i)).join("")}</ul>`;
page("00-system", "Bullets and times", station(sign("Bullets", "<span>The system picks the shape. The data picks the colour.</span>"), board(
  set("Subway: circle, diamond for express", [["1", "1"], ["A", "A"], ["G", "G"], ["R", "R"], ["S", "S"], ["6X", "6X"], ["7X", "7X"], ["FX", "FX"], ["SIR", "SIR"]])
  + set("PATH: square plate, both ends", [["NWK-WTC", "row"], ["HOB-WTC", "row"], ["JSQ-33", "row"], ["HOB-33", "row"], ["NWK-WTC", "strip", "sm"], ["HOB-33", "strip", "sm"]])
  + set("NJ Transit: flat tag", [["NEC", "NEC"], ["NJCL", "NJCL"], ["MOBO", "MOBO"], ["RARV", "RARV"], ["M&E", "M&amp;E"], ["M/B", "M/B"]])
  + set("Singapore bus: number plate", [["bus:7", "7"], ["bus:36", "36"], ["bus:174", "174"], ["bus:518A", "518A"], ["bus:NR7", "NR7"]])
  + set("Singapore MRT and LRT: pill", [["EWL", "EWL"], ["NSL", "NSL"], ["CCL", "CCL"], ["DTL", "DTL"], ["TEL", "TEL"]])
  + set("BART: pill with the line's colour name", ["Yellow", "Orange", "Green", "Red", "Blue", "OAK"].map((x) => ["bart:" + x, "row"]).concat([["bart:Yellow", "list", "sm"]]))
  + set("Muni: circle", ["J", "K", "L", "M", "N", "T", "F"].map((x) => ["muni:" + x, x]))
  + set("Caltrain: flat tag with the service type", ["Local", "Limited", "Express", "South County"].map((x) => ["cal:" + x, "row"]).concat([["cal:Local", "list", "sm"], ["cal:South County", "list", "sm"]])))
  + sect("Kinds of time") + board(`<h3 class="dir">Live: bold minutes</h3>${list([["Q", "96 St", 4, "then 12, 20 min"]])}
    <h3 class="dir">Scheduled: light clock time, clock, word</h3>${list([["Q", "96 St", "5:46 PM", "in 4 min"]])}
    <h3 class="dir">Old: dashed clock time, words</h3>${list([["Q", "96 St", "~5:46 PM", "then 5:54"]])}
    <h3 class="dir">Live first, scheduled after</h3>${list([["Q", "96 St", 4, "then 12 min, scheduled 6:02 PM"]])}
    <h3 class="dir">Past its time, not gone yet</h3>${list([["Q", "96 St", "!5:40 PM", "then 8 min"]])}
    <h3 class="dir">Cancelled, nothing after it</h3>${list([["NEC", "Trenton Transit Center", "x6:04 PM", "No later train listed"]])}`)),
  { actions: "", css: "\n<style>.cells{display:flex;flex-wrap:wrap;gap:.75rem 1rem;padding:.25rem 0 1rem}.cells li{display:grid;justify-items:center;align-content:end;gap:.375rem;font-weight:500;font-size:.875rem}</style>" });
