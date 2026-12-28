/**
 * Departure rows. The number says what kind of time it is by its form: live is bold minutes,
 * scheduled is a light clock time with the word, old is a dashed clock time with the words.
 */
import { own } from "../badges.ts";
import { REGION_TIME_ZONE, SYSTEM_REGION, type Departure, type LineInfo, type Region, type System } from "@train-time/shared";
import { h, type Child } from "../dom.ts";
import { clockText, LATER, minutesUntil, otherDay, type Row } from "../model.ts";
import { bullet, sayRoute } from "./bullets.ts";
import { icon } from "./icons.ts";

const LOAD = { seats: ["Seats", 1], standing: ["Standing", 2], limited: ["Limited standing", 3] } as const;
const CROWDING = { low: ["Low", 1], moderate: ["Moderate", 2], high: ["High", 3] } as const;
const LINE_NAME: Record<string, string> = {
  NSL: "North South Line", EWL: "East West Line", NEL: "North East Line", CCL: "Circle Line", DTL: "Downtown Line",
  TEL: "Thomson-East Coast Line", BPL: "Bukit Panjang LRT", SLRT: "Sengkang LRT", PLRT: "Punggol LRT",
};

/** Keeps the last word of a long name with the one before, so "St" never sits alone on a line. */
export const tie = (name: string): string => {
  // A slash or an ampersand stays with the name before it.
  const slashed = name.replace(/ ([/&])/g, "\u00a0$1");
  return name.split(" ").length < 3 ? slashed : slashed.replace(/ ([^ ]{1,4})$/, "\u00a0$1");
};

const meter = (filled: number, words: string) =>
  h(
    "span",
    { class: "i" },
    h("span", { class: "meter", "aria-hidden": "true" }, [0, 1, 2].map((i) => h("i", { class: i < filled ? "on" : undefined }))),
    words,
  );

function clockParts(unix: number, system: System): Child[] {
  const [digits, half] = clockText(unix, SYSTEM_REGION[system]).split(/\s/);
  return [h("span", { class: "n" }, digits!), half && h("span", { class: "u" }, ` ${half}`)];
}

/** The weekday a time of this row is shown with, if any. */
type DayOf = (unix: number) => string | undefined;

/** Once one time of a row needs its weekday, every time of that day in the row has it, from the first on. */
function rowDays(system: System, times: number[], now: number): DayOf {
  const region = SYSTEM_REGION[system];
  const date = (unix: number) => halfDay(unix, region).split(" ")[0]!;
  const named = new Map(times.flatMap((t) => {
    const day = otherDay(t, now, region);
    return day ? [[date(t), day] as const] : [];
  }));
  return (unix) => named.get(date(unix));
}

function when(system: System, d: Row, now: number, dayOf: DayOf, showClock?: boolean): HTMLElement {
  const day = dayOf(d.departsAt);
  const cap = (words: string) => (day ? h("span", {}, h("span", { class: "day" }, `${day},`), ` ${words}`) : words);
  if (d.cancelled) {
    return h("div", { class: "when clock cancelled" }, clockParts(d.departsAt, system), h("span", { class: "cap" }, cap("cancelled")));
  }
  if (d.overdue && !d.old) {
    const due = clockText(d.departsAt, SYSTEM_REGION[system]);
    // Past its time and not gone: when it will leave is not known, so nothing counts.
    return h(
      "div",
      { class: "when clock overdue" },
      h("span", { class: "n" }, "Delayed"),
      h("span", { class: "cap" }, `due ${due}`),
    );
  }
  if (d.old) {
    return h("div", { class: "when clock old" }, clockParts(d.departsAt, system), h("span", { class: "cap" }, cap("old time")));
  }
  if (d.source === "scheduled") {
    return h("div", { class: "when clock" }, clockParts(d.departsAt, system), h("span", { class: "cap" }, icon("clock"), cap("scheduled")));
  }
  const minutes = minutesUntil(d.departsAt, now);
  const at = showClock && h("span", { class: "cap at" }, clockText(d.departsAt, SYSTEM_REGION[system]));
  return minutes === 0
    ? h("div", { class: "when" }, h("span", { class: "now" }, "Now"), at)
    : h("div", { class: "when" }, h("span", { class: "n" }, String(minutes)), h("span", { class: "u" }, " min"), at);
}

function hidden(el: HTMLElement): HTMLElement {
  el.setAttribute("aria-hidden", "true");
  return el;
}

