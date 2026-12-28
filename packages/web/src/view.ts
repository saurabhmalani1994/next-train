/** Draws the whole screen from state, following docs/design. No side effects. */
import { REGION_TIME_ZONE, SYSTEM_REGION, type Region, type StationId, type System } from "@train-time/shared";
import { BAY_AREA_ATTRIBUTION } from "@train-time/bayarea";
import { attribution, LICENCE_URL } from "@train-time/singapore";
import { h, type Child } from "./dom.ts";
import type { LocationProblem } from "./location.ts";
import { ageText, clockText, HORIZON_SECONDS, placeView, running, type Board, type FetchProblem, type PlaceView, type Row } from "./model.ts";
import { searchPlaces, type NearbyPlace, type Place, parts } from "./places.ts";
import { REGIONS } from "./regions.ts";
import { AUTOMATIC, THEMES, themeName, type Theme } from "./theme.ts";
import { badgeColors } from "./badges.ts";
import { bullet, filterStrip, routeLabel, sayRoute, strip, uniqueRoutes, type Lines } from "./ui/bullets.ts";
import { icon } from "./ui/icons.ts";
import { departureRow, lineRow, tie } from "./ui/rows.ts";
import { followRow, widgetChoices, widgetRow } from "./ui/phone.ts";
import { canHaveTimes, type PhoneView } from "./phone.ts";
import { njtLine } from "@train-time/njt";

export type Screen = "starting" | "first-run" | "locating" | "choose" | "far" | "data-error" | "board";

export interface AppState {
  /** The rider asked for times a system's server had told us to wait for: until when. */
  waits?: Partial<Record<System, number>>;
  /** When a refresh the rider asked for brought nothing. */
  refreshFailed?: number;
  screen: Screen;
  region: Region;
  /** The last location failure, until a reading succeeds. */
  problem?: LocationProblem;
  nearby: NearbyPlace[];
  selected?: StationId;
  /** The station nearest the last reading. */
  nearest?: StationId;
  /** The same, when it is in another area than the chosen station on screen. */
  away?: Place;
  /** "Nearest" was pressed for it and the app is on its way there. */
  going?: boolean;
  /** Why the shown place may not be the closest one. */
  notice?: string;
  accuracyMeters?: number;
  farMeters?: number;
  board: Board;
  busy: boolean;
  searching: boolean;
  /** The "Data and credits" page is open over the search. */
  credits?: boolean;
  /** What the credits page must name, beyond the data every build has. */
  /** `njt` false: a build without NJ Transit. `sgBuilt`: when the Singapore station list was made. `updates`: the Android app looks for newer timetables. */
  agencies?: { muni: boolean; live511: boolean; njt?: boolean; sgBuilt?: number; updates?: boolean };
  /** A license file, open over the credits. */
  license?: { kind: "font" | "hind" | "software"; text?: string };
  /** The rider's theme; none means by area. */
  theme?: Theme;
  /** The "Theme" page is open over the search. */
  themePage?: boolean;
  /** Only in the Android app: the widget and the followed station. */
  phone?: PhoneView;
  query: string;
  /** The one line being shown, by its label. */
  filter?: string;
  /** Directions whose hidden rows are showing. */
  expanded: string[];
  /** Stations looked at lately, newest first. */
  recent: StationId[];
  /** The bus service typed at a busy stop. */
  busNumber: string;
}

export interface ViewContext {
  /** Systems of this region whose station list did not load. */
  missingStations?: readonly System[];
  now: number;
  online: boolean;
  places: readonly Place[];
  connected: (system: System) => boolean;
  sampleData?: boolean;
  clockSuspect?: boolean;
  /** The bus number field has the keyboard. */
  typing?: boolean;
  /** How far a place is, when the location is known. Never stored. */
  metersTo?: (place: Place) => number | undefined;
}

/** Readings worse than this get a warning. */
export const INACCURATE_METERS = 300;
/** Rows per direction before "More"; a big station gets one more. */
const ROWS = 3;
const BIG_STATION_ROUTES = 8;
/** Above this many services a stop gets a number field instead of plates. */
const MANY_BUSES = 10;

export const SYSTEM_NAME: Record<System, string> = {
  subway: "Subway", path: "PATH", njt: "NJ Transit", sgbus: "Bus stop", sgrail: "MRT/LRT",
  bart: "BART",
  muni: "Muni",
  caltrain: "Caltrain",
};
const vehicles = (system: System) => (system === "sgbus" ? "buses" : "trains");

export function distanceText(meters: number, region: Region = "nynj"): string {
  if (region === "singapore") {
    return meters < 950 ? `${Math.max(10, Math.round(meters / 10) * 10)} m` : `${meters < 10_000 ? (meters / 1000).toFixed(1) : Math.round(meters / 1000).toLocaleString("en-US")} km`;
  }
  const miles = meters / 1609.344;
  if (miles < 0.19) return `${Math.max(10, Math.round((meters * 3.28084) / 10) * 10)} ft`;
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles).toLocaleString("en-US")} mi`;
}

const PROBLEM_TEXT: Record<FetchProblem, string> = {
  offline: "You are offline.",
  timeout: "The times service took too long to answer.",
  unreachable: "Times cannot be reached right now.",
  upstream_unavailable: "The transit agency is not sending times right now.",
  unknown_station: "The times service does not know this station.",
  not_configured: "Its times are not available yet.",
  clock: "Your phone's clock may be wrong.",
};

type Attrs = Record<string, string | boolean | undefined>;
const button = (action: string, attrs: Attrs, ...children: Child[]): HTMLElement =>
  h("button", { type: "button", "data-action": action, "data-key": attrs["data-key"] ?? action, ...attrs }, ...children);

/** For the stylesheet, which makes a name smaller rather than break a word: the letters in the longest piece that cannot break. */
const long = (name: string): string => `--long:${Math.max(1, ...name.split(/[ \-/]/).map((word) => word.length))}`;

/** Systems a theme has a colour of its own for. A shared station's sign has none. */
const THEMED: ReadonlySet<System> = new Set<System>(["bart", "muni", "caltrain", "sgrail", "sgbus"]);

/** What a theme may tell apart on a sign or panel of one system: nothing that is shown depends on it. */
function themed(place: Place, lines: readonly string[] = []): Attrs {
  if (parts(place).length > 1 || !THEMED.has(place.system)) return {};
  // Muni's historic line has signs of its own.
  const historic = place.system === "muni" && lines.length > 0 && lines.every((r) => r === "F");
  return { "data-system": place.system, "data-kind": historic ? "historic" : undefined };
}

/** A station code's letters, and the line they belong to. Any other letters are an LRT's. */
const CODE_LINE: Record<string, string> = { NS: "NSL", EW: "EWL", CG: "EWL", NE: "NEL", CC: "CCL", CE: "CCL", DT: "DTL", TE: "TEL" };

/** A Singapore station's codes, as on its signs. */
function stationCodes(place: Place): HTMLElement | false {
  const codes = [...new Set(place.stations.flatMap((s) => s.codes ?? []))];
  if (!codes.length) return false;
  return h(
    "div",
    { class: "codes", role: "img", "aria-label": `Station codes ${codes.join(", ")}. Lines: ${uniqueRoutes(place.system, place.routes).map((r) => sayRoute(place.system, r)).join(", ")}` },
    codes.map((code) => {
      const letters = code.replace(/\d+$/, "");
      const colors = badgeColors("sgrail", Object.hasOwn(CODE_LINE, letters) ? CODE_LINE[letters]! : "BPL")!;
      return h("span", { "aria-hidden": "true", style: `--c:#${colors.bg};--t:#${colors.fg}` }, `${letters}\u00a0${code.slice(letters.length)}`);
    }),
  );
}

