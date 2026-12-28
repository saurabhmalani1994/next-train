import type { Departure, Provider, ProviderContext, Station, StationResult } from "@train-time/shared";
import { dataMallGet, isRecord, parseSgTime, report, type DataMallOptions } from "./datamall.ts";

const ENDPOINT = "v3/BusArrival";
/** A bus this many seconds past its estimate is still shown as due; older ones are dropped. */
const DUE_GRACE_SECONDS = 60;

const LOAD = new Map<unknown, Departure["load"]>([["SEA", "seats"], ["SDA", "standing"], ["LSD", "limited"]]);

/** Live bus arrivals from LTA DataMall. One upstream call per stop. */
export function createSgBusProvider(options: DataMallOptions): Provider {
  return {
    system: "sgbus",
    departures(stations, ctx) {
      const asked = new Map<string, Promise<StationResult>>(); // A stop requested twice is fetched once.
      return Promise.all(stations.map((s) => {
        const result = asked.get(s.id) ?? stopDepartures(s, options, ctx);
        asked.set(s.id, result);
        return result;
      }));
    },
  };
}

async function stopDepartures(station: Station, options: DataMallOptions, ctx: ProviderContext): Promise<StationResult> {
  const stationId = station.id;
  const code = /^sgbus:(\d{5})$/.exec(stationId)?.[1];
  if (!code) return { stationId, status: "error", error: "unknown_station" };

  const reply = await dataMallGet(ENDPOINT, { BusStopCode: code }, options, ctx);
  if (!reply) return { stationId, status: "error", error: "upstream_unavailable" };

  // An unreadable reply must not look like a stop without buses.
  const bad = (): StationResult => {
    report(options, "bad_payload", ENDPOINT);
    return { stationId, status: "error", error: "upstream_unavailable" };
  };
  const services = readServices(reply.body, code);
  if (!services) return bad();

  const departures: Departure[] = [];
  for (const [route, { buses }] of services.byRoute) {
    const twice = buses.some((bus) => visit(bus) > 1);
    for (const bus of buses) {
      const departure = toDeparture(route, bus, code, twice, ctx);
      if (departure) departures.push(departure);
    }
  }
  /** These may also have departures: some of their buses could be read and others not. */
  const missingRoutes = [...services.byRoute].filter(([, s]) => s.unreadable).map(([route]) => route);
  if (missingRoutes.length || services.unnamed) {
    const anyBus = [...services.byRoute.values()].some((s) => s.buses.length || !s.unreadable);
    if (!anyBus) return bad();
    report(options, "bad_payload", ENDPOINT);
  }
  departures.sort((a, b) => a.departsAt - b.departsAt);
  // With no bus left to show, "none" would be a guess if anything was skipped.
  const incomplete = services.unnamed > 0 || (missingRoutes.length > 0 && !departures.length);
  return { stationId, status: "ok", feedUpdatedAt: reply.fetchedAt, departures, ...(missingRoutes.length && { missingRoutes }), ...(incomplete && { incomplete: true }) };
}

interface Bus { departsAt: number; raw: Record<string, unknown> }
interface Services {
  byRoute: Map<string, { buses: Bus[]; unreadable: boolean }>;
  /** Entries without a usable service number: the list is then marked incomplete. */
  unnamed: number;
}

/** The longest service numbers have five characters. Anything much longer is not one. */
const MAX_SERVICE_NUMBER = 10;

/** LTA documents codes as text. Accept numbers too, since their meaning is plain. */
const asText = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");

/** Undefined when the reply is not a readable answer for this stop. */
function readServices(body: Record<string, unknown>, code: string): Services | undefined {
  if ("BusStopCode" in body && asText(body.BusStopCode).padStart(5, "0") !== code) return undefined;
  const services: Services = { byRoute: new Map(), unnamed: 0 };
  if (!("Services" in body)) {
    // Out of service hours LTA may leave the services out. With anything else in the reply it could be an error.
    const keys = Object.keys(body);
    return keys.length && keys.every((k) => k === "BusStopCode" || k === "odata.metadata") ? services : undefined;
  }
  if (!Array.isArray(body.Services)) return undefined;
  for (const service of body.Services as unknown[]) {
    const route = isRecord(service) ? asText(service.ServiceNo) : "";
    if (!isRecord(service) || !route || route.length > MAX_SERVICE_NUMBER) {
      services.unnamed++;
      continue;
    }
    // A service can be listed twice: put its buses together.
    const entry = services.byRoute.get(route) ?? { buses: [], unreadable: false };
    services.byRoute.set(route, entry);
    if (service.NextBus === undefined) entry.unreadable = true;
    for (const raw of [service.NextBus, service.NextBus2, service.NextBus3]) {
      if (isNoBus(raw)) continue;
      const departsAt = isRecord(raw) ? parseSgTime(raw.EstimatedArrival) : undefined;
      if (isRecord(raw) && departsAt !== undefined) entry.buses.push({ departsAt, raw });
      else entry.unreadable = true;
    }
  }
  return services;
}

/** LTA fills unused places with blanks. An object with other fields but no arrival time is not one of these. */
function isNoBus(raw: unknown): boolean {
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return true;
  if (!isRecord(raw)) return false;
  if (!Object.keys(raw).length) return true;
  return raw.EstimatedArrival === null || (typeof raw.EstimatedArrival === "string" && !raw.EstimatedArrival.trim());
}

const visit = (bus: Bus) => Number(bus.raw.VisitNumber) || 1;

function toDeparture(route: string, bus: Bus, stopCode: string, twice: boolean, ctx: ProviderContext): Departure | undefined {
  const { departsAt, raw } = bus;
  if (departsAt < ctx.now - DUE_GRACE_SECONDS) return undefined;

  const origin = String(raw.OriginCode ?? "");
  const end = String(raw.DestinationCode ?? "");
  const loop = end !== "" && origin === end;
  // The trip ends here, so nobody can board. A loop starts here on its first visit and ends on its second.
  if (end === stopCode && (!loop || visit(bus) > 1)) return undefined;
  // Some services pass a stop twice, and only this tells a bus going out from one coming back.
  const pass = twice ? `${loop ? "Loop, " : ""}${visit(bus) > 1 ? "2nd" : "1st"} visit to this stop` : loop ? "Loop" : undefined;

  // 1 means estimated from the bus's position. Anything else is the operator's timetable.
  const live = Number(raw.Monitored) === 1;
  // An untracked bus has no reading, yet LTA's samples still say "SEA", so its load is left out.
  const load = live ? LOAD.get(raw.Load) : undefined;
  return {
    route,
    destination: end ? (ctx.stationName(`sgbus:${end}`) ?? `Stop ${end}`) : "Destination not given",
    ...(pass && { direction: pass }),
    departsAt,
    ...(load && { load }),
    source: live ? "live" : "scheduled",
  };
}
