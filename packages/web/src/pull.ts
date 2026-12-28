/**
 * Pulling the board down from its very top does what Refresh does. The button stays, for keyboards and screen
 * readers, so the strip is only for the eyes. Only one finger, going more down than sideways, on a page that
 * is not zoomed.
 */
const SLOP = 10;
/** The strip opens at half the finger's pace, so far at most; from RELEASE on, letting go refreshes. */
const MOST = 96;
const RELEASE = 64;

export function pullToRefresh(root: HTMLElement, options: { allowed: () => boolean; refresh: () => void }): void {
  const document = root.ownerDocument;
  const strip = document.createElement("div");
  strip.className = "pull";
  strip.setAttribute("aria-hidden", "true");
  const words = document.createElement("span");
  strip.append(words);
  // In the page only while it is open, so that nothing else has to step over it.
  let removal: ReturnType<typeof setTimeout> | undefined;

  let start: { x: number; y: number } | undefined;
  let pulling = false;
  let height = 0;
  const close = () => {
    start = undefined;
    pulling = false;
    height = 0;
    strip.classList.remove("drag");
    strip.style.height = "0px";
    // After it has slid shut.
    if (strip.parentNode) removal = setTimeout(() => strip.remove(), 160);
  };
  const window = () => document.defaultView;

  root.addEventListener("touchstart", (event) => {
    const { touches } = event as TouchEvent;
    if (start) close();
    const zoomed = (window()?.visualViewport?.scale ?? 1) > 1.01;
    if (touches.length !== 1 || zoomed || (window()?.scrollY ?? 0) > 0 || !options.allowed()) return;
    start = { x: touches[0]!.clientX, y: touches[0]!.clientY };
  }, { passive: true });

  root.addEventListener("touchmove", (event) => {
    if (!start) return;
    const { touches } = event as TouchEvent;
    if (touches.length !== 1) return close();
    const dx = touches[0]!.clientX - start.x;
    const dy = touches[0]!.clientY - start.y;
    if (!pulling) {
      if (Math.hypot(dx, dy) < SLOP) return;
      // Sideways or upwards from the start: this is scrolling.
      if (dy <= Math.abs(dx)) return close();
      pulling = true;
      clearTimeout(removal);
      root.prepend(strip);
      strip.classList.add("drag");
    }
    if (event.cancelable) event.preventDefault();
    height = Math.max(0, Math.min(MOST, dy / 2));
    strip.style.height = `${height}px`;
    words.textContent = height >= RELEASE ? "Release to refresh" : "Pull to refresh";
  }, { passive: false });

  root.addEventListener("touchend", () => {
    const go = pulling && height >= RELEASE && options.allowed();
    close();
    if (go) options.refresh();
  });
  root.addEventListener("touchcancel", close);
}
