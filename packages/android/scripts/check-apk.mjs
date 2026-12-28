/**
 * Checks what is really inside a built APK. Usage: check-apk.mjs <apk>. Needs aapt2 (AAPT2=path) and unzip.
 * NJ_TRANSIT and MUNI are "on" or "off": whether their data must be in the app, or must not.
 * VERSION_CODE and VERSION_NAME must be the ones it was built with, and WORKER_URL and SITE_URL the addresses or empty. Uses nothing outside this folder, so it can
 * run on a machine without the project's dependencies.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preparePage } from "./sync.mjs";

const repo = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const DOCUMENTS = ["network_security_config", "data_extraction_rules"];
/** Set by the Android tools. Android goes by the ID, so a familiar name with another ID is not ignored. */
const IGNORED = /^(compileSdkVersion\(0x01010572\)|compileSdkVersionCodename\(0x01010573\)|platformBuildVersion(Code|Name))$/;
/** Different in every build; compared with what the workflow asked for. */
const VERSION = { "versionCode(0x0101021b)": "VERSION_CODE", "versionName(0x0101021c)": "VERSION_NAME" };
/** Everything an APK of ours holds: one code file, no native libraries. */
const ALLOWED_FILES = [
  /^(AndroidManifest\.xml|classes\.dex|resources\.arsc)$/,
  /^res\/[^/]+(\/[^/]+)?\.(xml|png|webp)$/,
  /^assets\/(capacitor\.(config|plugins)\.json|native-bridge\.js|display-features\.js|dexopt\/baseline\.profm?)$/,
  /^assets\/public\/([\w.-]+\/)*([\w.-]+\.(html|js|css|woff2|png|svg|webmanifest)|LICENSE)$/,
  // Data. What the timetable folders must hold is checked below.
  /^assets\/public\/(stations(-sg)?|(njt|bayarea)\/[\w./-]+)\.json$/,
  /^META-INF\/androidx\/[\w./-]+\/LICENSE\.txt$/,
  // Kotlin's lists of which class to use, printed below. The names are shortened and differ between builds.
  /^META-INF\/services\/\w+$/,
  /^META-INF\/[\w./-]+\.(version|properties)$/,
  /^(kotlin\/[\w./]+\.kotlin_builtins|kotlin-tooling-metadata\.json|DebugProbesKt\.bin)$/,
];

/** Resource IDs change with every build, so they are shown by name. */
export function resourceNames(dump) {
  return new Map([...dump.matchAll(/resource (0x[0-9a-f]{8}) (\S+)/g)].map(([, id, name]) => [id, name]));
}

/** `aapt2 dump xmltree` output as one line per element, with every attribute. */
export function outline(tree, names = new Map()) {
  const lines = [];
  for (const line of tree.split("\n")) {
    const element = /^( *)E: (\S+)/.exec(line);
    const attribute = /^ *A: (?:http\S*:)?(\w+(?:\(0x[0-9a-f]+\))?)=(.*?)(?: \(Raw: .*\))?$/.exec(line);
    if (element) lines.push({ indent: element[1].length, text: element[2] });
    else if (attribute && !IGNORED.test(attribute[1])) {
      const value = attribute[2].replace(/^@(0x[0-9a-f]{8})$/, (ref, id) => `@${names.get(id) ?? ref}`);
      lines.at(-1).text += ` ${attribute[1]}=${value}`;
    }
  }
  // aapt2 indents by more than depth, so depth is counted.
  const open = [];
  return lines
    .map(({ indent, text }) => {
      while (open.length && open.at(-1) >= indent) open.pop();
      open.push(indent);
      return "  ".repeat(open.length - 1) + text;
    })
    .join("\n");
}

