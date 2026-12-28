/**
 * Runs `work` with a signal that aborts after `ms`, or with `outer`. The timer ends with the work. AbortSignal.timeout cannot be cancelled, and a
 * timer that runs on could keep the Worker's shared object active, whose hours are limited.
 */
export async function withLimit<T>(ms: number, work: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(new DOMException(`Took longer than ${ms} ms`, "TimeoutError")), ms);
  try {
    return await work(outer ? AbortSignal.any([limit.signal, outer]) : limit.signal);
  } finally {
    clearTimeout(timer);
  }
}
