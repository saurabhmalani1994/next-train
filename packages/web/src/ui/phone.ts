/** The Android app's own row, and the widget's page. */
import type { Region } from "@train-time/shared";
import { h, type Child } from "../dom.ts";
import { clockText } from "../model.ts";
import { notDone, type PhoneState, type WidgetPage } from "../phone.ts";
import { icon } from "./icons.ts";

const button = (action: string, attrs: Record<string, string | undefined>, ...children: Child[]) => h("button", { type: "button", "data-action": action, "data-key": action, ...attrs }, ...children);

const LAST = "The last station I opened";

const words = (title: string, text: string) => h("span", {}, h("strong", {}, title), h("span", { class: "sub" }, text));

/** The last row under a station's trains. `hasTimes`: there are times to follow, and they are not old. */
export function followRow(state: PhoneState, ids: readonly string[], hasTimes: boolean, region: Region): HTMLElement | false {
  const { following } = state;
  if (following && ids.includes(following.id)) {
    return h(
      "div",
      { class: "board follow", "data-key": "follow", "data-keep": "follow" },
      h("div", { class: "more" }, words(`Following until ${clockText(following.until, region)}`, "The times are in your notifications"), button("stop-following", { "aria-label": "Stop following" }, "Stop")),
    );
  }
  if (!hasTimes) return false;
  const row =
    state.notifications === "off"
      ? button("notification-settings", { class: "more" }, words("Notifications are off", "Turn them on in the phone's settings"), icon("next"))
      : button("follow", { class: "more" }, words("Follow this station", "Times in your notifications for 30 minutes"), icon("next"));
  return h("div", { class: "board follow", "data-key": "follow", "data-keep": "follow" }, row);
}

/** In "Choose a station", in one line like those below it. */
export function widgetRow(state: PhoneState): HTMLElement {
  const [first, ...others] = state.widgets ?? [];
  const now = first === undefined ? "Off" : `${first || LAST}${others.length ? ` and ${others.length} more` : ""}`;
  return button("open-widget", { class: "more credits-link" }, h("span", {}, `Home screen widget: ${now}`), icon("next"));
}

const choice = (action: string, id: string, title: string, about: string, on: boolean): HTMLElement =>
  button(
    action,
    { "data-id": id, "data-key": id || "all", role: "radio", "aria-checked": String(on), tabindex: on ? "0" : "-1" },
    h("span", { class: "mark", "aria-hidden": "true" }),
    h("span", {}, h("span", { class: "dest" }, title), about !== "" && h("span", { class: "sub" }, about)),
  );

/** `directions`: those with trains now. One alone is no choice. */
export function widgetChoices({ place, last = !place, direction, widget, noTimes, failed }: WidgetPage, directions: readonly string[], canAdd: boolean): HTMLElement {
  // Added from the phone's own list, a widget starts with the last station: a choice here would do nothing.
  if (!canAdd && widget === undefined) {
    return h(
      "div",
      { class: "board", "data-key": "board" },
      h("div", { class: "note", "data-key": "note" }, h("p", {}, "The widget shows the last station you opened. New times come about every half hour, or at once with the arrow on the widget."), h("p", {}, "Touch and hold the home screen, then choose Widgets.")),
    );
  }
  const none =
    !place &&
    h(
      "div",
      { class: "note", "data-key": "none" },
      h("p", {}, noTimes ? "MRT stations have no train times. Choose a bus stop." : "To choose a station for the widget, open it in the app first."),
      h("div", { class: "btns" }, button("widget-search", { class: "btn" }, "Choose a station")),
    );
  // A widget that asks for a station would not change by the only choice left.
  if (none && widget !== undefined) return h("div", { class: "board", "data-key": "board" }, none);
  return h(
    "div",
    { class: "board", "data-key": "board" },
    none,
    h(
      "div",
      { class: "themes", role: "radiogroup", "aria-label": "Station", "data-key": "station" },
      place && choice("widget-station", "this", place.name, "Always this station", !last),
      choice("widget-station", "last", LAST, "Changes when you use the app", last),
    ),
    !last && directions.length > 1 && h("h2", { class: "dir", "data-key": "h" }, "Which trains"),
    !last &&
      directions.length > 1 &&
      h(
        "div",
        { class: "themes", role: "radiogroup", "aria-label": "Which trains", "data-key": "direction" },
        choice("widget-direction", "", "All directions", "The next one each way", direction === ""),
        directions.map((name) => choice("widget-direction", name, name, "", direction === name)),
      ),
    h(
      "div",
      { class: "note", "data-key": "note" },
      h("p", {}, `New times come about every half hour, or at once with the arrow on the widget.${last ? "" : " For another station, open it in the app first."}`),
      h("div", { class: "btns" }, button("set-widget", { class: "btn" }, widget !== undefined ? "Use for this widget" : "Add to home screen")),
      failed && h("p", {}, notDone(widget)),
    ),
  );
}