/** A black sign with a name on it. */
function sign(title: string, meta: Child[] = [], extra: Child = false, cls = "", attrs: Attrs = {}, codes: Child = false): HTMLElement {
  const name = tie(title);
  return h(
    "header",
    { class: `sign ${cls}`.trim(), "data-key": "sign", ...attrs },
    h("h1", { tabindex: "-1", style: long(name) }, name),
    codes,
    meta.some(Boolean) && h("div", { class: "meta" }, meta),
    extra,
  );
}

const station = (key: string, cls: string, ...parts: Child[]) => h("section", { class: `station ${cls}`, "data-key": key }, ...parts);
const boardBox = (cls: string, ...parts: Child[]) => h("div", { class: `board ${cls}`.trim(), "data-key": "board" }, ...parts);
const note = (title: string, text: Child, ...buttons: Child[]) =>
  h(
    "div",
    { class: "note", "data-key": "note" },
    title !== "" && h("h2", {}, title),
    h("p", {}, text),
    buttons.some(Boolean) && h("div", { class: "btns" }, buttons),
  );

/** Anything the reader must know before trusting the board. */
const band = (key: string, title: string, text?: string) =>
  h("div", { class: "band", "data-key": key }, icon("alert"), h("strong", {}, title), text && h("p", {}, text));

const state_ = (word: string, dot?: "full" | "half") =>
  h("span", { class: "state" }, dot && h("span", { class: dot === "half" ? "dot half" : "dot", "aria-hidden": "true" }), word);

/** A tap on Refresh does nothing for this system yet, so nothing tells the rider to tap. */
const waiting = (state: AppState, system: System): boolean => state.waits?.[system] !== undefined;

const REFRESH_FAILED_SECONDS = 5;
/** From the morning of 31 December into the early hours of the new year, by California's date. */
const isNewYearsEve = (now: number): boolean => {
  const date = (at: number) => new Intl.DateTimeFormat("en-US", { month: "numeric", day: "numeric", timeZone: REGION_TIME_ZONE.bayarea }).format(at * 1000);
  return date(now - 4 * 3600) === "12/31" && date(now + 12 * 3600) === "1/1";
};
/** A part of a shared station this far behind the others says when it was last answered. */
const BEHIND_SECONDS = 60;

/** Systems whose timetable is on the phone. */
const TIMETABLE_SYSTEMS: readonly System[] = ["njt", "bart", "muni", "caltrain"];

/** "BART and Muni": the systems that share a place. */
const sharedName = (place: Place) => parts(place).map((p) => SYSTEM_NAME[p.system]).join(" and ");
const shared = (place: Place) => parts(place).length > 1;
const anyConnected = (place: Place, ctx: ViewContext) => parts(place).some((p) => ctx.connected(p.system));

/** How long ago, in steps a rider can use. */
const ago = (seconds: number): string =>
  seconds < 10 ? "just now" : seconds < 60 ? `${Math.floor(seconds / 10) * 10} sec ago` : `${Math.floor(seconds / 60)} min ago`;

/** When this phone last had an answer for these stations: the earliest among them. */
function answeredAt(place: Place, state: AppState): number | undefined {
  const times = place.stations.flatMap((s) => (state.board[s.id]?.last ? [state.board[s.id]!.last!.fetchedAt] : []));
  return times.length ? Math.min(...times) : undefined;
}

/** A shared station counts from its latest answer; a part left behind says so under its own heading. */
const latestAnswer = (place: Place, state: AppState): number | undefined => {
  const times = parts(place).flatMap((part) => answeredAt(part, state) ?? []);
  return times.length ? Math.max(...times) : undefined;
};

/** "5:42 PM now, refreshed 20 sec ago": the time, and how old the answer on screen is. */
function clockLine(place: Place, view: PlaceView | undefined, state: AppState, ctx: ViewContext): Child {
  const parts_ = parts(place).map((part) => placeView(part, state.board, ctx.now));
  const shown = view && view.status === "ok" && !(view.old && !view.partlyOld);
  const at = latestAnswer(place, state);
  // A timetable is not refreshed.
  const timetable = parts_.every((v) => v.hasScheduled && !v.hasLive && v.timetableOnly);
  const word = view?.lines.length && !view.groups.length ? "checked" : "refreshed";
  // Nothing about an ended timetable was just refreshed.
  const ended = view?.coveredUntil !== undefined && view.coveredUntil <= ctx.now && !view.groups.length;
  const said = ended ? ""
    : state.busy && shown ? "refreshing"
    : state.refreshFailed !== undefined && ctx.now - state.refreshFailed < REFRESH_FAILED_SECONDS ? "refresh failed"
    : shown && at !== undefined && !timetable ? `${word} ${ago(Math.max(0, ctx.now - at))}`
    : "";
  return h("span", { class: "clk", "data-key": "clk" }, `${clockText(ctx.now, SYSTEM_REGION[place.system])} now`, said && ",", said && " ", said && h("i", {}, h("span", {}, said)));
}

/** Live, both, timetable or neither. Old data gets no state here: the band under the sign says it. */
function signMeta(place: Place, meters: number | undefined, view: PlaceView | undefined, now: number): Child[] {
  const region = SYSTEM_REGION[place.system];
  // Opposite stops often share a name; the code on the pole tells them apart.
  const kind = place.system === "sgbus" ? `${SYSTEM_NAME.sgbus} ${place.id.split(":")[1]}` : sharedName(place);
  const where = h("span", {}, [kind, meters !== undefined && distanceText(meters, region)].filter(Boolean).join(", "));
  if (!view || view.status !== "ok" || (view.old && !view.partlyOld) || view.dataTime === undefined) {
    // Loading is said once, on the board.
    return [where];
  }
  // Late at the source: its age now, by the oldest of what is still live.
  const behind =
    view.delayed && view.liveTime !== undefined && state_(`data ${Math.max(1, Math.floor((now - view.liveTime) / 60))} min old`);
  // When the phone last had an answer is said once, on the line with the clock.
  if (view.lines.length && !view.groups.length) return [where, behind];
  if (view.hasScheduled && !view.hasLive) {
    return [where, state_("Timetable"), h("span", {}, view.timetableOnly ? "delays and cancellations not known" : "delays not known")];
  }
  if (view.hasScheduled) return [where, state_("Live and scheduled", "half"), behind];
  if (!view.hasLive) return [where, behind];
  return [where, state_("Live", "full"), behind];
}

const serves = (row: Row, system: System, filter: string | undefined) => filter === undefined || routeLabel(system, row.route) === filter;

/** Cancelled trains shown above the cut, at most. */
const CANCELLED_ROWS = 2;
/** Trains still to come, neither cancelled nor overdue, shown in each direction when there are any. */
const COMING_ROWS = 2;

