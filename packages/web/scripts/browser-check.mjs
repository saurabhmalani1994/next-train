// Runs the app in the preinstalled Chromium with a mocked location, checks layout and offline
// behaviour, and writes phone-size screenshots. Usage: npm run browser-check [-- <output folder>]
import { existsSync } from "node:fs";
import { packFeeds } from "../../providers/src/relay.ts";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const shots = resolve(process.argv[2] ?? join(tmpdir(), "train-time-shots"));
mkdirSync(shots, { recursive: true });
const TIMES_SQ = { latitude: 40.7553, longitude: -73.9873, accuracy: 12 };
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const browser = await chromium.launch();

async function open(url, { scheme = "light", width = 390, geolocation = TIMES_SQ, granted = true, ...rest } = {}) {
  const context = await browser.newContext({
    viewport: { width, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: scheme,
    geolocation, permissions: granted ? ["geolocation"] : [], ...rest,
  });
  // Headless Chromium reports "not asked yet" as denied, so say "prompt" as a phone would.
  if (!granted) await context.addInitScript(() => {
    navigator.permissions.query = async () => ({ state: "prompt" });
  });
  // No check may reach a real feed; scenarios add their own answers on top.
  await context.route((url) => url.hostname !== "localhost", (route) => route.abort());
  // Scenarios with a fixed clock must not be corrected to the real time.
  await context.route("**/manifest.webmanifest?clock=*", (route) => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  return { context, page, errors };
}

async function layout(page, label) {
  const { overflow, small } = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    small: [...document.querySelectorAll("button, input")]
      .filter((e) => e.getBoundingClientRect().height < 47.5 || e.getBoundingClientRect().width < 47.5)
      .map((e) => e.textContent),
  }));
  check(overflow <= 0, `${label}: no sideways scroll (${overflow}px)`);
  check(small.length === 0, `${label}: touch targets at least 48px ${small.join()}`);
  const bar = await page.evaluate(() => document.querySelector(".bar")?.getBoundingClientRect().height ?? 0);
  check(bar <= (label.includes("double") ? 240 : 130), `${label}: bottom bar stays one row (${Math.round(bar)}px)`);
}

const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) });