/** The next departure in words. */
function sayTime(system: System, d: Row, now: number, dayOf: DayOf, showClock?: boolean): string {
  const region = SYSTEM_REGION[system];
  const day = dayOf(d.departsAt);
  const at = `${day ? `${day} ` : ""}${clockText(d.departsAt, region)}`;
  if (d.cancelled) return `${at}, cancelled`;
  if (d.overdue && !d.old) return `delayed, was due ${at}`;
  if (d.old) return [at, "old time", aboutText(d, now, "minutes")].filter(Boolean).join(", ");
  if (d.source === "scheduled") return `${at}, scheduled`;
  const minutes = minutesUntil(d.departsAt, now);
  const said = minutes === 0 ? "now" : `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return showClock ? `${said}, at ${at}` : said;
}

/** One time, which never splits across lines. */
const nb = (...children: Child[]): HTMLElement => h("span", { class: "nb" }, ...children);

/** Commas stay with the time before them; the line may break only between times. */
const list = (items: Child[][]): Child[] => items.flatMap((item, i) => [i > 0 && " ", nb(...item, i < items.length - 1 && ",")]);

/** The date and the half of the day: "12/28 PM". */
const halfDay = (unix: number, region: Region): string => {
  const date = new Intl.DateTimeFormat("en-US", { month: "numeric", day: "numeric", timeZone: REGION_TIME_ZONE[region] }).format(unix * 1000);
  return `${date} ${clockText(unix, region).split(/\s/)[1]}`;
};

/**
 * Clock times on the second line, for one row, in the order they stand. AM or PM is left out while it can be
 * taken from the time before: `known` is the first time of the row where that is a clock time, and now where
 * it is a count of minutes. In another half-day than that, a time says which.
 */
const shortClocks = (system: System, d: Row, now: number, dayOf: DayOf, showClock?: boolean) => {
  const region = SYSTEM_REGION[system];
  let known = d.old || d.overdue || d.source === "scheduled" || showClock ? d.departsAt : now;
  return (x: Departure): string => {
    const day = dayOf(x.departsAt);
    const [time, half] = clockText(x.departsAt, region).split(/\s/);
    const which = half && halfDay(x.departsAt, region) !== halfDay(known, region) ? `\u00a0${half}` : "";
    known = x.departsAt;
    return `${day ? `${day}\u00a0` : ""}${time}${which}`;
  };
};

/**
 * How far off an old time is by the phone's clock: a guess, and said as one. Nothing once it is a minute past,
 * since without data nobody knows whether the train has gone.
 */
function aboutText(d: Row, now: number, unit: "min" | "minutes"): string {
  const left = d.departsAt - now;
  if (!d.old || d.cancelled || left < -60 || left >= 3600) return "";
  if (left < 60) return "due about now";
  const minutes = minutesUntil(d.departsAt, now);
  return `in about ${minutes} ${unit === "minutes" && minutes === 1 ? "minute" : unit}`;
}

/**
 * "then 8, 15 min". A later train of the other kind is marked: scheduled ones by a clock icon (spoken
 * "scheduled"), live ones by the word.
 */
function laterText(system: System, d: Row, later: Departure[], now: number, dayOf: DayOf, showClock?: boolean): Child[] {
  if (d.cancelled) return ["No later train listed"];
  const scheduled = d.source === "scheduled" && !d.old;
  // A scheduled train has no countdown in the large number, so a small one goes here.
  const about = aboutText(d, now, "min");
  const lead =
    about ||
    (!scheduled || d.overdue || d.departsAt - now >= 3600 ? "" : d.departsAt - now < 60 ? "due now" : `in ${minutesUntil(d.departsAt, now)} min`);
  const shortClock = shortClocks(system, d, now, dayOf, showClock);
  // In time order, whatever the kind. Live times next to each other share one "min".
  const times: Child[][] = later.map((x, i) => {
    if (d.old) return [shortClock(x)];
    if (x.source === "live") {
      const minutes = minutesUntil(x.departsAt, now);
      // Never "0": a train due this minute is "now".
      if (minutes === 0) return [`now${scheduled ? " live" : ""}`];
      return later[i + 1]?.source === "live" ? [String(minutes)] : [`${minutes} min${scheduled ? " live" : ""}`];
    }
    const clock = shortClock(x);
    return scheduled ? [clock] : [h("span", { class: "tm" }, icon("clock"), h("span", { class: "vh" }, "scheduled "), clock)];
  });
  // "then" never ends a line.
  if (times[0]) times[0] = ["then ", ...times[0]];
  // "About" is already in the spoken time: the small copy is for the eyes.
  const first = lead && nb(lead, times.length > 0 && ",");
  return [about && first ? hidden(first) : first, lead && times.length > 0 && " ", ...list(times)];
}

export function departureRow(
  system: System,
  d: Row,
  now: number,
  /** `clock`: the clocks disagree, so show the clock time, which stays right, beside the minutes. */
  { extra, lineName, clock }: { extra?: string; lineName?: string; clock?: boolean } = {},
): HTMLElement {
  const load = d.load && !d.old && !d.cancelled && LOAD[d.load];
  // Subway track codes are internal and mean nothing on the platform.
  const [route, via] = d.route.split(" via ");
  // Muni's headsigns carry their own "via", and write the apostrophe with a backtick.
  const [destination, by] = system === "muni" ? d.destination.replaceAll("`", "\u2019").split(" via ") : [d.destination];
  const place = [lineName, (via || by) && `via ${via || by}`, d.at && `at ${d.at}`, system !== "subway" && d.track && `Track ${d.track}`].filter(Boolean).join(", ");
  // Beside a place, track or line name there is room for only one later train.
  const later = d.later.filter((x) => !x.overdue).slice(0, extra || place ? 1 : LATER);
  const gone = d.cancelled ? [] : d.dropped.slice(0, 2);
  const dayOf = rowDays(system, [d, ...later, ...gone].map((x) => x.departsAt), now);
  const droppedClock = shortClocks(system, d, now, dayOf, clock);
  const dropped = gone.map((x) => [`${droppedClock(x)} cancelled`]);
  const times = laterText(system, d, later, now, dayOf, clock).filter(Boolean);
  const notes = [extra && h("span", {}, extra), times.length > 0 && h("span", {}, ...times), place && h("span", {}, place)].filter(Boolean) as HTMLElement[];
  return h(
    "li",
    // Focusable, so focus can move to the first row a button reveals.
    { class: d.cancelled ? "row cancelled" : "row", "data-key": `${d.route}|${d.destination}`, tabindex: "-1" },
    h("span", { class: "vh" }, `${sayRoute(system, route!)} to`),
    bullet(system, route!, "", d.color, d.textColor),
    h(
      "div",
      { class: "txt" },
      // A long name may break after a slash.
      h("div", { class: "dest" }, tie(destination!).split(/(?<=\/)/).flatMap((part, i) => (i ? [h("wbr", {}), part] : [part]))),
      // Read aloud straight after the destination, so the first number heard is the next train.
      h("span", { class: "vh say" }, `, ${sayTime(system, d, now, dayOf, clock)}. `),
      (dropped.length > 0 || load || notes.length > 0) &&
        h(
          "div",
          { class: "then" },
          dropped.length > 0 && h("b", {}, ...list(dropped)),
          dropped.length > 0 && " ",
          load && meter(load[1], load[0]),
          // The spaces keep the parts apart when read aloud; the layout ignores them.
          notes.flatMap((note) => [" ", note]),
        ),
    ),
    // The same, drawn; already spoken above.
    hidden(when(system, d, now, dayOf, clock)),
  );
}

