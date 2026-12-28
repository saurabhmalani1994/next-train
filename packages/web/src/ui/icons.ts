/** Icons are decoration: the words beside them carry the meaning. */
const PATHS = {
  clock: ['<circle cx="12" cy="12" r="9.5"/><path d="M12 6v6.5l4 2.5"/>', 15],
  alert: ['<path d="M12 2.5 22.5 21h-21z"/><path d="M12 9v6M12 17v2"/>', 22],
  find: ['<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 6 6"/>', 22],
  again: ['<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 2v5.5H15"/>', 22],
  next: ['<path d="M3 12h17M13 4.5 20.5 12 13 19.5"/>', 20],
  back: ['<path d="M21 12H4M11 4.5 3.5 12 11 19.5"/>', 20],
  down: ['<path d="M12 3v17M4.5 13 12 20.5 19.5 13"/>', 20],
  here: ['<circle cx="12" cy="12" r="6.5"/><path d="M12 1v4.5M12 18.5V23M1 12h4.5M18.5 12H23"/>', 22],
} as const;

export function icon(name: keyof typeof PATHS): Element {
  const [paths, size] = PATHS[name];
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("style", `width:${size / 16}rem;height:${size / 16}rem`);
  svg.innerHTML = paths;
  return svg;
}
