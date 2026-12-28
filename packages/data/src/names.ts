const KEEP_UPPER = new Set(["NJ", "NY", "MSU"]);

/** NJ Transit publishes names in capitals: "NEWARK PENN STATION" -> "Newark Penn Station". */
export function titleCase(name: string): string {
  return name
    .replace(/\s*\[RR\]$/i, "")
    .replace(/\s+-(?=\S)/g, " - ")
    .replace(/[A-Za-z0-9]+/g, (w) => (KEEP_UPPER.has(w.toUpperCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .trim();
}
