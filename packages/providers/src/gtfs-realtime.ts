/**
 * Minimal GTFS-realtime reader: only the fields the subway provider uses, plus the
 * NYCT extension (field 1001), which gtfs-realtime-bindings does not decode.
 * Throws on malformed input, so a damaged feed is never read as "no trains".
 */
export interface StopTime {
  stopId: string;
  /** Unix seconds; 0 when the feed gives none. Already includes any delay. */
  arrival: number;
  departure: number;
  skipped: boolean;
}

export interface Trip {
  /** Not unique: two trains that start at the same minute at different stops can have the same one. */
  tripId: string;
  startDate: string;
  routeId: string;
  canceled: boolean;
  /** NYCT: a physical train has been given this trip. Until then its times are the timetable. */
  assigned: boolean;
  /** NYCT: the train's own name, such as "07 0634+ MST/34H". Unlike the trip ID it is unique. Empty if the feed gives none. */
  trainId: string;
  stops: StopTime[];
}

export interface Feed {
  timestamp: number;
  trips: Trip[];
}

const NYCT_EXTENSION = 1001;
const text = new TextDecoder();

/** Calls `visit` for each field: a number for varints, bytes for length-delimited fields. */
function eachField(bytes: Uint8Array, visit: (field: number, value: number | Uint8Array) => void): void {
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (let i = 0; i < 10; i++) {
      const byte = bytes[at++];
      if (byte === undefined) break;
      // Exact up to 2^53; larger values only occur in fields that are not read here.
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
    throw new Error("Malformed protobuf");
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
    // Also rejects NaN, i.e. unsupported wire types.
    if (field === 0 || !(at + size <= bytes.length)) throw new Error("Malformed protobuf");
    if (wire === 2) visit(field, bytes.subarray(at, at + size));
    at += size;
  }
}

const num = (value: number | Uint8Array) => (typeof value === "number" ? value : 0);
const sub = (value: number | Uint8Array) => {
  if (typeof value === "number") throw new Error("Malformed protobuf");
  return value;
};
const str = (value: number | Uint8Array) => text.decode(sub(value));

function eventTime(bytes: Uint8Array): number {
  let time = 0;
  eachField(bytes, (field, value) => {
    if (field === 2) time = num(value);
  });
  return time;
}

function stopTime(bytes: Uint8Array): StopTime {
  const stop: StopTime = { stopId: "", arrival: 0, departure: 0, skipped: false };
  eachField(bytes, (field, value) => {
    if (field === 2) stop.arrival = eventTime(sub(value));
    else if (field === 3) stop.departure = eventTime(sub(value));
    else if (field === 4) stop.stopId = str(value);
    else if (field === 5) stop.skipped = num(value) === 1;
  });
  return stop;
}

function tripUpdate(bytes: Uint8Array): Trip {
  const trip: Trip = { tripId: "", startDate: "", routeId: "", canceled: false, assigned: false, trainId: "", stops: [] };
  eachField(bytes, (field, value) => {
    if (field === 2) trip.stops.push(stopTime(sub(value)));
    else if (field === 1)
      eachField(sub(value), (f, v) => {
        if (f === 1) trip.tripId = str(v);
        else if (f === 3) trip.startDate = str(v);
        else if (f === 4) trip.canceled = num(v) === 3 || num(v) === 7; // CANCELED, DELETED
        else if (f === 5) trip.routeId = str(v);
        else if (f === NYCT_EXTENSION)
          eachField(sub(v), (g, w) => {
            if (g === 1) trip.trainId = str(w);
            else if (g === 2) trip.assigned = num(w) === 1;
          });
      });
  });
  return trip;
}

export function decodeFeed(bytes: Uint8Array): Feed {
  const feed: Feed = { timestamp: 0, trips: [] };
  eachField(bytes, (field, value) => {
    if (field === 1) feed.timestamp = headerTime(sub(value));
    else if (field === 2) {
      let deleted = false;
      let update: Uint8Array | undefined;
      eachField(sub(value), (f, v) => {
        if (f === 2) deleted = num(v) === 1;
        else if (f === 3) update = sub(v);
      });
      if (update && !deleted) feed.trips.push(tripUpdate(update));
    }
  });
  if (!feed.timestamp) throw new Error("Feed has no timestamp");
  return feed;
}

function headerTime(bytes: Uint8Array): number {
  let time = 0;
  eachField(bytes, (field, value) => {
    if (field === 3) time = num(value);
  });
  return time;
}
