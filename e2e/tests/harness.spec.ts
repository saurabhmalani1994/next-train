/** Tests of the test tools, on a small page of their own. They run without packages/web. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PLACES } from "../support/places.ts";
import { Site } from "../support/site.ts";
import { expect, leaks, test } from "../support/test.ts";
import { CORS, Upstreams, down, hangs } from "../support/upstreams.ts";

const FEED = "https://feed.test/";

function page(dir: string, script: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), `<!doctype html><p id="out"></p><script src="./app.js"></script>`);
  writeFileSync(join(dir, "app.js"), `const say = (t) => (document.getElementById("out").textContent = t);\n${script}`);
  return dir;
}
const LOCATE = `navigator.geolocation.getCurrentPosition(
  (p) => say(p.coords.latitude + "," + p.coords.longitude), (e) => say("error " + e.code));`;
const ASK = `fetch("${FEED}x").then((r) => r.text(), () => "failed").then(say);`;

test("location: given and moved", async ({ openPhone }, info) => {
  const phone = await openPhone({ dir: page(info.outputPath("a"), LOCATE), place: PLACES.timesSq });
  await expect(phone.page.locator("#out")).toHaveText("40.7553,-73.9873");
  expect(await phone.locationReads()).toBe(1);
  await phone.move(PLACES.newarkPenn);
  await phone.page.reload();
  await expect(phone.page.locator("#out")).toHaveText("40.7347,-74.1644");
});

for (const [location, text] of [["denied", "error 1 denied"], ["unasked", "error 1 prompt"]] as const) {
  test(`location: ${location}`, async ({ openPhone }, info) => {
    const script = `navigator.geolocation.getCurrentPosition(() => say("ok"), async (e) =>
      say("error " + e.code + " " + (await navigator.permissions.query({ name: "geolocation" })).state));`;
    const phone = await openPhone({ dir: page(info.outputPath("a"), script), location });
    await expect(phone.page.locator("#out")).toHaveText(text);
  });
}

test("location: silent", async ({ openPhone }, info) => {
  const phone = await openPhone({ dir: page(info.outputPath("a"), LOCATE), place: PLACES.timesSq, location: "silent" });
  await phone.page.waitForTimeout(300);
  await expect(phone.page.locator("#out")).toHaveText("");
  expect(await phone.locationReads()).toBe(1);
});

test("the page's clock starts where told and keeps running", async ({ openPhone }, info) => {
  const phone = await openPhone({ dir: page(info.outputPath("a"), ""), time: new Date("2026-12-24T12:00:00Z") });
  const now = () => phone.page.evaluate(() => Date.now());
  const first = await now();
  expect(Math.abs(first - Date.parse("2026-12-24T12:00:00Z"))).toBeLessThan(20_000);
  await phone.page.waitForTimeout(50);
  expect(await now()).toBeGreaterThan(first);
  await phone.context.clock.fastForward("10:00");
  expect((await now()) - first).toBeGreaterThanOrEqual(600_000);
});

test("a stand-in answers the browser, and the browser enforces its CORS headers", async ({ openPhone, upstreams }, info) => {
  upstreams.on(FEED, () => new Response("hello", { headers: CORS }));
  const phone = await openPhone({ dir: page(info.outputPath("a"), ASK) });
  await expect(phone.page.locator("#out")).toHaveText("hello");
  upstreams.on(FEED, () => new Response("hello"));
  await phone.page.reload();
  await expect(phone.page.locator("#out")).toHaveText("failed");
  upstreams.on(FEED, down);
  await phone.page.reload();
  await expect(phone.page.locator("#out")).toHaveText("failed");
});

test("the browser asks before sending its own headers, and takes no for an answer", async ({ openPhone, upstreams }, info) => {
  const script = `fetch("${FEED}x", { headers: { "x-test": "1" } }).then((r) => r.text(), () => "failed").then(say);`;
  upstreams.on(FEED, () => new Response("hello", { headers: CORS }));
  const phone = await openPhone({ dir: page(info.outputPath("a"), script) });
  await expect(phone.page.locator("#out")).toHaveText("failed");
  expect(upstreams.seen.filter((s) => s.url.startsWith(FEED)).map((s) => s.method)).toEqual(["OPTIONS"]);
  upstreams.on(FEED, () => new Response("hello", { headers: { ...CORS, "access-control-allow-headers": "x-test" } }));
  await phone.page.reload();
  await expect(phone.page.locator("#out")).toHaveText("hello");
});

test("the browser keeps files for as long as the server says", async ({ openPhone, upstreams }, info) => {
  const phone = await openPhone({ dir: page(info.outputPath("one"), `say("one")`) });
  phone.site.deploy(page(info.outputPath("two"), `say("two")`));
  await phone.page.evaluate(() => (location.href = "./?again"));
  await expect(phone.page.locator("#out")).toHaveText("one");
  expect(upstreams.asked(`${phone.site.url}app.js`)).toHaveLength(1);
});

test("offline cuts off the stand-ins too", async ({ openPhone, upstreams }, info) => {
  upstreams.on(FEED, () => new Response("hello", { headers: CORS }));
  const phone = await openPhone({ dir: page(info.outputPath("a"), `window.ask = () => ${ASK}`) });
  await phone.offline();
  await phone.page.evaluate("ask()");
  await expect(phone.page.locator("#out")).toHaveText("failed");
  await phone.offline(false);
  await phone.page.evaluate("ask()");
  await expect(phone.page.locator("#out")).toHaveText("hello");
});

test("Worker code in this process answers the browser and uses the same stand-ins", async ({ openPhone, upstreams }, info) => {
  upstreams.on("https://upstream.test/", () => Response.json({ trains: 3 }));
  upstreams.on(FEED, async (request) => {
    const { trains } = (await (await upstreams.fetch("https://upstream.test/feed")).json()) as { trains: number };
    return new Response(`${trains} for ${request.headers.get("origin")}`, { headers: CORS });
  });
  const phone = await openPhone({ dir: page(info.outputPath("a"), ASK) });
  await expect(phone.page.locator("#out")).toHaveText(`3 for ${phone.site.origin}`);
  expect(upstreams.asked(FEED)).toHaveLength(1);
  expect(upstreams.seen.filter((s) => s.from === "worker").map((s) => s.url)).toEqual(["https://upstream.test/feed"]);
});

test("with the clock set, a page still knows what it has loaded", async ({ openPhone }, info) => {
  const script = `fetch("./index.html").then((r) => r.text()).then(() => say(performance.getEntriesByType("resource").filter((e) => e.name.endsWith("index.html")).length + " at " + new Date().getUTCFullYear()));`;
  const phone = await openPhone({ dir: page(info.outputPath("a"), script), time: new Date("2031-01-01T12:00:00Z") });
  await expect(phone.page.locator("#out")).toHaveText("1 at 2031");
});

test("in-process fetch: down, hanging and unknown servers", async () => {
  const upstreams = new Upstreams();
  upstreams.on("https://a.test/", down);
  upstreams.on("https://b.test/", hangs);
  await expect(upstreams.fetch("https://a.test/")).rejects.toThrow("fetch failed");
  await expect(upstreams.fetch("https://b.test/", { signal: AbortSignal.timeout(50) })).rejects.toThrow(/timeout/i);
  expect(upstreams.unexpected).toEqual([]);
  await expect(upstreams.fetch("https://c.test/")).rejects.toThrow("fetch failed");
  expect(upstreams.unexpected).toEqual(["https://c.test/"]);
});

test("notices coordinates in what is sent, and not lookalikes", () => {
  const { timesSq, cityHallSingapore } = PLACES;
  for (const text of ["?lat=40.7553", "?at=40.75%2C-73.98", '{"lon":-73.9873}', "40.7551", "40.76", "-73.99", "lat=40755300", "407553000", btoa("40.7553,-73.9873"), btoa('{"lat":40.7553}'), encodeURIComponent(btoa("at 40.7553")), "40 45.318", "?at=40%C2%B045.3", "4045.318,N", "40°45'19\"", "lon=-73,59.238"]) {
    expect(leaks(text, timesSq), text).toBe(true);
  }
  expect(leaks("lat=1.2931", cityHallSingapore)).toBe(true);
  for (const text of ["?stations=subway:127", "chrome/140.75.1", "v1.29.3", "?t=1798407553", "?clock=1798407553123", "BusStopCode=12931", "40.8", "140.76", "40 45", "at 4:40:45", "14045.318"]) {
    expect(leaks(text, timesSq), text).toBe(false);
    expect(leaks(text, cityHallSingapore), text).toBe(false);
  }
});

test.describe("must fail", () => {
  test.fail();
  const at = PLACES.timesSq;
  const fails = (name: string, script: string, done = "done") =>
    test(name, async ({ openPhone, upstreams }, info) => {
      upstreams.on(FEED, () => new Response("ok", { headers: CORS }));
      const phone = await openPhone({ dir: page(info.outputPath("a"), script), place: at });
      // Reached, so the failure is the one at the end of the test and not a time limit.
      await phone.page.locator("#out", { hasText: done }).waitFor({ timeout: 3000 }).catch(() => test.fixme());
    });
  const located = (use: string) => `navigator.geolocation.getCurrentPosition(async ({ coords: { latitude: lat, longitude: lon } }) => { await ${use}; say("done"); });`;

  fails("when a request has no stand-in", `fetch("https://nobody.test/").catch(() => say("done"));`);
  fails("when a WebSocket opens", `new WebSocket("wss://nobody.test/").onerror = () => say("done");`);
  fails("when the location is sent in an address", located(`fetch("${FEED}?lat=" + lat)`));
  fails("when the location is sent to the app's own site", located(`fetch("./index.html?at=" + lon)`));
  fails("when the location is sent in a body", located(`fetch("${FEED}", { method: "POST", body: JSON.stringify({ lat }) })`));
  fails("when the location is sent rounded", located(`fetch("${FEED}?lat=" + lat.toFixed(2))`));
  fails("when the location is sent in base64", located(`fetch("${FEED}?q=" + btoa(lat + "," + lon))`));
  fails("when the page throws", `say("done"); setTimeout(() => { throw new Error("broken"); });`);
  fails("when a promise is rejected and nobody handles it", `say("done"); Promise.reject(new Error("broken"));`);
  fails("when the page throws after the test has seen all it wants", `say("done"); setTimeout(() => { throw new Error("broken"); }, 60);`);
  fails("when the page logs an error", `say("done"); console.error("broken");`);
  fails("when a file is missing", `fetch("./nothing.json").then(() => say("done"));`);
  fails("when another tab throws", `if (opener) { setTimeout(() => { throw new Error("broken"); }); opener.say("done"); } else { window.say = say; open("./index.html?2"); }`);
  fails("when the content security policy stops something", `const m = document.createElement("meta"); m.httpEquiv = "Content-Security-Policy"; m.content = "connect-src 'none'"; document.head.append(m); fetch("${FEED}").catch(() => say("done"));`);

  test("when the location is sent after moving", async ({ openPhone, upstreams }, info) => {
    upstreams.on(FEED, () => new Response("ok", { headers: CORS }));
    const phone = await openPhone({ dir: page(info.outputPath("a"), located(`fetch("${FEED}?lat=" + lat)`)) });
    await phone.move(PLACES.trenton);
    await phone.page.reload();
    await phone.page.locator("#out", { hasText: "done" }).waitFor({ timeout: 3000 }).catch(() => test.fixme());
  });
  test("when the service worker throws", async ({ openPhone }, info) => {
    const dir = page(info.outputPath("a"), `navigator.serviceWorker.register("./sw.js").then(() => navigator.serviceWorker.ready).then(() => setTimeout(() => say("done"), 300));`);
    writeFileSync(join(dir, "sw.js"), `self.onactivate = () => { setTimeout(() => { throw new Error("broken"); }); };`);
    const phone = await openPhone({ dir });
    await phone.page.locator("#out", { hasText: "done" }).waitFor({ timeout: 3000 }).catch(() => test.fixme());
  });
});

test("the site serves one folder under the repository's path, and can publish a new version", async ({}, info) => {
  const one = page(info.outputPath("one"), "1");
  const two = page(info.outputPath("two"), "2");
  writeFileSync(info.outputPath("secret.txt"), "outside");
  const site = new Site("https://rider.github.test/Train-time-app/", one, { files: new Map([["saved.json", Buffer.from("saved")]]) });
  const get = (url: string, headers = {}) => site.answer(new Request(url, { headers }));
  expect((await get(site.url)).status).toBe(200);
  expect((await get(site.url.slice(0, -1))).status).toBe(301);
  expect((await get(`${site.origin}/`)).status).toBe(404);
  expect((await get(`${site.url}..%2Fsecret.txt`)).status).toBe(404);
  expect(await (await get(`${site.url}saved.json`)).text()).toBe("saved");
  const before = await get(`${site.url}app.js`);
  expect(before.headers.get("cache-control")).toBe("max-age=600");
  expect((await get(`${site.url}app.js`, { "if-none-match": before.headers.get("etag")! })).status).toBe(304);
  site.deploy(two);
  expect(await (await get(`${site.url}app.js`)).text()).toContain("\n2");
});