/**
 * The rows shown before "More". Only trains a rider can catch count toward the cut; delayed ones never
 * hide all the others; a rerouted train among the soonest is added without moving the rows above it.
 */
function aboveTheCut(rows: Row[], limit: number): Row[] {
  if (limit === Infinity) return rows;
  let counted = 0;
  let cancelled = 0;
  const shown = new Set(rows.filter((r) => !r.late && counted < limit && (r.cancelled ? ++cancelled <= CANCELLED_ROWS : ++counted > 0)));
  const coming = (r: Row) => !r.cancelled && !r.overdue;
  let have = [...shown].filter(coming).length;
  for (const r of rows) if (have < COMING_ROWS && !shown.has(r) && coming(r)) (shown.add(r), have++);
  const last = Math.max(...[...shown].filter((r) => !r.cancelled).map((r) => r.departsAt));
  for (const r of rows) if (r.late && !r.cancelled && (counted < limit || r.departsAt <= last)) (shown.add(r), counted++);
  return rows.filter((r) => shown.has(r));
}

/** "Platform 1" with the number on its own, so that a theme can box it. It reads the same. */
function directionWords(direction: string): Child {
  const platform = /^(.*\bPlatform )(\d+)$/.exec(direction);
  if (!platform) return direction;
  return h("span", {}, platform[1]!, h("span", { class: "num" }, platform[2]!));
}

function directionSections(place: Place, view: PlaceView, state: AppState, ctx: ViewContext, lines = place.routes.length, under = false): Child[] {
  const limit =
    place.system === "sgbus" || state.filter !== undefined
      ? Infinity
      : (under ? lines : uniqueRoutes(place.system, place.routes).length) > BIG_STATION_ROUTES
        ? ROWS + 1
        : ROWS;
  return view.groups.flatMap(({ direction, rows: all }) => {
    const rows = all.filter((r) => serves(r, place.system, state.filter));
    if (!rows.length) return [];
    const open = state.expanded.includes(direction);
    const shown = open ? rows : aboveTheCut(rows, limit);
    const hidden = rows.filter((r) => !shown.includes(r));
    const hiddenRoutes = uniqueRoutes(place.system, hidden.map((r) => r.route));
    return [
      direction !== "" && h(under ? "h3" : "h2", { class: "dir", "data-key": `h:${direction}` }, directionWords(direction)),
      h("ul", { "data-key": `rows:${direction}` }, shown.map((r) => departureRow(place.system, r, ctx.now, { lineName: place.system === "njt" ? njtLine(r.route)?.name : undefined, clock: view.clockBehind || ctx.clockSuspect }))),
      hidden.length > 0 &&
        button(
          "more",
          { class: "more", "data-id": direction, "data-key": `more:${direction}` },
          h("span", {}, "More"),
          h("span", { class: "vh" }, ` ${direction}: ${hiddenRoutes.map((r) => routeLabel(place.system, r)).join(", ")}`),
          h("span", { class: "set" }, hiddenRoutes.map((r) => bullet(place.system, r, "sm"))),
          icon("down"),
        ),
    ];
  });
}

/** Nothing is coming: only said when the data is current and complete. */
export function nothingListed(view: PlaceView): boolean {
  return view.status === "ok" && !view.old && !view.problem && !view.passed && !running(view).length && !view.lines.length && !view.missingRoutes.length && !view.incomplete;
}

function dayText(unix: number, region: Region): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: REGION_TIME_ZONE[region] }).format(unix * 1000);
}

function notInApp(name: string, state: AppState, ctx: ViewContext): HTMLElement {
  const below = state.nearby.some((n) => n.place.id !== state.selected && ctx.connected(n.place.system));
  return band("not-connected", `${name} times are not in this app yet`, below ? "Pick another station below, or choose Stations." : undefined);
}

