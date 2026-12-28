/** Runs the built web app with web/shell.js and a stand-in for Android, to test that the two fit together. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { policy, sync } from "../scripts/sync.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
/** WEB_DIST tests a build from elsewhere. */
const dist = resolve(process.env.WEB_DIST ?? join(here, "../web/dist"));
const built = existsSync(join(dist, "index.html"));
if (!built) {
  // The first form is shown on the summary page of a GitHub Actions run.
  console.log(process.env.GITHUB_ACTIONS ? "::warning::" : "WARNING: ", "SKIPPED: the wrapper was not tested with the web app, because packages/web is not built.");
}

/** Finds what packages/web has installed. */
const web = createRequire(join(dist, "index.html"));

/** Without a Worker address the app asks for no times at all, so this builds a copy that has one. */
function buildWithWorker(t) {
  const folder = mkdtempSync(join(tmpdir(), "train-time-web-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const vite = join(dirname(web.resolve("vite/package.json")), "bin/vite.js");
  execFileSync(process.execPath, [vite, "build", "--outDir", folder, "--emptyOutDir", "--logLevel", "error"], {
    cwd: dirname(dist),
    env: { ...process.env, VITE_WORKER_URL: "https://worker.example" },
  });
  return folder;
}

/** The app's files as they are in the APK. */
function packed(t) {
  const folder = mkdtempSync(join(tmpdir(), "train-time-app-"));
  t.after(() => rmSync(folder, { recursive: true }));
  sync(dist, folder);
  return join(folder, "public");
}

async function open(t, android, { from = packed(t), stored = {}, feeds = () => {} } = {}) {
  const { Window } = web("happy-dom");
  const window = new Window({
    url: "https://localhost/",
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
  });
  // Its timers would keep a failed test running for ever.
  t.after(() => window.happyDOM.close());
  for (const [key, value] of Object.entries(stored)) window.localStorage.setItem(key, value);
  const calls = [];
  const outside = new Set();
  window.Capacitor = {
    isNativePlatform: () => true,
    nativePromise: async (_plugin, method, options) => {
      calls.push({ method, ...options });
      return android[method]?.(options) ?? {};
    },
  };
  window.fetch = async (url) => {
    const path = new URL(url, "https://localhost/");
    const file = join(from, path.pathname);
    if (path.origin !== "https://localhost") {
      outside.add(path.origin);
      await feeds();
    }
    if (path.origin !== "https://localhost" || !existsSync(file)) throw new TypeError("offline");
    return new Response(readFileSync(file));
  };
  window.document.body.innerHTML = '<div id="app"></div>';
  window.eval(readFileSync(join(here, "web/shell.js"), "utf8"));
  const scripts = readdirSync(join(from, "assets")).filter((f) => f.endsWith(".js"));
  assert.equal(scripts.length, 1, "one script, which this test can run on its own");
  window.eval(`(async () => {${readFileSync(join(from, "assets", scripts[0]), "utf8")}\n})()`);
  const text = () => window.document.body.textContent;
  const until = async (what, condition) => {
    for (let i = 0; i < 200; i++) {
      if (condition()) return;
      await new Promise((done) => setTimeout(done, 50));
    }
    assert.fail(`waited in vain for ${what}. Calls: ${JSON.stringify(calls)}. Page: ${text()}`);
  };
  const called = (method) => calls.filter((c) => c.method === method);
  const press = async (action) => {
    const button = () => window.document.querySelector(`[data-action="${action}"]`);
    await until(`the ${action} button`, button);
    button().click();
  };
  return { window, called, until, press, text, outside };
}

const timesSquare = { latitude: 40.7559, longitude: -73.9871, accuracy: 10, timestamp: 1 };

test("the built web app works with the wrapper", { timeout: 30_000, skip: !built && "packages/web is not built" }, async (t) => {
  await t.test("asks for location only when the user taps, then finds the station", async (t) => {
    const app = await open(t, { locationPermission: () => ({ state: "prompt" }), locate: () => timesSquare });
    await app.until("the first screen", () => app.window.document.querySelector('[data-action="refresh"]'));
    assert.equal(app.called("locationPermission").length, 1);
    assert.equal(app.called("locate").length, 0);
    await app.press("refresh");
    await app.until("the station", () => /Times\sSq/.test(app.text()));
    assert.deepEqual(app.called("locate").map((c) => c.userAsked), [true]);

    // System back closes the search and nothing else.
    await app.press("open-search");
    await app.until("the back button to be taken over", () => app.called("setBack").at(-1)?.enabled === true);
    app.window.trainTimeBack();
    await app.until("the back button to be given back", () => app.called("setBack").at(-1).enabled === false);
    const back = () => app.window.document.querySelector('[data-action="close-search"]');
    assert.equal(back(), null);
    assert.match(app.text(), /Times\sSq/);

    // It goes back one page at a time: license, credits, search, times.
    await app.press("open-search");
    await app.press("open-credits");
    const flat = (text) => text.replace(/\s+/g, "");
    const software = readFileSync(join(here, "web/LICENSE"), "utf8");
    for (const [button, first, last] of [
      ["open-license", "SIL OPEN FONT LICENSE", "DEALINGS IN THE FONT SOFTWARE."],
      ["open-software", software.split("\n")[0], software.trim().split("\n").at(-1)],
    ]) {
      await app.press(button);
      await app.until(`the text behind ${button}`, () => flat(app.text()).includes(flat(first)) && flat(app.text()).includes(flat(last)));
      assert.equal(app.window.document.querySelector(`[data-action="${button}"]`), null, "a page of its own");
      app.window.trainTimeBack();
      await app.until("the credits", () => app.window.document.querySelector(`[data-action="${button}"]`));
      assert.equal(app.window.document.activeElement?.getAttribute("data-action"), button);
      assert.equal(app.called("setBack").at(-1).enabled, true);
    }
    app.window.trainTimeBack();
    await app.until("the search", () => app.window.document.querySelector("#station-search"));
    assert.equal(app.called("setBack").at(-1).enabled, true);
    app.window.trainTimeBack();
    await app.until("the back button to be given back again", () => app.called("setBack").at(-1).enabled === false);
    assert.equal(back(), null);
    assert.match(app.text(), /Times\sSq/);

    // Pulling down is the user's own Refresh.
    const finger = (type, y) => {
      const event = new app.window.Event(type, { bubbles: true, cancelable: true });
      event.touches = type === "touchend" ? [] : [{ clientX: 100, clientY: y }];
      app.window.document.querySelector("#app").firstElementChild.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await app.until("Refresh to be ready", () => app.window.document.querySelector('[data-action="refresh"]:not([aria-disabled])'));
    finger("touchstart", 100);
    assert.ok(finger("touchmove", 300), "the page keeps the gesture to itself");
    finger("touchend");
    await app.until("the second reading", () => app.called("locate").length === 2);
    assert.equal(app.called("locate")[1].userAsked, true);
  });

  await t.test("reads again by itself once location is fixed, without counting as a tap", async (t) => {
    let fixed = false;
    const app = await open(t, {
      locationPermission: () => ({ state: "denied" }),
      locate: () => {
        if (fixed) return timesSquare;
        throw Object.assign(new Error("off"), { code: "OFF" });
      },
    });
    await app.until("the failure", () => app.called("locate").length === 1 && /location/i.test(app.text()));
    await app.until("Refresh to be ready", () => app.window.document.querySelector('[data-action="refresh"]:not([aria-disabled])'));
    assert.doesNotMatch(app.text(), /away/);
    fixed = true;
    app.window.trainTimeRefresh();
    await app.until("the station", () => /Times\sSq/.test(app.text()));
    assert.deepEqual(app.called("locate").map((c) => c.userAsked), [false, false]);
  });

  await t.test("location fixed while slow feeds keep the page busy is read once they are done", async (t) => {
    const from = buildWithWorker(t);
    const first = await open(t, { locationPermission: () => ({ state: "granted" }), locate: () => timesSquare }, { from });
    await first.until("the station", () => /Times\sSq/.test(first.text()));
    const refresh = (app, busy) => app.window.document.querySelector('[data-action="refresh"]')?.getAttribute("aria-disabled") === (busy ? "true" : null);
    await first.until("Refresh to be ready", () => refresh(first, false));

    let fixed = false;
    let arrive;
    let slow = new Promise((done) => (arrive = done));
    const app = await open(
      t,
      {
        locationPermission: () => ({ state: "granted" }),
        locate: () => {
          if (fixed) return timesSquare;
          throw Object.assign(new Error("off"), { code: "OFF" });
        },
      },
      { from, stored: { ...first.window.localStorage }, feeds: () => slow },
    );
    await app.until("the remembered station", () => app.called("locate").length === 1 && /Times\sSq/.test(app.text()));
    await new Promise((done) => setTimeout(done, 200));
    assert.ok(refresh(app, true), "the page is still busy");
    fixed = true;
    app.window.trainTimeRefresh();
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(app.called("locate").length, 1);
    arrive();
    await app.until("the second reading", () => app.called("locate").length === 2);
    await app.until("Refresh to be ready", () => refresh(app, false));
    await new Promise((done) => setTimeout(done, 200));
    assert.deepEqual(app.called("locate").map((c) => c.userAsked), [false, false]);

    // The same while the board, whose feeds failed, shows a "Try again" button that stays enabled.
    const tryAgain = () => app.window.document.querySelectorAll('[data-action="refresh"]').length > 1;
    await app.until("Try again", tryAgain);
    fixed = false;
    slow = new Promise((done) => (arrive = done));
    await app.press("refresh");
    await app.until("the third reading", () => app.called("locate").length === 3);
    await new Promise((done) => setTimeout(done, 200));
    assert.ok(tryAgain() && app.window.document.querySelector('[data-action="refresh"][aria-disabled="true"]'), "busy, with Try again");
    fixed = true;
    app.window.trainTimeRefresh();
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(app.called("locate").length, 3);
    arrive();
    await app.until("the fourth reading", () => app.called("locate").length === 4);

    // The subway's times come through the Worker, which the APK's policy allows.
    const allowed = /connect-src ([^;]*)/.exec(policy("https://worker.example"))[1].split(" ");
    assert.deepEqual([...app.outside], ["https://worker.example"]);
    assert.ok(allowed.includes("https://worker.example"));
  });
});
