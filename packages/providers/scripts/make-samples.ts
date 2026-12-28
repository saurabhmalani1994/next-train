/**
 * Writes the samples in test/fixtures: `node packages/providers/scripts/make-samples.ts`.
 * All trains and times are made up. The fields, the station codes and the odd cases are those of the real feeds of the MTA and PATH.
 */
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { bytes, number, text, varint } from "../test/feeds.ts";

/** The time that the samples are read at, in the tests and in the web app's browser check. */
export const SAMPLE_TIME = 1798407753;
/** The same for main-old and main-after. */
export const LATER_TIME = SAMPLE_TIME + 1623;

interface Train {
  route: string;
  /** Stop codes without the direction, or a range such as "127-139": its codes that exist. */
  stops: string;
  direction: "N" | "S";
  /** Seconds from the feed's time to the first stop, and between stops. */
  start: number;
  gap: number;
  /** Has no train yet. */
  scheduled?: boolean;
  /** How long it waits at each stop. */
  dwell?: number;
  /** Reported delay, which the times include. */
  delay?: number;
  /** Starts at the first of these stops, so that has no arrival. */
  fromStart?: boolean;
  id?: string;
}

const between = (from: number, to: number, except: number[] = []) =>
  Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + Math.sign(to - from) * i).filter((n) => !except.includes(n)).join(" ");
const letter = (line: string, from: number, to: number, except: number[] = []) =>
  between(from, to, except).split(" ").map((n) => line + n.padStart(2, "0")).join(" ");

const LOCAL_SOUTH = between(127, 142, [140, 141]);
const LOCAL_NORTH = between(127, 101, [105, 102]);
const BROOKLYN = `${between(228, 239)} ${between(248, 257)}`;
const FLATBUSH = `${between(228, 247, [240])}`;
const HARLEM = "127 123 120 224 225 226 227 302 301";
const FULTON = `${letter("A", 41, 55, [54])}`;
const CULVER = `A41 ${letter("F", 20, 39, [28, 37])} D42 D43`;
const SECOND_AV = `${"Q05 Q04 Q03 B08"} ${letter("D", 15, 21)} F14`;

/** The numbered lines' and the L's trains have no start time; their last stop has no departure. */
type Style = "numbered" | "L" | "lettered";

const clock = (time: number) => new Date((time - 5 * 3600) * 1000).toISOString();

function trip({ route, direction, scheduled, id }: Train, start: number, style: Style, n: number): number[] {
  const at = clock(start);
  const hundredths = Math.round((Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16))) * 100);
  return [
    ...text(1, id ?? `${String(hundredths).padStart(6, "0")}_${route}..${direction}${String(n).padStart(2, "0")}X`),
    ...(style === "lettered" ? text(2, at.slice(11, 19)) : []),
    ...text(3, at.slice(0, 10).replaceAll("-", "")),
    ...(style === "L" ? number(4, 0) : []),
    ...text(5, route),
    ...(style === "L" ? number(6, direction === "N" ? 0 : 1) : []),
    ...bytes(1001, [...text(1, `0${route} ${at.slice(11, 13)}${at.slice(14, 16)}+ AAA/BBB`), ...(scheduled ? (style === "L" ? number(2, 0) : []) : number(2, 1)), ...(direction === "S" ? number(3, 3) : [])]),
  ];
}

/** A negative number takes ten bytes, more than JavaScript's numbers hold. */
const MINUS_ONE = [255, 255, 255, 255, 255, 255, 255, 255, 255, 1];

