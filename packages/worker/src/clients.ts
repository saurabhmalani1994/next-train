/** Counts requests per client address in this running instance. Nothing is stored or logged. */
export function createClientLimiter(max: number, now: () => number, seconds = 60): (client: string) => boolean {
  const counts = new Map<string, number>();
  let windowStart = -Infinity;
  return (client) => {
    if (now() - windowStart >= seconds) {
      windowStart = now();
      counts.clear();
    }
    const count = (counts.get(client) ?? 0) + 1;
    counts.set(client, count);
    return count <= max;
  };
}

/** Remembers refusals until they end, so that a client which goes on asking costs nothing more. Each name's end is in Unix seconds. */
export function createRefusals(now: () => number, most = 10_000) {
  const ends = new Map<string, number>();
  return {
    /** Whole seconds that are left, or 0. */
    left: (name: string) => Math.max(0, Math.ceil((ends.get(name) ?? 0) - now())),
    add(name: string, seconds: number) {
      if (ends.size >= most) for (const [key, end] of ends) if (end <= now()) ends.delete(key);
      if (ends.size < most) ends.set(name, now() + seconds);
    },
  };
}

/** Stricter, where riders share a key: a home or company can hold many /64 networks, but seldom more than one /48. Takes a clientKey. */
export const networkKey = (client: string) => (client.includes(".") ? client : client.split(":").slice(0, 3).join(":"));

/** One home or phone usually holds a whole IPv6 /64, so its many addresses count as one client. */
export function clientKey(address: string): string {
  if (!address.includes(":") || address.includes(".")) return address;
  const [head = "", tail] = address.split("::");
  const left = head.split(":").filter(Boolean);
  const right = (tail ?? "").split(":").filter(Boolean);
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill("0"), ...right].slice(0, 4).join(":").toLowerCase();
}
