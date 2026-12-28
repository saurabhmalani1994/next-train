import type { LineInfo, Provider, ProviderContext, StationResult } from "@train-time/shared";
import { dataMallGet, isRecord, parseSgTime, report, type DataMallOptions } from "./datamall.ts";
import { readRailAlerts, type RailAlerts } from "./rail-alerts.ts";
import { LINES, railStation, type RailLine, type RailStation } from "./rail-network.ts";

/** Crowding is published in 10-minute windows. A window that ended longer ago than this is not shown. */
const CROWD_MAX_AGE_SECONDS = 20 * 60;
/** Crowding is extra: a slow reply must not hold back the alerts. */
export const CROWD_TIMEOUT_MS = 2500;

type Crowding = NonNullable<LineInfo["crowding"]>;
/** "NA" and blank are valid and mean that there is no reading. */
const CROWD = new Map<unknown, Crowding | undefined>([["l", "low"], ["m", "moderate"], ["h", "high"], ["na", undefined], ["", undefined]]);

/**
 * MRT and LRT: lines, disruption alerts and crowding. LTA publishes no regular live arrival times
 * (see README), so results are "info" and never contain departures.
 * One call for alerts, plus one per line at the requested stations: at most 12.
 */
export function createSgRailProvider(options: DataMallOptions): Provider {
  return {
    system: "sgrail",
    async departures(stations, ctx) {
      const known = stations.map((s) => railStation(s.id));
      if (!known.some(Boolean)) {
        return stations.map((s) => ({ stationId: s.id, status: "error", error: "unknown_station" }));
      }
      const crowdLines = [...new Set(known.flatMap((s) => s?.feedCodes.map((c) => c.crowdLine) ?? []))];
      const [alertReply, ...replies] = await Promise.all([
        fetchAlerts(options, ctx),
        ...crowdLines.map((line) => fetchCrowding(line, options, ctx)),
      ]);
      const crowding = new Map(crowdLines.map((line, i) => [line, replies[i]]));

      return stations.map(({ id: stationId }, i): StationResult => {
        const station = known[i];
        if (!station) return { stationId, status: "error", error: "unknown_station" };
        const lines = station.lines.map((line) => lineInfo(station, line, alertReply?.alerts, crowding));
        if (alertReply) return { stationId, status: "info", updatedAt: alertReply.fetchedAt, lines };
        // Only crowding answered: say that disruptions are unknown, so this is not read as normal service.
        // Count this station's own lines, not those of others in the same request.
        const answered = station.feedCodes.flatMap((c) => crowding.get(c.crowdLine)?.fetchedAt ?? []);
        return answered.length
          ? { stationId, status: "info", updatedAt: Math.min(...answered), lines, alertsUnavailable: true }
          : { stationId, status: "error", error: "upstream_unavailable" };
      });
    },
  };
}

type CrowdByLine = ReadonlyMap<string, CrowdReply | undefined>;

function lineInfo(station: RailStation, line: RailLine, alerts: RailAlerts | undefined, crowding: CrowdByLine): LineInfo {
  const crowd = station.feedCodes.filter((c) => c.line === line)
    .map((c) => crowding.get(c.crowdLine)?.levels.get(c.code)).find(Boolean);
  const { color, textColor } = LINES[line];
  return { route: line, color, textColor, ...alerts?.forLine(line), ...(crowd && { crowding: crowd }) };
}

interface CrowdReply { fetchedAt: number; levels: Map<string, Crowding> }

/** Undefined when the call failed or nothing in the reply can be read. */
async function fetchCrowding(line: string, options: DataMallOptions, ctx: ProviderContext): Promise<CrowdReply | undefined> {
  const reply = await dataMallGet("PCDRealTime", { TrainLine: line }, options, ctx, CROWD_TIMEOUT_MS);
  if (!reply) return undefined;
  const rows: unknown[] | undefined = Array.isArray(reply.body.value) ? reply.body.value : undefined;
  const levels = new Map<string, Crowding>();
  let unreadable = 0;
  for (const row of rows ?? []) {
    const level = isRecord(row) && typeof row.CrowdLevel === "string" ? row.CrowdLevel.trim().toLowerCase() : undefined;
    const end = isRecord(row) ? parseSgTime(row.EndTime) : undefined;
    if (!isRecord(row) || typeof row.Station !== "string" || !CROWD.has(level) || end === undefined) {
      unreadable++;
      continue;
    }
    const crowd = CROWD.get(level);
    if (crowd && end >= ctx.now - CROWD_MAX_AGE_SECONDS) levels.set(row.Station, crowd);
  }
  if (!rows || unreadable) report(options, "bad_payload", "PCDRealTime");
  if (!rows || (rows.length > 0 && unreadable === rows.length)) return undefined;
  return { fetchedAt: reply.fetchedAt, levels };
}

interface AlertReply { fetchedAt: number; alerts: RailAlerts }

async function fetchAlerts(options: DataMallOptions, ctx: ProviderContext): Promise<AlertReply | undefined> {
  const reply = await dataMallGet("TrainServiceAlerts", {}, options, ctx);
  if (!reply) return undefined;
  const alerts = readRailAlerts(reply.body.value, ctx.now);
  if (!alerts || alerts.unclear) report(options, "bad_payload", "TrainServiceAlerts");
  if (alerts?.unknownBusNotices) report(options, "unknown_bus_notice", "TrainServiceAlerts", alerts.unknownBusNotices);
  return alerts && { fetchedAt: reply.fetchedAt, alerts };
}
