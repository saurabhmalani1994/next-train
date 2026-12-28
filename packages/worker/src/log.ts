import type { System } from "@train-time/shared";

/** Receives the system and what went wrong, and nothing else. */
export type Log = (entry: { system: System | "board"; status: number | string }) => void;

export const warn: Log = (entry) => console.warn(JSON.stringify(entry));

/** Passes on each kind of failure at most once a minute, as an outage or a flood of requests must not flood the log. */
export function createReport(log: Log, now: () => number) {
  const reported = new Map<string, number>();
  return (system: System | "board", status: number | string) => {
    const kind = `${system} ${status}`;
    if (now() - (reported.get(kind) ?? -Infinity) < 60) return;
    reported.set(kind, now());
    log({ system, status });
  };
}
