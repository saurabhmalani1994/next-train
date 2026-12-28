/**
 * The widget and "Follow this station". Only the Android app has them: they are its own code, in PhonePlugin.java, and
 * run without this page. Here is what the page asks of it, and which of its buttons do so.
 */
import { SYSTEM_REGION, type Region, type System } from "@train-time/shared";
import { parts, type Place } from "./places.ts";
import type { Theme } from "./theme.ts";

/** A station as the phone needs it: the times server sends no names. */
export interface PhonePlace {
  id: string;
  ids: string[];
  name: string;
  region: Region;
  /** Empty if several systems share it. */
  system: System | "";
  /** A Muni stop of the F line alone, which has signs of its own. */
  historic: boolean;
}

export interface PhoneState {
  /** False in an app built without a times server: nothing of this is shown. */
  available: boolean;
  /** `until` in Unix seconds. */
  following?: { id: string; until: number };
  /** "ask": a tap may ask for them. "off": only the phone's settings can switch them on. */
  notifications?: "on" | "ask" | "off";
  /** The home screen lets an app add a widget. */
  canAdd?: boolean;
  /** For each widget its station's name, or "" for the last one opened. */
  widgets?: string[];
  /** A tap on the notification or a widget. Given once. */
  open?: { station?: string; widget?: number };
}

export interface Phone {
  state(): Promise<PhoneState>;
  shown(what: { place?: PhonePlace; theme: string }): Promise<unknown>;
  follow(what: { place: PhonePlace }): Promise<{ started: boolean }>;
  stopFollowing(): Promise<unknown>;
  openNotificationSettings(): Promise<unknown>;
  setWidget(what: { place?: PhonePlace; direction: string; widget?: number }): Promise<{ done: boolean }>;
}

/** What of it is on the screen. */
export interface PhoneView {
  state: PhoneState;
  page?: WidgetPage;
}

export interface WidgetPage {
  /** The station offered, once there is one with times. */
  place?: Place;
  /** "The last station I opened" is chosen rather than `place`. Left out until the rider chooses. */
  last?: boolean;
  /** Empty for all of them. */
  direction: string;
  /** Changes this widget, rather than adding one. */
  widget?: number;
  /** The rider has just picked an MRT station for it. */
  noTimes?: boolean;
  /** The phone could not do it. */
  failed?: boolean;
}

/** The Android app's side. Undefined in a browser. */
export function androidPhone(): Phone | undefined {
  const native = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean; nativePromise?: (plugin: string, method: string, options?: object) => Promise<never> } }).Capacitor;
  if (!native?.isNativePlatform?.() || !native.nativePromise) return undefined;
  const call = (method: string) => (options: object = {}) => native.nativePromise!("Phone", method, options);
  return {
    state: call("state"),
    shown: call("shown"),
    follow: call("follow"),
    stopFollowing: call("stopFollowing"),
    openNotificationSettings: call("openNotificationSettings"),
    setWidget: call("setWidget"),
  };
}

/** The times server takes at most six stations for one place. */
const MAX_IDS = 6;

export function phonePlace(place: Place): PhonePlace {
  return {
    id: place.id,
    ids: place.stations.slice(0, MAX_IDS).map((s) => s.id),
    name: place.name,
    region: SYSTEM_REGION[place.system],
    system: parts(place).length > 1 ? "" : place.system,
    historic: place.system === "muni" && place.routes.length > 0 && place.routes.every((r) => r === "F"),
  };
}

/** MRT and LRT stations have no times to show. */
export const canHaveTimes = (place: Place): boolean => place.system !== "sgrail";

/** Said and shown when the phone has not done it. */
export const notDone = (widget: number | undefined): string =>
  widget !== undefined ? "The widget could not be changed." : "Your home screen could not add it. Touch and hold the home screen, then choose Widgets.";

/** The app starts without the phone's side if that takes longer. */
const MAX_WAIT_MS = 2_000;

interface Page {
  phone: Phone;
  render: () => void;
  /** The page's own reader for a change that is only seen. */
  say: (text: string) => void;
  view: { phone?: PhoneView };
  /** The station on the board, or the last one used that has times. */
  offered: () => Place | undefined;
  onBoard: () => Place | undefined;
  openStation: (id: string) => Promise<void>;
  openSearch: () => void;
  /** Brings a page over the others, and takes it away again. */
  openPage: () => void;
  closePage: () => void;
}