/** Everything under the sign of the chosen place. */
function departures(place: Place, view: PlaceView, state: AppState, ctx: ViewContext, within?: { lines: number }): Child[] {
  const region = SYSTEM_REGION[place.system];
  const many = vehicles(place.system);
  if (view.status === "loading") return [boardBox("", h("div", { class: "note", "data-key": "loading" }, h("p", {}, `Getting ${many.slice(0, -1)} times`)))];
  if (view.status === "failed") {
    const name = SYSTEM_NAME[place.system];
    // Not an outage: trying again would not help.
    // The station has left the timetable since this phone saved the list. Trying again would not help.
    if (view.problem === "unknown_station" && TIMETABLE_SYSTEMS.includes(place.system))
      return [boardBox("", note(`No ${name} trains here in the current timetable`, `Check ${name}'s signs or app.`))];
    if (view.problem === "not_configured") {
      return [notInApp(name, state, ctx)];
    }
    const retry = button("refresh", { class: "btn line", "data-key": "retry" }, state.busy ? `Trying ${name}` : `Try ${name} again`);
    if (view.problem === "clock") {
      return [
        band("clock", "Times may be off", `${PROBLEM_TEXT.clock} Set your phone's clock, then try again.`),
        boardBox("", h("div", { class: "note", "data-key": "retry" }, h("div", { class: "btns" }, retry))),
      ];
    }
    return [
      view.problem === "offline"
        ? band("failed", "You are offline", "There are no saved times for this station.")
        : band("failed", `${name} times are not available`, `${waiting(state, place.system) ? "" : `${PROBLEM_TEXT[view.problem ?? "unreachable"]} `}${place.system === "sgbus" ? "Buses" : "Trains"} may still be running. Check the signs.`),
      !waiting(state, place.system) && boardBox("", h("div", { class: "note", "data-key": "retry" }, h("div", { class: "btns" }, retry))),
    ];
  }

  const ends = view.coveredUntil;
  if (ends !== undefined && ends <= ctx.now && !view.groups.length) {
    // The Android app carries its timetables with it. It looks for newer ones by itself, if it was built to.
    const inApp = "Capacitor" in globalThis;
    return [
      band("ended", "This timetable has ended", `It covers trains up to ${dayText(ends - 1, region)}. Trains may still run after that, but this app does not know their times yet.${!inApp ? "" : state.agencies?.updates ? " While it is open, the app looks for a new timetable about once a day. If none comes, look for a new version of the app." : " Update the app for a new timetable."}`),
      !inApp && boardBox("", h("div", { class: "note", "data-key": "retry" }, h("div", { class: "btns" }, button("refresh", { class: "btn line", "data-key": "retry" }, "Check for a new timetable")))),
    ];
  }

  const out: Child[] = [];
  const age = view.dataTime === undefined ? 0 : Math.max(0, ctx.now - view.dataTime);
  if (view.old && view.dataTime !== undefined) {
    // During a wait the band above says why.
    const why = view.problem && !waiting(state, place.system) ? PROBLEM_TEXT[view.problem] : "";
    const old = age >= 90 ? `These were reported ${ageText(age)}.` : "These may have changed.";
    const which = view.partlyOld?.routes.length ? ` for ${view.partlyOld.routes.map((r) => routeLabel(place.system, r)).join(", ")}` : "";
    const what = `${view.lines.length ? "information" : "times"}${which}, from ${clockText(view.dataTime, region)}`;
    // Under a shared station's own heading, the band still names its system: bands are read out by themselves.
    out.push(band("old", within ? `${SYSTEM_NAME[place.system]}: old ${what}` : `Old ${what}`, `${why} ${old}${waiting(state, place.system) ? "" : " Tap Refresh."}`.trim()));
  }
  if (view.clockBehind || ctx.clockSuspect) out.push(band("clock", "Times may be off", "Your phone's clock may be wrong. Go by the clock times."));
  const missing = view.missingRoutes.map((r) => routeLabel(place.system, r)).join(", ");
  // A line may be missing altogether, or only in part.
  const listed = new Set(view.groups.flatMap((g) => g.rows.map((r) => r.route)));
  const names = (routes: string[]) => routes.map((r) => routeLabel(place.system, r)).join(", ");
  const partly = view.missingRoutes.filter((r) => listed.has(r));
  const wholly = view.missingRoutes.filter((r) => !listed.has(r));
  if (wholly.length) out.push(band("partial", `No times for ${names(wholly)}`, "This list is incomplete."));
  if (partly.length) out.push(band("partial-some", `Some times for ${names(partly)} are missing`, "This list is incomplete."));
  // In NJ Transit's timetable the gap is event trains: nothing failed, and trying again would not help.
  // Caltrain's extra New Year's Eve trains are not in its files, and nothing failed either.
  const newYear = place.system === "caltrain" && isNewYearsEve(ctx.now);
  const noEvents = view.incomplete && ((view.timetableOnly && place.system === "njt") || newYear);
  if (view.incomplete && !view.missingRoutes.length) {
    const unlisted = newYear ? band("partial", "Extra New Year's Eve trains are not listed", "Check Caltrain's signs or app.") : band("partial", "Event trains are not listed", "Check NJ Transit's signs or app.");
    out.push(noEvents ? unlisted : band("partial", `Some ${many} may be missing`, "Some times could not be read."));
  }

  const inBoard: Child[] = [];
  if (view.lines.length) {
    inBoard.push(
      note("No train times for MRT and LRT", "Live train times are not published. The signs on the platform show the next train."),
      h("h2", { class: "dir", "data-key": "h:lines" }, "Lines here"),
      h(
        "ul",
        { "data-key": "lines" },
        view.lines.map((line) => lineRow(place.system, line, view.old, view.alertsUnavailable, state.expanded.includes(`alert:${line.route}`))),
      ),
    );
  }
  // The number field stays while it is in use, however few services are left.
  if (busServices(place, view).length > MANY_BUSES || (place.system === "sgbus" && (state.busNumber !== "" || ctx.typing))) inBoard.push(...busSearch(view, state, ctx));
  else inBoard.push(...directionSections(place, view, state, ctx, within?.lines, !!within));
  if (state.filter !== undefined) {
    if (!view.groups.some((g) => g.rows.some((r) => serves(r, place.system, state.filter)))) {
      inBoard.push(note(`No ${state.filter} times listed`, "Show all lines to see the others."));
    }
    inBoard.push(button("filter", { class: "more", "data-key": "all" }, h("span", {}, "Show all lines")));
  }

  if (!view.groups.length && !view.lines.length) {
    if (ends !== undefined) {
      inBoard.push(note("Later times are not known yet", `The timetable ends ${dayText(ends - 1, region)}.`));
    } else if (view.old) {
      inBoard.push(note(`No ${many} in the old data`, waiting(state, place.system) ? undefined : "Tap Refresh for current times."));
    } else if (missing) {
      inBoard.push(note(`No ${many} listed`, `Data for ${missing} is missing, so there may be ${many} not shown here.`));
    } else if (view.incomplete && !noEvents) {
      inBoard.push(h("div", { class: "note", "data-key": "note" }, h("div", { class: "btns" }, button("refresh", { class: "btn line" }, "Try again"))));
    } else if (view.passed) {
      inBoard.push(note(`No later ${many} in this list`, waiting(state, place.system) ? undefined : "Tap Refresh for later times."));
    } else if (place.system === "sgbus") {
      inBoard.push(note("No buses listed", "No arrivals are listed for this stop right now."));
    } else if (place.system === "njt") {
      const until = ctx.now + HORIZON_SECONDS;
      const day = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: REGION_TIME_ZONE[region] }).format(until * 1000);
      inBoard.push(note("No trains in the next 24 hours", `The timetable has none for this station before ${day}, ${clockText(until, region)}.`));
    } else {
      const said = view.timetableOnly ? "The timetable shows no trains leaving here. Delays and cancellations are not known." : "Live times are working and show no trains leaving here.";
      inBoard.push(note("No trains listed", `${said} Service may have ended for now.`));
    }
  } else if (ends !== undefined) {
    inBoard.push(h("p", { class: "foot", "data-key": "ends" }, "Later times are not known yet."));
  }
  if (needs511(place.system, view)) inBoard.push(credit511());
  out.push(boardBox("", ...inBoard));
  return out;
}

/** 511.org's licence wants its notice beside the live times it gives. */
const needs511 = (system: System, view: PlaceView): boolean =>
  (system === "muni" || system === "caltrain") && view.groups.some((g) => g.rows.some((r) => r.source === "live"));
const credit511 = (): HTMLElement =>
  h("a", { class: "src", "data-key": "511", href: BAY_AREA_ATTRIBUTION.live511.url, target: "_blank", rel: "noopener noreferrer" }, BAY_AREA_ATTRIBUTION.live511.text);

const busServices = (place: Place, view: PlaceView): string[] =>
  place.system === "sgbus" ? [...new Set(view.groups.flatMap((g) => g.rows.map((r) => r.route)))] : [];

/** A busy bus stop: a number field, then every service in number order, or those that start with the number. */
function busSearch(view: PlaceView, state: AppState, ctx: ViewContext): Child[] {
  const typed = state.busNumber.trim().toUpperCase();
  const rows = view.groups.flatMap((g) => g.rows).filter((r) => r.route.toUpperCase().startsWith(typed));
  rows.sort((a, b) => Number(b.route.toUpperCase() === typed) - Number(a.route.toUpperCase() === typed));
  return [
    h(
      "label",
      { class: "field", "data-key": "bus-field" },
      icon("find"),
      h("span", { class: "vh" }, "Bus number, to show one bus"),
      h("input", { id: "bus-number", type: "search", autocomplete: "off", placeholder: "Bus number", value: state.busNumber }),
    ),
    h("ul", { "data-key": "buses" }, rows.map((r) => departureRow("sgbus", r, ctx.now, { clock: view.clockBehind || ctx.clockSuspect }))),
    // Always there, so that what appears in it is spoken.
    h("p", { class: "vh", role: "status", "data-key": "bus-status" }, typed === "" ? "" : rows.length ? `${rows.length} listed` : `Bus ${typed} is not listed here right now.`),
    typed !== "" && rows.length === 0 && h("p", { class: "near-note", "data-key": "none" }, `Bus ${typed} is not listed here right now.`),
    typed !== "" && button("all-buses", { class: "more" }, h("span", {}, "Show all buses")),
  ];
}