// 1. Development server, with sample subway data.
process.env.VITE_SAMPLE_DATA = "1";
const dev = await createServer({ root, server: { port: 5183, strictPort: true }, logLevel: "error" });
await dev.listen();
const devUrl = "http://localhost:5183/";
for (const scheme of ["light", "dark"]) {
  const { context, page, errors } = await open(devUrl, { scheme });
  await page.locator(".current .row").first().waitFor();
  check((await page.locator("h1").textContent()).replace(/\s/g, " ") === "Times Sq-42 St", `${scheme}: nearest place shown without a tap`);
  await layout(page, scheme);
  await shot(page, `board-${scheme}`);
  await page.locator('[data-action="select"][data-id="path:33S"]').click();
  await shot(page, `not-connected-${scheme}`);
  await context.setOffline(true);
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.locator('[data-action="select"][data-id="subway:127"]').click();
  await page.locator(".band").getByText("You are offline").first().waitFor();
  await shot(page, `offline-${scheme}`);
  check(errors.length === 0, `${scheme}: no page errors ${errors.join()}`);
  await context.close();
}
{
  const { context, page } = await open(devUrl, { width: 320 });
  await page.locator(".current .row").first().waitFor();
  await layout(page, "320px");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await layout(page, "320px with double text");
  await shot(page, "board-320-large-text");
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(200);
  await shot(page, "board-320-large-text-scrolled");
  await page.addStyleTag({ content: "html { font-size: 300% }" });
  await layout(page, "320px with double text and more (300%)");
  await shot(page, "board-320-huge-text");
  await context.close();
}
{
  const { context, page } = await open(devUrl, { granted: false });
  await page.getByRole("heading", { name: "The next train, nearest you." }).waitFor();
  await layout(page, "first run");
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addStyleTag({ content: "html { font-size: 300% }" });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(wide <= 0, `first run at 300%: no sideways scroll (${wide}px)`);
  await shot(page, "first-run-light");
  // Headless Chromium denies an ungranted request.
  await page.getByRole("button", { name: "Use my location" }).click();
  await page.locator(".meta").filter({ hasText: "Location is off" }).waitFor();
  await page.getByRole("searchbox").pressSequentially("times");
  check((await page.getByRole("searchbox").inputValue()) === "times", "typing keeps focus and text");
  await shot(page, "denied-search-light");
  await page.locator('[data-action="pick"]').first().click();
  await page.locator(".current .row").first().waitFor();
  check((await page.locator("h1").textContent()).replace(/\s/g, " ") === "Times Sq-42 St", "picking a station shows it");
  await context.close();
}
{
  const { context, page } = await open(devUrl, { scheme: "dark", geolocation: { latitude: 39.74, longitude: -104.99, accuracy: 20 } });
  await page.getByRole("heading", { name: "No stations near you" }).waitFor();
  await shot(page, "far-dark");
  await context.close();
}
// A long second line, such as a cancelled train's, stays clear of the large time beside it.
for (const width of [320, 344]) {
  const { context, page } = await open(devUrl, { width });
  await page.locator(".current .row").first().waitFor();
  const overlaps = await page.evaluate(() => {
    const row = document.querySelector(".current .row");
    row.querySelector(".when").outerHTML = '<div class="when clock"><span class="n">12:08</span><span class="u"> PM</span><span class="cap">scheduled</span></div>';
    row.querySelector(".txt .then")?.remove();
    // With the widest badge, a named line's, which leaves the least room.
    row.querySelector(".b").className = "b word";
    row.querySelector(".b").innerHTML = "<span>Yellow</span>";
    // And a destination of one short line, so that the second line stands level with the time.
    row.querySelector(".dest").textContent = "Dublin";
    row.querySelector(".txt").insertAdjacentHTML("beforeend", '<div class="then"><span><span class="nb">in 20 min,</span> <span class="nb">then Tue\u00a010:57\u00a0PM,</span> <span class="nb">11:48\u00a0AM cancelled</span></span></div>');
    const time = [...row.querySelectorAll(".when > *")].map((e) => e.getBoundingClientRect());
    const found = [];
    for (const nb of row.querySelectorAll(".then .nb")) {
      const range = document.createRange();
      range.selectNodeContents(nb);
      for (const a of range.getClientRects()) for (const b of time) if (a.right > b.left + 0.5 && a.left < b.right && a.bottom > b.top + 0.5 && a.top < b.bottom) found.push(nb.textContent);
    }
    return found;
  });
  check(overlaps.length === 0, `${width}px: the second line stays clear of the large time ${overlaps.join("; ")}`);
  await layout(page, `${width}px with a long second line`);
  await context.close();
}

await dev.close();

