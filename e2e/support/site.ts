/** The app's own server, which behaves like GitHub Pages for a project site. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml",
  ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};

export class Site {
  /** Paths asked for and not found. A correct build has none. */
  readonly missing: string[] = [];
  readonly origin: string;
  readonly url: string;
  readonly #base: string;
  #dir: string;
  /** Files served instead of those in the build, by path. */
  files: ReadonlyMap<string, Buffer>;
  /** For a slow connection: called with each file's path, which is answered when the promise is kept. */
  before: (name: string) => Promise<void> | undefined | void = () => {};
  /** The server's clock, for its Date header. The app corrects a wrong phone clock with it. */
  now: () => Date;

  /** `address` ends with a slash and may hold a folder, such as https://rider.github.test/Train-time-app/ */
  constructor(address: string, dir: string, options: { now?: () => Date; files?: ReadonlyMap<string, Buffer> } = {}) {
    const { origin, pathname } = new URL(address);
    this.origin = origin;
    this.url = address;
    this.#base = pathname;
    this.#dir = dir;
    this.now = options.now ?? (() => new Date());
    this.files = options.files ?? new Map();
  }

  /** Publishes another build at the same address. */
  deploy(dir: string): void {
    this.#dir = dir;
  }

  readonly answer = async (request: Request): Promise<Response> => {
    const date = { date: this.now().toUTCString() };
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path === this.#base.slice(0, -1)) return new Response(null, { status: 301, headers: { ...date, location: this.#base } });
    if (path.startsWith(this.#base)) {
      const name = path.slice(this.#base.length) || "index.html";
      await this.before(name);
      const file = normalize(join(this.#dir, name));
      const body = this.files.get(name) ?? (file.startsWith(normalize(this.#dir) + sep) ? await readFile(file).catch(() => undefined) : undefined);
      if (body) {
        const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
        // Pages lets browsers reuse files for ten minutes, which is how updates go wrong.
        const headers = { ...date, "content-type": TYPES[extname(name)] ?? "application/octet-stream", "cache-control": "max-age=600", etag };
        return request.headers.get("if-none-match") === etag ? new Response(null, { status: 304, headers }) : new Response(new Uint8Array(body), { headers });
      }
    }
    if (path !== "/favicon.ico") this.missing.push(path);
    return new Response("Not found", { status: 404, headers: { ...date, "content-type": "text/html" } });
  };
}
