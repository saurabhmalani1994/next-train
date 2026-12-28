// HTML pieces for the mockups. Colours are the values the providers and timetable carry.
import { writeFileSync } from "node:fs";
const here = new URL("./", import.meta.url);

const COLOR = { 1:"D82233",2:"D82233",3:"D82233",4:"009952",5:"009952",6:"009952","6X":"009952",7:"9A38A1","7X":"9A38A1",A:"0062CF",C:"0062CF",E:"0062CF",B:"EB6800",D:"EB6800",F:"EB6800",FX:"EB6800",M:"EB6800",G:"799534",J:"8E5C33",Z:"8E5C33",L:"7C858C",S:"7C858C",SIR:"08179C",N:"F6BC26",Q:"F6BC26",R:"F6BC26",W:"F6BC26",
  "NWK-WTC":"D93A30","HOB-WTC":"65C100","JSQ-33":"FF9900","HOB-33":"4D92FB",NEC:"DD3439",NJCL:"03A3DF",RARV:"F2A537",MOBO:"E66859",GLAD:"A4C9AA","M&E":"08A652","M/B":"FFD411",
  EWL:"009645",NSL:"D42E12",NEL:"9900AA",CCL:"FA9E0D",DTL:"005EC4",TEL:"9D5B25",
  // Bay Area: from the official GTFS files, December 2026.
  "bart:Yellow":"FFFF33","bart:Orange":"FF9933","bart:Green":"339933","bart:Red":"FF0000","bart:Blue":"0099CC","bart:OAK":"B0BEC7",
  "muni:J":"A96614","muni:K":"437C93","muni:L":"942D83","muni:M":"008547","muni:N":"005B95","muni:T":"BF2B45","muni:F":"B49A36",
  "cal:Local":"DCDDDE","cal:Limited":"99D7DC","cal:Express":"CE202F","cal:South County":"FAE4A7" };
const WHITE = new Set("1 2 3 4 5 6 6X 7 7X A C E B D F FX M G J Z L S SIR NWK-WTC EWL NSL NEL DTL TEL bart:Green bart:Red bart:Blue muni:J muni:K muni:L muni:M muni:N muni:T cal:Express".split(" "));
const PATH = /^(NWK|HOB|JSQ)-/, NJT = /^(NEC|NJCL|RARV|M&E|M\/B|GLAD|MOBO)$/, MRT = /^(EWL|NSL|NEL|CCL|DTL|TEL)$/;

/** Under 1.4:1 on a white board: such a badge gets a thin outline there. */
const lum = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
const pale = (h) => 1.05 / (lum(h) + 0.05) < 1.4;

