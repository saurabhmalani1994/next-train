/** A tiny element builder and patcher: enough to redraw without losing focus or scroll. */
export type Child = Node | string | false | null | undefined;

export function h(tag: string, attrs: Record<string, string | number | boolean | undefined> = {}, ...children: (Child | Child[])[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== false) el.setAttribute(name, value === true ? "" : String(value));
  }
  // Lists drawn without bullets lose their meaning in some screen readers unless told.
  if (tag === "ul") el.setAttribute("role", "list");
  for (const child of children.flat()) {
    if (child || child === "") el.append(child);
  }
  return el;
}

const keyOf = (node: Node): string | null => (node.nodeType === 1 ? (node as Element).getAttribute("data-key") : null);

/** Makes `from`'s children equal to `to`'s, keeping existing nodes where they match. */
export function patchChildren(from: Node, to: Node): void {
  const next = [...to.childNodes];
  const wanted = new Set(next.map(keyOf).filter(Boolean));
  // Drop vanished keyed nodes first so the remaining ones never need to move (moving drops focus).
  for (const old of [...from.childNodes]) {
    const key = keyOf(old);
    if (key && !wanted.has(key)) from.removeChild(old);
  }
  next.forEach((node, i) => {
    const current = from.childNodes[i];
    const key = keyOf(node);
    const match = key ? [...from.childNodes].slice(i).find((n) => keyOf(n) === key) : current && !keyOf(current) ? current : undefined;
    if (!match || match.nodeName !== node.nodeName) {
      from.insertBefore(node, current ?? null);
      return;
    }
    if (match !== current) from.insertBefore(match, current ?? null);
    patchNode(match, node);
  });
  while (from.childNodes.length > next.length) from.removeChild(from.lastChild!);
}

function patchNode(from: Node, to: Node): void {
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  const a = from as Element;
  const b = to as Element;
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  patchChildren(a, b);
}

/**
 * A redraw can move the focused element, or take it away. Returns what puts focus back: on the same
 * thing where it still is, else on what stands in its place, never on the page. In an element with `data-keep`,
 * that is the button which has taken its place there.
 */
export function keepFocus(container: HTMLElement): () => void {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !container.contains(active) || active === container) return () => {};
  const { action, id, key } = active.dataset;
  const field = active.id;
  const keep = active.closest<HTMLElement>("[data-keep]")?.dataset.keep;
  return () => {
    if (active.isConnected && document.activeElement === active) return;
    const same = () =>
      active.isConnected
        ? active
        : ((field && container.querySelector<HTMLElement>(`#${field}`)) ||
          [...container.querySelectorAll<HTMLElement>("[data-action], [data-key]")].find(
            (e) => e.dataset.action === action && e.dataset.id === id && e.dataset.key === key && e.matches("button, li, input"),
          ));
    const next = same() || (keep && container.querySelector<HTMLElement>(`[data-keep="${keep}"] button`)) || container.querySelector<HTMLElement>(".current .row") || container.querySelector<HTMLElement>("h1");
    next?.focus({ preventScroll: true });
  };
}