/** Whether any system in the same region as this one has times. */
const regionConnected = (system: System, ctx: ViewContext): boolean =>
  (Object.keys(SYSTEM_REGION) as System[]).some((s) => SYSTEM_REGION[s] === SYSTEM_REGION[system] && ctx.connected(s));

/**
 * The next train of each of the two directions whose trains come soonest; with one direction or none,
 * such as a bus stop, the two soonest.
 */
function nearbyRows(view: PlaceView): { row: Row; direction: string }[] {
  // A train that is running comes before a delayed one, whose time is not known.
  const soonest = (a: Row, b: Row) => Number(!!a.overdue) - Number(!!b.overdue) || a.departsAt - b.departsAt;
  const groups = view.groups
    .map((g) => ({ direction: g.direction, rows: g.rows.filter((r) => !r.cancelled).sort(soonest) }))
    .filter((g) => g.rows.length)
    .sort((a, b) => soonest(a.rows[0]!, b.rows[0]!));
  const picked = groups.length > 1 ? groups.slice(0, 2).map((g) => ({ ...g, rows: g.rows.slice(0, 1) })) : groups;
  return picked.flatMap((g) => g.rows.slice(0, 2).map((row) => ({ row, direction: g.direction })));
}

/** A nearby place as a small board: its next two departures, or a word on why there are none. */
function miniBoard({ place, meters }: NearbyPlace, state: AppState, ctx: ViewContext, credit: boolean): HTMLElement {
  const connected = anyConnected(place, ctx);
  const view = connected ? placeView(place, state.board, ctx.now) : undefined;
  let text = "";
  let rows: { row: Row; direction: string; system: System }[] = [];
  if (!view) text = regionConnected(place.system, ctx) ? "Times are not available yet." : "";
  else if (view.status === "loading") text = "Getting times";
  else if (view.status === "failed") {
    text = view.problem === "not_configured" ? "Times are not available yet." : "Times are not available.";
    if (view.problem === "unknown_station" && TIMETABLE_SYSTEMS.includes(place.system)) text = `No ${SYSTEM_NAME[place.system]} trains here in the current timetable.`;
  }
  else if (view.lines.length && !view.groups.length) {
    const alert = view.lines.some((l) => l.alert && l.alertStatus !== "recovered") && !view.old;
    text = `No train times published. ${alert ? "Service alert." : view.alertsUnavailable ? "Disruption status not known." : ""}`.trim();
  } else if (shared(place)) {
    // The next train of each system.
    rows = parts(place).flatMap((part) => nearbyRows(placeView(part, state.board, ctx.now)).slice(0, 1).map((r) => ({ ...r, system: part.system })));
  } else {
    rows = nearbyRows(view).map((r) => ({ ...r, system: place.system }));
    if (!rows.length) {
      text = view.old ? `No ${vehicles(place.system)} in the old data.` : view.missingRoutes.length ? "Incomplete data." : view.incomplete ? `Some ${vehicles(place.system)} may be missing.` : view.passed ? "Refresh for later times." : view.coveredUntil !== undefined ? "Timetable needs an update." : `No ${vehicles(place.system)} listed.`;
    }
  }
  const without = view?.status === "ok" && shared(place) ? parts(place).filter((p) => !rows.some((r) => r.system === p.system)) : [];
  const meta = signMeta(place, meters, view?.status === "loading" ? undefined : view, ctx.now);
  const name = tie(place.name);
  return station(
    place.id,
    "near",
    h(
      "header",
      { class: `sign small ${view?.old ? "old" : ""}`.trim(), "data-key": "sign", ...themed(place, linesAt(place, view)) },
      h("h2", { "aria-level": "3", style: long(name) }, button("select", { "data-id": place.id }, h("span", {}, name), icon("next"))),
      stationCodes(place),
      h("div", { class: "meta" }, meta, view?.old && state_("Old times")),
      // Station codes already show the lines.
      !stationCodes(place) && strip(parts(place).map((part) => ({ system: part.system, routes: linesAt(part, view && placeView(part, state.board, ctx.now)) })), 10),
    ),
    boardBox(
      "small-rows",
      rows.length
        ? h("ul", {}, rows.map(({ row, direction, system }) => departureRow(system, row, ctx.now, { extra: direction || undefined, clock: view?.clockBehind || ctx.clockSuspect })))
        : text !== "" && h("p", { class: "near-note" }, text),
      ...without.map((p) => h("p", { class: "near-note", "data-key": `none:${p.system}` }, `No ${SYSTEM_NAME[p.system]} times.`)),
      credit && credit511(),
    ),
  );
}

/** One system's part of a shared station: its own heading, state and board. */
function panel(whole: Place, part: Place, lines: number, state: AppState, ctx: ViewContext): HTMLElement | false {
  const view = ctx.connected(part.system) ? placeView(part, state.board, ctx.now) : undefined;
  // With one line shown, only the systems that run it.
  if (state.filter !== undefined && !linesAt(part, view).some((r) => routeLabel(part.system, r) === state.filter)) return false;
  const name = SYSTEM_NAME[part.system];
  // What follows the system's name on its own sign, without the name and distance already above.
  const meta = view && view.status !== "loading" ? signMeta(part, undefined, view, ctx.now).slice(1) : [];
  const at = answeredAt(part, state);
  const latest = latestAnswer(whole, state);
  if (at !== undefined && latest !== undefined && latest - at >= BEHIND_SECONDS && !view?.old) meta.push(h("span", { "data-key": "behind" }, `refreshed ${ago(ctx.now - at)}`));
  return h(
    "div",
    { class: view?.old ? "part old" : "part", "data-key": `part:${part.system}` },
    h("header", { class: "panel", "data-key": "panel", ...themed(part, linesAt(part, view)) }, h("h2", {}, name), meta.some(Boolean) && h("div", { class: "meta" }, meta)),
    ...(view ? departures(part, view, state, ctx, { lines }) : [notInApp(name, state, ctx)]),
  );
}

/** The lines that normally serve a place, then any other with a train listed now, such as a rerouted one. */
function linesAt(place: Place, view: PlaceView | undefined): string[] {
  const running = view?.groups.flatMap((g) => g.rows.map((r) => r.route.split(" via ")[0]!)) ?? [];
  return uniqueRoutes(place.system, place.routes).concat(
    uniqueRoutes(place.system, running).filter((r) => !place.routes.some((p) => routeLabel(place.system, p) === routeLabel(place.system, r))),
  );
}

const has511 = (place: Place, state: AppState, ctx: ViewContext): boolean =>
  parts(place).some((part) => ctx.connected(part.system) && needs511(part.system, placeView(part, state.board, ctx.now)));

