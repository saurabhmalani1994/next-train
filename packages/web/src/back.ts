/**
 * Makes the browser's Back, or an installed app's back gesture, do what the page's own Back button does, instead
 * of leaving. While there is such a button, one extra history entry is held to be gone back from. The Android
 * app has its own handling and does not use this.
 */
export function handleBack(root: HTMLElement, win: Window & typeof globalThis): void {
  const button = () => root.querySelector<HTMLElement>('[data-action="close-search"]');
  // A page reloaded with something open is still on the extra entry.
  let held = !!win.history.state?.back;
  let undoing = false;
  const sync = () => {
    if (undoing) return;
    if (button() && !held) {
      held = true;
      win.history.pushState({ back: true }, "");
    } else if (!button() && held) {
      // Closed by the button itself: the extra entry goes too.
      held = false;
      undoing = true;
      win.history.back();
    }
  };
  win.addEventListener("popstate", (event) => {
    if (undoing) undoing = false;
    else if ((event as PopStateEvent).state?.back) {
      // Forward onto the extra entry: with nothing open, it is left again.
      held = true;
    } else {
      held = false;
      button()?.click();
    }
    sync();
  });
  new win.MutationObserver(sync).observe(root, { childList: true, subtree: true });
  sync();
}