function sample(timestamp: number, style: Style, routes: string, trains: Train[]): Uint8Array {
  const period = (route: string) => bytes(2, [...text(1, route), ...bytes(2, number(2, timestamp + 1800))]);
  const header = bytes(1, [...text(1, "1.0"), ...(style === "L" ? number(2, 0) : []), ...number(3, timestamp), ...bytes(1001, [...text(1, "1.0"), ...routes.split(" ").flatMap(period)])]);
  let count = 0;
  const entity = (value: number[]) => bytes(2, [...text(1, String(++count).padStart(6, "0") + (style === "lettered" ? routes[0] : "")), ...(style === "L" ? number(2, 0) : []), ...value]);
  const entities = trains.flatMap((train, n) => {
    const first = timestamp + train.start;
    const stops = train.stops.split(" ");
    const event = (field: number, time: number) => bytes(field, style === "L"
      ? [...varint(1 * 8), ...(train.delay === undefined ? MINUS_ONE : varint(train.delay)), ...number(2, time), ...number(3, 0)]
      : number(2, time));
    const updates = stops.flatMap((stop, i) => {
      const time = first + i * train.gap;
      const track = text(1, String(1 + (i % 4)));
      return bytes(2, [
        ...(style === "L" ? number(1, i + 1) : []),
        ...(i === 0 && train.fromStart ? [] : event(2, time)),
        ...(i === stops.length - 1 && style !== "lettered" ? [] : event(3, time + (train.dwell ?? 0))),
        ...text(4, stop + train.direction),
        ...(style === "L" ? number(5, 0) : []),
        ...(style === "lettered" ? number(7, 7) : []),
        ...bytes(1001, [...track, ...(train.scheduled ? [] : text(2, String(1 + (i % 4))))]),
      ]);
    });
    return entity(bytes(3, [...bytes(1, trip(train, first, style, n)), ...updates, ...(style === "L" ? number(4, timestamp) : [])]));
  });
  // Where a train is, and a notice about another: not read, but there.
  const other: Train = { route: routes.split(" ")[0]!, direction: "N", stops: "", start: -1500, gap: 0 };
  const vehicle = entity(bytes(4, [...bytes(1, trip(other, timestamp - 1500, style, 98)), ...number(3, 12), ...number(4, 1), ...number(5, timestamp - 40), ...text(7, "A24N")]));
  const alert = entity(bytes(5, [...bytes(5, bytes(4, trip(other, timestamp - 3000, style, 99))), ...bytes(10, bytes(1, text(1, "Train delayed")))]));
  return new Uint8Array([...header, ...entities, ...vehicle, ...alert]);
}

/** Two rounds of a shuttle that runs empty from its last stop to a turning point, which the feed lists as a stop. */
const shuttles: Train[] = [100, 1300].flatMap((start): Train[] => [
  { route: "H", direction: "N", stops: "H15 H14 H13 H12 H04 H19", start, gap: 120, scheduled: true },
  { route: "H", direction: "S", stops: "H19 H04 H12 H13 H14 H15", start: start + 500, gap: 100, scheduled: true },
]);

/** The same train in the feeds of two lines. Only that of its own line says that it has a train. */
const rerouted: Train = { route: "F", direction: "S", stops: SECOND_AV, start: 0, gap: 100, id: "102000_F..S99X" };

