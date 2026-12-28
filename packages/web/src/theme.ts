/** The look of the app, by area or as the rider chose it. Only colours and type change: see docs/design/DESIGN.md "Themes". */
import type { Region } from "@train-time/shared";

export type Theme = "new-york" | "bay-area" | "singapore";

/** As the "Theme" page offers them, each with a line about it and a word for its small sample. Names are places, not agencies. */
export const THEMES: readonly { id: Theme; name: string; about: string; sample: string }[] = [
  { id: "new-york", name: "New York", about: "Black signs, one white line", sample: "Uptown" },
  { id: "bay-area", name: "Bay Area", about: "Black, crimson and blue signs", sample: "Outbound" },
  { id: "singapore", name: "Singapore", about: "Teal signs, station codes first", sample: "Buses" },
];
export const AUTOMATIC = "Automatic (by area)";

export const AREA_THEME: Record<Region, Theme> = { nynj: "new-york", bayarea: "bay-area", singapore: "singapore" };

/** The rider's choice, and the theme shown last, for the next start before a station is known. */
export const THEME_KEY = "theme";
export const SHOWN_KEY = "theme-last";

/** A stored value this build does not know is no choice at all. */
export const asTheme = (value: string | null | undefined): Theme | undefined => THEMES.find((t) => t.id === value)?.id;

export const themeName = (theme: Theme | undefined): string => THEMES.find((t) => t.id === theme)?.name ?? AUTOMATIC;

/** New York is the page as it is, with nothing set. */
export function applyTheme(theme: Theme, root: Element = document.documentElement): void {
  if (theme === "new-york") root.removeAttribute("data-theme");
  else if (root.getAttribute("data-theme") !== theme) root.setAttribute("data-theme", theme);
}

/** Before anything is drawn, so that a page never changes colour as it loads. */
export function applyStoredTheme(): void {
  try {
    applyTheme(asTheme(localStorage.getItem(THEME_KEY)) ?? asTheme(localStorage.getItem(SHOWN_KEY)) ?? "new-york");
  } catch {
    /* no storage: New York until a station is known */
  }
}
