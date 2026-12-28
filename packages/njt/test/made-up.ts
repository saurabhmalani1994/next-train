/**
 * A made-up timetable in the form that packages/data builds: no train, time or place in it is real. It has what makes real ones
 * hard: services that differ by day, several of them on one day, frequent and rare destinations, trains after midnight, and one
 * train listed under two numbers.
 */
type Row = [number, number, number, string];

const ROUTES = ["ATLC", "BNTN", "MNBN", "MNE", "NEC", "NJCLL", "RARV"];
const PLACES = ["Alder", "Birch", "Cedar", "Dogwood", "Elm", "Fir", "Ginkgo", "Hazel", "Ivy", "Juniper"];
export const FIRST = "20261202";
export const LAST = "20270501";
export const GENERATED = "2026-12-01T09:30:00.000Z";
const BUILD = "made-up-1";

/** Trains from `start` to `end`, `gap` minutes apart, taking turns between routes and places. Few go to the last places. */
function trains(first: number, start: number, end: number, gap: number, shift: number): Row[] {
  const rows: Row[] = [];
  for (let at = start * 3600 + shift * 60, i = 0; at < end * 3600; at += gap * 60, i++) {
    const place = i % 13 === 0 ? 7 + ((i / 13) % 3) : (i * 3 + shift) % 7;
    rows.push([at, (place + shift) % ROUTES.length, place, String(first + i).padStart(4, "0")]);
  }
  return rows;
}

/** Service 0 runs at weekends and on two holidays, 1 and 2 (the peaks) on other days, and 3 only on Sunday 27 December. */
function station(id: string, shift: number) {
  const twin: Row = [25 * 3600 + 22 * 60, 4, 0, "3805"];
  const services: Record<string, Row[]> = {
    0: [...trains(100, 6, 25, 23, shift), twin],
    1: trains(300, 5, 27, 11, shift),
    2: [...trains(700, 7, 9.5, 6, shift), ...trains(800, 16.5, 19.5, 6, shift)],
    3: [[twin[0], twin[1], twin[2], "7805"]],
  };
  return { version: 1, build: BUILD, stationId: `njt:${id}`, services };
}

function dates(): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (let day = Date.UTC(2026, 11, 2); ; day += 86_400_000) {
    const date = new Date(day);
    const name = date.toISOString().slice(0, 10).replaceAll("-", "");
    const quiet = date.getUTCDay() % 6 === 0 || name === "20261225" || name === "20270101";
    out[name] = name === "20261227" ? [0, 3] : quiet ? [0] : [1, 2];
    if (name === LAST) return out;
  }
}

export const MADE_UP: Record<string, any> = {
  "index.json": {
    version: 1, build: BUILD, generatedAt: GENERATED, timezone: "America/New_York", firstDate: FIRST, lastDate: LAST, maxTime: 97_200,
    routes: ROUTES.map((shortName) => ({ shortName, name: shortName, color: "123456", textColor: "FFFFFF" })),
    destinations: PLACES, dates: dates(),
  },
  ...Object.fromEntries(["105", "107", "38174", "38187"].map((id, i) => [`stations/${id}.json`, station(id, i * 2)])),
};