/** Every timetable folder must have its index and one file for each station, all from one build, and nothing else. */
function timetableProblems(paths, files, switches) {
  const unset = Object.entries(switches).filter(([, value]) => value !== "on" && value !== "off");
  if (unset.length) return unset.map(([name, value]) => `${name} must be "on" or "off", not ${JSON.stringify(value)}`);
  const read = (path) => {
    try {
      return JSON.parse(files.get(path));
    } catch {
      return undefined;
    }
  };
  // A row is a train at NJ Transit, and a pair of group and times in the Bay Area.
  const hasTrains = (file) => Object.values(file?.services ?? {}).flat().some((row) => !Array.isArray(row?.[1]) || row[1].length);
  const app = "assets/public/";
  const found = [];
  const expected = new Set();
  const timetable = (system, folder, list, others = []) => {
    const ids = (read(list)?.stations ?? []).filter((s) => s.system === system).map((s) => s.id.slice(system.length + 1));
    if (!ids.length) return found.push(`contains no stations of ${system}`);
    const index = `${folder}index.json`;
    const build = read(index)?.build;
    for (const path of [index, ...ids.map((id) => `${folder}stations/${id}.json`)]) {
      expected.add(path);
      if (!paths.includes(path)) found.push(`missing file ${path}`);
      else if (!build || read(path)?.build !== build) found.push(`${path} is not from the same build as the index`);
      else if (path !== index && !hasTrains(read(path))) found.push(`${path} has no trains`);
    }
    for (const path of others) {
      expected.add(path);
      if (!paths.includes(path)) found.push(`missing file ${path}`);
    }
  };

  const main = read(`${app}stations.json`)?.stations;
  if (!Array.isArray(main)) return ["contains no list of stations"];
  if (switches.NJ_TRANSIT === "on") timetable("njt", `${app}njt/`, `${app}stations.json`);
  else {
    const count = main.filter((s) => s.system === "njt").length;
    if (count) found.push(`NJ Transit is off, but stations.json has ${count} of its stations`);
  }
  for (const system of ["bart", "caltrain", ...(switches.MUNI === "on" ? ["muni"] : [])]) {
    const folder = `${app}bayarea/${system}/`;
    timetable(system, folder, `${folder}stations.json`, [`${folder}stations.json`, `${folder}LICENSE`]);
  }
  for (const path of paths) {
    if (/^assets\/public\/(njt|bayarea)\//.test(path) && !expected.has(path)) found.push(`unexpected file ${path}`);
  }
  return found;
}

/** `outlines` is the text to compare with expected-apk.txt, where ${timesServer} stands for `workerUrl`; `files` maps assets/ paths to contents. */
export function problems({ outlines, expected, badging, paths, versions, files, workerUrl, siteUrl, switches }) {
  const found = [];
  // Too high a number would make phones refuse every later update.
  for (const [attribute, name] of Object.entries(VERSION)) {
    const value = outlines.split("\n").find((l) => l.startsWith("manifest "))?.split(" ").find((a) => a.startsWith(`${attribute}=`));
    const got = value?.slice(attribute.length + 1).replace(/^"(.*)"$/, "$1");
    if (!versions[name] || got !== versions[name]) found.push(`${attribute} is ${got}, not ${versions[name]}`);
    if (value) outlines = outlines.replace(` ${value}`, "");
  }
  // Read by aapt2 itself, in case the manifest hides it from the comparison below.
  if (/^application-debuggable/m.test(badging)) found.push("the app is debuggable");
  for (const path of paths) if (!ALLOWED_FILES.some((allowed) => allowed.test(path))) found.push(`unexpected file ${path}`);
  for (const path of paths) if (path.split("/").includes("..")) found.push(`${path} points outside its folder`);
  const services = paths.filter((path) => path.startsWith("META-INF/services/"));
  if (services.length > 2) found.push(`${services.length} service lists, not at most 2`);
  for (const path of services) {
    if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*\n?$/.test(files.get(path) ?? "")) found.push(`${path} does not hold one class name`);
  }
  // Most libraries leave a file with their version. web/LICENSE names those that may be here.
  for (const path of paths) {
    if (/^META-INF\/[^/]+\.version$/.test(path) && !/^META-INF\/(androidx\.|kotlinx_coroutines_)/.test(path)) found.push(`web/LICENSE does not name the library of ${path}`);
  }
  if (new Set(paths).size !== paths.length) found.push("two files have the same name");
  const have = outlines.trim().split("\n");
  // As in the manifest: without a Worker the app must have no widget and nothing that runs on.
  const want = expected.replaceAll("${timesServer}", workerUrl ?? "").replaceAll("${hasTimesServer}", String(Boolean(workerUrl))).trim().split("\n");
  if (have.join("\n") !== want.join("\n")) {
    found.push("the manifest or its rules differ from scripts/expected-apk.txt");
    for (const line of have.filter((l) => !want.includes(l))) found.push(`  not expected: ${line.trim()}`);
    for (const line of want.filter((l) => !have.includes(l))) found.push(`  missing: ${line.trim()}`);
  }
  const same = {
    "assets/capacitor.config.json": repo("capacitor.config.json"),
    "assets/capacitor.plugins.json": "[]\n",
    "assets/public/shell.js": repo("web/shell.js"),
    "assets/public/update.html": repo("web/update.html"),
    "assets/public/android/LICENSE": repo("web/LICENSE"),
  };
  for (const [path, contents] of Object.entries(same)) {
    if (files.get(path) !== contents) found.push(`${path} is not the one in the repo`);
  }
  if (files.has("assets/public/sw.js")) found.push("contains a service worker");
  if (!files.has("assets/public/index.html")) found.push("contains no web app");
  found.push(...timetableProblems(paths, files, switches));
  if (siteUrl && ![...files].some(([path, text]) => /^assets\/public\/assets\/[^/]+\.js$/.test(path) && text.includes(siteUrl))) found.push(`the program does not look for timetables at ${siteUrl}`);
  // The policy must be exact, and nothing may come before it.
  const start = preparePage("<head>", workerUrl, siteUrl);
  for (const [path, page] of files) {
    if (!/\.html?$/i.test(path) || path in same) continue;
    const head = /^\s*<!doctype html>\s*<html[^>]*>\s*(?=<head>)/i.exec(page);
    if (!head || !page.startsWith(start, head[0].length)) found.push(`${path} does not start with the expected policy`);
  }
  return found;
}

