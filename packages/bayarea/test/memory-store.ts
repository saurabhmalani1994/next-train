import type { SharedStore } from "../src/shared-feed.ts";

/** A store like the Worker's, in memory. It counts per hour as the real one does. */
export function memoryStore(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial).filter(([, v]) => v !== undefined));
  const used = new Map<string, number>();
  const reserved: [string, string, number][] = [];
  const store: SharedStore & { data: typeof data; reserved: typeof reserved } = {
    data, reserved,
    get: async (key) => structuredClone(data.get(key)),
    async put(key, value) { data.set(key, structuredClone(value)); },
    async reserve(kind, period, max) {
      reserved.push([kind, period, max]);
      const n = used.get(`${kind} ${period}`) ?? 0;
      if (n >= max) return false;
      used.set(`${kind} ${period}`, n + 1);
      return true;
    },
  };
  return store;
}