export function createPhoneControl(page: Page) {
  const { phone, view } = page;
  let told = "";
  let isAsking = false;
  /** What a tap outside the page has asked for and was not yet done: the phone says it only once. */
  let asked: PhoneState["open"];
  /** Counts the rider's taps in the page. */
  let taps = 0;
  /** The search was opened to find a station for this widget, or for a new one. */
  let searchingFor: { widget?: number } | undefined;

  function take(state: PhoneState | undefined): PhoneState | undefined {
    if (!state?.available) return undefined;
    asked = state.open ?? asked;
    view.phone = { ...view.phone, state };
    return state;
  }

  /** What the phone says now. Without an answer nothing of this is shown. */
  async function read(): Promise<PhoneState | undefined> {
    const before = taps;
    const answer = phone.state().catch(() => undefined);
    let timer: Parameters<typeof clearTimeout>[0];
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), MAX_WAIT_MS)));
    const state = await Promise.race([answer, late]);
    clearTimeout(timer);
    if (state !== "late") return take(state);
    // Slow, but still what the rider wants, unless they have gone on in the app since.
    void answer.then(async (state) => {
      if (!take(state)) return;
      if (taps !== before) asked = undefined;
      page.render();
      await openAsked();
    });
    return undefined;
  }

  function openPage(widget?: number, noTimes = false): void {
    searchingFor = undefined;
    view.phone = { ...view.phone!, page: { place: noTimes ? undefined : page.offered(), direction: "", widget, noTimes } };
    page.openPage();
  }

  /** Does what a tap outside the page asked for. True if that was a station. */
  async function openAsked(): Promise<boolean> {
    const { station, widget } = asked ?? {};
    asked = undefined;
    if (station) searchingFor = undefined;
    if (station) await page.openStation(station);
    else if (widget !== undefined) openPage(widget);
    return !!station;
  }

  /** One tap, one question: more taps while Android asks do nothing. */
  async function once(task: () => Promise<void>): Promise<void> {
    if (isAsking) return;
    isAsking = true;
    try {
      await task();
    } catch {
      // The row still says how things stand.
    } finally {
      isAsking = false;
      await read();
      page.render();
      await openAsked();
    }
  }

  const actions: Record<string, (id: string | undefined) => void> = {
    follow: () => {
      const place = page.onBoard();
      if (!place) return;
      void once(async () => {
        const { started } = await phone.follow({ place: phonePlace(place) });
        if (started) page.say("Following this station. The times are in your notifications.");
        // After a question that was only swiped away there is nothing to say.
        else if ((await read())?.notifications === "off") page.say("Notifications are off. Turn them on in the phone's settings.");
      });
    },
    "stop-following": () =>
      void once(async () => {
        await phone.stopFollowing();
        page.say("Stopped following.");
      }),
    "notification-settings": () => void once(async () => void (await phone.openNotificationSettings())),
    "open-widget": () => openPage(),
    "widget-search": () => {
      searchingFor = { widget: view.phone!.page!.widget };
      view.phone!.page = undefined;
      page.openSearch();
    },
    "widget-station": (id) => {
      view.phone!.page!.last = id === "last";
      page.render();
    },
    "widget-direction": (id) => {
      view.phone!.page!.direction = id ?? "";
      page.render();
    },
    "set-widget": () =>
      void once(async () => {
        const { place, last, direction, widget } = view.phone!.page!;
        const { done } = await phone.setWidget({ ...((last ?? !place) || !place ? { direction: "" } : { place: phonePlace(place), direction }), widget }).catch(() => ({ done: false }));
        if (view.phone!.page) view.phone!.page.failed = !done;
        if (!done) page.say(notDone(widget));
        // Android asks where to put a new one, over this page. A changed one needs nothing more.
        if (done && widget !== undefined) {
          close();
          // After what closing the page says, which would take its place.
          page.say("Widget changed.");
        }
      }),
  };

  function close(): void {
    view.phone!.page = undefined;
    page.closePage();
  }

  return {
    read,
    openAsked,
    /** At the start and whenever the phone's side has changed. */
    async changed(): Promise<void> {
      await read();
      page.render();
      await openAsked();
    },
    /** The rider has picked a station in the search. */
    picked(): void {
      const place = page.onBoard();
      if (searchingFor) openPage(searchingFor.widget, !!place && !canHaveTimes(place));
    },
    /** Before every drawing. Only a change is passed on. */
    shown(place: Place | undefined, theme: Theme | undefined): void {
      if (!view.phone) return;
      // The page can be open before the app has found a station.
      if (view.phone.page && !view.phone.page.noTimes) view.phone.page.place ??= page.offered();
      const what = { place: place && phonePlace(place), theme: theme ?? "" };
      const text = JSON.stringify(what);
      if (!place || text === told) return;
      told = text;
      void phone.shown(what).catch(() => {});
    },
    clicked(action: string, id: string | undefined): boolean {
      taps++;
      if (!view.phone) return false;
      // The search is left without a pick, or opened for something else.
      if (["close-search", "refresh", "nearest", "open-search"].includes(action)) searchingFor = undefined;
      if (action === "close-search" && view.phone.page) close();
      else if (Object.hasOwn(actions, action)) actions[action]!(id);
      else return false;
      return true;
    },
  };
}
