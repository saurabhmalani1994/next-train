/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Base URL of the Cloudflare Worker, e.g. https://train-time.example.workers.dev */
  readonly VITE_WORKER_URL?: string;
  /** The published site, for the Android app only: where it looks for newer timetables. No final slash. */
  readonly VITE_SITE_URL?: string;
  readonly VITE_HAS_MUNI?: string;
  readonly VITE_HAS_NJT?: string;
  readonly VITE_SG_BUILT?: string;
  /** Development only: show invented subway trains instead of the live feeds. */
  readonly VITE_SAMPLE_DATA?: string;
}
