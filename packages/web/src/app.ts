/** The controller: reads location on open and Refresh, fetches times, and redraws. */
import { fitNames } from "./ui/fit.ts";
import { applyTheme, asTheme, AREA_THEME, SHOWN_KEY, THEME_KEY, type Theme } from "./theme.ts";
import type { Clock } from "./clock.ts";
import { REGION_TIME_ZONE, SYSTEM_REGION, type Region, type Station, type StationId, type Departure, type StationResult, type System } from "@train-time/shared";
import { keepFocus, patchChildren } from "./dom.ts";
import { pullToRefresh } from "./pull.ts";
import { LocationError, type Fix, type LocationSource } from "./location.ts";
import { GONE_SECONDS, isTimetable, placeView, rowKey, running, type PlaceView, type Board, type FetchProblem, isOld, dataTime, STALE_SECONDS } from "./model.ts";
import { distanceMeters } from "@train-time/shared";
import { groupPlaces, nearbyPlaces, parts, type NearbyPlace, type Place } from "./places.ts";
import { isRegion, REGIONS, regionAt, regionOfId } from "./regions.ts";
import { isStationResult, SourceError, type DepartureSource, type SourceResponse, type Sources } from "./sources.ts";
import type { KeyValueStore } from "./storage.ts";
import { nothingListed, SYSTEM_NAME, view, type AppState } from "./view.ts";
import type { RegionStations } from "./stations.ts";
import { canHaveTimes, createPhoneControl, type Phone } from "./phone.ts";

/** Farther than this from every station means outside the area. */
export const FAR_METERS = 40_000;
/** Coming back after this long counts as opening the app again. */
export const REOPEN_SECONDS = 60;
const KEEP_BOARD_SECONDS = 24 * 3600;
/** A saved timetable list has gaps further on, so it is looked up again rather than shown after this. */
const KEEP_TIMETABLE_SECONDS = 3600;
const RECENT = 3;

/** No coordinates are ever stored. */
const KEY = { located: "tt.located", last: "tt.lastPlace", board: "tt.board", region: "tt.region", recent: "tt.recent" };

export interface AppDeps {
  root: HTMLElement;
  location: LocationSource;
  store: KeyValueStore;
  sources: Sources;
  loadStations: (region: Region) => Promise<RegionStations>;
  now?: () => number;
  online?: () => boolean;
  sampleData?: boolean;
  timeZone?: string;
  /** The Android app's widget and notification. */
  phone?: Phone;
  /** What this build must credit beyond its committed data. */
  credits?: { muni: boolean; live511: boolean; njt?: boolean; sgBuilt?: number; updates?: boolean };
  /** Corrects a wrong phone clock. It also supplies `now`, unless that is given. */
  clock?: Clock;
}

const FINDING = "Finding your station. This is the last one you used.";
/** Look a timetable up again once fewer than this many of its trains are still to come. */
const TOP_UP_BELOW = 7;
const TOP_UP_SECONDS = 60;
/** While the app is open and on screen. The waits after failures and those a server asks for are longer and win. */
const POLL_SECONDS = 30;
const TIMETABLED: readonly System[] = ["njt", "bart", "muni", "caltrain"];
/** The first failure is tried again at the usual pace. */
const BACKOFF_SECONDS = [60, 120, 240, 300];
/** A correction that changes by more than this means the times were read with the wrong clock. */
const REREAD_SECONDS = 30;
const MAX_RETRY_AFTER_SECONDS = 300;
/** The MTA asks apps to say so when its data reaches the server later than this. */
const LATE_ON_ARRIVAL_SECONDS = 60;
/** How long after a server's wait its answer may still be on the way. */
const ANSWER_GRACE_SECONDS = 60;
const PHONE_AGAIN_SECONDS = 60;
const JOIN_SECONDS = 2;
const LICENSES = {
  font: { button: "open-license", file: "./fonts/LICENSE", unread: "The license could not be read. It is the SIL Open Font License, version 1.1: openfontlicense.org" },
  hind: { button: "open-license-hind", file: "./fonts/hind/LICENSE", unread: "The license could not be read. It is the SIL Open Font License, version 1.1: openfontlicense.org" },
  software: { button: "open-software", file: "./android/LICENSE", unread: "The software licenses could not be read." },
};
const FINDING_AFTER_MS = 2000;
/** A rerouted train out of sight this long is a reason to say the list may be short. */
const UNSEEN_SECONDS = 60;
/**
 * A change to old or live is spoken once one more fetch has borne it out and it has lasted this long, so that
 * a screen reader is no busier for the fetches being frequent. With no fetches, after the second figure.
 */
const SPEAK_LASTED_SECONDS = 60;
const SPEAK_AFTER_SECONDS = 75;
const ONLINE_SECONDS = 10;
const IDLE_SECONDS = 900;
const KEEP_CHOICE_SECONDS = 600;

type OkResult = Extract<StationResult, { status: "ok" }>;