// 2. Production build with a mocked Worker: relative paths, offline shell, updates.
const out = mkdtempSync(join(tmpdir(), "tt-dist-"));
const site = "http://localhost:4183/";
// A separate process, so the dev server's NODE_ENV=development does not leak into the build.
const { NODE_ENV: _dev, VITE_SAMPLE_DATA: _sample, ...env } = process.env;
execFileSync("npx", ["vite", "build", "--logLevel", "error", "--outDir", out, "--emptyOutDir"], {
  cwd: root, stdio: "inherit", env: { ...env, VITE_WORKER_URL: "https://worker.test" },
});
const server = await preview({ root, logLevel: "error", build: { outDir: out }, preview: { port: 4183, strictPort: true } });
// A station that BART and Muni or Caltrain share, on the committed Bay Area data with no Worker answering.
for (const [name, at, width, scheme] of [["embarcadero", [37.7929, -122.3969], 390, "light"], ["millbrae", [37.5999, -122.38675], 320, "dark"]]) {
  const { context, page, errors } = await open("about:blank", { width, scheme, geolocation: { latitude: at[0], longitude: at[1], accuracy: 10 }, serviceWorkers: "block" });
  await context.route("https://worker.test/**", (route) => route.abort());
  await page.clock.install({ time: new Date("2026-12-28T17:00:00Z") });
  await page.goto(site);
  await page.locator(".current .row").first().waitFor();
  await layout(page, `${name} ${width}`);
  await page.screenshot({ path: join(shots, `bay-${name}-${width}-${scheme}.png`), fullPage: true });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await layout(page, `${name} ${width} at 200% text`);
  check(errors.length === 0, `${name}: no page errors ${errors.join()}`);
  await context.close();
}
// In one list, badges of one kind are as wide as each other and the names beside them start in one line;
// a badge has the same letter colour wherever it is.
for (const [name, at] of [["millbrae", [37.5999, -122.38675]], ["embarcadero", [37.7929, -122.3969]], ["newark", [40.7347, -74.1641]], ["times-square", [40.756, -73.9866]], ["orchard", [1.3044, 103.8318]]]) {
  for (const [width, text] of [[390, 100], [320, 100], [320, 200]]) {
    const { context, page } = await open("about:blank", { width, geolocation: { latitude: at[0], longitude: at[1], accuracy: 10 }, serviceWorkers: "block" });
    await context.route("https://worker.test/**", (route) => route.abort());
    await page.clock.install({ time: new Date("2026-12-28T17:00:00Z") });
    await page.goto(site);
    await page.locator(".current .row, .current .note").first().waitFor();
    check((await page.evaluate(() => history.scrollRestoration)) === "manual", `${name}: the app restores the scroll itself`);
    await page.evaluate((text) => (document.documentElement.style.fontSize = `${text}%`), text);
    const uneven = await page.evaluate(() => {
      const found = [];
      for (const board of document.querySelectorAll(".board")) {
        const rows = [...board.querySelectorAll(".row")].filter((r) => r.querySelector(".b"));
        const spread = (values) => (values.length ? Math.max(...values) - Math.min(...values) : 0);
        for (const kind of ["word", "tag:not(.word)", "plate", "circle", "bus", "pill:not(.word)"]) {
          const same = rows.filter((r) => r.querySelector(`.b.${kind}`));
          const widths = spread(same.map((r) => r.querySelector(".b").getBoundingClientRect().width));
          const starts = spread(same.map((r) => r.querySelector(".dest")?.getBoundingClientRect().left ?? 0));
          if (widths > 0.6 || starts > 0.6) found.push(`${kind}: widths differ by ${widths.toFixed(1)}, names by ${starts.toFixed(1)}`);
        }
      }
      const letters = new Map();
      for (const badge of document.querySelectorAll(".b[style]")) {
        const colour = badge.style.getPropertyValue("--c");
        letters.set(colour, (letters.get(colour) ?? new Set()).add(badge.style.getPropertyValue("--t")));
      }
      for (const [colour, used] of letters) if (used.size > 1) found.push(`${colour} has letters in ${[...used]}`);
      return found;
    });
    check(uneven.length === 0, `${name} ${width} at ${text}%: badges line up ${uneven.join("; ")}`);
    await context.close();
  }
}
// Data and credits, at the two widths the design is drawn at, and at 200% text.
for (const [width, scheme] of [[390, "light"], [320, "dark"]]) {
  const { context, page, errors } = await open(site, { width, scheme });
  await page.locator('[data-action="open-search"]').click();
  await page.locator('[data-action="open-credits"]').scrollIntoViewIfNeeded();
  await shot(page, `search-end-${width}-${scheme}`);
  await page.locator('[data-action="open-credits"]').click();
  await page.locator("h1", { hasText: "Data and credits" }).waitFor();
  await layout(page, `credits ${width}`);
  await page.screenshot({ path: join(shots, `credits-${width}-${scheme}.png`), fullPage: true });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await layout(page, `credits ${width} at 200% text`);
  await page.locator('[data-action="open-license"]').click();
  await page.getByText("SIL OPEN FONT LICENSE").first().waitFor();
  await layout(page, `font license ${width} at 200% text`);
  await page.locator('[data-action="close-search"]').click();
  await page.locator('[data-action="close-search"]').click();
  check((await page.locator("#station-search").count()) === 1, "credits: Back returns to the search");
  check(errors.length === 0, `credits: no page errors ${errors.join()}`);
  await context.close();
}
// Every theme, on a phone 320px wide, at 100% and 200% text: no name breaks inside a word, and old times are dashed.
for (const theme of ["new-york", "bay-area", "singapore"]) {
  const { context, page, errors } = await open(site, { width: 320, scheme: theme === "bay-area" ? "dark" : "light" });
  await page.evaluate((t) => localStorage.setItem("theme", t), theme);
  await page.reload();
  await page.locator(".current .sign h1").waitFor();
  check((await page.evaluate(() => document.documentElement.getAttribute("data-theme"))) === (theme === "new-york" ? null : theme), `${theme}: the chosen theme is up after a restart`);
  for (const size of [100, 200]) {
    await page.evaluate((s) => (document.documentElement.style.fontSize = `${s}%`), size);
    await page.evaluate(() => document.fonts.ready);
    await layout(page, `${theme} 320px at ${size}% double`);
    const split = await page.evaluate(() => [...document.querySelectorAll(".sign h1, .sign h2")].flatMap((heading) => {
      const found = [];
      const walk = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) for (const word of node.textContent.matchAll(/[^ \-/]+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) found.push(word[0]);
      }
      return found;
    }));
    check(split.length === 0, `${theme} ${size}%: no station name splits a word ${split.join()}`);
    await shot(page, `theme-${theme}-320-${size}`);
  }
  const dashed = await page.evaluate(() => {
    const sign = document.querySelector(".current .sign");
    sign.classList.add("old");
    return getComputedStyle(sign, "::before").backgroundImage.startsWith("repeating-linear-gradient");
  });
  check(dashed, `${theme}: the sign line is dashed for old times`);
  check(errors.length === 0, `${theme}: no page errors ${errors.join()}`);
  await context.close();
}
// Long names at very large text, in every theme: none breaks inside a word or sticks out of its sign.
for (const theme of ["new-york", "bay-area", "singapore"]) {
  for (const [name, geolocation] of [
    ["163 St-Amsterdam Av", { latitude: 40.836, longitude: -73.9399, accuracy: 10 }],
    ["Dyckman", { latitude: 40.8655, longitude: -73.9274, accuracy: 10 }],
    ["Sembawang", { latitude: 1.44905, longitude: 103.82005, accuracy: 10 }],
  ]) {
    const { context, page, errors } = await open(site, { width: 320, geolocation });
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.reload();
    await page.locator(".current .sign h1").waitFor();
    for (const size of [200, 300]) {
      await page.evaluate((s) => {
        document.documentElement.style.fontSize = `${s}%`;
        window.dispatchEvent(new Event("resize"));
      }, size);
      await page.evaluate(() => document.fonts.ready);
      const bad = await page.evaluate(() => [...document.querySelectorAll(".sign h1, .sign h2 button > span")].flatMap((heading) => {
        const found = heading.scrollWidth > heading.clientWidth ? [`sticks out: ${heading.textContent}`] : [];
        const walk = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) for (const word of node.textContent.matchAll(/[^ \-/]+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) found.push(word[0]);
        }
        return found;
      }));
      check(bad.length === 0, `${theme} ${size}% near ${name}: names stay whole ${bad.join()}`);
    }
    check(errors.length === 0, `${theme} near ${name}: no page errors ${errors.join()}`);
    await context.close();
  }
  // The first screen's second button has a frame in the new themes: black on New York's is as designed.
  const { context, page } = await open(site, { granted: false });
  await page.evaluate((t) => localStorage.setItem("theme", t), theme);
  await page.reload();
  const frame = await page.locator(".first .btn.line").evaluate((button) => getComputedStyle(button).boxShadow);
  check(theme === "new-york" ? frame === "none" : frame.includes("255, 255, 255") && frame.includes("1px"), `${theme}: first screen's second button ${frame}`);
  await context.close();
}
// A Singapore nearby card for a station is tapped all along its name, not only on the letters.
for (const size of [100, 200]) {
  const { context, page } = await open(site, { geolocation: { latitude: 1.29941, longitude: 103.8455, accuracy: 10 } });
  await page.locator(".current .sign").waitFor();
  await page.evaluate((s) => (document.documentElement.style.fontSize = `${s}%`), size);
  const gaps = await page.evaluate(() => [...document.querySelectorAll(".sign.small[data-system=sgrail]")].map((sign) => {
    const style = getComputedStyle(sign);
    const right = sign.getBoundingClientRect().right - parseFloat(style.paddingRight);
    return Math.round(right - sign.querySelector("h2 button").getBoundingClientRect().right);
  }));
  check(gaps.length > 0 && gaps.every((gap) => Math.abs(gap) <= 1), `Singapore ${size}%: nearby station cards take a tap to the right edge ${gaps.join()}`);
  await context.close();
}
{
  const { context, page, errors } = await open(site, { geolocation: { latitude: 40.7492, longitude: -73.9883, accuracy: 10 } });
  let workerUp = true;
  const requested = [];
  await context.route("https://worker.test/**", (route) => {
    requested.push(route.request().url());
    // The subway relay is down in this part: PATH must carry on.
    if (!workerUp || route.request().url().includes("/subway-feeds")) return route.abort();
    const now = Math.floor(Date.now() / 1000);
    const ids = new URL(route.request().url()).searchParams.get("stations").split(",");
    return route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: {
        generatedAt: now,
        results: ids.map((id) => ({
          stationId: id, status: "ok", feedUpdatedAt: now,
          departures: [
            { route: "HOB-33", color: "4D92FB", destination: "Hoboken", direction: "To New Jersey", departsAt: now + 400, source: "live" },
            { route: "JSQ-33", color: "F0AB43", destination: "Journal Square", direction: "To New Jersey", departsAt: now + 900, source: "scheduled" },
          ],
        })),
      },
    });
  });
  await page.reload();
  // The nearest station here is Herald Sq, whose feeds are blocked; PATH is one tap away.
  const path = page.locator('[data-action="select"][data-id="path:33S"]');
  await page.locator(".band").getByText("Subway times are not available").waitFor();
  check(true, "production: a blocked subway feed leaves PATH working");
  await path.click();
  await page.locator(".current .row").first().waitFor();
  check(true, "production: PATH times come from the Worker");
  check(requested.every((u) => !/40\.7|-73\.9/.test(u)), "production: no coordinates in Worker requests");
  await shot(page, "production-path-light");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForFunction(async () => !!(await caches.match("./stations.json")));
  const cached = () => page.evaluate(async () => {
    const names = await caches.keys();
    const urls = [];
    for (const n of names) urls.push(...(await (await caches.open(n)).keys()).map((r) => r.url));
    return { names, urls };
  });
  const before = await cached();
  check(before.urls.some((u) => u.endsWith("stations.json")), "production: stations.json is cached");
  check(!before.urls.some((u) => u.includes("departures") || u.includes("worker.test")), "production: departures are not cached");

  workerUp = false;
  await context.setOffline(true);
  await page.reload();
  await page.locator(".band").getByText("You are offline").first().waitFor();
  await path.click();
  await page.locator(".band").getByText("Old times").waitFor();
  check(!(await page.locator(".current .sign").textContent()).includes("Live"), "production: offline reopen marks saved times old");
  await shot(page, "production-offline-reopen-light");

  workerUp = true;
  await context.setOffline(false);
  // Any change to sw.js is what a new deploy looks like to the browser.
  const sw = join(out, "sw.js");
  writeFileSync(sw, readFileSync(sw, "utf8").replace(/const VERSION = "\w+"/, 'const VERSION = "next"'));
  await page.reload();
  await page.locator("h1").waitFor();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await page.waitForTimeout(1500);
  const after = await cached();
  check(after.names.length === 2 && after.names.some((n) => n.endsWith(":next")) && after.names.some((n) => n.endsWith(":stations")), `production: update replaces the old cache (${after.names.join()})`);
  check(errors.length === 0, `production: no page errors ${errors.join()}`);
  await context.close();
}
// The real subway provider in the production build, fed made-up MTA samples at their capture time.
{
  const feeds = new URL("../../providers/test/fixtures/", import.meta.url);
  const { context, page, errors } = await open("about:blank", { serviceWorkers: "block" });
  await context.clock.install({ time: 1798407753 * 1000 });
  const mta = [];
  await context.route("https://api-endpoint.mta.info/**", (route) => (mta.push(route.request().url()), route.abort()));
  await context.route("https://worker.test/**", (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/v1/subway-feeds")) return route.abort();
    const at = 1798407753;
    const packed = packFeeds(at, url.searchParams.get("feeds").split(",").map((name) => {
      try {
        return { name, receivedAt: at * 1000, body: new Uint8Array(readFileSync(new URL(`nyct-${name}.pb`, feeds))) };
      } catch {
        return { name };
      }
    }));
    return route.fulfill({ body: Buffer.from(packed), headers: { "access-control-allow-origin": "*" } });
  });
  await page.goto(site);
  await page.locator(".current .row").first().waitFor();
  check((await page.locator("h1").textContent()).replace(/\s/g, " ") === "Times Sq-42 St", "production: real subway decoder shows Times Sq");
  check((await page.locator(".current .row").count()) > 5, `production: subway trains listed (${await page.locator(".current .row").count()})`);
  await layout(page, "production subway");
  await shot(page, "production-subway-light");
  check(mta.length === 0, "production subway: nothing is asked of the MTA itself");
  check(errors.length === 0, `production subway: no page errors ${errors.join()}`);
  await context.close();
}

