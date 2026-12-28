/** Shared contract between data, worker and web. */
export type System = "subway" | "path" | "njt" | "sgbus" | "sgrail" | "bart" | "muni" | "caltrain";

/** Each region ships its own stations file, so a phone only loads the one it is in. */
export type Region = "nynj" | "singapore" | "bayarea";

export const SYSTEM_REGION: Record<System, Region> = {
  subway: "nynj", path: "nynj", njt: "nynj", sgbus: "singapore", sgrail: "singapore",
  bart: "bayarea", muni: "bayarea", caltrain: "bayarea",
};

/** Clock times are shown in the region's time zone. */
export const REGION_TIME_ZONE: Record<Region, string> = {
  nynj: "America/New_York", singapore: "Asia/Singapore", bayarea: "America/Los_Angeles",
};

/** Provider-prefixed so IDs never collide, e.g. "subway:127". */
export type StationId = `${System}:${string}`;

/** A rail station or a bus stop. */
export interface Station {
  id: StationId;
  system: System;
  name: string;
  lat: number;
  lon: number;
  /** Route short names normally serving the station. */
  routes: string[];
  /** Station codes as on its signs, such as "NS1" and "EW24", the first one first. Singapore's MRT and LRT only. */
  codes?: string[];
  /** Stations sharing a value are one connected place, such as Times Sq. From official data only. */
  complex?: string;
  /** Platform direction labels from official data, keyed by the subway's N and S stop suffix. */
  directions?: { N?: string; S?: string };
  /**
   * Labels for routes that run the other way round here, by route: at Marcy Av the M goes to Manhattan
   * from the N platform and the J from the S platform. A listed route uses only its own labels.
   */
  routeDirections?: Record<string, { N?: string; S?: string }>;
}

export interface StationsFile {
  version: 1;
  generatedAt: string;
  stations: Station[];
}

export interface Departure {
  /**
   * Only with ProviderContext.allFeeds, and only for a train from a feed older than the result's feedUpdatedAt:
   * the time of that feed, so that whoever keeps the train can tell its age.
   */
  dataAt?: number;
  route: string;
  /** Hex without '#'. */
  color?: string;
  textColor?: string;
  destination: string;
  /** e.g. "Uptown" or "To New York". */
  direction?: string;
  track?: string;
  /** Reported cancelled by the operator. Shown as cancelled, never counted as the next train. */
  cancelled?: true;
  /** Past its predicted time but, by the operator's data, not gone yet. Shown as delayed, never dropped. */
  overdue?: true;
  /** Unix seconds, including any delay. In the past when overdue. */
  departsAt: number;
  /** How full the vehicle is, when the operator reports it. */
  load?: "seats" | "standing" | "limited";
  /** "scheduled" means timetable only and must be labelled so in the UI. */
  source: "live" | "scheduled";
}

/** What is known about a line at a station whose operator publishes no arrival times. */
export interface LineInfo {
  route: string;
  color?: string;
  textColor?: string;
  /** Only from a citable source; leave out rather than guess. */
  frequency?: string;
  /** The operator's service message. Can hold several notices, one per line. */
  alert?: string;
  /** "recovered" when the message only says that service is back. Without it, treat the alert as a disruption. */
  alertStatus?: "disrupted" | "recovered";
  crowding?: "low" | "moderate" | "high";
}

/**
 * Departures are the next ones, not necessarily all: a timetable result has every train of the next two hours, then
 * at least the next three of each line and destination. Never call one the last train, and ask again rather than
 * reuse a result that is more than an hour old.
 */
export type StationResult =
  | { stationId: StationId; status: "ok"; feedUpdatedAt: number; departures: Departure[];
      /** Routes with data missing. They can still have some departures. The app must say the list is incomplete. */
      missingRoutes?: string[];
      /**
       * Only with ProviderContext.allFeeds: other routes that could not be looked for, as their feed failed or is too old.
       * If one was rerouted here, its trains are unknown. Riders need not be told.
       */
      uncheckedRoutes?: string[];
      /**
       * Trains may be missing and their route is unknown: something could not be read, or the operator runs trains
       * that are not in the data, such as event trains. The app must say so, and never "no trains".
       */
      incomplete?: true;
      /** Unix seconds. Set when the timetable ends soon: nothing is known after this, so do not say "no trains". */
      coveredUntil?: number }
  /** No arrival times exist for this station. Never show these as departures. */
  | { stationId: StationId; status: "info"; updatedAt: number; lines: LineInfo[];
      /** Disruption data could not be fetched. The app must not imply normal service. */
      alertsUnavailable?: boolean }
  /** "not_configured": this server has no access to the operator yet, for example no key. Not an outage: do not offer a retry. */
  | { stationId: StationId; status: "error"; error: "unknown_station" | "upstream_unavailable" | "not_configured" };

/** GET /v1/departures?stations=a,b : one result per requested station, in order. */
export interface DeparturesResponse {
  generatedAt: number;
  results: StationResult[];
}

export const MAX_STATIONS_PER_REQUEST = 6;

export interface ProviderContext {
  fetch: typeof fetch;
  /** Unix seconds. */
  now: number;
  /**
   * Also read the feeds of lines that do not normally stop here, to find rerouted trains. The app asks for this
   * in the background after showing the first result, passing a fetch that reuses what it already loaded.
   * A failure in these extra feeds is not reported in missingRoutes.
   */
  allFeeds?: boolean;
  /**
   * An anonymous name for whoever is asking, set only by the Worker for systems whose key has limits that all riders
   * share. For judging fairly which stations are in demand. Never an address, never logged or saved by a provider.
   */
  client?: string;
  /** Station display name, for turning a trip's last stop into a destination. */
  stationName(id: StationId): string | undefined;
}

/**
 * One result per station, in order. Never throws for upstream failures: returns an error result.
 * Implementations use web-standard APIs only, so they run in browsers and Workers.
 */
export interface Provider {
  system: System;
  departures(stations: readonly Station[], ctx: ProviderContext): Promise<StationResult[]>;
}
