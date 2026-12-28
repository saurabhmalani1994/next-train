/** Writes a small GTFS-realtime feed, for cases that no sample shows. */
interface TestStop {
  id: string;
  departure?: number;
  arrival?: number;
  skipped?: boolean;
}
interface TestTrip {
  route: string;
  /** Stop ID and departure time, or more detail. */
  stops: ([string, number] | TestStop)[];
  id?: string;
  /** NYCT: the train's own name. */
  train?: string;
  /** NYCT: a train has been given this trip. */
  assigned?: boolean;
  canceled?: boolean;
  /** The whole entry is marked as deleted. */
  deleted?: boolean;
}

export const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
export const number = (field: number, value: number) => [...varint(field * 8), ...varint(value)];
export const bytes = (field: number, value: number[]) => [...varint(field * 8 + 2), ...varint(value.length), ...value];
export const text = (field: number, value: string) => bytes(field, [...new TextEncoder().encode(value)]);

function stopUpdate(stop: TestStop): number[] {
  return bytes(2, [
    ...(stop.arrival ? bytes(2, number(2, stop.arrival)) : []),
    ...(stop.departure ? bytes(3, number(2, stop.departure)) : []),
    ...text(4, stop.id),
    ...(stop.skipped ? number(5, 1) : []),
  ]);
}

export function feed(timestamp: number, trips: TestTrip[] = []): Uint8Array<ArrayBuffer> {
  const header = bytes(1, [...text(1, "1.0"), ...number(3, timestamp)]);
  const entities = trips.flatMap(({ route, stops, id, train, assigned, canceled, deleted }, i) => {
    const trip = bytes(1, [
      ...text(1, id ?? `trip${i}`), ...(canceled ? number(4, 3) : []), ...text(5, route),
      ...bytes(1001, [...(train ? text(1, train) : []), ...(assigned ? number(2, 1) : [])]),
    ]);
    const updates = stops.flatMap((stop) => stopUpdate(Array.isArray(stop) ? { id: stop[0], departure: stop[1] } : stop));
    return bytes(2, [...text(1, String(i)), ...(deleted ? number(2, 1) : []), ...bytes(3, [...trip, ...updates])]);
  });
  return new Uint8Array([...header, ...entities]);
}