export function createApp(deps: AppDeps) {
  const { root, location, store, sources, loadStations } = deps;
  const { clock } = deps;
  const now = deps.now ?? clock?.now ?? (() => Math.floor(Date.now() / 1000));
  const online = deps.online ?? (() => navigator.onLine);
  const state: AppState = { screen: "starting", region: "nynj", nearby: [], board: {}, busy: false, searching: false, query: "", expanded: [], recent: [], busNumber: "", agencies: deps.credits };
  /** The last reading, kept only in memory, for distances in search. */
  let lastFix: Fix | undefined;
  const loaded = new Map<Region, Place[]>();
  /** Regions loaded without some system's stations. */
  const short = new Map<Region, System[]>();
  /** True once the user chose a station, so Refresh keeps it while it is still nearby. */
  let userChose = false;
  /** "Nearest" was pressed during a refresh: what had been picked then. A later pick wins over it. */
  let goAfter: number | undefined;
  /** Bumped by a pick, so a location reading already in flight does not override it. */
  let picks = 0;
  /** True while the board shows the last station, before any location reading. */
  let previewing = false;
  let hiddenAt: number | undefined;
  /** When search or the credits were opened, and how long an absence went by with one of them open. */
  let openedAt: number | undefined;
  let missed = 0;
  let openedOn: string | undefined;
  /** Absences are measured by the phone's own clock: the correction can be gone, or new, on return. */
  const device = () => clock?.device?.() ?? now();

  const container = document.createElement("div");
  const announcer = document.createElement("p");
  announcer.className = "vh";
  announcer.setAttribute("role", "status");
  root.replaceChildren(container, announcer);

  const metersTo = (place: Place) =>
    lastFix && Math.min(...place.stations.map((st) => distanceMeters(lastFix!.lat, lastFix!.lon, st.lat, st.lon)));

  /** A chosen line or opened list belongs to one place only. */
  let shownFor: string | undefined;
  let offset = 0;
  /** Set when everything should be fetched again with the corrected clock. */
  let reread = false;
  /** Times of fetching were taken on the clock as it was then understood. */
  const followClock = () => {
    const shift = (clock?.offset() ?? 0) - offset;
    if (shift) {
      offset += shift;
      if (Math.abs(shift) > REREAD_SECONDS) reread = true;
      // In place: a second look in flight still recognises what it was asked about.
      for (const entry of Object.values(state.board)) if (entry?.last && !entry.last.restored) entry.last.fetchedAt += shift;
      lastTouch += shift;
      if (state.refreshFailed !== undefined) state.refreshFailed += shift;
      for (const due of schedule.values()) [due.at, due.notBefore] = [due.at + shift, due.notBefore && due.notBefore + shift];
    }
  };
  let jumps = clock?.jumps?.() ?? 0;
  /** A phone clock that was set leaves every stored time meaningless until fetched again. */
  const followJumps = () => {
    const seen = clock?.jumps?.() ?? 0;
    if (seen === jumps) return;
    jumps = seen;
    state.refreshFailed = undefined;
    // A clock set back must not make a server's wait any longer than one can be.
    const latest = (clock?.now() ?? now()) + MAX_RETRY_AFTER_SECONDS;
    for (const due of schedule.values()) [due.at, due.notBefore] = [Math.min(due.at, latest), Math.min(due.notBefore, latest)];
    for (const entry of Object.values(state.board)) if (entry?.last) entry.last.restored = true;
    offset = clock?.offset() ?? 0;
    reread = true;
    lastTouch = now();
    void clock?.sync().then(() => {
      render();
      void poll();
    });
  };
  /** The theme on the page. It changes with the station on the screen, and never with a refresh. */
  let shownTheme: Theme = "new-york";
  let themeRead = false;
  function dress(): void {
    // Until the choice is read, what was put up before the first drawing stays.
    if (!themeRead) return;
    const place = state.screen === "board" ? selectedPlace() : undefined;
    const next = state.theme ?? (place && AREA_THEME[SYSTEM_REGION[place.system]]) ?? shownTheme;
    if (next !== shownTheme) void store.set(SHOWN_KEY, next);
    shownTheme = next;
    applyTheme(next);
  }
  async function readTheme(): Promise<void> {
    const [chosen, last] = await Promise.all([store.get(THEME_KEY), store.get(SHOWN_KEY)]);
    state.theme = asTheme(chosen);
    shownTheme = state.theme ?? asTheme(last) ?? "new-york";
    themeRead = true;
  }

  const render = () => {
    followJumps();
    followClock();
    // The band stays until the next answer, so that short waits one after another do not move the list.
    state.waits = Object.fromEntries([...schedule].filter(([, due]) => due.notBefore > 0 && now() < due.notBefore + ANSWER_GRACE_SECONDS).map(([system, due]) => [system, due.notBefore]));
    if (shownFor !== state.selected) {
      shownFor = state.selected;
      state.filter = undefined;
      state.expanded = [];
      state.busNumber = "";
    }
    dress();
    if (themeRead) phone?.shown(state.screen === "board" && !previewing ? selectedPlace() : undefined, state.theme);
    const draw = () => {
      const typing = document.activeElement?.id === "bus-number";
      return view(state, { now: now(), online: online(), places: loaded.get(state.region) ?? [], connected: (s) => !!sources[s], missingStations: short.get(state.region), sampleData: deps.sampleData, clockSuspect: clock?.suspect(), metersTo, typing });
    };
    let next: HTMLElement;
    try {
      next = draw();
    } catch {
      // Whatever cannot be drawn is thrown away, so that times still age and the buttons still work.
      state.board = {};
      next = draw();
    }
    // Every button that refreshes says so while one is under way, not only the one in the bar.
    if (state.busy) for (const b of next.querySelectorAll('[data-action="refresh"]')) b.setAttribute("aria-disabled", "true");
    const restoreFocus = keepFocus(container);
    patchChildren(container, next);
    fitNames(container);
    restoreFocus();
    // "Read all" is offered only where the text really is cut off.
    for (const text of container.querySelectorAll<HTMLElement>(".info .long")) {
      const open = text.closest(".txt")?.querySelector<HTMLElement>(".open");
      // Some typefaces reach a few pixels past their last line: under half a line is not a line cut off.
      const spare = Math.max(1, (parseFloat(text.ownerDocument.defaultView!.getComputedStyle(text).lineHeight) || 0) / 2);
      if (open && text.clientHeight > 0) open.hidden = text.scrollHeight <= text.clientHeight + spare;
    }
  };

  /**
   * What was last said or seen of each system on screen, so that only a change is spoken, and a shared
   * station's systems each for themselves. A change not yet spoken has to outlast one more fetch, so that a
   * passing one is not spoken at all.
   */
  type Kind = "live" | "timetable" | "old";
  type Heard = { was?: Kind; wasFailed?: boolean; pending?: { kind: Kind; fetches: number; since: number } };
  const spoken = new Map<System, Heard>();
  /** The station they are about: another one starts afresh. */
  let spokenAt: string | undefined;
  const kindOf = (view: PlaceView): Kind => (view.old ? "old" : !view.hasLive && (view.hasScheduled || view.timetableOnly) ? "timetable" : "live");
  let wasOffline = false;
  let fetches = 0;
  const shownTimes = () => {
    const place = state.screen === "board" && !state.searching ? selectedPlace() : undefined;
    return place ? parts(place).filter(anyConnected).map((part) => ({ system: part.system, view: placeView(part, state.board, now()) })) : [];
  };
  /** Redraws, and says so once when the times become old or live again, or the connection goes. */
  function tick(): void {
    void topUp();
    render();
    const shown = shownTimes();
    if (spokenAt !== state.selected) {
      spokenAt = state.selected;
      spoken.clear();
    }
    const offline = !online();
    if (!state.busy) {
      if (offline && !wasOffline) announce();
      else if (!shown.length) spoken.clear();
      else {
        const news: string[] = [];
        let turnedOld = false;
        for (const { system, view } of shown) {
          const heard: Heard = spoken.get(system) ?? {};
          spoken.set(system, heard);
          // "Not available" was said or seen: that times then came by themselves is said once.
          if (view.status === "failed") heard.wasFailed = true;
          else if (view.status === "ok" && heard.wasFailed) {
            heard.wasFailed = false;
            if (!view.old) news.push(shown.length > 1 ? `${SYSTEM_NAME[system]} times refreshed.` : "Times refreshed.");
          }
          if (view.status !== "ok") {
            heard.pending = undefined;
            continue;
          }
          const kind = kindOf(view);
          // A timetable that was all there ever was is no change; old times are, even at first sight.
          heard.was ??= kind === "timetable" ? "timetable" : "live";
          if (kind === heard.was) heard.pending = undefined;
          else if (heard.pending?.kind !== kind) heard.pending = { kind, fetches, since: now() };
          // With no fetches, as when they are failing, time does instead.
          else if ((fetches > heard.pending.fetches && now() - heard.pending.since >= SPEAK_LASTED_SECONDS) || now() - heard.pending.since >= SPEAK_AFTER_SECONDS) {
            const name = SYSTEM_NAME[system];
            const times = shown.length > 1 || heard.was === "timetable" ? `${name} times` : "Times";
            if (kind === "old") turnedOld = true;
            else if (kind === "timetable") news.push(`${name}: timetable times.`);
            else news.push(view.hasLive ? `${times} are live again.` : `${times} are up to date again.`);
            heard.was = kind;
            heard.pending = undefined;
          }
        }
        if (turnedOld) announce();
        else if (news.length) announcer.textContent = news.join(" ");
      }
    }
    wasOffline = offline;
  }

  /** A page over the station or the search. */
  const pageOpen = () => !!(state.credits || state.themePage || state.phone?.page);
  const anyConnected = (place: Place) => place.stations.some((s) => sources[s.system]);
  const selectedPlace = () => state.nearby.find((n) => n.place.id === state.selected)?.place;

  /** Says the same facts the screen does, and "updated" only when they were. */
  function announce(): void {
    // What has just been said counts as heard. A change to the timetable has not been: it is left to tick().
    const before = spokenAt === state.selected ? new Map(spoken) : new Map<System, Heard>();
    spokenAt = state.selected;
    spoken.clear();
    for (const { system, view } of shownTimes()) {
      const heard = before.get(system);
      const kind = view.status === "ok" ? kindOf(view) : undefined;
      const was = kind === "timetable" && heard?.was && heard.was !== "timetable" ? heard.was : kind;
      spoken.set(system, { was, wasFailed: view.status === "failed", pending: was === kind ? undefined : heard?.pending });
    }
    wasOffline = !online();
    // Nothing is said over someone typing a name.
    if (state.searching || pageOpen()) return;
    // Without its own full stop: the parts are joined with one.
    const plain = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
    const said = [plain(container.querySelector("main h1"))];
    const place = state.screen === "board" && !state.searching ? selectedPlace() : undefined;
    said.push(...[...container.querySelectorAll("main > .band strong, .current .band strong, .current .note h2")].map(plain));
    if (state.screen === "choose" && !state.searching) said.push(plain(container.querySelector("main .sign .meta")));
    if (place && !anyConnected(place)) {
      if (said.length === 1) said.push("Times are not in this app yet");
    } else if (place) {
      const v = placeView(place, state.board, now());
      if (v.status === "loading") said.push("Getting times");
      else if (v.old) {
        if (state.refreshFailed !== undefined) said.push("Refresh failed");
        // The band may already have said which times are old.
        if (!said.some((x) => /(^Old|: old) /.test(x))) said.push("Showing old times");
      }
      else if (said.length === 1) {
        const behind = v.delayed && v.hasLive && v.liveTime !== undefined ? `, data ${Math.max(1, Math.floor((now() - v.liveTime) / 60))} min old` : "";
        said.push(v.status === "failed" ? "No train times right now" : state.refreshFailed !== undefined ? "Refresh failed" : `Times refreshed${behind}`);
      }
    }
    announcer.textContent = `${said.filter(Boolean).join(". ")}.`;
  }

  /** Of a system this build was published without: nothing of it is kept on the phone. */
  const dropped = (id: string) => (deps.credits?.njt === false && id.startsWith("njt:")) || (deps.credits?.muni === false && id.startsWith("muni:"));

  async function restore(): Promise<void> {
    try {
      const saved = JSON.parse((await store.get(KEY.board)) ?? "{}") as Board;
      for (const [id, entry] of Object.entries(saved)) {
        const last = entry?.last;
        if (
          last &&
          isStationResult(last.result) &&
          (last.result as StationResult).status !== "error" &&
          Number.isFinite(last.fetchedAt) &&
          (last.late === undefined || (Array.isArray(last.late) && last.late.every((k) => typeof k === "string"))) &&
          now() - last.fetchedAt < (last.timetableOnly ? KEEP_TIMETABLE_SECONDS : KEEP_BOARD_SECONDS)
        ) {
          const { result, fetchedAt, timetableOnly, late } = last;
          if (!dropped(id)) state.board[id as StationId] = { last: { result, fetchedAt, timetableOnly, late, restored: true } };
        }
      }
      if (Object.keys(saved).some(dropped)) await store.set(KEY.board, JSON.stringify(state.board));
    } catch {
      /* nothing saved, or damaged */
    }
    try {
      const saved = JSON.parse((await store.get(KEY.recent)) ?? "[]") as unknown[];
      state.recent = saved.filter((id): id is StationId => typeof id === "string" && !dropped(id)).slice(0, RECENT);
      if (saved.some((id) => typeof id === "string" && dropped(id))) await store.set(KEY.recent, JSON.stringify(state.recent));
    } catch {
      /* damaged */
    }
  }

  async function remember(): Promise<void> {
    if (state.selected) {
      await store.set(KEY.last, state.selected);
      state.recent = [state.selected, ...state.recent.filter((id) => id !== state.selected)].slice(0, RECENT);
      await store.set(KEY.recent, JSON.stringify(state.recent));
    }
    const keep: Board = {};
    for (const [id, entry] of Object.entries(state.board)) {
      if (entry?.last && now() - entry.last.fetchedAt < KEEP_BOARD_SECONDS) {
        const { result, fetchedAt, timetableOnly, late } = entry.last;
        keep[id as StationId] = { last: { result, fetchedAt, timetableOnly, late } };
      }
    }
    await store.set(KEY.board, JSON.stringify(keep));
  }

  /** While the screen is watched, times are fetched again; after failures, less often. */
  let lastTouch = now();
  /** When each system is next due, and how many times running it has answered nothing. */
  const schedule = new Map<System, { at: number; failures: number; notBefore: number }>();
  let cameOnline = -Infinity;
  let polling = false;
  let away = false;
  /** The reply as it came, and what was stored from it, while the wider look is out. */
  const bare = new Map<StationId, { stored: NonNullable<Board[StationId]>["last"]; result: OkResult }>();
  /** A return that arrived while a refresh was still running. */
  let comeBack = false;
  /** Trains only the wider look found, kept between those looks. */
  /** Each with the time of the data it was found in: kept while a look cannot see it, but never longer than data is good for. */
  const rerouted = new Map<StationId, { d: Departure; at: number }[]>();
  const stillDue = (id: StationId) => (rerouted.get(id) ?? []).filter((k) => k.d.departsAt >= now());
  const young = (k: { at: number }) => now() - k.at < STALE_SECONDS.subway;
  /** Requests are numbered, so a slow old answer or error never replaces a newer one. */
  let requests = 0;
  const shownRequest = new Map<StationId, number>();
  const newer = (id: StationId, request: number) => request >= (shownRequest.get(id) ?? 0);

  /** Sets when a system is next due. */
  function plan(system: System, failed: boolean, retryAfter: number, began: number): void {
    const failures = failed ? (schedule.get(system)?.failures ?? 0) + 1 : 0;
    const usual = failures ? BACKOFF_SECONDS[Math.min(failures, BACKOFF_SECONDS.length) - 1]! : POLL_SECONDS;
    // A server that says how long to wait is believed, up to five minutes.
    const asked = Math.min(retryAfter, MAX_RETRY_AFTER_SECONDS);
    // The usual pace counts from when the fetch began, so that the next one is not a tick late.
    schedule.set(system, { at: (failures || asked ? now() : began) + Math.max(usual, asked), failures, notBefore: asked ? now() + asked : 0 });
  }

  const waitingFor = (system: System) => (schedule.get(system)?.notBefore ?? 0) > now();

  const askedPhone = new Map<StationId, number>();
  /** Puts the phone's timetable where there is nothing to show, or only live times that have turned old. */
  async function fromPhone(local: DepartureSource | undefined, stations: readonly Station[]): Promise<void> {
    const wanting = (id: StationId) => {
      const entry = state.board[id];
      return !entry?.last || (!entry.last.timetableOnly && isOld(entry, now(), stations[0]!.system));
    };
    // At most once a minute each, however the last time went.
    const asked = stations.filter(({ id }) => wanting(id) && !(now() >= (askedPhone.get(id) ?? Infinity) && now() - askedPhone.get(id)! < PHONE_AGAIN_SECONDS));
    if (!local || !asked.length) return;
    for (const { id } of asked) askedPhone.set(id, now());
    try {
      const { results } = await local.departures(asked);
      for (const { id } of asked) {
        const result = results.find((r) => r.stationId === id);
        if (!result || !isStationResult(result) || result.status !== "ok" || !wanting(id)) continue;
        followClock();
        state.board[id] = { last: { result, fetchedAt: now(), timetableOnly: true } };
      }
    } catch {
      /* what is on screen stands */
    }
  }

  /** Fetches still under way, so that a tap at the moment one is due does not send it all again. */
  const flights = new Map<string, { loud: boolean; began: number; done: Promise<void> }>();

  /** Each system is fetched on its own, so one failing or slow system never holds up another. */
  async function fetchTimes(wanted: Place[], only?: ReadonlySet<System>, tapped = false): Promise<void> {
    const request = ++requests;
    const bySystem = new Map<System, Station[]>();
    for (const s of wanted.flatMap((p) => p.stations)) if (!only || only.has(s.system)) bySystem.set(s.system, [...(bySystem.get(s.system) ?? []), s]);
    await Promise.all(
      [...bySystem].map(async ([system, stations]) => {
        const source = sources[system];
        if (!source) return;
        // A server that said how long to wait is not asked sooner, whoever wants it: the plan asks when it is over.
        // The wait is the server's: what is on the phone still answers.
        if (waitingFor(system)) {
          await fromPhone(source.local, stations);
          for (const { id } of stations) if (!state.board[id]) state.board[id] = { error: "unreachable" };
          render();
          return;
        }
        const key = stations.map((s) => s.id).sort().join();
        const running = flights.get(key);
        // Only one that has just left: a tap during a slow fetch sends another, which may get through.
        if (tapped && running && now() - running.began < JOIN_SECONDS) {
          running.loud ||= only === undefined;
          return running.done;
        }
        const flight = { loud: only === undefined, began: now(), done: Promise.resolve() };
        flights.set(key, flight);
        flight.done = ask(source, system, stations, request, flight).finally(() => {
          if (flights.get(key) === flight) flights.delete(key);
        });
        return flight.done;
      }),
    );
    fetches++;
    await remember();
    void topUp();
  }

  async function ask(source: DepartureSource, system: System, stations: Station[], request: number, flight: { loud: boolean }): Promise<void> {
    // One station answering is enough to keep the usual pace for its system.
    let answered = false;
    let failed = false;
    let retryAfter = 0;
    let swapAt = Infinity;
    const began = now();
    const planNext = (failed: boolean, retryAfter: number) => {
      plan(system, failed, retryAfter, began);
      const next = schedule.get(system)!;
      next.at = Math.max(next.notBefore, Math.min(next.at, swapAt));
    };
    const fail = (id: StationId, problem: FetchProblem) => {
      failed ||= problem !== "not_configured";
      if (!newer(id, request)) return;
      shownRequest.set(id, request);
      const quiet = !flight.loud && online() && !schedule.get(system)?.failures;
      // The timetable no longer has this station: what an older one said of it goes.
      if (problem === "unknown_station" && TIMETABLED.includes(system)) return void (state.board[id] = { error: problem });
      state.board[id] = { ...state.board[id], error: online() ? problem : "offline", quiet };
    };
    const show = (id: StationId, { results, timetableOnly, receivedAt, untimed }: SourceResponse, wider = false) => {
      let result = results.find((r) => r.stationId === id);
      if (!result || !isStationResult(result) || result.status === "error") {
        return fail(id, result?.status === "error" ? result.error : "upstream_unavailable");
      }
      if (!newer(id, request)) return;
      shownRequest.set(id, request);
      answered = true;
      // Live times that are not old yet are better than a timetable standing in for a slow server.
      const held = state.board[id]?.last;
      if (timetableOnly?.has(id) && held && !held.timetableOnly && !held.restored && !isTimetable(held.result, system, held.timetableOnly) && !isOld({ last: held }, now(), system)) {
        // When the live times turn old, ask again then, so that a longer wait does not leave them there.
        swapAt = Math.min(swapAt, Math.max(dataTime(held, system) + STALE_SECONDS[system], held.fetchedAt + 75) + 1);
        return;
      }
      // Only the subway arrives as its operator wrote it, so only it can speak for the time.
      if (system === "subway" && !untimed && result.status === "ok") clock?.evidence(result.feedUpdatedAt);
      // Before storing, so that a correction never changes the age of what is stored.
      followClock();
      const asCame = result;
      let late: string[] | undefined;
      let keptAt: number | undefined;
      // Rerouted trains from the last look stay until this one has answered.
      if (wider && result.status === "ok") ({ result, late, keptAt } = withRerouted(id, result));
      // Behind already on arrival: decided once for each answer, so that the label does not come and go.
      const delayed = result.status === "ok" && now() - Math.min(result.feedUpdatedAt, keptAt ?? Infinity) >= LATE_ON_ARRIVAL_SECONDS;
      const before = state.board[id];
      const wasOld = !!before && isOld(before, now(), system);
      const stored = { result, late, ...(keptAt !== undefined && { keptAt }), fetchedAt: now(), timetableOnly: timetableOnly?.has(id), ...(delayed && { delayed }), ...(receivedAt !== undefined && { receivedAt }), ...(wasOld && { wasOld }) };
      state.board[id] = { last: stored };
      // What was said of a failed refresh is over once this station is answered.
      if (selectedPlace()?.stations.some((s) => s.id === id)) state.refreshFailed = undefined;
      if (wider && asCame.status === "ok") bare.set(id, { stored, result: asCame });
    };
    try {
      // Sorted, so the order of the request says nothing about where the rider is.
      const response = await source.departures([...stations].sort((a, b) => a.id.localeCompare(b.id)));
      retryAfter = response.retryAfter ?? 0;
      for (const { id } of stations) show(id, response, !!response.more);
      if (response.failed) [failed, answered] = [true, false];
      // In the background: the first answer is already on screen.
      // Not after a look that failed or was told to wait: that would ask again at once.
      if (response.more && !response.failed && !response.retryAfter) void lookWider(response.more, stations);
      void response.later?.then(async (better) => {
        if (!better) return;
        for (const { id } of stations) if (better.results.some((r) => r.stationId === id && r.status !== "error")) show(id, better);
        if (better.failed) planNext(true, better.retryAfter ?? 0);
        render();
        await remember();
      });
    } catch (error) {
      if (error instanceof SourceError) retryAfter = error.retryAfter ?? 0;
      for (const { id } of stations) fail(id, error instanceof SourceError ? error.kind : "unreachable");
    }
    planNext(failed && !answered, retryAfter);
    render();
  }

  /** Fetches again, quietly: no location, no announcement, no loading state. */
  async function poll(): Promise<void> {
    if (away || polling || state.busy || state.screen !== "board" || now() - lastTouch >= IDLE_SECONDS) return;
    if (reread) {
      reread = false;
      allDue();
    }
    const due = new Set([...schedule].filter(([, plan]) => now() >= plan.at).map(([system]) => system));
    if (!due.size) return;
    polling = true;
    try {
      await fetchTimes(state.nearby.map((n) => n.place), due);
      render();
    } finally {
      polling = false;
    }
  }

  const allDue = () => {
    for (const due of schedule.values()) due.at = Math.max(due.notBefore, Math.min(due.at, now()));
  };

  function touched(): void {
    // After a long quiet spell what is due has long been due, so this fetches at once.
    lastTouch = now();
    void poll();
  }

  /** A timetable list is short, so it is looked up again, on the phone, before it runs out. */
  const toppedUp = new Map<StationId, number>();
  async function topUp(): Promise<void> {
    const due = new Map<DepartureSource, Station[]>();
    // A list that turns old during a wait changes to the timetable.
    for (const station of state.nearby.flatMap((n) => n.place.stations)) {
      if (!waitingFor(station.system) || !state.board[station.id]?.last) continue;
      const before = state.board[station.id];
      await fromPhone(sources[station.system]?.local, [station]);
      if (state.board[station.id] !== before) render();
    }
    for (const station of state.nearby.flatMap((n) => n.place.stations)) {
      const local = sources[station.system]?.local;
      const last = state.board[station.id]?.last;
      if (!local || !last || last.result.status !== "ok" || now() - (toppedUp.get(station.id) ?? -Infinity) < TOP_UP_SECONDS) continue;
      const running = last.result.departures.filter((d) => !d.cancelled);
      const left = running.filter((d) => d.departsAt >= now() - GONE_SECONDS[station.system]).length;
      const timetable = last.timetableOnly || isTimetable(last.result, station.system, last.timetableOnly);
      // A live list is left alone while anything on it is still to come. A timetable list is also renewed hourly.
      const hourOld = timetable && now() - last.fetchedAt >= KEEP_TIMETABLE_SECONDS;
      if (!hourOld && (left === running.length || left >= (timetable ? TOP_UP_BELOW : 1))) continue;
      toppedUp.set(station.id, now());
      due.set(local, [...(due.get(local) ?? []), station]);
    }
    for (const [local, stations] of due) {
      const before = new Map(stations.map((s) => [s.id, state.board[s.id]?.last]));
      try {
        const { results } = await local.departures(stations);
        for (const { id } of stations) {
          const result = results.find((r) => r.stationId === id);
          if (!result || !isStationResult(result) || result.status !== "ok" || state.board[id]?.last !== before.get(id)) continue;
          followClock();
          state.board[id] = { ...state.board[id], last: { result, fetchedAt: now(), timetableOnly: true } };
        }
        render();
      } catch {
        /* the list on screen stands */
      }
    }
  }

  function withRerouted(id: StationId, result: OkResult): { result: OkResult; late?: string[]; keptAt?: number } {
    const known = new Set(result.departures.map(rowKey));
    const before = stillDue(id).filter((k) => !known.has(rowKey(k.d)));
    if (!before.length) return { result };
    const kept = before.filter(young);
    const still = kept.map((k) => k.d);
    // One too old to show may still be coming.
    const incomplete = result.incomplete || still.length < before.length;
    return { result: { ...result, departures: [...result.departures, ...still], ...(incomplete && { incomplete }) }, late: still.map(rowKey), ...(kept.length && { keptAt: Math.min(...kept.map((k) => k.at)) }) };
  }

  /** Adds rerouted trains. The first answer stands for everything it covered. */
  async function lookWider(more: NonNullable<SourceResponse["more"]>, stations: Station[]): Promise<void> {
    const at = state.selected;
    const asked = new Map(stations.map((s) => [s.id, bare.get(s.id)]));
    let results: StationResult[] = [];
    try {
      results = (await more()).results.filter(isStationResult);
    } catch {
      /* the first answer stands */
    }
    // The rider has moved on to somewhere else.
    if (state.selected !== at && !selectedPlace()?.stations.some((s) => asked.has(s.id))) return;
    let changed = false;
    for (const { id } of stations) {
      const first = asked.get(id);
      // A newer refresh has its own second look.
      if (!first || state.board[id]?.last !== first.stored) continue;
      const result = results.find((r) => r.stationId === id);
      const known = new Set(first.result.departures.map(rowKey));
      // A look that failed says nothing: what it found before stays until its time passes.
      const looked = result?.status === "ok";
      // Each counts from its own feed's time, which may be behind the station's.
      const found = looked ? result.departures.filter((d) => !known.has(rowKey(d))).map((d) => ({ d, at: d.dataAt ?? result.feedUpdatedAt })) : [];
      // A train found before and not now is gone only if its line could be looked at. Otherwise it may just be
      // out of sight: it stays for as long as its data is good, and after that the list says it may be incomplete.
      const blind = new Set(looked ? [...(result.uncheckedRoutes ?? []), ...(result.missingRoutes ?? [])] : []);
      const seen = new Set(looked ? result.departures.map(rowKey) : []);
      const unseen = stillDue(id).filter((k) => !known.has(rowKey(k.d)) && !seen.has(rowKey(k.d)) && (!looked || blind.has(k.d.route)));
      rerouted.set(id, [...found, ...unseen]);
      const kept = unseen.filter(young);
      const extra = [...found, ...kept].map((k) => k.d);
      const departures = [...first.result.departures, ...extra];
      // One old copy of a feed is no news. It is said once a train is dropped, or the blindness lasts.
      const incomplete = first.result.incomplete || unseen.some((k) => now() - k.at >= UNSEEN_SECONDS);
      state.board[id] = { ...state.board[id], last: { ...first.stored!, result: { ...first.result, departures, ...(incomplete && { incomplete }) }, late: extra.map(rowKey), keptAt: kept.length ? Math.min(...kept.map((k) => k.at)) : undefined } };
      changed = true;
    }
    if (!changed) return;
    render();
    await remember();
  }

  /** How far to look, and how many places at a time, for somewhere with departures. */
  const WIDER_ROUNDS = 3;
  /** A timetable read only on the phone costs no requests, so look as far as it takes. */
  const TIMETABLE_ROUNDS = 30;
  const WIDER_STEP = 6;

  /** When nothing is coming at the chosen place, fetch farther ones until one has something. */
  async function lookFarther(): Promise<void> {
    const places = loaded.get(state.region) ?? [];
    const tried: StationId[] = [];
    const system = selectedPlace()?.system;
    const source = system && sources[system];
    const rounds = source && source.local === source ? TIMETABLE_ROUNDS : WIDER_ROUNDS;
    for (let round = 0; round < rounds; round++) {
      const place = selectedPlace();
      if (!place || !anyConnected(place) || !nothingListed(placeView(place, state.board, now()))) return;
      const hasTimes = (p: Place) => anyConnected(p) && running(placeView(p, state.board, now())).length > 0;
      if (state.nearby.some((n) => hasTimes(n.place))) return;
      const known = new Set([...state.nearby.map((n) => n.place.id), ...tried]);
      const next = nearbyPlaces(place.lat, place.lon, places, places.length)
        .map((n) => n.place)
        .filter((p) => !known.has(p.id) && anyConnected(p))
        .slice(0, WIDER_STEP);
      if (!next.length) return;
      tried.push(...next.map((p) => p.id));
      await fetchTimes(next);
      const found = next.find(hasTimes);
      if (found && state.selected === place.id) {
        state.nearby = [...state.nearby, { place: found }];
        render();
      }
    }
  }

  async function ensurePlaces(region: Region): Promise<Place[] | undefined> {
    const places = loaded.get(region);
    // A list that was short of a system is asked for again.
    return places && !short.has(region) ? places : loadPlaces(region);
  }

  /** Reads a region's lists, and goes on with those already here if that fails. */
  async function loadPlaces(region: Region): Promise<Place[] | undefined> {
    let places = loaded.get(region);
    try {
      const stations = await loadStations(region);
      if (places && stations.missing && !short.has(region)) return places;
      places = groupPlaces(stations.filter((s) => SYSTEM_REGION[s.system] === region));
      loaded.set(region, places);
      if (stations.missing) short.set(region, stations.missing);
      else short.delete(region);
      return places;
    } catch {
      return places;
    }
  }

  /** The region last used; with none, the phone's time zone is the best guess without a location. */
  async function savedRegion(): Promise<Region> {
    const saved = await store.get(KEY.region);
    if (isRegion(saved)) return saved;
    const zone = deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    return (Object.keys(REGIONS) as Region[]).find((r) => REGION_TIME_ZONE[r] === zone) ?? "nynj";
  }

  function setRegion(region: Region): void {
    state.region = region;
    void store.set(KEY.region, region);
  }

  function dataError(region: Region): void {
    state.region = region;
    state.screen = "data-error";
    state.nearby = [];
    state.selected = undefined;
  }

  /** Shows a chosen place, with its neighbours as alternatives but no distances. */
  function showWithoutLocation(place: Place, places: Place[]): void {
    const around = nearbyPlaces(place.lat, place.lon, places).filter((n) => n.place.id !== place.id);
    state.nearby = [{ place }, ...around.map((n) => ({ place: n.place }))];
    state.selected = place.id;
    state.accuracyMeters = undefined;
    state.screen = "board";
  }

  /** Opening the app again: the station is the last one until the location is read, and old distances go. */
  async function reopen(gone: number): Promise<void> {
    // A refresh still running reads again when it ends.
    if (state.busy) return;
    comeBack = false;
    // Someone who chose a station rather than share a location is not asked for it here either: only the times.
    const permission = await location.permission();
    if ((permission === "prompt" || permission === "unknown") && !(await store.get(KEY.located))) {
      await clock?.sync();
      allDue();
      render();
      return poll();
    }
    // After a long while away the app opens on the nearest station again.
    if (gone > KEEP_CHOICE_SECONDS && !openedByPhone) userChose = false;
    openedByPhone = false;
    if (state.screen === "board") {
      state.nearby = state.nearby.map(({ place }): NearbyPlace => ({ place }));
      state.accuracyMeters = undefined;
      lastFix = undefined;
      state.notice = undefined;
    }
    // Said only of a slow reading: the band moves the list, and a tap could land on another train. A station
    // the rider chose stays whatever is found.
    const slow =
      userChose || state.screen !== "board"
        ? undefined
        : setTimeout(() => {
            if (!state.busy || userChose || lastFix || state.notice !== undefined) return;
            state.notice = FINDING;
            render();
          }, FINDING_AFTER_MS);
    try {
      await refresh(false);
    } finally {
      clearTimeout(slow);
    }
  }

  /** Back from search or the credits after a long absence is a return to the app. */
  function closed(): void {
    // The credits are left for the search they were opened from: not yet back.
    if (state.searching || pageOpen()) return;
    const gone = Math.max(missed, openedAt === undefined ? 0 : device() - openedAt);
    openedAt = undefined;
    missed = 0;
    if (gone >= REOPEN_SECONDS && state.screen === "board" && !state.busy) void reopen(gone);
    // A reading that ended behind the search may have changed the station: name what is now on screen.
    else if (state.screen === "board" && state.selected !== openedOn) announce();
  }

  /** While the location is read, the last station is shown with its saved (old) times. */
  async function preview(): Promise<void> {
    const id = await store.get(KEY.last);
    const region = regionOfId(id ?? "");
    if (!region) return;
    const places = await ensurePlaces(region);
    const last = places?.find((p) => p.id === id);
    if (!places || !last || !placeView(last, state.board, now()).groups.length) return;
    state.region = region;
    showWithoutLocation(last, places);
    state.notice = FINDING;
    previewing = true;
    render();
    void topUp();
  }

  /** Where two systems share a spot, the one that has times. */
  const nearestOf = (nearby: NearbyPlace[]): Place => (nearby.find((n) => anyConnected(n.place) && n.meters! - nearby[0]!.meters! < 25) ?? nearby[0]!).place;

  async function locate(fresh: boolean): Promise<void> {
    const before = picks;
    if (state.screen !== "board") {
      state.screen = "locating";
      render();
      await preview();
    }
    try {
      const fix = await location.read({ fresh });
      void store.set(KEY.located, "1");
      lastFix = fix;
      if (picks !== before) return;
      previewing = false;
      const region = regionAt(fix.lat, fix.lon);
      const places = await ensurePlaces(region);
      if (picks !== before) return;
      // A station chosen in another area stays, and its area with it: a refresh moves neither the board nor the theme.
      const elsewhere = userChose && state.region !== region ? loaded.get(state.region)?.find((p) => p.id === state.selected) : undefined;
      if (elsewhere) {
        state.problem = undefined;
        state.notice = undefined;
        state.nearest = undefined;
        showWithoutLocation(elsewhere, loaded.get(state.region)!);
        // The way back is offered on the board, unless nothing is near the phone at all.
        const around = places ? nearbyPlaces(fix.lat, fix.lon, places) : [];
        state.away = around[0] && around[0].meters <= FAR_METERS ? nearestOf(around) : undefined;
        return;
      }
      state.away = undefined;
      if (!places) return dataError(region);
      setRegion(region);
      const nearby = nearbyPlaces(fix.lat, fix.lon, places);
      state.problem = undefined;
      state.notice = undefined;
      state.accuracyMeters = fix.accuracyMeters;
      // A station the rider chose is kept, however far; the nearest is offered beside it.
      const chosen = userChose ? places.find((p) => p.id === state.selected) : undefined;
      if (!chosen && (!nearby[0] || nearby[0].meters > FAR_METERS)) {
        state.screen = "far";
        state.farMeters = nearby[0]?.meters;
        state.nearby = [];
        state.selected = undefined;
        userChose = false;
        return;
      }
      if (!chosen) userChose = false;
      state.nearby =
        !chosen || nearby.some((n) => n.place.id === chosen.id)
          ? nearby
          : [...nearby, { place: chosen, meters: Math.min(...chosen.stations.map((st) => distanceMeters(fix.lat, fix.lon, st.lat, st.lon))) }];
      const first = nearby[0] && { place: nearestOf(nearby) };
      state.nearest = first?.place.id;
      state.selected = (chosen ?? first!.place).id;
      state.screen = "board";
    } catch (error) {
      const problem = error instanceof LocationError ? error.kind : "unavailable";
      if (picks !== before) return;
      state.problem = problem === "stopped" ? undefined : problem;
      state.away = undefined;
      const why =
        problem === "denied" ? "Location is off." : problem === "off" ? "Location is switched off on this phone." : "Couldn't update your location.";
      const current = previewing ? undefined : selectedPlace();
      previewing = false;
      if (current) {
        // Old distances would be wrong, so drop them.
        state.nearby = state.nearby.map(({ place }): NearbyPlace => ({ place }));
        state.accuracyMeters = undefined;
        state.screen = "board";
        state.notice = problem === "stopped" ? undefined : `${why} Still showing ${current.name}.`;
        return;
      }
      const region = await savedRegion();
      const places = await ensurePlaces(region);
      if (picks !== before) return;
      if (!places) return dataError(region);
      state.region = region;
      const id = await store.get(KEY.last);
      const last = places.find((p) => p.id === id);
      if (last) {
        showWithoutLocation(last, places);
        state.notice = problem === "stopped" ? undefined : `${why} Showing your last station.`;
        return;
      }
      state.screen = "choose";
      state.nearby = [];
      state.selected = undefined;
      state.notice = undefined;
    }
  }

  /** For users without a location: search another region. */
  async function switchRegion(region: Region): Promise<void> {
    // Counted even when nothing changes: it overrides a slower switch still loading.
    const mine = ++picks;
    stayPut();
    if (region === state.region && loaded.has(region) && !short.has(region)) return;
    const places = await ensurePlaces(region);
    // A later choice wins, however slow this one was to load.
    if (mine !== picks) return;
    state.query = "";
    if (!places) dataError(region);
    else {
      setRegion(region);
      state.nearby = [];
      state.selected = undefined;
      state.notice = undefined;
      state.searching = false;
      state.screen = "choose";
      userChose = false;
    }
    render();
    announce();
  }

  /** Re-reads location and times. */
  async function refresh(fresh = true): Promise<void> {
    if (state.busy) return;
    state.busy = true;
    state.searching = false;
    state.refreshFailed = undefined;
    const before = new Set(Object.values(state.board).map((entry) => entry?.last));
    // Alongside the times, never ahead of them.
    void clock?.sync().then(() => {
      render();
      void poll();
    });
    lastTouch = now();
    render();
    try {
      await locate(fresh);
      render();
      if (state.screen === "board") {
        await fetchTimes(state.nearby.map((n) => n.place), undefined, true);
        await lookFarther();
      }
    } finally {
      state.busy = false;
      // Nothing new for the station on screen: the times keep their age, and the sign says why.
      const place = selectedPlace();
      // Every answer is stored as a new object.
      const answered = place?.stations.some((s) => state.board[s.id]?.last && !before.has(state.board[s.id]!.last));
      // While a server's wait lasts, the band says why nothing is new.
      if (place?.stations.some((s) => waitingFor(s.system))) {
        // Nothing more to say.
      }
      // Only times that were there to be refreshed can fail to be: without any, the board says what is wrong.
      else if (state.screen === "board" && place && anyConnected(place) && !answered && place.stations.some((s) => state.board[s.id]?.last)) state.refreshFailed = now();
      render();
      announce();
    }
    if (goAfter !== undefined) {
      const still = goAfter === picks;
      goAfter = undefined;
      if (still) return toNearest();
    }
    if (reread) void poll();
    if (comeBack && !away) {
      comeBack = false;
      await refresh(false);
    }
  }

  /** To the station near the phone, from one chosen in another area: at once, or when the refresh under way ends. */
  function goNearest(): void {
    if (state.going) return;
    state.going = true;
    announcer.textContent = "Finding the nearest station.";
    render();
    if (state.busy) goAfter = picks;
    else void toNearest();
  }

  /** The location is read again, as "Nearest" in Stations does. */
  async function toNearest(): Promise<void> {
    userChose = false;
    window.scrollTo?.(0, 0);
    try {
      await refresh(false);
    } finally {
      state.going = false;
      render();
    }
    // Not from under a rider who has since opened Stations or a page, and may be typing.
    if (!state.searching && !state.credits && !state.themePage) focus("main h1");
  }

  /** The rider has gone somewhere else: a press on "Nearest" still waiting is dropped. */
  function stayPut(): void {
    goAfter = undefined;
    state.going = false;
  }

  /** `chosen`: false when the rider asked for whatever is nearest, which is not a choice of station. */
  async function select(id: string, fromSearch: boolean, chosen = true): Promise<void> {
    const places = loaded.get(state.region) ?? (await ensurePlaces(state.region)) ?? [];
    const place = places.find((p) => p.id === id);
    if (!place) return;
    picks++;
    stayPut();
    userChose = chosen;
    previewing = false;
    state.away = undefined;
    state.refreshFailed = undefined;
    state.searching = false;
    state.query = "";
    state.notice = undefined;
    if (fromSearch && !state.nearby.some((n) => n.place.id === place.id)) showWithoutLocation(place, places);
    else {
      state.selected = place.id;
      state.screen = "board";
    }
    render();
    window.scrollTo?.(0, 0);
    const nearby = container.querySelector(".nearby");
    if (nearby) nearby.scrollLeft = 0;
    container.querySelector<HTMLElement>("main h1")?.focus();
    announce();
    void remember();
    if (fromSearch) {
      await fetchTimes(state.nearby.map((n) => n.place));
      await lookFarther();
      render();
      announce();
    }
  }

  /** A tap on a widget or the notification while away: that station is what the rider wants to see on return. */
  let openedByPhone = false;
  async function openStation(id: string): Promise<void> {
    const region = regionOfId(id);
    if (!region) return;
    const mine = ++picks;
    const places = await ensurePlaces(region);
    if (mine !== picks) return;
    const place = places?.find((p) => p.id === id || p.stations.some((s) => s.id === id));
    // No longer listed: the app opens as it always does.
    if (!places || !place) return;
    openedByPhone = away;
    state.credits = state.themePage = false;
    state.license = undefined;
    if (state.phone) state.phone.page = undefined;
    openedAt = undefined;
    missed = 0;
    if (state.selected !== place.id || state.screen !== "board") {
      setRegion(region);
      showWithoutLocation(place, places);
    }
    state.problem = undefined;
    await select(place.id, true);
  }
  const phone = deps.phone && createPhoneControl({
    phone: deps.phone,
    view: state,
    render: () => render(),
    say: (text) => (announcer.textContent = text),
    onBoard: () => (state.screen === "board" ? selectedPlace() : undefined),
    offered: () => {
      const place = state.screen === "board" ? selectedPlace() : undefined;
      const used = state.recent.flatMap((id) => loaded.get(state.region)?.find((p) => p.id === id) ?? []);
      return [...(place ? [place] : []), ...used].find(canHaveTimes);
    },
    openStation,
    openSearch: () => void openSearch(),
    openPage: () => {
      creditsFrom = window.scrollY || 0;
      openedAt ??= device();
      render();
      window.scrollTo?.(0, 0);
      focus("main h1");
    },
    closePage: () => {
      render();
      // Opened from the home screen, the page was not over the search.
      (container.querySelector<HTMLElement>('[data-action="open-widget"]') ?? container.querySelector<HTMLElement>("main h1"))?.focus({ preventScroll: true });
      window.scrollTo?.(0, creditsFrom);
      closed();
    },
  });

  /** Where the page was when search opened. */
  let searchedFrom = 0;
  let creditsFrom = 0;
  let licenseFrom = 0;
  async function openSearch(): Promise<void> {
    // Before the first location reading nothing is loaded yet.
    if (!loaded.has(state.region)) {
      state.region = await savedRegion();
      if (!(await ensurePlaces(state.region))) {
        dataError(state.region);
        return render();
      }
    }
    stayPut();
    searchedFrom = window.scrollY || 0;
    openedOn = state.selected;
    state.searching = true;
    openedAt = device();
    missed = 0;
    render();
    container.querySelector<HTMLInputElement>("#station-search")?.focus();
  }

  /** Read from the app's own files, and shown in the app: a WebView may not open a bare file. */
  async function openLicense(kind: keyof typeof LICENSES): Promise<void> {
    const page: NonNullable<AppState["license"]> = { kind };
    state.license = page;
    render();
    window.scrollTo?.(0, 0);
    focus("main h1");
    try {
      const response = await fetch(LICENSES[kind].file);
      if (!response.ok) throw new Error(String(response.status));
      page.text = await response.text();
    } catch {
      page.text = LICENSES[kind].unread;
    }
    if (state.license !== page) return;
    render();
    // "Loading" turning into a failure is said, once.
    if (page.text === LICENSES[kind].unread) announcer.textContent = page.text;
  }

  const focus = (selector: string) => container.querySelector<HTMLElement>(selector)?.focus();

  pullToRefresh(root, {
    allowed: () => state.screen === "board" && !state.searching && !pageOpen() && !state.busy,
    refresh: () => {
      touched();
      void refresh();
    },
  });

  root.addEventListener("click", (event) => {
    touched();
    const target = (event.target as Element).closest<HTMLElement>("[data-action]");
    if (!target) return;
    const { action, id } = target.dataset;
    if (phone?.clicked(action!, id)) return;
    if (action === "refresh") {
      // In search the button reads "Nearest".
      if (state.searching) userChose = false;
      void refresh();
    } else if (action === "nearest" && state.away?.id === id) goNearest();
    else if (action === "select" || action === "pick" || action === "nearest") {
      void select(id!, action === "pick", action !== "nearest");
      if (action === "pick") phone?.picked();
    } else if (action === "filter") {
      const all = target.dataset.key === "all";
      state.filter = id === state.filter ? undefined : id;
      render();
      // "Show all lines" goes away once used.
      if (all) focus(".current .row");
    } else if (action === "more") {
      const rows = () => [...container.querySelectorAll<HTMLElement>(".current .row")];
      const before = new Set(rows());
      state.expanded = [...state.expanded, id!];
      render();
      // To the first new row, or the text just opened, never back to the page.
      const route = id!.startsWith("alert:") ? id!.slice(6) : undefined;
      const next = route
        ? rows().find((r) => r.dataset.key === route)?.querySelector<HTMLElement>(".alert, .notice")
        : rows().find((r) => !before.has(r));
      next?.focus();
    } else if (action === "open-credits") {
      creditsFrom = window.scrollY || 0;
      state.credits = true;
      openedAt ??= device();
      render();
      window.scrollTo?.(0, 0);
      focus("main h1");
    } else if (action === "open-themes") {
      creditsFrom = window.scrollY || 0;
      state.themePage = true;
      openedAt ??= device();
      render();
      window.scrollTo?.(0, 0);
      focus("main h1");
    } else if (action === "theme") {
      chooseTheme(asTheme(id));
    } else if (action === "open-license" || action === "open-license-hind" || action === "open-software") {
      licenseFrom = window.scrollY || 0;
      void openLicense(action === "open-license" ? "font" : action === "open-license-hind" ? "hind" : "software");
    } else if (action === "close-search" && state.license) {
      const { button } = LICENSES[state.license.kind];
      state.license = undefined;
      render();
      container.querySelector<HTMLElement>(`[data-action="${button}"]`)?.focus({ preventScroll: true });
      window.scrollTo?.(0, licenseFrom);
    } else if (action === "close-search" && state.themePage) {
      state.themePage = false;
      render();
      container.querySelector<HTMLElement>('[data-action="open-themes"]')?.focus({ preventScroll: true });
      window.scrollTo?.(0, creditsFrom);
      closed();
    } else if (action === "close-search" && state.credits) {
      state.credits = false;
      render();
      container.querySelector<HTMLElement>('[data-action="open-credits"]')?.focus({ preventScroll: true });
      window.scrollTo?.(0, creditsFrom);
      closed();
    } else if (action === "all-buses") {
      state.busNumber = "";
      const input = container.querySelector<HTMLInputElement>("#bus-number");
      if (input) input.value = "";
      render();
      focus("#bus-number");
    } else if (action === "region") void switchRegion(id as Region);
    else if (action === "open-search") void openSearch();
    else if (action === "close-search") {
      state.searching = false;
      state.query = "";
      render();
      container.querySelector<HTMLElement>('[data-action="open-search"]')?.focus({ preventScroll: true });
      window.scrollTo?.(0, searchedFrom);
      closed();
    }
  });
  /** At once, with the page left open. "Automatic" is stored as no choice. */
  function chooseTheme(theme: Theme | undefined): void {
    state.theme = theme;
    // Back on automatic the station's own theme returns; with none on the screen, the one just shown stays.
    void store.set(THEME_KEY, theme ?? "");
    render();
  }
  // Arrows move and choose, as in any group of radio buttons.
  root.addEventListener("keydown", (event) => {
    const { key } = event as KeyboardEvent;
    const step = key === "ArrowDown" || key === "ArrowRight" ? 1 : key === "ArrowUp" || key === "ArrowLeft" ? -1 : 0;
    const from = (event.target as Element).closest<HTMLElement>('[role="radio"]');
    if (!step || !from) return;
    event.preventDefault();
    const all = [...(from.closest('[role="radiogroup"]') ?? container).querySelectorAll<HTMLElement>('[role="radio"]')];
    const next = all[(all.indexOf(from) + step + all.length) % all.length]!;
    next.focus();
    next.click();
  });
  // The keyboard's Search key opens the first match.
  root.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key !== "Enter" || (event.target as HTMLElement).id !== "station-search" || !state.query.trim()) return;
    event.preventDefault();
    container.querySelector<HTMLElement>('[data-action="pick"]')?.click();
  });
  root.addEventListener("input", (event) => {
    touched();
    const input = event.target as HTMLInputElement;
    if (input.id === "station-search") state.query = input.value;
    else if (input.id === "bus-number") state.busNumber = input.value;
    else return;
    render();
  });

  return {
    state,
    refresh,
    /** Redraws countdowns and ages. Reads and fetches nothing. */
    tick,
    /** Fetches again if the screen is watched and it is time to. */
    poll,
    /** The Android app's own side has news: see phone.ts. */
    phoneChanged: async () => phone?.changed(),
    /** These systems have a newer timetable, and with it a newer station list. What is open stays open. */
    async renewed(systems: readonly System[]): Promise<void> {
      for (const region of [...loaded.keys()].filter((r) => systems.some((s) => SYSTEM_REGION[s] === r))) {
        const places = await loadPlaces(region);
        if (region !== state.region || !places) continue;
        // A station may have joined another place, or be gone. The place that is open stays in any case.
        const renew = (place: Place) => places.find((p) => p.id === place.id) ?? places.find((p) => p.stations.some((s) => place.stations.some((own) => own.id === s.id)));
        const open = selectedPlace();
        const nearby = new Map<StationId, NearbyPlace>();
        for (const n of state.nearby) {
          const place = renew(n.place) ?? (n.place === open ? open : undefined);
          if (!place) continue;
          if (n.place === open) state.selected = place.id;
          if (n.place.id === state.nearest) state.nearest = place.id;
          if (!nearby.has(place.id)) nearby.set(place.id, { ...n, place });
        }
        state.nearby = [...nearby.values()];
      }
      render();
      await fetchTimes(state.nearby.map((n) => n.place), new Set(systems));
      render();
    },

    /** Back online: fetch at once, whatever had been failing. */
    async online(): Promise<void> {
      // A connection that flaps must not become a stream of requests.
      if (now() - cameOnline >= ONLINE_SECONDS) {
        cameOnline = now();
        for (const due of schedule.values()) if (now() >= due.notBefore) Object.assign(due, { at: now(), failures: 0 });
      }
      tick();
      await poll();
    },
    /** Any touch, key or scroll. */
    touched,
    async start(): Promise<void> {
      render();
      await readTheme();
      await restore();
      await phone?.read();
      // The widget's page opens at once, over whatever the app opens with.
      if ((await phone?.openAsked()) && state.screen === "board") return;
      const permission = await location.permission();
      const askedBefore = await store.get(KEY.located);
      if ((permission === "prompt" || permission === "unknown") && !askedBefore) {
        // Someone who chose a station rather than share a location gets it back, unasked.
        const id = await store.get(KEY.last);
        const region = regionOfId(id ?? "");
        const places = region && (await ensurePlaces(region));
        const last = places && places.find((p) => p.id === id);
        if (region && places && last) {
          state.region = region;
          showWithoutLocation(last, places);
          render();
          await fetchTimes(state.nearby.map((n) => n.place));
          await lookFarther();
          render();
          announce();
          return;
        }
        state.screen = "first-run";
        render();
        return;
      }
      await refresh(false);
    },
    hidden(): void {
      // A location reading under way may be stopped by the phone; take another on return.
      if (state.busy) comeBack = true;
      away = true;
      hiddenAt = device();
      clock?.hidden?.();
    },
    /** Returning after a while is opening the app again; a quick glance away is not. */
    async resumed(): Promise<void> {
      clock?.resumed?.();
      // A clock set back while away says nothing of how long that was: read the location again.
      const passed = hiddenAt === undefined ? 0 : device() - hiddenAt;
      const gone = passed < 0 ? REOPEN_SECONDS : passed;
      away = false;
      lastTouch = now();
      hiddenAt = undefined;
      if (state.searching) missed = Math.max(missed, gone);
      else openedAt = undefined;
      if ((gone >= REOPEN_SECONDS || comeBack) && state.screen !== "first-run" && !state.searching) {
        await reopen(gone);
      } else {
        // The correction is kept through a sleep, and checked afresh.
        await clock?.sync();
        render();
        await poll();
      }
    },
  };
}