/** "bus:7" is a Singapore bus: the system picks the shape, never the label alone. */
export function bullet(route, size = "") {
  if (route.startsWith("bus:")) return `<span class="b bus ${size}" aria-hidden="true"><span>${route.slice(4)}</span></span>`;
  const style = COLOR[route] ? ` style="--c:#${COLOR[route]};--t:#${WHITE.has(route) ? "fff" : "000"}"` : "";
  const b = (cls, text) => `<span class="b ${cls}${COLOR[route] && pale(COLOR[route]) ? " pale" : ""} ${size}" aria-hidden="true"${style}><span>${text}</span></span>`;
  const [sys, label] = route.split(":");
  if (sys === "bart") return b("pill word", label);
  if (sys === "muni") return b("circle", label);
  if (sys === "cal") return size === "" && label.includes(" ") ? b("tag word two", label.replace(" ", "<br>")) : b("tag word", label);
  if (PATH.test(route)) return size === "sm" ? b("plate one", route) : b("plate", route.replace("-", "<br>"));
  if (NJT.test(route)) return b("tag", route.replace("&", "&amp;"));
  if (MRT.test(route)) return b("pill", route);
  if (/^.X$/.test(route)) return b("diamond", route[0]);
  return route.length > 1 ? b(route === "SIR" ? "long ring" : "long", route) : b("circle", route);
}
const say = (r) => /^.X$/.test(r) ? `${r[0]} express` : /^bart:/.test(r) ? (r === "bart:OAK" ? "Oakland Airport train" : `${r.slice(5)} Line`) : r.replace("bus:", "Bus ").replace(/^(muni|cal):/, "");
/** Never leave "St" or "Av" alone on a line. */
const tie = (name) => name.split(" ").length < 3 ? name : name.replace(/ (\S{1,4})$/, "&nbsp;$1");
const svg = (d, s = 20) => `<svg style="width:${s / 16}rem;height:${s / 16}rem" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const I = {
  clock: svg('<circle cx="12" cy="12" r="9.5"/><path d="M12 6v6.5l4 2.5"/>', 15),
  alert: svg('<path d="M12 2.5 22.5 21h-21z"/><path d="M12 9v6M12 17v2"/>', 22),
  find: svg('<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 6 6"/>', 22),
  again: svg('<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 2v5.5H15"/>', 22),
  next: svg('<path d="M3 12h17M13 4.5 20.5 12 13 19.5"/>', 20),
  down: svg('<path d="M12 3v17M4.5 13 12 20.5 19.5 13"/>', 20),
  here: svg('<circle cx="12" cy="12" r="6.5"/><path d="M12 1v4.5M12 18.5V23M1 12h4.5M18.5 12H23"/>', 22),
};
const LIVE = (t) => `<span class="state"><span class="dot"></span>Live</span><span>updated ${t}</span>`;
/** The feed was over 60 s old when it arrived: say so in place of "updated". */
const LATE = (n, mixed) => `<span class="state"><span class="dot${mixed ? " half" : ""}"></span>${mixed ? "Live and scheduled" : "Live"}</span><span class="state">data ${n} min old</span>`;
/** The credit 511.org asks for, right under the times it covers. */
const FROM511 = `
      <a class="src" href="https://www.511.org">Data provided by 511.org</a>`;
const MIXED = (t) => `<span class="state"><span class="dot half"></span>Live and scheduled</span><span>at ${t}</span>`;
const clock = (t) => { const [n, u] = t.split(" "); return `<span class="n">${n}</span><span class="u">${u}</span>`; };
const when = (t) => {
  if (typeof t === "number") return t < 1 ? `<div class="when"><span class="now">Now</span></div>` : `<div class="when"><span class="n">${t}</span><span class="u">min</span></div>`;
  if (t[0] === "~") return `<div class="when clock old">${clock(t.slice(1))}<span class="cap">old time</span></div>`;
  if (t[0] === "!") return `<div class="when clock overdue"><span class="n">Delayed</span><span class="cap">due ${t.slice(1)}</span></div>`;
  if (t[0] === "x") return `<div class="when clock cancelled">${clock(t.slice(1))}<span class="cap">cancelled</span></div>`;
  return `<div class="when clock">${clock(t)}<span class="cap">${I.clock}scheduled</span></div>`;
};
/** Second line: no AM or PM, a clock icon for "scheduled", and breaks only between times. */
const second = (html) => html.split(/(<b>.*?<\/b>|<[^>]+>)/).map((part) => part[0] === "<" ? part : part
  .replace(/(\d:\d\d) [AP]M/g, "$1").split(/(?<=,) /).map((x) => /\d/.test(x)
    ? `<span class="nb">${x.replace(/scheduled /, `${I.clock}<span class="vh">scheduled </span>`)}</span>` : x).join(" ")).join("");
/** [route, destination, time, following text] ; a number is live minutes, "6:14 PM" scheduled, "~6:14 PM" old, "x6:14 PM" cancelled, "!5:40 PM" overdue. */
export const row = ([r, dest, t, then], size) => `
      <li class="row"><span class="vh">${say(r)} to</span>${bullet(r, size)}<div class="txt"><div class="dest">${tie(dest).replace(/\/(?=\w)/g, "/<wbr>")}</div>${then ? `<div class="then">${/^</.test(then) ? second(then) : `<span>${second(then)}</span>`}</div>` : ""}</div>${when(t)}</li>`;
export const list = (rows, size) => `<ul>${rows.map((r) => row(r, size)).join("")}
    </ul>`;
const dir = (name, rows, more) => `
    <h3 class="dir">${name}</h3>
    ${list(rows)}${more ? `
    <button class="more"><span>More</span><span class="vh"> ${name}: ${more.map(say).join(", ")}</span><span class="set">${more.map((r) => bullet(r, "sm")).join("")}</span>${I.down}</button>` : ""}`;
const sysOf = (r) => r.includes(":") ? r.split(":")[0] : "";
/** At a place with several systems, each system's bullets start a new line. */
const brk = (routes, i) => i && sysOf(routes[i]) !== sysOf(routes[i - 1]) ? `<i class="brk"></i>` : "";
const strip = (routes, on, quiet) => routes.length > 3 && !quiet
  ? `<div class="strip filter" role="group" aria-label="Show one line"${on ? " data-on" : ""}>${routes.map((r, i) => `${brk(routes, i)}<button aria-pressed="${r === on}" aria-label="${say(r)}">${bullet(r, "md")}</button>`).join("")}</div>`
  : `<div class="strip" role="img" aria-label="Lines: ${routes.map(say).join(", ")}">${routes.map((r, i) => brk(routes, i) + bullet(r, "sm")).join("")}</div>`;
const sign = (name, meta, routes = [], { small, on, cls = "" } = {}) => `
    <header class="sign ${small ? "small" : ""} ${cls}">
      ${small ? `<h2><button>${name}${I.next}</button></h2>` : `<h1>${name}</h1>`}
      <div class="meta">${meta}</div>
      ${routes.length ? strip(routes, on, small) : ""}
    </header>`;
const band = (title, text) => `
    <div class="band" role="status">${I.alert}<strong>${title}</strong>${text ? `<p>${text}</p>` : ""}</div>`;
/** A place served by several systems: one sign, then a panel for each system. */
const panel = (name, state) => `
    <header class="panel"><h2>${name}</h2><div class="meta">${state}</div></header>`;
const station = (...parts) => `
  <section class="station">${parts.join("")}
  </section>`;
const board = (html, cls = "") => `
    <div class="board ${cls}">${html}
    </div>`;
const pick = (name, sub, routes, far) => `
      <li><button class="pick"><span><span class="dest">${name}</span><span class="strip">${routes.map((r) => bullet(r, "sm")).join("")}</span><span class="vh">${routes.map(say).join(", ")}</span></span><span class="far">${sub}<br>${far}</span></button></li>`;
const bar = (a = "Stations", b = "Refresh") => `
<nav class="bar" aria-label="Actions"><div><button>${I.find}${a}</button><button>${I.again}${b}</button></div></nav>`;

function page(file, title, body, { actions = bar(), css = "" } = {}) {
  writeFileSync(new URL(`${file}.html`, here), `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<link rel="stylesheet" href="train-time.css">${css}
</head>
<body>${body && `
<main>${body}
</main>`}${actions}
</body>
</html>
`);
}

export { say, tie, page, sign, board, panel, band, station, dir, pick, bar, LIVE, MIXED, LATE, FROM511 };
