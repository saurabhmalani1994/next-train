/** Location behind a small interface so Capacitor can replace the browser one. */
export interface Fix {
  lat: number;
  lon: number;
  accuracyMeters: number;
}

/** "off": location is switched off for the whole phone. "stopped": the app left the screen; not a failure. */
export type LocationProblem = "denied" | "off" | "stopped" | "unavailable" | "timeout";

export class LocationError extends Error {
  kind: LocationProblem;
  constructor(kind: LocationProblem) {
    super(kind);
    this.name = "LocationError";
    this.kind = kind;
  }
}

export interface LocationSource {
  /** Whether asking now would show a system prompt. Must not itself prompt. */
  permission(): Promise<"granted" | "denied" | "prompt" | "unknown">;
  /** One reading. `fresh` forbids a cached position. Rejects with LocationError. */
  read(options: { fresh: boolean }): Promise<Fix>;
}

/** Guards against platforms that never call back (e.g. a prompt that is swiped away). */
const GIVE_UP_MS = 30_000;
/** A browser that never answers its own prompt. */
const PROMPT_GIVE_UP_MS = 300_000;

export function browserLocation(): LocationSource {
  return {
    async permission() {
      try {
        return (await navigator.permissions.query({ name: "geolocation" })).state;
      } catch {
        return "unknown";
      }
    },
    async read({ fresh }) {
      // While the permission prompt is open, the rider is deciding: that time does not count.
      let asking = false;
      try {
        asking = (await navigator.permissions.query({ name: "geolocation" })).state === "prompt";
      } catch {
        /* unknown */
      }
      return new Promise<Fix>((resolve, reject) => {
        if (!navigator.geolocation) return reject(new LocationError("unavailable"));
        let guard: ReturnType<typeof setTimeout>;
        const wait = (ms: number) => {
          clearTimeout(guard);
          guard = setTimeout(() => finish(new LocationError("timeout")), ms);
        };
        // The Android app says when its own permission prompt opens and closes.
        const prompt = (event: Event) => ((event as CustomEvent<{ open: boolean }>).detail.open ? clearTimeout(guard) : wait(GIVE_UP_MS));
        const finish = (result: Fix | LocationError) => {
          clearTimeout(guard);
          globalThis.window?.removeEventListener("traintime:prompt", prompt);
          if (result instanceof LocationError) reject(result);
          else resolve(result);
        };
        globalThis.window?.addEventListener("traintime:prompt", prompt);
        wait(asking ? PROMPT_GIVE_UP_MS : GIVE_UP_MS);
        navigator.geolocation.getCurrentPosition(
          ({ coords }) => finish({ lat: coords.latitude, lon: coords.longitude, accuracyMeters: coords.accuracy }),
          (error) => finish(new LocationError(problemOf(error))),
          { enableHighAccuracy: true, timeout: 12_000, maximumAge: fresh ? 0 : 30_000 },
        );
      });
    },
  };
}

/** The Android app adds `reason` to the standard code. */
function problemOf(error: { code: number; reason?: string }): LocationProblem {
  if (error.reason === "OFF") return "off";
  if (error.reason === "STOPPED") return "stopped";
  return error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable";
}