function board(state: AppState, ctx: ViewContext): Child[] {
  const current = state.nearby.find((n) => n.place.id === state.selected);
  if (!current) return [];
  const { place, meters } = current;
  const connected = anyConnected(place, ctx);
  const view = connected ? placeView(place, state.board, ctx.now) : undefined;
  // Shown only while the rider's own choice is not the nearest station.
  const nearest = state.away ?? (meters !== undefined && state.nearest !== place.id ? state.nearby.find((n) => n.place.id === state.nearest && n.meters !== undefined && n.meters < meters)?.place : undefined);
  const inaccurate = (state.accuracyMeters ?? 0) > INACCURATE_METERS && meters !== undefined;
  // Bus stops have no route list in the data yet, so use what is running.
  const services = view ? busServices(place, view) : [];
  const routes = services.length ? (services.length > MANY_BUSES ? [] : services) : uniqueRoutes(place.system, linesAt(place, view));
  const together = shared(place);
  const groups: Lines[] = together
    ? parts(place).map((part) => ({ system: part.system, routes: linesAt(part, view && placeView(part, state.board, ctx.now)) }))
    : [{ system: place.system, routes }];
  const lines = groups.reduce((n, g) => n + uniqueRoutes(g.system, g.routes).length, 0);
  // None where station codes show the lines, and none at a bus stop, where every bus has its own row right below.
  const bullets = view && lines > 3 && (together || place.system === "subway") ? filterStrip(groups, state.filter) : place.system !== "sgbus" && !stationCodes(place) && strip(groups);

  let others = state.nearby.filter((n) => n.place.id !== state.selected);
  let heading = "Also nearby";
  const isEmpty = view !== undefined && nothingListed(view);
  const hasTimes = (p: Place) => anyConnected(p, ctx) && running(placeView(p, state.board, ctx.now)).length > 0;
  if (isEmpty) {
    // With nothing coming here, the closest place that has something comes first.
    const first = others.find((n) => hasTimes(n.place));
    if (first) others = [first, ...others.filter((n) => n !== first)];
    heading =
      place.system === "njt" ? "Nearest station with trains" : first?.place.system === "sgbus" ? "Buses nearby" : "Trains nearby";
  } else if (place.system === "sgrail") {
    // There are no train times here, so the buses, which have them, come first.
    others = [...others].sort((a, b) => Number(b.place.system === "sgbus") - Number(a.place.system === "sgbus"));
    if (others[0]?.place.system === "sgbus") heading = ctx.connected("sgbus") ? "Buses nearby, with live times" : "Bus stops nearby";
  } else if (place.system === "sgbus") {
    // Beside a bus stop, the nearest rail station comes first rather than after more stops.
    const rail = others.find((n) => n.place.system === "sgrail");
    if (rail) others = [rail, ...others.filter((n) => n !== rail)];
  }

  return [
    station(
      "current",
      "current",
      // A shared station's state is under each system's own heading.
      together
        ? sign(place.name, [...signMeta(place, meters, undefined, ctx.now), view && clockLine(place, view, state, ctx)], bullets, "", {}, stationCodes(place))
        : sign(place.name, [...signMeta(place, meters, view, ctx.now), view && view.status !== "loading" && clockLine(place, view, state, ctx)], bullets, view?.old && !view.partlyOld ? "old" : view?.status === "loading" ? "loading" : "", themed(place, routes), stationCodes(place)),
      // Of this station's own systems only, by name.
      ...parts(place).map(({ system }) => waiting(state, system) && band(`wait:${system}`, `${SYSTEM_NAME[system]}: cannot refresh yet. Trying again in ${Math.max(1, Math.ceil((state.waits![system]! - ctx.now) / 60))} min`)),
      state.notice ? band("notice", state.notice) : false,
      nearest && button("nearest", { class: "more", "data-id": nearest.id, "data-key": "nearest", "aria-disabled": state.going ? "true" : undefined }, h("span", {}, state.going ? "Finding the nearest station" : `Nearest: ${nearest.name}`), icon("next")),
      inaccurate && band("inaccurate", `Your location is only accurate to about ${distanceText(state.accuracyMeters!, state.region)}`, "Check this is your station."),
      ...(view && together
        ? parts(place).map((part) => panel(place, part, lines, state, ctx))
        : view
        ? departures(place, view, state, ctx)
        : regionConnected(place.system, ctx)
          ? [notInApp(SYSTEM_NAME[place.system], state, ctx)]
          // Said once for the whole region, not again on every card below.
          : [band("not-connected", `${REGIONS[SYSTEM_REGION[place.system]].label} times are not in this app yet`, "Stations and stops are listed, without times for now.")]),
      state.phone && followRow(state.phone.state, [place.id, ...place.stations.map((s) => s.id)], !!view && canHaveTimes(place) && view.status === "ok" && !view.old && running(view).length > 0, SYSTEM_REGION[place.system]),
    ),
    others.length > 0 && h("h2", { class: "sect", "data-key": "also" }, heading),
    // 511.org's notice goes once, in the last card with such times.
    ...others.map((n, i) => miniBoard(n, state, ctx, i === others.findLastIndex((o) => has511(o.place, state, ctx)))),
  ];
}

function regionSwitch(current: Region): HTMLElement {
  return h(
    "div",
    { class: "seg", role: "group", "aria-label": "Region", "data-key": "regions" },
    (Object.keys(REGIONS) as Region[]).map((id) =>
      button("region", { "data-id": id, "data-key": id, "aria-pressed": String(id === current) }, REGIONS[id].short),
    ),
  );
}

function pickList(places: readonly Place[], ctx: ViewContext): HTMLElement {
  return h(
    "ul",
    {},
    places.map((place) =>
      h(
        "li",
        { "data-key": place.id },
        button(
          "pick",
          { class: "pick", "data-id": place.id },
          h("span", {}, h("span", { class: "dest" }, tie(place.name)), strip(parts(place), 9)),
          h(
            "span",
            { class: "far" },
            [
              place.system === "sgbus" ? `${SYSTEM_NAME.sgbus} ${place.id.split(":")[1]}` : sharedName(place),
              ctx.metersTo?.(place) !== undefined && distanceText(ctx.metersTo(place)!, SYSTEM_REGION[place.system]),
            ]
              .filter(Boolean)
              .join(", "),
          ),
        ),
      ),
    ),
  );
}

const SEARCH_RESULTS = 20;

function searchPanel(state: AppState, ctx: ViewContext): Child[] {
  const typed = state.query.trim() !== "";
  const found = searchPlaces(ctx.places, state.query, SEARCH_RESULTS + 1, ctx.metersTo);
  const results = found.slice(0, SEARCH_RESULTS);
  const cut = found.length > SEARCH_RESULTS;
  const count = !typed ? "" : cut ? `More than ${SEARCH_RESULTS} matches` : results.length === 0 ? "No match" : `${results.length} ${results.length === 1 ? "station or stop" : "stations and stops"}`;
  // Before typing, offer the places looked at lately.
  const recent = typed ? [] : state.recent.flatMap((id) => ctx.places.find((p) => p.id === id) ?? []);
  return [
    h(
      "div",
      { class: "search", "data-key": "search" },
      regionSwitch(state.region),
      h(
        "label",
        { class: "field" },
        icon("find"),
        h("span", { class: "vh" }, "Station or stop name"),
        h("input", { id: "station-search", type: "search", autocomplete: "off", enterkeyhint: "search", placeholder: "Station name", value: state.query }),
      ),
    ),
    h("p", { class: "vh", role: "status", "data-key": "count" }, count),
    (typed || recent.length > 0) &&
      h(
        "div",
        { class: "board", "data-key": "results" },
        !typed && h("h2", { class: "dir", "data-key": "recent" }, "Last used"),
        pickList(typed ? results : recent, ctx),
        typed && results.length === 0 && h("p", { class: "near-note" }, "No station or stop matches that name."),
        cut && h("p", { class: "near-note" }, `The first ${SEARCH_RESULTS} are shown. Type more to narrow them.`),
      ),
    state.phone && widgetRow(state.phone.state),
    button("open-themes", { class: "more credits-link", "data-key": "open-themes" }, h("span", {}, `Theme: ${themeName(state.theme)}`), icon("next")),
    button("open-credits", { class: "more credits-link", "data-key": "open-credits" }, h("span", {}, "Data and credits"), icon("next")),
  ];
}

