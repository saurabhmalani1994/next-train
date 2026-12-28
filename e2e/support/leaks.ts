import type { Place } from "./places.ts";

/** Ways to write a coordinate that still tell the place to about 1 km. */
function spellings(value: number): RegExp {
  const size = Math.abs(value);
  const cut = Math.trunc(size * 100);
  // Degrees and minutes: 40 45.318, 40°45'19", 4045.318.
  const degrees = Math.trunc(size);
  const minutes = (size - degrees) * 60;
  const two = (n: number) => String(n).padStart(2, "0");
  const tenths = [Math.trunc(minutes * 10), Math.round(minutes * 10)].map((t) => `${two(Math.trunc(t / 10))}\\.${t % 10}`);
  const seconds = Math.trunc((minutes % 1) * 60);
  const decimal = (hundredths: number) => (hundredths / 100).toFixed(2).replace(".", "\\.");
  return new RegExp(
    [
      `(?<![\\d.])${decimal(cut)}\\d*(?![\\d.])`,
      // Rounded to two places. A final zero may be left out.
      `(?<![\\d.])${String(Math.round(size * 100) / 100).replace(".", "\\.")}0?(?![\\d.])`,
      // Millionths or ten-millionths of a degree, as whole numbers.
      `(?<!\\d)${cut}\\d{4,5}(?!\\d)`,
      `(?<!\\d)${degrees}\\D{0,12}(?:${tenths.join("|")})`,
      `(?<!\\d)${degrees}\\D{1,12}${two(Math.trunc(minutes))}\\D{1,12}(?:${two(seconds)}|${two(seconds + 1)})(?!\\d)`,
    ].join("|"),
  );
}

/** Everything the text says: as it is, percent-decoded, and with base64 parts unpacked. */
function readings(sent: string): string {
  const parts = [sent];
  try {
    parts.push(decodeURIComponent(sent));
  } catch {
    /* not URL-encoded */
  }
  for (const text of [...parts]) {
    for (const [word] of text.matchAll(/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{6,}={0,2}/g)) parts.push(Buffer.from(word, "base64").toString("latin1"));
  }
  return parts.join("\n");
}

/** Whether what was sent holds either coordinate of the place. */
export function leaks(sent: string, place: Place): boolean {
  const text = readings(sent);
  return spellings(place.latitude).test(text) || spellings(place.longitude).test(text);
}
