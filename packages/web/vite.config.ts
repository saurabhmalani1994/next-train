import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import type { StationsFile } from "@train-time/shared";
import { builtNjtProblem } from "../data/src/built.ts";
import { appFiles } from "./scripts/whole.ts";

const root = fileURLToPath(new URL(".", import.meta.url));

/** Fails any build that would include invented departures. */
export function noFixtures(): Plugin {
  return {
    name: "no-fixtures",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk") continue;
        const bad = Object.keys(file.modules).find((id) => /[/\\](src[/\\]dev|test)[/\\]/.test(id));
        if (bad) this.error(`fixture code must not ship: ${bad}`);
      }
    },
  };
}

export interface NewYorkData {
  /** The station list to ship: with NJ Transit if it is built, else the committed one. */
  stations: string;
  /** NJ Transit's timetable folder, only with a list that names its stations. */
  timetable?: string;
  /** Why NJ Transit is left out. */
  missing?: string;
}

/**
 * NJ Transit is never committed: `npm run build:njt -w @train-time/data` makes it, with a list of all systems.
 * A set that is incomplete, mixed, over or older than the committed stations counts as not built.
 */
export function newYorkData(data = join(root, "../data"), now = Date.now()): NewYorkData {
  // NJ_TRANSIT=off publishes without NJ Transit, whatever has been built here: no timetable, stations or mention of it.
  if (process.env.NJ_TRANSIT === "off") return { stations: join(data, "dist-data/stations.json") };
  const problem = builtNjtProblem(data, now);
  if (problem) {
    return { stations: join(data, "dist-data/stations.json"), missing: `The NJ Transit data cannot be used: ${problem}. Run: npm run build:njt -w @train-time/data` };
  }
  return { stations: join(data, "dist-built/stations.json"), timetable: join(data, "dist-built/njt") };
}

const newYork = newYorkData();

/** Each region's station list, built by another package. A region whose list is absent is not shipped. */
export const STATION_FILES: Record<string, string> = {
  "stations.json": newYork.stations,
  "stations-sg.json": join(root, "../singapore/data/stations-sg.json"),
};

/** The day the Singapore station list was built, which its licence asks to be named. */
const sgBuilt = (): string => {
  const path = STATION_FILES["stations-sg.json"]!;
  return existsSync(path) ? String((JSON.parse(readFileSync(path, "utf8")) as { generatedAt?: string }).generatedAt ?? "") : "";
};

/** Every file under a folder. */
const list = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name)) : [join(dir, e.name)]));

const bayArea = join(root, "../bayarea");
/** Muni's files are built when the site is published and never committed, so a build may not have them. */
const BAY_AREA: Record<string, string> = {
  bart: join(bayArea, "data/bart"),
  caltrain: join(bayArea, "data/caltrain"),
  muni: join(bayArea, "dist-data/muni"),
};

/** Data and notices from other packages, by the name they are served under. */
function extraFiles({ stations, timetable }: NewYorkData): Map<string, string> {
  const files = new Map(Object.entries({ ...STATION_FILES, "stations.json": stations }));
  if (timetable) for (const path of list(timetable)) files.set(`njt/${relative(timetable, path).replaceAll("\\", "/")}`, path);
  for (const [system, dir] of Object.entries(BAY_AREA)) {
    if (!existsSync(dir)) continue;
    for (const path of list(dir)) {
      const name = relative(dir, path).replaceAll("\\", "/");
      // The agency's notice goes with its data, under a name that the site and the Android app both carry.
      if (name !== "stats.json") files.set(`bayarea/${system}/${name === "NOTICE.md" ? "LICENSE" : name}`, path);
    }
  }
  return files;
}

/** For each timetable, the two files that the Android app fetches. */
function filesForApp(files: Map<string, string>): Map<string, string> {
  const read = (name: string): unknown => JSON.parse(readFileSync(files.get(name)!, "utf8"));
  return new Map(
    [...files.keys()].filter((name) => name.endsWith("/index.json")).flatMap((name) => {
      const folder = name.slice(0, -"index.json".length);
      const list = read(folder === "njt/" ? "stations.json" : `${folder}stations.json`) as StationsFile;
      return Object.entries(appFiles(folder.split("/").at(-2)!, (file) => read(folder + file), list.stations)).map(([file, text]) => [folder + file, text] as const);
    }),
  );
}

