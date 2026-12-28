/**
 * FIXTURE DATA. Invented trains for development and tests only.
 * The build fails if any file under src/dev/ reaches a production bundle (see vite.config.ts).
 */
import type { Departure, Station } from "@train-time/shared";
import type { DepartureSource } from "../sources.ts";

const ENDS: Record<string, [string, string]> = {
  "1": ["Van Cortlandt Park-242 St", "South Ferry"],
  "2": ["Wakefield-241 St", "Flatbush Av"],
  "3": ["Harlem-148 St", "New Lots Av"],
  "7": ["34 St-Hudson Yards", "Flushing-Main St"],
  N: ["Astoria-Ditmars Blvd", "Coney Island"],
  Q: ["96 St", "Coney Island-Stillwell Av"],
  R: ["Forest Hills-71 Av", "Bay Ridge-95 St"],
  W: ["Astoria-Ditmars Blvd", "Whitehall St"],
};

export function fixtureSource(now: () => number = () => Math.floor(Date.now() / 1000)): DepartureSource {
  return {
    async departures(stations: readonly Station[]) {
      const at = now();
      return {
        generatedAt: at,
        results: stations.map((station) => ({
          stationId: station.id,
          status: "ok" as const,
          feedUpdatedAt: at,
          departures: station.routes.flatMap((route, i) =>
            [0, 1, 2, 3].map((n): Departure => {
              const uptown = n % 2 === 0;
              return {
                route,
                destination: (ENDS[route] ?? ["Northern terminal", "Southern terminal"])[uptown ? 0 : 1],
                direction: uptown ? "Uptown" : "Downtown",
                departsAt: at + 45 + i * 70 + n * 190,
                source: "live",
              };
            }),
          ),
        })),
      };
    },
  };
}
