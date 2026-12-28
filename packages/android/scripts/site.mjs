/**
 * The published site, where the installed app looks for newer timetables. Usage: SITE_URL=https://... site.mjs
 * Without an address it only says what that means. With one, the site must answer as the app needs it to: the address
 * is fixed in every installed app, so a wrong one could only be corrected with a new version.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The app's own address, which the site must allow to read its files. */
const ORIGIN = "https://localhost";

export function checkedSite(url) {
  if (!/^https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(url) || /\n/.test(url)) {
    throw new Error("SITE_URL must look like https://name.github.io/train-time, without a final slash");
  }
  return url;
}

/** What is wrong with the site, if anything. */
export async function siteProblem(url, get = fetch) {
  const address = `${checkedSite(url)}/bayarea/bart/whole.json`;
  let response;
  try {
    response = await get(address, { headers: { origin: ORIGIN }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    return `${address} does not answer: ${error.message}`;
  }
  if (response.status >= 300 && response.status < 400) return `${address} leads to another address, which the app does not follow. Use the final one`;
  if (!response.ok) return `${address} answers with ${response.status}. Publish the web app first`;
  const allowed = response.headers.get("access-control-allow-origin");
  if (allowed !== "*" && allowed !== ORIGIN) return `${address} does not allow the app to read it (Access-Control-Allow-Origin is ${allowed})`;
  try {
    if ((await response.json()).system === "bart") return undefined;
  } catch {
    /* said below */
  }
  return `${address} is not a timetable`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [error, warning] = process.env.GITHUB_ACTIONS ? ["::error::", "::warning::"] : ["FAIL ", "WARNING "];
  const url = process.env.SITE_URL;
  if (!url) console.log(`${warning}SITE_URL is not set: this app will never fetch newer timetables, only a new version of the app brings them.`);
  else {
    const problem = await Promise.resolve().then(() => siteProblem(url)).catch((e) => e.message);
    if (!problem && !new URL(url).pathname.slice(1)) console.log(`${warning}SITE_URL has no folder, so the app's page may read data from anywhere on that host, not only from this site. That is right only if the host has nothing else on it.`);
    console.log(problem ? `${error}${problem}.` : `The app will look for newer timetables at ${url}.`);
    if (problem) process.exitCode = 1;
  }
}
