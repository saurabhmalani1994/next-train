/**
 * Every server the app can meet, on one real HTTPS server on this computer. The browser resolves each
 * host name to it (see gateway.ts), so CORS checks, preflights, the HTTP cache, the offline mode and the
 * service worker are the browser's own.
 *
 *   upstreams.on("https://api-endpoint.mta.info/", () => new Response(feedBytes, { headers: CORS }));
 *   const worker = createApp({ fetch: upstreams.fetch, now });     // the real Worker, in this process,
 *   upstreams.on(WORKER, (request) => worker(request, env));      // fetching from the same stand-ins
 *
 * Anything without a stand-in fails and is listed in `unexpected`, which fails the test.
 */
export const CORS = { "access-control-allow-origin": "*" };

export type Responder = (request: Request) => Response | Promise<Response>;

/** Seen by the browser as a dropped connection. */
export class NetworkFailure extends Error {}
export const down: Responder = () => {
  throw new NetworkFailure("down");
};
export const hangs: Responder = () => new Promise<never>(() => {});

export interface Seen {
  from: "browser" | "worker";
  method: string;
  url: string;
  /** Everything sent, for checking what leaves the phone. */
  sent: string;
}

export class Upstreams {
  /** Every request, those to the app's own site included. */
  readonly seen: Seen[] = [];
  readonly unexpected: string[] = [];
  /** Requests of the browser that are being answered. */
  open = 0;
  /** Set by Phone.offline(): nothing gets through, whoever asks. */
  offline = false;
  /** The time at every server. The phone's clock may differ. */
  now: () => Date = () => new Date();
  readonly #responders = new Map<string, Responder>();

  /** The longest matching prefix wins; setting one again replaces it. */
  on(urlPrefix: string, responder: Responder): void {
    this.#responders.set(urlPrefix, responder);
  }

  /** What the browser asked for under this prefix, without preflights. */
  asked(urlPrefix: string): string[] {
    return this.seen.filter((s) => s.from === "browser" && s.method !== "OPTIONS" && s.url.startsWith(urlPrefix)).map((s) => s.url);
  }
  /** What reached this address, from the browser or from the Worker for it. */
  reached(urlPrefix: string): string[] {
    return this.seen.filter((s) => s.method !== "OPTIONS" && s.url.startsWith(urlPrefix)).map((s) => s.url);
  }

  #find(url: string): Responder {
    const prefix = [...this.#responders.keys()].filter((p) => url.startsWith(p)).sort((a, b) => b.length - a.length)[0];
    if (prefix !== undefined) return this.#responders.get(prefix)!;
    this.unexpected.push(url);
    return down;
  }

  /** A request from the browser. Rejects with NetworkFailure when the connection should drop. */
  async answer(request: Request, body: string): Promise<Response> {
    this.seen.push({ from: "browser", method: request.method, url: request.url, sent: [request.url, JSON.stringify([...request.headers]), body].join("\n") });
    if (this.offline) return down(request);
    this.open++;
    try {
      return await this.#find(request.url)(request);
    } catch (error) {
      if (!(error instanceof NetworkFailure)) this.unexpected.push(`${request.url}: ${error}`);
      throw new NetworkFailure();
    } finally {
      this.open--;
    }
  }

  /** For code that runs in the test process, such as the Worker. */
  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    this.seen.push({ from: "worker", method: request.method, url: request.url, sent: request.url });
    const answer = Promise.resolve().then(() => this.#find(request.url)(request));
    const aborted = new Promise<never>((_, reject) => {
      const stop = () => reject(request.signal.reason);
      if (request.signal.aborted) stop();
      else request.signal.addEventListener("abort", stop, { once: true });
    });
    aborted.catch(() => {});
    try {
      return await Promise.race([answer, aborted]);
    } catch (error) {
      throw error instanceof NetworkFailure ? new TypeError("fetch failed") : error;
    }
  };
}
