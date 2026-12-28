import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import { handleBack } from "../src/back.ts";

type Window_ = Parameters<typeof handleBack>[1];

test("Back goes through the page's own Back buttons, one at a time, and leaves no extra entries", async () => {
  const win = new Window({ url: "https://app.test/" });
  const root = win.document.createElement("div");
  win.document.body.append(root);
  /** A history that does what a browser's does with these three calls. */
  let depth = 0;
  const popped = () => win.dispatchEvent(new win.Event("popstate"));
  Object.defineProperty(win, "history", { value: { pushState: () => depth++, back: () => (depth--, queueMicrotask(popped)) } });
  const settle = () => new Promise((done) => setTimeout(done, 5));
  /** 0: the board. 1: search. 2: credits over the search. */
  let layer = 0;
  const draw = () => (root.innerHTML = layer ? `<button data-action="close-search">Back ${layer}</button>` : "<p>board</p>");
  root.addEventListener("click", () => (layer--, draw()));
  handleBack(root as unknown as HTMLElement, win as unknown as Window_);

  layer = 2;
  draw();
  await settle();
  assert.equal(depth, 1);
  // The phone's Back twice: credits, then search.
  for (const left of [1, 0]) {
    depth--;
    popped();
    await settle();
    assert.equal(layer, left);
    assert.equal(depth, left ? 1 : 0);
  }
  // The page's own button takes the extra entry away again.
  layer = 1;
  draw();
  await settle();
  (root.querySelector("button") as unknown as { click: () => void }).click();
  await settle();
  assert.equal(depth, 0);
  assert.equal(layer, 0);
});
