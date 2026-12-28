/*
 * Runs before the web app, inside the Android app only. The web app keeps using the browser's own
 * location API; here it is answered by ShellPlugin.java. Without the native bridge nothing changes.
 */
(() => {
  const native = window.Capacitor;
  if (!native?.isNativePlatform?.()) return;
  const call = (method, options) => native.nativePromise("Shell", method, options);

  const DENIED = 1, UNAVAILABLE = 2, TIMEOUT = 3;
  // Standard codes, plus `reason` for what a browser cannot say: OFF is location switched off for the whole
  // phone, STOPPED is the app leaving the screen (the reading is repeated on return, see trainTimeRefresh).
  const CODES = { DENIED, OFF: DENIED, TIMEOUT };
  /** Until then, a reading is the app's own doing, not the user's. */
  let automaticUntil = 0;
  /** trainTimeRefresh came while the page was busy. Any reading that starts or succeeds meanwhile answers it. */
  let waiting = false;

  const geolocation = {
    getCurrentPosition(success, failure, { maximumAge = 0, timeout = 12_000 } = {}) {
      const userAsked = maximumAge === 0 && performance.now() > automaticUntil;
      waiting = false;
      call("locate", { maximumAge: Math.min(maximumAge, 3_600_000), timeout: Math.min(timeout, 60_000), userAsked }).then(
        ({ timestamp, ...coords }) => {
          waiting = false;
          success({ coords, timestamp });
        },
        (error) => {
          // STOPPED can arrive after the app is back. ShellPlugin asks again after every other failure it can.
          if (error?.code !== "STOPPED") waiting = false;
          failure?.({
            code: CODES[error?.code] ?? UNAVAILABLE,
            reason: error?.code ?? "UNAVAILABLE",
            message: String(error?.message ?? error),
          });
        },
      );
    },
    // The app reads location once per open or Refresh, so following the user is refused.
    watchPosition(_success, failure) {
      setTimeout(() => failure?.({ code: UNAVAILABLE, message: "Not supported in this app" }));
      return 0;
    },
    clearWatch() {},
  };
  Object.defineProperty(navigator, "geolocation", { value: geolocation, configurable: true });

  const permissions = navigator.permissions;
  const query = permissions?.query?.bind(permissions);
  Object.defineProperty(navigator, "permissions", {
    value: { query: (what) => (what?.name === "geolocation" ? call("locationPermission") : query(what)) },
    configurable: true,
  });

  // The system back button presses the page's own Back button while there is one.
  const backButton = () => document.querySelector('[data-action="close-search"]');
  let shown = false;
  const update = () => {
    // After the page has finished what it is doing.
    if (waiting) setTimeout(() => waiting && window.trainTimeRefresh());
    if (!!backButton() === shown) return;
    shown = !shown;
    call("setBack", { enabled: shown }).catch(() => {});
  };
  window.trainTimeBack = () => backButton()?.click();
  // Location works again: allowed or switched on in Android, or the app is back on screen. A search is left alone.
  window.trainTimeRefresh = () => {
    waiting = false;
    // Android can be ahead of the page, which reads again by itself after a longer absence. Let it go first.
    if (document.hidden) {
      document.addEventListener("visibilitychange", () => setTimeout(window.trainTimeRefresh), { once: true });
      return;
    }
    if (backButton()) return;
    // The page marks its main button while it is reading or fetching times, but not "Try again" on the board.
    const button = document.querySelector('[data-action="refresh"]');
    if (!button || document.querySelector('[data-action="refresh"][aria-disabled="true"]')) {
      waiting = true;
      return;
    }
    automaticUntil = performance.now() + 2000;
    button.click();
  };
  // The page hears when Android's permission prompt opens and closes, to pause its own time limit.
  window.trainTimePrompt = (open) => window.dispatchEvent(new CustomEvent("traintime:prompt", { detail: { open } }));
  new MutationObserver(update).observe(document, { childList: true, subtree: true, attributeFilter: ["aria-disabled"] });
})();