const feeds: Record<string, Uint8Array> = {
  main: sample(SAMPLE_TIME - 3, "numbered", "1 2 3 4 5 6 7 GS", [
    { route: "1", direction: "S", stops: LOCAL_SOUTH, start: -20, gap: 90 },
    { route: "1", direction: "S", stops: `125 126 ${LOCAL_SOUTH}`, start: 10, gap: 100 },
    { route: "1", direction: "S", stops: `${between(120, 126)} ${LOCAL_SOUTH}`, start: -10, gap: 90 },
    { route: "1", direction: "N", stops: LOCAL_NORTH, start: -40, gap: 100 },
    { route: "1", direction: "N", stops: `130 129 128 ${LOCAL_NORTH}`, start: 30, gap: 80 },
    { route: "2", direction: "S", stops: `123 127 128 132 137 ${FLATBUSH}`, start: 110, gap: 130 },
    { route: "2", direction: "N", stops: `230 229 228 137 132 128 127 123 120 ${between(224, 201, [223, 202, 203])}`, start: 100, gap: 120 },
    { route: "3", direction: "S", stops: `127 128 132 137 ${BROOKLYN}`, start: -30, gap: 100 },
    { route: "3", direction: "S", stops: `120 123 127 128 132 137 ${BROOKLYN}`, start: 200, gap: 110 },
    { route: "3", direction: "S", stops: `301 302 ${between(227, 224)} 120 123 127 128 132 137 ${BROOKLYN}`, start: 150, gap: 110, fromStart: true },
    { route: "3", direction: "N", stops: `128 ${HARLEM}`, start: 30, gap: 120 },
    { route: "3", direction: "N", stops: `230 229 228 137 132 128 ${HARLEM}`, start: -25, gap: 115 },
  ]),
  ace: sample(SAMPLE_TIME - 13, "lettered", "A C E H", [
    { route: "A", direction: "S", stops: `A40 ${FULTON} A57 A59 A60 A61 A63 A64 A65`, start: -8, gap: 80 },
    { route: "A", direction: "S", stops: `A32 A34 A36 A38 A40 ${FULTON} A57 A59 A60 A61 H02 H03 H04 H06 H07 H08 H09 H10 H11`, start: -8, gap: 105 },
    { route: "A", direction: "N", stops: `A42 A41 A40 A38 A36 A34 A32 A31 A28 A27 A24 A15 A12 A09 A07 A06 A05 A03 A02`, start: 20, gap: 150 },
    { route: "A", direction: "N", stops: `H11 H10 H09 H08 H07 H06 H04 H03 H02 A61 A60 A59 A57 A55 A51 A48 A46 A42 A41 A40 A38 A36 A34 A32`, start: 200, gap: 140, scheduled: true },
    { route: "C", direction: "S", stops: `A25 A27 A28 A30 A31 A32 A33 A34 A36 A38 A40 ${FULTON}`, start: -8, gap: 95 },
    { route: "C", direction: "S", stops: FULTON, start: 15, gap: 95 },
    { route: "C", direction: "S", stops: `A34 A36 A38 A40 ${FULTON}`, start: -8, gap: 95 },
    { route: "C", direction: "N", stops: `A44 A43 A42 A41 A40 A38 A36 A34 A33 A32 A31 A30 A28 A27 A25 A24 A22 A21 A20 A19 A18 A17 A16 A15 A14 A12 A11 A10 A09`, start: 40, gap: 105 },
    ...shuttles,
  ]),
  bdfm: sample(SAMPLE_TIME - 4, "lettered", "B D F M FS", [
    { route: "F", direction: "S", stops: CULVER, start: 30, gap: 110 },
    { route: "F", direction: "S", stops: `F14 F15 F16 F18 ${CULVER}`, start: -5, gap: 105 },
    { route: "F", direction: "S", stops: `D15 D16 D17 D18 D19 D20 D21 F14 F15 F16 F18 ${CULVER}`, start: -1, gap: 100 },
    { route: "F", direction: "N", stops: `F20 A41 F18 F16 F15 F14 D21 D20 D19 D18 D17 D16 D15 B10 B08 B06 G14 F07 F06 F05 F04 F03 F02 F01`, start: -1, gap: 130 },
    { route: "F", direction: "N", stops: `F25 F24 F23 F22 F21 F20 A41 F18 F16 F15 F14 D21 D20 D19 D18 D17 D16 D15 B10 B08 B06 G14 F07 F06 F05 F04 F03 F02 F01`, start: 60, gap: 125 },
    { ...rerouted, start: 1000 },
  ]),
  nqrw: sample(SAMPLE_TIME - 12, "lettered", "N Q R W", [
    { route: "Q", direction: "N", stops: "Q05", start: -20, gap: 0 },
    { route: "Q", direction: "N", stops: "Q03 Q04 Q05", start: -10, gap: 90 },
    { route: "Q", direction: "S", stops: `Q05 Q04 Q03 B08 R14 R16 R17 R20 Q01 R30 ${letter("D", 24, 43, [36])}`, start: 400, gap: 110, scheduled: true },
    { ...rerouted, start: 1008, scheduled: true },
  ]),
  l: sample(SAMPLE_TIME - 1, "L", "L", [
    { route: "L", direction: "N", stops: "L06 L05 L03 L02 L01", start: 20, gap: 75, dwell: 15, delay: 45 },
    { route: "L", direction: "N", stops: "L11 L10 L08 L06 L05 L03 L02 L01", start: 5, gap: 110, dwell: 15 },
    { route: "L", direction: "S", stops: `L03 L05 L06 L08 ${letter("L", 10, 29, [18, 23])}`, start: -30, gap: 85, dwell: 15, delay: 0 },
    { route: "L", direction: "S", stops: `L01 L02 L03 L05 L06 L08 ${letter("L", 10, 29, [18, 23])}`, start: 80, gap: 90, dwell: 15, fromStart: true },
    // Its feed says that it has no train yet, where the others say nothing.
    { route: "L", direction: "S", stops: `L01 L02 L03 L05 L06 L08 ${letter("L", 10, 29, [18, 23])}`, start: 600, gap: 90, dwell: 15, fromStart: true, scheduled: true },
  ]),
  // A copy such as the MTA sometimes serves: its time is current, but the 3 and 4 trains in it finished 8 hours before.
  "main-old": sample(LATER_TIME - 8, "numbered", "1 2 3 4 5 6 7 GS", [
    // Due at Times Sq 300 s ago and still on its way.
    { route: "1", direction: "N", stops: `128 ${LOCAL_NORTH}`, start: -400, gap: 100 },
    { route: "1", direction: "S", stops: LOCAL_SOUTH, start: 50, gap: 90 },
    { route: "2", direction: "N", stops: `127 123 120 ${between(224, 201, [223, 202, 203])}`, start: -30, gap: 120 },
    { route: "2", direction: "S", stops: `201 204 205 206 207 208 209 210 211 212 ${between(213, 227, [223])} 120 123 127 128 132 137 ${FLATBUSH}`, start: -2600, gap: 115, scheduled: true, fromStart: true },
    { route: "3", direction: "N", stops: "226 227 302 301", start: -30_000, gap: 100 },
    { route: "3", direction: "N", stops: `128 ${HARLEM}`, start: -30_200, gap: 130, fromStart: true },
    { route: "3", direction: "S", stops: `301 302 ${between(227, 224)} 120 123 127 128 132 137 ${BROOKLYN}`, start: -32_000, gap: 110, fromStart: true },
    { route: "4", direction: "N", stops: "408 407 406 405 402 401", start: -30_000, gap: 90 },
    { route: "4", direction: "S", stops: `237 238 239 ${between(248, 257)}`, start: -30_100, gap: 90 },
    { route: "6", direction: "N", stops: "609 608 601", start: -120, gap: 90, dwell: 60 },
    { route: "7", direction: "S", stops: "718 719 720 721 723 724 725 726", start: -80, gap: 100, dwell: 20 },
  ]),
  "main-after": sample(LATER_TIME, "numbered", "1 2 3 4 5 6 7 GS", [
    { route: "1", direction: "N", stops: LOCAL_NORTH, start: 90, gap: 100 },
    { route: "1", direction: "S", stops: LOCAL_SOUTH, start: 42, gap: 90 },
    { route: "2", direction: "N", stops: `228 137 132 128 127 123 120 ${between(224, 201, [223, 202, 203])}`, start: -15, gap: 120 },
    { route: "3", direction: "N", stops: `128 ${HARLEM}`, start: 70, gap: 120 },
    { route: "3", direction: "S", stops: `127 128 132 137 ${BROOKLYN}`, start: 230, gap: 105 },
    // One that finished 3 hours before, next to one that is running.
    { route: "4", direction: "S", stops: `402 405 406 407 ${between(408, 420)} ${between(234, 239)} 250`, start: -13_000, gap: 90 },
    { route: "4", direction: "N", stops: "406 405 402 401", start: -15, gap: 110 },
    { route: "6", direction: "N", stops: "609 608 601", start: -128, gap: 90, dwell: 60 },
  ]),
};

