/** Readers for the live feeds. All of them throw on malformed input, so a damaged feed is never read as "no trains". */

export interface LiveCall {
  stop: string;
  /** Unix seconds, 0 when the feed gives none. */
  arrival: number;
  departure: number;
  /** Seconds, when the feed gives it. */
  delay?: number;
  skipped: boolean;
}

export interface LiveTrip {
  id: string;
  route: string;
  /** GTFS direction_id, when the feed gives it. */
  direction?: number;
  cancelled: boolean;
  /** Service date, YYYYMMDD, when the feed gives one that can be read. */
  date?: string;
  /** The stops still ahead, in order. BART leaves out the last one. */
  calls: LiveCall[];
}

export interface LiveFeed {
  /** Unix seconds. */
  timestamp: number;
  trips: LiveTrip[];
}

const text = new TextDecoder();
const CANCELED = 3;
const DELETED = 7;
const SKIPPED = 1;
/**
 * Far more than any real feed has: Muni with all its buses had 981 trips and 27,500 stops by a third party's count. An empty entry takes
 * 2 bytes, so without limits a small reply could fill the memory.
 */
export const MAX_TRIPS = 5_000;
export const MAX_CALLS_PER_TRIP = 300;
export const MAX_CALLS = 100_000;

/** Calls `visit` for each protobuf field: a number for varints, bytes for length-delimited fields. */
function eachField(bytes: Uint8Array, visit: (field: number, value: number | Uint8Array) => void): void {
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let scale = 1, i = 0; i < 10; i++, scale *= 128) {
      const byte = bytes[at++];
      if (byte === undefined) break;
      value += (byte & 127) * scale;
      // Negative numbers are sent as 64-bit two's complement. Delays are the only ones here.
      if (byte < 128) return value >= 2 ** 63 ? negative(i) : value;
    }
    throw new Error("Malformed protobuf");
  };
  /** Reads the varint that just ended again, exactly, since it does not fit a double. */
  const negative = (length: number) => {
    let value = 0n;
    for (let i = 0; i <= length; i++) value |= BigInt(bytes[at - 1 - length + i]! & 127) << BigInt(7 * i);
    return Number(BigInt.asIntN(64, value));
  };
  while (at < bytes.length) {
    const key = varint();
    const wire = key % 8;
    const field = (key - wire) / 8;
    if (wire === 0) {
      visit(field, varint());
      continue;
    }
    const size = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : NaN;
    // Also refuses NaN, which stands for wire types that GTFS-realtime does not use.
    if (field <= 0 || !(size >= 0 && at + size <= bytes.length)) throw new Error("Malformed protobuf");
    if (wire === 2) visit(field, bytes.subarray(at, at + size));
    at += size;
  }
}

function sub(value: number | Uint8Array): Uint8Array {
  if (typeof value === "number") throw new Error("Malformed protobuf");
  return value;
}
function num(value: number | Uint8Array): number {
  if (typeof value !== "number") throw new Error("Malformed protobuf");
  return value;
}

function readCall(bytes: Uint8Array): LiveCall {
  const call: LiveCall = { stop: "", arrival: 0, departure: 0, skipped: false };
  const event = (value: number | Uint8Array) => {
    let time = 0;
    eachField(sub(value), (f, v) => {
      if (f === 1) call.delay = num(v); // the departure comes second and wins
      else if (f === 2) time = num(v);
    });
    return time;
  };
  eachField(bytes, (field, value) => {
    if (field === 2) call.arrival = event(value);
    else if (field === 3) call.departure = event(value);
    else if (field === 4) call.stop = text.decode(sub(value));
    else if (field === 5) call.skipped = num(value) === SKIPPED;
  });
  return call;
}

/** The specification has 20261227. 2026-12-27 is read too, and anything else is taken as no date. */
const readDate = (s: string) => /^(20\d\d)([-/.]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?!\d)/.exec(s.trim())?.filter((_, i) => i !== 0 && i !== 2).join("");

/** The trip, or undefined if its route is not wanted. Nothing else of such a trip is read, which matters for Muni's buses. */
function readTrip(bytes: Uint8Array, wanted: (route: string) => boolean): LiveTrip | undefined {
  const trip: LiveTrip = { id: "", route: "", cancelled: false, calls: [] };
  const updates: Uint8Array[] = [];
  eachField(bytes, (field, value) => {
    if (field === 2) {
      if (updates.push(sub(value)) > MAX_CALLS_PER_TRIP) throw new Error("Too many stops in a trip");
    } else if (field === 1) {
      eachField(sub(value), (f, v) => {
        if (f === 1) trip.id = text.decode(sub(v));
        else if (f === 3) trip.date = readDate(text.decode(sub(v)));
        else if (f === 4) trip.cancelled = num(v) === CANCELED || num(v) === DELETED;
        else if (f === 5) trip.route = text.decode(sub(v));
        else if (f === 6) trip.direction = num(v);
      });
    }
  });
  if (!wanted(trip.route)) return undefined;
  trip.calls = updates.map(readCall);
  return trip;
}

export function readGtfsRealtime(bytes: Uint8Array, wanted: (route: string) => boolean = () => true): LiveFeed {
  const feed: LiveFeed = { timestamp: 0, trips: [] };
  let calls = 0;
  eachField(bytes, (field, value) => {
    if (field === 1) {
      eachField(sub(value), (f, v) => {
        if (f === 3) feed.timestamp = num(v);
      });
    } else if (field === 2) {
      let deleted = false;
      let update: Uint8Array | undefined;
      eachField(sub(value), (f, v) => {
        if (f === 2) deleted = num(v) === 1;
        else if (f === 3) update = sub(v);
      });
      const trip = update && !deleted ? readTrip(update, wanted) : undefined;
      if (!trip) return;
      calls += trip.calls.length;
      if (feed.trips.push(trip) > MAX_TRIPS || calls > MAX_CALLS) throw new Error("Too many trips");
    }
  });
  if (!feed.timestamp) throw new Error("Feed has no timestamp");
  return feed;
}
