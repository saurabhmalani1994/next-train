/**
 * Copies the web app into the Android project. Usage: sync.mjs [web build folder]
 * WORKER_URL and SITE_URL must be the addresses the web app was built with, or empty.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkedSite } from "./site.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
/** The page's address inside the app: capacitor.config.json's scheme and hostname. */
const ORIGIN = "https://localhost";

/** All code is in the APK, and data comes from there and the Worker only, and newer timetables from the published site. */
export function policy(workerUrl, siteUrl) {
  const data = ["'self'"];
  if (workerUrl) {
    const { protocol, origin } = new URL(workerUrl);
    if (protocol !== "https:") throw new Error("WORKER_URL must start with https://");
    data.push(origin);
  }
  // With its folder: other sites can share the host.
  if (siteUrl) data.push(`${checkedSite(siteUrl)}/`);
  return (
    `default-src 'none'; script-src ${ORIGIN}/shell.js ${ORIGIN}/assets/; style-src 'self' 'unsafe-inline'; ` +
    `img-src 'self' data:; font-src 'self'; connect-src ${data.join(" ")}; manifest-src 'self'; ` +
    `base-uri 'none'; form-action 'none'`
  );
}

export function preparePage(html, workerUrl, siteUrl) {
  if (!/<head>/i.test(html)) throw new Error("the page has no <head>");
  // First, because a policy only covers what comes after it.
  return html.replace(
    /<head>/i,
    `$&\n    <meta http-equiv="Content-Security-Policy" content="${policy(workerUrl, siteUrl)}" />\n    <script src="./shell.js"></script>`,
  );
}

/** The real build, or the placeholder only while packages/web does not exist. */
export function chooseSource(packages) {
  const web = join(packages, "web");
  if (!existsSync(join(web, "package.json"))) return join(packages, "android/web/placeholder");
  if (!existsSync(join(web, "dist/index.html"))) throw new Error("packages/web is not built. Run: npm run build -w @train-time/web");
  return join(web, "dist");
}

export function sync(source, assets, workerUrl, siteUrl) {
  const target = join(assets, "public");
  rmSync(assets, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true });
  // The files are already on the phone. A service worker would only serve old ones after an update.
  rmSync(join(target, "sw.js"), { force: true });
  // For apps that are installed already. This one has the same in small files.
  for (const file of readdirSync(target, { recursive: true }).filter((f) => /(^|[/\\])whole\.json$/.test(f))) rmSync(join(target, file));
  for (const file of readdirSync(target, { recursive: true }).filter((f) => /\.html?$/i.test(f))) {
    writeFileSync(join(target, file), preparePage(readFileSync(join(target, file), "utf8"), workerUrl, siteUrl));
  }
  for (const file of ["shell.js", "update.html"]) cpSync(join(here, "web", file), join(target, file));
  // Read by the page of credits.
  cpSync(join(here, "web/LICENSE"), join(target, "android/LICENSE"));
  cpSync(join(here, "capacitor.config.json"), join(assets, "capacitor.config.json"));
  writeFileSync(join(assets, "capacitor.plugins.json"), "[]\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = process.argv[2] ? resolve(process.argv[2]) : chooseSource(dirname(resolve(here)));
  sync(source, join(here, "app/src/main/assets"), process.env.WORKER_URL, process.env.SITE_URL);
  console.log(`Copied ${source}`);
}