export function inspect(apk) {
  const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const aapt = (...args) => run(process.env.AAPT2 ?? "aapt2", "dump", ...args, apk);
  const resources = aapt("resources");
  const names = resourceNames(resources);
  const tree = (path) => outline(aapt("xmltree", "--file", path), names);
  const documents = DOCUMENTS.map((name) => {
    // Release builds shorten file names. More than one file would mean a variant for some phones.
    const block = resources.split(/^ *(?=resource )/m).find((b) => b.split("\n")[0].endsWith(` xml/${name}`)) ?? "";
    const paths = [...block.matchAll(/\(file\) (\S+)/g)].map((m) => m[1]);
    return [`== ${name}`, ...paths.map(tree)].join("\n");
  });
  const files = new Map();
  const paths = run("unzip", "-Z1", apk).split("\n").filter((p) => p && !p.endsWith("/"));
  for (const path of paths) {
    if (/^assets\/.*\.(html?|js|json)$|^META-INF\/services\/|^assets\/public\/android\/LICENSE$/i.test(path)) files.set(path, run("unzip", "-p", apk, path));
  }
  return {
    outlines: ["== AndroidManifest", tree("AndroidManifest.xml"), ...documents].join("\n"),
    badging: aapt("badging"),
    paths,
    files,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const apk = process.argv[2];
  const contents = inspect(apk);
  console.log(contents.outlines);
  console.log(`files outside res/:\n  ${contents.paths.filter((p) => !p.startsWith("res/")).join("\n  ")}`);
  for (const [path, text] of contents.files) if (path.startsWith("META-INF/services/")) console.log(`${path}: ${text.trim()}`);
  console.log(`size: ${statSync(apk).size} bytes`);
  const { NJ_TRANSIT, MUNI } = process.env;
  const found = problems({ ...contents, switches: { NJ_TRANSIT, MUNI }, expected: repo("scripts/expected-apk.txt"), versions: process.env, workerUrl: process.env.WORKER_URL, siteUrl: process.env.SITE_URL });
  for (const problem of found) console.error(`PROBLEM: ${problem}`);
  if (found.length) process.exit(1);
  console.log("APK is as expected.");
}
