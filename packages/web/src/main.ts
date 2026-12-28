import "./styles.css";
import "./themes.css";
import "./phone.css";
import type { Region, Station } from "@train-time/shared";
import { handleBack } from "./back.ts";
import { createApp } from "./app.ts";
import { createClock } from "./clock.ts";
import { productionSources } from "./config.ts";
import { browserLocation } from "./location.ts";
import { androidPhone } from "./phone.ts";
import { loadRegion, parseStations } from "./stations.ts";
import { browserStore } from "./storage.ts";
import { applyStoredTheme } from "./theme.ts";
import { cachedTimetables, createUpdates, keepUpdated } from "./updates.ts";
import { handOverFetched, keepOffline, registerServiceWorker } from "./sw-register.ts";

const clock = createClock();
// Muni's files are only in a build that made them.
const hasMuni = import.meta.env.VITE_HAS_MUNI === "1";
const hasNjt = import.meta.env.VITE_HAS_NJT === "1";
// Set only when the Android app is built: the web app's timetables are always the site's own.
const site = "Capacitor" in globalThis ? import.meta.env.VITE_SITE_URL : undefined;
const updates = site
  ? createUpdates({ site, systems: ["bart", "caltrain", ...(hasMuni ? ["muni" as const] : []), ...(hasNjt ? ["njt" as const] : [])], now: clock.now, saved: cachedTimetables(), memory: { getItem: (key) => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value), removeItem: (key) => localStorage.removeItem(key) } })
  : undefined;

const names = new Map<string, string>();
async function loadList(url: string): Promise<Station[]> {
  const response = await (updates?.fetch ?? fetch)(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const stations = parseStations(await response.json());
  for (const s of stations) names.set(s.id, s.name);
  if (import.meta.env.PROD) keepOffline(url);
  return stations;
}
const loadStations = (region: Region) => loadRegion(region, loadList, hasMuni);

const sources = productionSources({ workerUrl: import.meta.env.VITE_WORKER_URL }, (id) => names.get(id), clock, updates);
let sampleData = false;
// Development only, with VITE_SAMPLE_DATA=1: invented subway trains. Removed from production builds.
if (import.meta.env.DEV && import.meta.env.VITE_SAMPLE_DATA) {
  sources.subway = (await import("./dev/fixture-source.ts")).fixtureSource();
  sampleData = true;
}

// Before the first drawing: an inline script would be stopped by the page's policy.
applyStoredTheme();

const app = createApp({
  root: document.getElementById("app")!,
  location: browserLocation(),
  store: browserStore(),
  sources,
  loadStations,
  sampleData,
  clock,
  phone: androidPhone(),
  credits: {
    muni: hasMuni,
    live511: !!import.meta.env.VITE_WORKER_URL,
    njt: hasNjt,
    updates: !!updates,
    sgBuilt: Date.parse(import.meta.env.VITE_SG_BUILT ?? "") / 1000 || undefined,
  },
});

// Local redraw only, so countdowns move; nothing is read or fetched.
setInterval(() => {
  if (document.hidden) return;
  app.tick();
  void app.poll();
}, 5000);
// Sent by the Android app: something was tapped outside the page, or has begun or ended there.
window.addEventListener("traintime:phone", () => void app.phoneChanged());
window.addEventListener("online", () => void app.online());
window.addEventListener("offline", app.tick);
// Names are measured to fit: again when the width changes or a typeface arrives.
window.addEventListener("resize", app.tick);
document.fonts?.addEventListener("loadingdone", () => app.tick());
let shown: Promise<void> = Promise.resolve();
document.addEventListener("visibilitychange", () => {
  if (document.hidden) app.hidden();
  else shown = app.resumed();
});

for (const event of ["pointerdown", "keydown", "scroll"]) window.addEventListener(event, () => app.touched(), { passive: true });

shown = app.start();
if (updates) keepUpdated(updates, () => shown, (systems) => void app.renewed(systems));
// The Android app ships its files itself and leaves the service worker out.
if (import.meta.env.PROD && !("Capacitor" in globalThis)) {
  handOverFetched();
  registerServiceWorker();
}

// The Android app answers its own back button.
// The app puts the page back where it was itself; the browser doing it too would send it to the top.
history.scrollRestoration = "manual";
if (!("Capacitor" in globalThis)) handleBack(document.querySelector<HTMLElement>("#app")!, window as Window & typeof globalThis);