/** A line with no times. There is no number column, so it cannot be read as a departure. */
export function lineRow(system: System, line: LineInfo, old: boolean, alertsUnavailable: boolean, open: boolean): HTMLElement {
  const crowd = line.crowding && CROWDING[line.crowding];
  // A message that only says service is back is not a disruption.
  const recovered = line.alertStatus === "recovered";
  const notices = line.alert ? line.alert.split("\n").filter((t) => t.trim()).length : 0;
  const status =
    line.alert && !recovered
      ? false
      : alertsUnavailable
        ? h("p", { "data-key": "status" }, h("b", {}, "Disruption status not known"))
        : h("p", { "data-key": "status" }, old ? "No disruption was reported" : "No disruption reported");
  return h(
    "li",
    { class: "row info", "data-key": line.route },
    bullet(system, line.route, "", line.color, line.textColor),
    h(
      "div",
      { class: "txt" },
      h("div", { class: "dest" }, own(LINE_NAME, line.route) ?? line.route),
      status,
      // The operator's text: one notice per line.
      line.alert && h("p", { class: recovered ? "notice" : "alert", "data-key": "text", tabindex: "-1" }, !recovered && icon("alert"), h("b", { class: open ? undefined : "long" }, `${old ? "Earlier alert: " : ""}${line.alert}`)),
      // Shown only if the text is in fact cut; the controller measures that after drawing.
      line.alert && !open &&
        h("button", { type: "button", class: "open", "data-action": "more", "data-id": `alert:${line.route}`, "data-key": "read" }, notices > 1 ? `Read all ${notices} notices` : "Read all"),
      line.frequency && h("p", {}, line.frequency),
      crowd && h("div", { class: "then" }, meter(crowd[1], `${crowd[0]} crowding${old ? " (old)" : ""}`)),
    ),
  );
}
