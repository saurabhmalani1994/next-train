import { njtLine } from "@train-time/njt";

/** Route colours. The route name is always written, so colour is never the only cue. */
const SUBWAY: Record<string, string> = {
  "1": "D82233", "2": "D82233", "3": "D82233",
  "4": "009952", "5": "009952", "6": "009952",
  "7": "9A38A1",
  A: "0062CF", C: "0062CF", E: "0062CF",
  B: "EB6800", D: "EB6800", F: "EB6800", M: "EB6800",
  G: "799534",
  J: "8E5C33", Z: "8E5C33",
  L: "7C858C",
  N: "F6BC26", Q: "F6BC26", R: "F6BC26", W: "F6BC26",
  S: "7C858C", GS: "7C858C", FS: "7C858C", H: "7C858C",
  SI: "08179C", SS: "08179C", SIR: "08179C",
};

/** Text the signs use on each subway colour: black only on yellow. */
const SUBWAY_TEXT = (bg: string) => (bg === "F6BC26" ? "000000" : "FFFFFF");

const PATH: Record<string, string> = { "NWK-WTC": "D93A30", "HOB-WTC": "65C100", "JSQ-33": "FF9900", "HOB-33": "4D92FB" };

/** Singapore rail lines, as on LTA's System Map. */
const SG_RAIL: Record<string, string> = {
  NSL: "E1261C", EWL: "00953B", NEL: "9E28B5", CCL: "FF9F19", DTL: "0056B8", TEL: "9D5A18",
  BPL: "718473", SLRT: "718473", PLRT: "718473",
};

/** The agencies' own colours, from their timetable files. Trains carry theirs; the signs need them too. */
const BART: Record<string, string> = { Yellow: "FFFF33", Orange: "FF9933", Green: "339933", Red: "FF0000", Blue: "0099CC", OAK: "B0BEC7" };
const CALTRAIN: Record<string, string> = { Express: "CE202F", Limited: "99D7DC", Local: "DCDDDE", "South County": "FAE4A7" };
const MUNI: Record<string, string> = { F: "B49A36", J: "A96614", K: "437C93", L: "942D83", M: "008547", N: "005B95", T: "BF2B45" };

/** A route name from outside must not reach what every object has, such as "constructor". */
export const own = (table: Record<string, string>, key: string): string | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

const HEX = /^[0-9a-f]{6}$/i;

function luminance(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Background and text for a route. The feed's text colour is used only if it is readable. */
export function badgeColors(system: string, route: string, color?: string, textColor?: string): { bg: string; fg: string } | undefined {
  const fallback =
    system === "subway" ? own(SUBWAY, route.replace(/X$/, ""))
    : system === "path" ? own(PATH, route)
    : system === "njt" ? njtLine(route)?.color
    : system === "sgrail" ? own(SG_RAIL, route)
    : system === "bart" ? own(BART, route)
    : system === "caltrain" ? own(CALTRAIN, route)
    : system === "muni" ? own(MUNI, route)
    : undefined;
  const bg = color && HEX.test(color) ? color : fallback;
  if (!bg) return undefined;
  // Signs and rows must letter a badge alike, and only rows have the feed's text colour. Where a badge has a
  // word or a code on it, the colour that reads better is used in both.
  const better = contrast(bg, "000000") >= contrast(bg, "FFFFFF") ? "000000" : "FFFFFF";
  // NJ Transit's own letter colour for the line, in the sign as in the rows.
  if (system === "njt") {
    const own = njtLine(route)?.textColor;
    return { bg, fg: own && contrast(bg, own) >= 3 ? own : better };
  }
  // The Bay Area's letter colours are decided here and nowhere else.
  if (system === "bart") return { bg, fg: "000000" };
  if (system === "caltrain") return { bg, fg: route === "Express" ? "FFFFFF" : "000000" };
  // Black reads better on the gold of the F and its like; the other lines' letters are white.
  if (system === "muni") return { bg, fg: bg.toUpperCase() === "B49A36" ? "000000" : "FFFFFF" };
  if (textColor && HEX.test(textColor) && contrast(bg, textColor) >= 3) return { bg, fg: textColor };
  if (bg === fallback && system === "subway") return { bg, fg: SUBWAY_TEXT(bg) };
  // The same text colour as the rows, which take it from the data.
  if (bg === fallback && system === "path") return { bg, fg: route === "NWK-WTC" ? "FFFFFF" : "000000" };
  // As in the data, which letters the LRT's grey green in black.
  if (bg === fallback && system === "sgrail") return { bg, fg: contrast(bg, "FFFFFF") >= 3 && bg !== SG_RAIL.BPL ? "FFFFFF" : "000000" };
  return { bg, fg: better };
}
