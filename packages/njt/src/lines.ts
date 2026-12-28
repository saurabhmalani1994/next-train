/** Rider-friendly line names and badges for the codes used by the timetable and the live feed. */

export interface NjtLine {
  /** At most four characters. This is what `Departure.route` holds. */
  badge: string;
  name: string;
  /** Hex without '#', the same values as the timetable. */
  color: string;
  textColor: string;
}

const line = (badge: string, name: string, color: string, textColor = "000000"): NjtLine => ({ badge, name, color, textColor });

const ATLANTIC_CITY = line("ACRL", "Atlantic City Rail Line", "075AAA", "FFFFFF");
const MONTCLAIR_BOONTON = line("MOBO", "Montclair-Boonton Line", "E66859");
const MAIN_BERGEN = line("M/B", "Main/Bergen County Line", "FFD411");
const MAIN = line("MAIN", "Main Line", "FFD411");
const BERGEN = line("BERG", "Bergen County Line", "FFD411");
const PORT_JERVIS = line("PJ", "Port Jervis Line", "FFD411");
const MORRIS_ESSEX = line("M&E", "Morris & Essex Line", "08A652");
const GLADSTONE = line("GLAD", "Gladstone Branch", "A4C9AA");
const MEADOWLANDS = line("MEAD", "Meadowlands Rail Line", "C1AA72");
const NORTHEAST = line("NEC", "Northeast Corridor", "DD3439");
const COAST = line("NJCL", "North Jersey Coast Line", "03A3DF");
const PASCACK = line("PASC", "Pascack Valley Line", "94219A", "FFFFFF");
const PRINCETON = line("PRIN", "Princeton Shuttle", "DD3439");
const RARITAN = line("RARV", "Raritan Valley Line", "F2A537");

const LINES = new Map<string, NjtLine>([
  // Timetable route codes. MNBN covers both the Main and Bergen County lines; the timetable does not say which.
  ["ATLC", ATLANTIC_CITY], ["BNTN", MONTCLAIR_BOONTON], ["BNTNM", MONTCLAIR_BOONTON],
  ["MNBN", MAIN_BERGEN], ["MNBNP", PORT_JERVIS], ["MNE", MORRIS_ESSEX], ["MNEG", GLADSTONE],
  ["MRL", MEADOWLANDS], ["NEC", NORTHEAST], ["NJCL", COAST], ["NJCLL", COAST],
  ["PASC", PASCACK], ["PRIN", PRINCETON], ["RARV", RARITAN],
  // Live feed LINECODE values (unverified without a key, see README).
  ["AC", ATLANTIC_CITY], ["MC", MONTCLAIR_BOONTON], ["BC", BERGEN], ["ML", MAIN], ["ME", MORRIS_ESSEX],
  ["GS", GLADSTONE], ["SL", MEADOWLANDS], ["NE", NORTHEAST], ["NC", COAST], ["PV", PASCACK],
  ["PR", PRINCETON], ["RV", RARITAN],
]);
for (const known of [...LINES.values()]) LINES.set(known.badge, known);

/** Accepts a timetable code ("NJCLL"), a live line code ("NC") or a badge ("NJCL"). */
export const njtLine = (code: string): NjtLine | undefined => LINES.get(code.trim().toUpperCase());

const PLACES: Record<string, string> = {
  "MSU": "Montclair State University",
  "30th St. Phl.": "Philadelphia 30th Street",
  "Jersey Ave.": "Jersey Avenue",
  "Princeton Jct.": "Princeton Junction",
};

/** Spells out the timetable's shortest place names. */
export const riderName = (place: string) => (Object.hasOwn(PLACES, place) ? PLACES[place] : place);

/** Lines that the timetable and the live feed divide differently. */
const FAMILY: Record<string, string> = { "MAIN": "M/B", "BERG": "M/B", "PJ": "M/B", "GLAD": "M&E" };

/** Whether two badges can mean the same train. A badge we do not know may be anything. */
export const mayBeSameLine = (a: string, b: string) => !njtLine(a) || !njtLine(b) || (FAMILY[a] ?? a) === (FAMILY[b] ?? b);

/** Whether a short name such as "New York" can mean "New York Penn Station". */
export function mayBeSamePlace(a: string, b: string): boolean {
  const [x, y] = [a, b].map((name) => riderName(name).toLowerCase().replace(/[^a-z0-9]/g, ""));
  return x.length >= 3 && y.length >= 3 && (x.startsWith(y) || y.startsWith(x));
}