const PROBLEM_SCREEN: Record<LocationProblem, [string, string]> = {
  denied: ["Location is off", "Allow location for this app or site in your phone's or browser's settings, and check that location is on for your phone. Then tap Try again."],
  off: ["Location is switched off on this phone", "Turn on location for the phone, then tap Try again."],
  stopped: ["Pick a station", "Search by name, or use your location."],
  unavailable: ["No location", "Your phone could not get a position. Move somewhere with a clearer view of the sky and try again."],
  timeout: ["Location took too long", "Try again in a moment."],
};

function body(state: AppState, ctx: ViewContext): Child[] {
  if (state.searching) return [station("chooser", "", sign("Choose a station")), ...searchPanel(state, ctx)];
  switch (state.screen) {
    case "starting":
      return [station("starting", "", sign("Train Time", [state_("Starting")], false, "loading"))];
    case "locating":
      return [station("locating", "", sign("Finding your station", [state_("Reading your location")], false, "loading"))];
    case "first-run":
      return [];
    case "data-error":
      return [
        station(
          "data-error",
          "",
          sign("No station list"),
          boardBox("", note("Could not load the stations", ctx.online ? "Tap Refresh to try again." : "You are offline. Connect once so the app can save the station list.")),
        ),
        h("div", { class: "search", "data-key": "regions" }, regionSwitch(state.region)),
      ];
    case "choose": {
      // No problem means the user came here by switching region.
      const [title, text] = state.problem ? PROBLEM_SCREEN[state.problem] : ["Pick a station", "Search by name, or use your location."];
      return [
        station("chooser", "", sign("Choose a station", [h("span", {}, title)])),
        ...searchPanel(state, ctx),
        boardBox("", note("Want the nearest station?", text, button("refresh", { class: "btn line" }, state.problem ? "Try again" : "Use my location"))),
      ];
    }
    case "far":
      return [
        station(
          "far",
          "",
          sign("No stations near you"),
          boardBox(
            "",
            note(
              "",
              `Train Time covers ${Object.values(REGIONS).map((r) => r.label).join(", ").replace(/, ([^,]+)$/, " and $1")}. The closest station is ${distanceText(state.farMeters ?? 0, state.region)} away. You can still look one up.`,
            ),
          ),
        ),
        ...searchPanel(state, ctx),
      ];
    case "board":
      return board(state, ctx);
  }
}

const LICENCE_NAME = "Singapore Open Data Licence version 1.0";

const licenceDate = (now: number): string =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: REGION_TIME_ZONE.singapore }).format(now * 1000);

/** The Singapore Open Data Licence requires this wherever its data is shown. */
function licence(accessed: number): HTMLElement {
  const [before, after] = attribution(licenceDate(accessed)).split(LICENCE_NAME);
  return h(
    "p",
    { class: "credit", "data-key": "licence" },
    before,
    h("a", { href: LICENCE_URL, target: "_blank", rel: "noopener noreferrer" }, LICENCE_NAME),
    after,
  );
}

interface Credit {
  name: string;
  text: string;
  link?: [label: string, href: string];
  /** Opens a page of the app. */
  page?: [label: string, action: string];
}

/** Each agency's own words, kept in full. */
function creditEntries(region: Region, now: number, agencies: AppState["agencies"]): Credit[] {
  if (region === "bayarea") {
    const { bart, caltrain, muni, live511 } = BAY_AREA_ATTRIBUTION;
    const entry = (name: string, label: string, { text, url }: { text: string; url: string }): Credit => ({ name, text, link: [label, url] });
    return [
      entry("BART", "BART license", bart),
      ...(agencies?.live511 ? [entry(agencies.muni ? "Live Muni and Caltrain times" : "Live Caltrain times", "511.org", live511)] : []),
      entry("Caltrain", "Caltrain developer page", caltrain),
      ...(agencies?.muni ? [entry("Muni", "Muni data page", muni)] : []),
    ];
  }
  if (region === "singapore")
    return [{ name: "Land Transport Authority", text: attribution(licenceDate(agencies?.sgBuilt ?? now)), link: ["Singapore Open Data Licence", LICENCE_URL] }];
  return [
    { name: "MTA subway", text: "Subway data from the MTA, passed on by this app. It may not be real time." },
    ...(agencies?.njt === false ? [] : [{ name: "NJ Transit", text: "Data from NJ Transit, redistributed by this app. It may be wrong or late." }]),
    { name: "PATH", text: "This app is not made or endorsed by PATH." },
  ];
}

/** Who receives what the app asks for. */
function privacy(timesServer: boolean, updates: boolean, phone: boolean): string {
  const inApp = "Capacitor" in globalThis;
  return [
    "This app never sends or stores your coordinates.",
    timesServer && "To fetch times, the app sends the codes of the stations it shows, or for the subway only groups of lines, to its times server, run on Cloudflare.",
    phone && "If you add a widget, the app sends that station's code to its times server about every half hour, also while the app is closed. If you follow a station, it sends that code for up to 30 minutes. It does so for the subway too, and the server does not save it.",
    inApp
      ? `The timetables are inside the app.${updates ? " About once a day it asks its site on GitHub Pages for newer ones, always for every system, so this does not show which you use. Whoever publishes that site can change the times, the names and places of stations, and the names and colors of lines shown here." : ""}`
      : "Timetable files come from the app's site on GitHub Pages, and their names name stations.",
    (timesServer || updates || !inApp) && "Whoever is asked sees your phone's internet address, the time and the kind of phone or browser, as every website does.",
  ]
    .filter(Boolean)
    .join(" ");
}

function creditsPage(now: number, agencies: AppState["agencies"], timesServer: boolean, phone: boolean): HTMLElement {
  const section = (title: string, key: string, entries: Credit[]) => [
    h("h2", { class: "dir", "data-key": `h:${key}` }, title),
    h(
      "ul",
      { class: "cred", "data-key": `l:${key}` },
      ...entries.map(({ name, text, link, page }) =>
        h(
          "li",
          { "data-key": name },
          h("h3", { class: "dest" }, name),
          h("p", {}, text),
          link && h("a", { href: link[1], target: "_blank", rel: "noopener noreferrer" }, link[0]),
          page && button(page[1], { class: "cred-page" }, page[0]),
        ),
      ),
    ),
  ];
  return station(
    "credits",
    "",
    sign("Data and credits"),
    boardBox("", note("Not an official app", "Train Time is not made, licensed or endorsed by any of the agencies below. Times may be wrong or late. Check the signs in the station.")),
    boardBox("", note("Privacy", privacy(timesServer, !!agencies?.updates, phone))),
    boardBox(
      "",
      ...(Object.keys(REGIONS) as Region[]).flatMap((region) => section(REGIONS[region].label, region, creditEntries(region, now, agencies))),
      ...section("Typefaces", "type", [
        { name: "Overused Grotesk", text: "Used under the SIL Open Font License, version 1.1.", page: ["Font license", "open-license"] },
        { name: "Hind", text: "In the Bay Area and Singapore themes. Used under the SIL Open Font License, version 1.1.", page: ["Hind license", "open-license-hind"] },
      ]),
      // The Android app is built with these libraries and ships their licenses; the website has neither.
      ...("Capacitor" in globalThis
        ? section("Android app", "android", [{ name: "Open source software", text: "Built with Capacitor, AndroidX and Kotlin.", page: ["Software licenses", "open-software"] }])
        : []),
    ),
  );
}