/** The timetable folders that have files in this build. */
const timetableFolders = (): string[] => [
  ...new Set([...extraFiles(newYork).keys()].filter((name) => name.endsWith("/index.json")).map((name) => `./${name.slice(0, -"index.json".length)}`)),
];

/**
 * Serves the station lists in development and copies them into a build. A build for publishing sets REQUIRE_NJT=1
 * and fails without NJ Transit; local and test builds only warn.
 */
export function stationFiles(data = newYork, required = process.env.REQUIRE_NJT === "1"): Plugin {
  return {
    name: "station-files",
    configureServer(server) {
      if (data.missing) server.config.logger.warn(`NJ Transit is left out. ${data.missing}`);
      const files = extraFiles(data);
      server.middlewares.use((request, response, next) => {
        const path = files.get(request.url?.split("?")[0]?.slice(1) ?? "");
        if (!path || !existsSync(path)) return next();
        if (path.endsWith(".json")) response.setHeader("content-type", "application/json");
        response.end(readFileSync(path));
      });
    },
    generateBundle() {
      if (data.missing) {
        if (required) this.error(`This build needs NJ Transit (REQUIRE_NJT=1). ${data.missing}`);
        this.warn(`WARNING: NJ Transit is left out of this build. ${data.missing}`);
      }
      for (const [fileName, path] of extraFiles(data)) {
        if (existsSync(path)) this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
        else this.warn(`${fileName} is missing`);
      }
      for (const [fileName, source] of filesForApp(extraFiles(data))) this.emitFile({ type: "asset", fileName, source });
    },
  };
}

/**
 * The subway reader names its feeds by the MTA's addresses, which the relay turns into its own requests.
 * The built app carries a stand-in name instead, so it holds no address of the MTA's servers to call.
 */
export function noMtaAddress(): Plugin {
  return {
    name: "no-mta-address",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").includes("/providers/src/")) return;
      return { code: code.replaceAll("api-endpoint.mta.info", "subway-feeds.invalid").replaceAll("mtagtfsfeeds", "nyct"), map: null };
    },
  };
}

/** Scripts and styles from the app only; data only from the app and the Worker, and in the Android app from the published site. */
export function securityPolicy(): Plugin {
  let worker: string | undefined;
  let site: string | undefined;
  return {
    name: "content-security-policy",
    apply: "build",
    configResolved(config) {
      worker = config.env.VITE_WORKER_URL;
      site = config.env.VITE_SITE_URL;
    },
    transformIndexHtml() {
      const connect = ["'self'", worker && new URL(worker).origin, site && `${site}/`].filter(Boolean).join(" ");
      const content = `default-src 'self'; connect-src ${connect}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'`;
      return [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content }, injectTo: "head-prepend" }];
    },
  };
}

/** Writes sw.js listing this build's files; its version changes whenever any of them does. */
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const hash = createHash("sha256");
      const files: string[] = [];
      for (const [name, file] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        // Station lists are kept per region as they are used, not all up front.
        if (name in STATION_FILES || name.startsWith("njt/") || name.startsWith("bayarea/")) continue;
        files.push(`./${name}`);
        hash.update(name).update(file.type === "chunk" ? file.code : file.source);
      }
      const publicDir = join(root, "public");
      for (const path of list(publicDir).sort()) {
        const name = relative(publicDir, path).replaceAll("\\", "/");
        files.push(`./${name}`);
        hash.update(name).update(readFileSync(path));
      }
      const template = readFileSync(join(root, "src/sw.js"), "utf8");
      hash.update(template);
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: template
          .replace("__VERSION__", hash.digest("hex").slice(0, 12))
          .replace("__FILES__", JSON.stringify(files))
          .replace("__FOLDERS__", JSON.stringify(timetableFolders())),
      });
    },
  };
}

export default defineConfig({
  root,
  // Relative paths: works on a GitHub Pages sub-path and inside Capacitor.
  base: "./",
  define: {
    "import.meta.env.VITE_HAS_MUNI": JSON.stringify(existsSync(BAY_AREA.muni!) ? "1" : ""),
    "import.meta.env.VITE_HAS_NJT": JSON.stringify(newYork.timetable ? "1" : ""),
    "import.meta.env.VITE_SG_BUILT": JSON.stringify(sgBuilt()),
  },
  plugins: [noFixtures(), noMtaAddress(), stationFiles(), securityPolicy(), serviceWorker()],
  build: { target: "es2022", modulePreload: false },
});
