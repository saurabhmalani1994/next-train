/** Route bullets. The system picks the shape, never the label alone; the data picks the colour. */
import type { System } from "@train-time/shared";
import { njtLine } from "@train-time/njt";
import { badgeColors, own } from "../badges.ts";
import { h } from "../dom.ts";

/** Internal route ids that riders know by another name. */
const ALIAS: Record<string, string> = { GS: "S", FS: "S", H: "S", SI: "SIR", SS: "SIR" };
export const routeLabel = (system: System, route: string): string =>
  system === "subway" ? (own(ALIAS, route) ?? route) : system === "njt" ? (njtLine(route)?.badge ?? route) : route;

/** Colours too pale to stand on a white board without an edge. */
const PALE = new Set(["Yellow", "Local", "South County"]);

const isExpress = (system: System, label: string) => system === "subway" && /^.X$/.test(label);

/** How a route is read aloud. */
export function sayRoute(system: System, route: string): string {
  const label = routeLabel(system, route);
  if (isExpress(system, label)) return `${label[0]} express`;
  if (system === "njt") return njtLine(route)?.name ?? label;
  if (system === "bart") return label === "OAK" ? "Oakland Airport train" : `${label} Line`;
  return system === "sgbus" ? `Bus ${label}` : label;
}

export function uniqueRoutes(system: System, routes: readonly string[]): string[] {
  return [...new Map(routes.map((r) => [routeLabel(system, r), r])).values()];
}

export function bullet(system: System, route: string, size: "" | "md" | "sm" = "", color?: string, textColor?: string): HTMLElement {
  const label = routeLabel(system, route);
  let shape = "circle";
  let content: (string | Node)[] = [label];
  if (system === "path") {
    const ends = label.split("-");
    shape = size === "sm" || ends.length < 2 ? "plate one" : "plate";
    if (shape === "plate") content = [ends[0]!, document.createElement("br"), ends[1]!];
  } else if (system === "njt") shape = "tag";
  else if (system === "bart" || system === "caltrain") {
    // The line or kind of train in words, since a colour alone says nothing to some riders.
    shape = `${system === "bart" ? "pill" : "tag"} word${PALE.has(label) ? " pale" : ""}`;
    const words = label.split(" ");
    if (words.length === 2 && size !== "sm") [shape, content] = [`${shape} two`, [words[0]!, document.createElement("br"), words[1]!]];
  } else if (system === "muni") shape = "circle";
  else if (system === "sgbus") shape = "bus";
  else if (system === "sgrail") shape = "pill";
  else if (isExpress(system, label)) {
    shape = "diamond";
    content = [label[0]!];
  } else if (label.length > 1) shape = label === "SIR" ? "long ring" : "long";
  const colors = system === "sgbus" ? undefined : badgeColors(system, route, color, textColor);
  return h(
    "span",
    { class: `b ${shape} ${size}`.trim(), "aria-hidden": "true", style: colors && `--c:#${colors.bg};--t:#${colors.fg}` },
    h("span", {}, ...content),
  );
}

/** One system's lines on a sign. A shared station's sign has several, each starting a new line. */
export interface Lines {
  system: System;
  routes: readonly string[];
}

const newLine = () => h("i", { class: "brk" });

/** A row of small bullets that is read as one label. */
export function strip(groups: readonly Lines[], max = 24): HTMLElement | false {
  const all = groups.map(({ system, routes }) => ({ system, routes: uniqueRoutes(system, routes) })).filter((g) => g.routes.length);
  if (!all.length) return false;
  const count = all.reduce((n, g) => n + g.routes.length, 0);
  let left = max;
  return h(
    "div",
    { class: "strip", role: "img", "aria-label": `Lines: ${all.flatMap(({ system, routes }) => routes.map((r) => sayRoute(system, r))).join(", ")}` },
    all.flatMap(({ system, routes }, i) => [i > 0 && newLine(), ...routes.slice(0, Math.max(0, left)).map((r) => (left--, bullet(system, r, "sm")))]),
    count > max && h("span", {}, `+${count - max}`),
  );
}

/** The sign's bullets as buttons that show one line at a time. */
export function filterStrip(groups: readonly Lines[], on?: string): HTMLElement {
  return h(
    "div",
    { class: "strip filter", role: "group", "aria-label": "Show one line", "data-on": on !== undefined },
    groups.flatMap(({ system, routes }, i) => [
      i > 0 && newLine(),
      ...uniqueRoutes(system, routes).map((r) => {
        const label = routeLabel(system, r);
        return h(
          "button",
          { type: "button", "data-action": "filter", "data-id": label, "data-key": label, "aria-pressed": String(on === label), "aria-label": sayRoute(system, r) },
          bullet(system, r, "md"),
        );
      }),
    ]),
  );
}