function pathMessages(updated: string, trains: [target: string, headSign: string, lineColor: string, seconds: number][]) {
  return trains.map(([target, headSign, lineColor, seconds]) => ({
    target, secondsToArrival: String(seconds), arrivalTimeMessage: `${Math.round(seconds / 60)} min`, lineColor, headSign, lastUpdated: updated,
  }));
}
const NWK = "D93A30", JSQ = "FF9900", HOB_WTC = "65C100", HOB_33 = "4D92FB";
const ridepath = {
  results: [
    { consideredStation: "NWK", destinations: [{ label: "ToNY", messages: pathMessages("2026-12-27T16:40:50.123456-05:00", [["WTC", "World Trade Center", NWK, 550], ["WTC", "World Trade Center", NWK, 1750]]) }] },
    { consideredStation: "JSQ", destinations: [
      { label: "ToNJ", messages: pathMessages("2026-12-27T16:41:00.234567-05:00", [["NWK", "Newark", NWK, 900], ["NWK", "Newark", NWK, 2100]]) },
      { label: "ToNY", messages: pathMessages("2026-12-27T16:41:10.345678-05:00", [["33S", "33rd Street", JSQ, 0], ["WTC", "World Trade Center", NWK, 20], ["33S", "33rd Street", JSQ, 500], ["WTC", "World Trade Center", NWK, 1220]]) },
    ] },
    { consideredStation: "HOB", destinations: [{ label: "ToNY", messages: pathMessages("2026-12-27T16:41:10.345678-05:00", [["WTC", "World Trade Center", HOB_WTC, 180], ["33S", "33rd Street", HOB_33, 240], ["33S", "33rd Street", HOB_33, 840], ["WTC", "World Trade Center", HOB_WTC, 1380]]) }] },
    { consideredStation: "33S", destinations: [{ label: "ToNJ", messages: pathMessages("2026-12-27T16:40:40.456789-05:00", [["JSQ", "Journal Square", JSQ, 0], ["HOB", "Hoboken", HOB_33, 270], ["JSQ", "Journal Square", JSQ, 570], ["HOB", "Hoboken", HOB_33, 870]]) }] },
  ],
};

/** The samples by file name. */
export const SAMPLES: Record<string, Uint8Array> = {
  ...Object.fromEntries(Object.entries(feeds).map(([name, body]) => [`nyct-${name}.pb`, body])),
  "ridepath.json": new TextEncoder().encode(`${JSON.stringify(ridepath, null, 1)}\n`),
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  for (const [name, body] of Object.entries(SAMPLES)) writeFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), body);
}