/** One of the theme's choices. The sample is for the eye only. */
function themeChoice(id: Theme | "automatic", name: string, about: string, on: boolean, sample?: string): HTMLElement {
  return button(
    "theme",
    { "data-id": id, "data-key": id, role: "radio", "aria-checked": String(on), tabindex: on ? "0" : "-1" },
    h("span", { class: "mark", "aria-hidden": "true" }),
    h("span", {}, h("span", { class: "dest" }, name), h("span", { class: "sub" }, about)),
    sample !== undefined && h("span", { class: "mini", "data-theme": id, "aria-hidden": "true" }, h("span", { class: "sign" }, "Main St"), h("span", { class: "dir" }, sample)),
  );
}

function themesPage(chosen: Theme | undefined): HTMLElement {
  return station(
    "themes",
    "",
    sign("Theme"),
    boardBox(
      "",
      h(
        "div",
        { class: "themes", role: "radiogroup", "aria-label": "Theme", "data-key": "choices" },
        themeChoice("automatic", AUTOMATIC, "The theme of the station's area", chosen === undefined),
        THEMES.map((t) => themeChoice(t.id, t.name, t.about, chosen === t.id, t.sample)),
      ),
    ),
    boardBox("", note("Only the look changes", "Line colors, words, times and their order are the same in every theme. Your choice is kept on this device only.")),
  );
}

/** A numbered part of the software licenses, in capitals: "1. MIT LICENSE". */
const HEADING = /^\d+\. [A-Z0-9][A-Z0-9 ,.-]*$/;

/** A plain text file's blocks, without the rows of dashes that only draw lines. */
const paragraphs = (text: string): string[] =>
  text
    .split(/\n\s*\n/)
    .map((block) => block.split("\n").filter((line) => !/^\s*[-=_*]{3,}\s*$/.test(line)).join(" ").trim())
    .filter(Boolean);

function licensePage({ kind, text }: NonNullable<AppState["license"]>): HTMLElement {
  return station(
    "license",
    "",
    sign(kind === "font" ? "Font license" : kind === "hind" ? "Hind license" : "Software licenses"),
    boardBox("", h("div", { class: "note license", "data-key": "text" }, paragraphs(text ?? "Loading").map((p, i) => h(HEADING.test(p) ? "h2" : "p", { "data-key": String(i) }, p)))),
  );
}

function firstRun(): HTMLElement {
  return h(
    "main",
    { class: "first", "data-key": "first-run" },
    h(
      "div",
      {},
      h("div", { class: "name" }, "Train Time"),
      h("h1", { tabindex: "-1" }, "The next train, nearest you."),
      h("p", {}, "Your phone will ask to share your location. Train Time uses it to pick the nearest station. Your location stays on this phone. To fetch times, the app asks only for the stations near you, by their codes, and for the subway lines there."),
      button("refresh", { class: "btn", "data-key": "allow" }, "Use my location", icon("next")),
      button("open-search", { class: "btn line" }, "Choose a station instead"),
    ),
  );
}

function bar(state: AppState): HTMLElement | false {
  if (state.screen === "starting" || (state.screen === "choose" && !state.searching)) return false;
  const refresh = (label: string, iconName: "again" | "here") =>
    button("refresh", { "aria-disabled": state.busy ? "true" : undefined, "data-key": "refresh" }, icon(iconName), h("span", {}, ...(state.busy ? ["Refresh", h("span", { class: "ing" }, "ing")] : [label])));
  return h(
    "nav",
    { class: "bar", "aria-label": "Actions", "data-key": "bar" },
    h(
      "div",
      {},
      state.searching
        ? [button("close-search", {}, icon("back"), "Back"), refresh("Nearest", "here")]
        : [(state.screen === "board" || state.screen === "locating") && button("open-search", {}, icon("find"), "Stations"), refresh("Refresh", "again")],
    ),
  );
}

function saysOffline(state: AppState, ctx: ViewContext): boolean {
  const place = state.screen === "board" && !state.searching ? state.nearby.find((n) => n.place.id === state.selected)?.place : undefined;
  if (!place || !anyConnected(place, ctx)) return false;
  const shown = placeView(place, state.board, ctx.now);
  return shown.problem === "offline" && (shown.old || shown.status === "failed");
}

/** Which station a widget shows. Its directions are those of the trains now. */
function widgetPage({ state: phone, page: chosen }: PhoneView, state: AppState, ctx: ViewContext): HTMLElement {
  const { place } = chosen!;
  const listed = place ? parts(place).flatMap((part) => placeView(part, state.board, ctx.now).groups.map((g) => g.direction)) : [];
  // The one chosen stays, even with no train listed for it any more.
  const directions = [...new Set([...listed, chosen!.direction])].filter(Boolean);
  return station("widget", "", sign("Home screen widget"), widgetChoices(chosen!, directions, !!phone.canAdd));
}

/** A page over everything else, with one way back. Named like the search's Back, so the phone's back gesture does the same. */
const page = (content: HTMLElement): HTMLElement =>
  h("div", {}, h("main", { "data-key": "main" }, content), h("nav", { class: "bar", "aria-label": "Actions", "data-key": "bar" }, h("div", {}, button("close-search", {}, icon("back"), "Back"))));

export function view(state: AppState, ctx: ViewContext): HTMLElement {
  if (state.phone?.page) return page(widgetPage(state.phone, state, ctx));
  if (state.themePage) return page(themesPage(state.theme));
  if (state.credits)
    return page(state.license ? licensePage(state.license) : creditsPage(ctx.now, state.agencies, ctx.connected("subway"), !!state.phone));
  if (state.screen === "first-run" && !state.searching) return h("div", {}, firstRun());
  return h(
    "div",
    {},
    h(
      "main",
      { "data-key": "main" },
      ctx.sampleData ? band("sample", "Sample data for development", "These are not real trains.") : false,
      // Said once: the board's own band may already say it.
      !ctx.online && !saysOffline(state, ctx) && band("offline", "You are offline"),
      !!ctx.missingStations?.length &&
        band("stations", `${ctx.missingStations.map((s) => SYSTEM_NAME[s]).join(" and ")} stations could not be loaded`, "The stations shown do not include them."),
      ...body(state, ctx),
      state.region === "singapore" && licence(state.agencies?.sgBuilt ?? ctx.now),
    ),
    bar(state),
  );
}