// Long NJ Transit route codes on a narrow screen. NJ Transit is built at publishing, so a local build may not have it.
if (!existsSync(new URL("../dist/njt", import.meta.url))) console.log("skip NJ Transit: this build does not have it");
else {
  const { context, page } = await open("about:blank", { width: 320, geolocation: { latitude: 40.7347, longitude: -74.1643, accuracy: 10 }, serviceWorkers: "block" });
  // A weekday inside the shipped timetable.
  await context.clock.install({ time: new Date("2027-01-05T13:00:00Z") });
  await page.goto(site);
  await page.locator("h1").filter({ hasText: "Newark" }).waitFor();
  // PATH shares the spot and comes first; NJ Transit is the card below it.
  await page.locator('[data-action="select"][data-id="njt:107"]').first().click();
  await page.locator(".current .row").first().waitFor();
  check(await page.locator(".current .sign").getByText("delays and cancellations not known").isVisible(), "NJ Transit: timetable used when the Worker is unreachable");
  await layout(page, "Newark Penn, long route codes, 320px");
  await shot(page, "newark-320-light");
  // Android can enlarge the text alone, leaving every box sized in rem as it was.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.evaluate(() => {
    const sizes = [...document.querySelectorAll("#app *")].map((e) => [e, parseFloat(getComputedStyle(e).fontSize)]);
    for (const [element, size] of sizes) element.style.fontSize = `${size * 2}px`;
  });
  const clipped = await page.evaluate(() => [...document.querySelectorAll(".b")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
  check(clipped.length === 0, `text alone doubled: no line name is clipped ${clipped.join()}`);
  await shot(page, "newark-360-text-only");
  await context.close();
}

// Singapore, with the real station list and a mocked Worker.
for (const scheme of ["light", "dark"]) {
  const { context, page, errors } = await open("about:blank", { scheme, geolocation: { latitude: 1.3044, longitude: 103.8326, accuracy: 10 }, serviceWorkers: "block" });
  await context.route("https://worker.test/**", (route) => {
    const now = Math.floor(Date.now() / 1000);
    const ids = new URL(route.request().url()).searchParams.get("stations").split(",");
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { generatedAt: now, results: ids.map((id) => id.startsWith("sgrail:")
      ? { stationId: id, status: "info", updatedAt: now, lines: [
          { route: "NS", frequency: "Every 3 to 8 minutes", crowding: "moderate" },
          { route: "TE", alert: "Delays between Orchard and Stevens" },
        ] }
      : { stationId: id, status: "ok", feedUpdatedAt: now, departures: ["7", "14", "174"].flatMap((r, i) => [
          { route: r, destination: "Clementi Int", departsAt: now + 130 + i * 90, load: "seats", source: "live" },
          { route: r, destination: "Clementi Int", departsAt: now + 700 + i * 90, load: "limited", source: "live" },
        ]) }) } });
  });
  await page.goto(site);
  await page.locator(".current .row").first().waitFor();
  await layout(page, `Singapore bus stop ${scheme}`);
  await shot(page, `singapore-bus-${scheme}`);
  await page.locator('[data-action="select"][data-id^="sgrail:"]').first().click();
  await page.getByRole("heading", { name: "No train times for MRT and LRT" }).waitFor();
  check((await page.locator(".current .row:not(.info)").count()) === 0, `Singapore MRT ${scheme}: no departures shown`);
  await shot(page, `singapore-mrt-${scheme}`);
  check(errors.length === 0, `Singapore ${scheme}: no page errors ${errors.join()}`);
  await context.close();
}

await server.close();
await browser.close();
rmSync(out, { recursive: true, force: true });
console.log(`screenshots in ${shots}`);
if (failures.length) process.exit(1);
