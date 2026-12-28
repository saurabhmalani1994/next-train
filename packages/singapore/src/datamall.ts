import type { ProviderContext } from "@train-time/shared";

const BASE = "https://datamall2.mytransport.sg/ltaodataservice/";
/** The largest real replies are far below this. */
const MAX_REPLY_BYTES = 1_000_000;
export const TIMEOUT_MS = 8000;

/** Why a call failed. The contract only says "upstream_unavailable", so this goes to the operator's log. */
export type DataMallFailure = "missing_key" | "malformed_key" | "rejected_key" | "http" | "network" | "bad_payload" | "unknown_bus_notice";

export interface DataMallOptions {
  /** LTA DataMall AccountKey, from a Worker secret. Never put it in code or send it to the phone. */
  accountKey: string | undefined;
  /**
   * Called on each failure. Never receives the key. What it throws is ignored. `number` is the HTTP status, or for
   * "unknown_bus_notice" how many notices about buses are shown as train alerts because of a word that is not known.
   */
  onFailure?: (failure: DataMallFailure, endpoint: string, number?: number) => unknown;
}

export interface DataMallReply {
  body: Record<string, unknown>;
  /** Unix seconds: when LTA answered, from the Date header, so a cached reply keeps its real age. */
  fetchedAt: number;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Logging must never cost the rider a good result. */
export function report(options: DataMallOptions, failure: DataMallFailure, endpoint: string, number?: number): void {
  try {
    const result = options.onFailure?.(failure, endpoint, number);
    if (result instanceof Promise) result.catch(() => {});
  } catch { /* Ignored. */ }
}

/** Printable ASCII only. Anything else makes fetch throw an error that quotes the key. */
export const isUsableKey = (key: string) => /^[\x21-\x7e]+$/.test(key);

/** One GET. Resolves to undefined on any failure and never throws. */
export async function dataMallGet(
  endpoint: string, params: Record<string, string>, options: DataMallOptions, ctx: ProviderContext, timeoutMs = TIMEOUT_MS,
): Promise<DataMallReply | undefined> {
  const fail = (failure: DataMallFailure, status?: number) => report(options, failure, endpoint, status) as undefined;
  const key = options.accountKey?.trim();
  if (!key) return fail("missing_key");
  if (!isUsableKey(key)) return fail("malformed_key");

  const { fetch } = ctx; // Called bare: Workers and browsers reject fetch called as a method.
  let response: Response;
  let text: string | undefined;
  try {
    const query = new URLSearchParams(params).toString();
    response = await fetch(`${BASE}${endpoint}${query ? `?${query}` : ""}`, {
      headers: { AccountKey: key, accept: "application/json" },
      redirect: "manual", // Never forward the key to another host.
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401 || response.status === 403) return fail("rejected_key", response.status);
    if (!response.ok) return fail("http", response.status);
    text = await readCapped(response);
  } catch {
    return fail("network");
  }

  let body: unknown;
  try {
    body = text === undefined ? undefined : JSON.parse(text);
  } catch { /* Reported below. */ }
  if (!isRecord(body)) return fail("bad_payload", response.status);

  const date = Date.parse(response.headers.get("date") ?? "") / 1000;
  return { body, fetchedAt: Number.isFinite(date) ? Math.min(date, ctx.now) : ctx.now };
}

/** The reply as text, or undefined when it is too large. */
async function readCapped(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_REPLY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** "2026-11-19T07:08:09+08:00" to Unix seconds. A time without an offset is Singapore time. */
export function parseSgTime(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  // The usual form, with its offset. Skipping the pattern saves CPU on a cold start.
  if (value.length === 25 && value[10] === "T" && (value[19] === "+" || value[19] === "-") && value[22] === ":") {
    const usual = Date.parse(value);
    if (!Number.isNaN(usual)) return usual / 1000;
  }
  const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.\d+)?(Z|[+-]\d\d:\d\d)?$/.exec(value.trim());
  if (!m) return undefined;
  const ms = Date.parse(`${m[1]}T${m[2]}${m[3] ?? "+08:00"}`);
  return Number.isNaN(ms) ? undefined : ms / 1000;
}
