/**
 * Registers the offline shell. A new worker takes over at once; the open page keeps running
 * and the next open is on the new version.
 */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker
    .register("./sw.js", { updateViaCache: "none" })
    .then((registration) => {
      takeOverNow(registration);
      // Installed apps can stay open for days, so look for updates when they come back.
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) void registration.update().catch(() => {});
      });
    })
    .catch(() => {
      /* the app still works without offline support */
    });
}

const NUDGE_MS = 1000;
const NUDGES = 5;

/**
 * A new worker asks to take over as it installs, and Chromium now and then leaves it waiting all the same (a
 * request can wake the old one just as it is stopped), with reloads of the page hanging behind it. Asked again,
 * it does take over. So a worker still waiting after a moment is told.
 */
export function takeOverNow(registration: ServiceWorkerRegistration): void {
  const watch = (left = NUDGES) =>
    void setTimeout(() => {
      if (!registration.waiting) return;
      registration.waiting.postMessage("skip");
      if (left > 1) watch(left - 1);
    }, NUDGE_MS);
  const follow = (worker: ServiceWorker | null) => worker?.addEventListener("statechange", () => worker.state === "installed" && watch());
  if (registration.waiting) watch();
  follow(registration.installing);
  registration.addEventListener("updatefound", () => follow(registration.installing));
}

/** Asks the worker to keep a station list for offline use. Only the regions actually used are kept. */
export function keepOffline(url: string): void {
  if (!("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage({ keep: url }));
}

/**
 * On a first visit the timetable files are fetched before there is a worker to keep them. Once it is in charge,
 * it is told what was fetched; again a little later, for what was still on its way.
 */
export function handOverFetched(): void {
  if (!("serviceWorker" in navigator) || navigator.serviceWorker.controller) return;
  const hand = () => navigator.serviceWorker.controller?.postMessage({ fetched: performance.getEntriesByType("resource").map((e) => e.name) });
  navigator.serviceWorker.addEventListener(
    "controllerchange",
    () => {
      hand();
      setTimeout(hand, 15_000);
    },
    { once: true },
  );
}
