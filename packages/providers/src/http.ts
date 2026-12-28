const TIMEOUT_MS = 8_000;

/**
 * Fetches and reads one upstream response; rejects on a bad status or a timeout.
 * `fetch` is a plain argument because browsers and Workers throw "Illegal invocation"
 * when it is called as a method of another object, as in `ctx.fetch(url)`.
 */
export async function getOk<T>(fetch: typeof globalThis.fetch, url: string, read: (response: Response) => Promise<T>): Promise<T> {
  // Not AbortSignal.timeout, which cannot be cancelled: a timer that runs on would keep the Worker's shared object active.
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(new DOMException("timeout", "TimeoutError")), TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: limit.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await read(response);
  } finally {
    clearTimeout(timer);
  }
}
