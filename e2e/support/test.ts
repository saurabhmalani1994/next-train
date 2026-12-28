import { test as base, type BrowserContext, type Page } from "@playwright/test";
import { Gateway } from "./gateway.ts";
import { leaks } from "./leaks.ts";
import type { Place } from "./places.ts";
import { Site } from "./site.ts";
import type { Upstreams } from "./upstreams.ts";

export { leaks };
/** A project site on GitHub Pages. */
export const HOME = "https://rider.github.test/Train-time-app/";

export interface PhoneOptions {
  /** Folder to publish. */
  dir: string;
  place?: Place;
  /**
   * granted: allowed earlier. denied: refused earlier. unasked: the system would ask, and the answer is no.
   * silent: allowed, but no position ever comes.
   */
  location?: "granted" | "denied" | "unasked" | "silent";
  /** Start the page's clock here, for example at the time a saved feed was made. It then runs normally. */
  time?: Date;
  /** Files served instead of the build's own, by path. */
  files?: ReadonlyMap<string, Buffer>;
  /** Where the build is published. Inside the Android app the page is https://localhost/. */
  address?: string;
  /** Called with the site before the app opens, for stand-ins that need its address. */
  prepare?: (site: Site) => void;
}

export class Phone {
  readonly page: Page;
  readonly context: BrowserContext;
  readonly site: Site;
  readonly #upstreams: Upstreams;
  readonly #places: Place[];
  /** Requests that the browser has announced and not finished. */
  readonly #sent = new Set<unknown>();
  constructor(page: Page, site: Site, upstreams: Upstreams, places: Place[]) {
    this.page = page;
    this.context = page.context();
    this.site = site;
    this.#upstreams = upstreams;
    this.#places = places;
    this.context.on("request", (request) => this.#sent.add(request));
    this.context.on("requestfinished", (request) => this.#sent.delete(request));
    this.context.on("requestfailed", (request) => this.#sent.delete(request));
  }

  /** How often the app has asked for the location since the page loaded. Watching counts too. */
  locationReads(): Promise<number> {
    return this.page.evaluate(() => (window as unknown as { __locationReads: number }).__locationReads);
  }

  move(place: Place): Promise<void> {
    this.#places.push(place);
    return this.context.setGeolocation({ accuracy: 12, ...place });
  }

  async offline(off = true): Promise<void> {
    this.#upstreams.offline = off;
    await this.context.setOffline(off);
  }

  /** Empties the browser's ordinary cache, as time does. What the app itself has saved stays. */
  async forgetCache(): Promise<void> {
    const browser = await this.context.newCDPSession(this.page);
    await browser.send("Network.clearBrowserCache");
    await browser.detach();
  }

  /** Puts the app in the background, as when the rider opens another one, or brings it back. */
  async background(hidden = true): Promise<void> {
    await this.page.evaluate((state) => {
      Object.defineProperties(document, { visibilityState: { configurable: true, get: () => state }, hidden: { configurable: true, get: () => state === "hidden" } });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden ? "hidden" : "visible");
  }

  /** Opens the app again. Playwright forgets navigator.onLine when the service worker answers, so it is told again. */
  async reopen(): Promise<void> {
    await this.page.reload();
    if (!this.#upstreams.offline) return;
    await this.context.setOffline(false);
    await this.context.setOffline(true);
  }

  /** Moves the page's clock ahead at once, as when a phone wakes up. Its timers run once each. */
  later(minutes: number): Promise<void> {
    return this.context.clock.fastForward(minutes * 60_000);
  }

  /**
   * Lets the time pass with the app open, so that every timer runs as often as it should. In small steps, with
   * a pause for the answers: a minute in one go would also use up the time the app allows a request.
   */
  async wait(minutes: number): Promise<void> {
    for (let left = minutes * 60; left > 0; left -= STEP) {
      await this.context.clock.runFor(Math.min(left, STEP) * 1000);
      await this.#answered();
    }
  }
  /** Until every request has its answer, but no longer than a request that hangs is worth. */
  async #answered(): Promise<void> {
    for (let tries = 0; tries < 200; tries++) {
      // A request that has just begun may not have reached the server yet.
      const busy = this.#upstreams.open + this.#sent.size;
      if (!busy) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** Waits until the offline copy is stored and in charge of the page. */
  async installed(): Promise<void> {
    await this.page.evaluate(() => navigator.serviceWorker.ready);
    await this.page.waitForFunction(() => !!navigator.serviceWorker.controller);
  }
}

/** Seconds. Well under the ten that the app allows a request. */
const STEP = 2;

/** What the browser itself says about failed requests. Tests make those on purpose, and the servers record them. */
const ABOUT_NETWORK = /^(?:Failed to load resource:|Access to fetch at |WebSocket connection to )/;

export const test = base.extend<{ upstreams: Upstreams; openPhone: (options: PhoneOptions) => Promise<Phone> }, { gateway: Gateway }>({
  gateway: [
    async ({}, use) => {
      const gateway = await Gateway.start();
      await use(gateway);
      await gateway.stop();
    },
    { scope: "worker" },
  ],
  launchOptions: [async ({ gateway }, use) => use(gateway.launchOptions), { scope: "worker" }],

  upstreams: async ({ gateway }, use) => {
    gateway.reset();
    await use(gateway.upstreams);
  },

  openPhone: async ({ context, upstreams }, use) => {
    const sites: Site[] = [];
    const places: Place[] = [];
    const errors: string[] = [];
    // These cover every tab, and the console of the service worker too.
    context.on("weberror", (e) => errors.push(e.error().message));
    context.on("console", (m) => {
      if (m.type() === "error" && !ABOUT_NETWORK.test(m.text())) errors.push(m.text());
    });

    await use(async ({ dir, place, location = "granted", time, files, address = HOME, prepare }) => {
      const site = new Site(address, dir, { now: () => upstreams.now(), files });
      sites.push(site);
      upstreams.on(`${site.origin}/`, site.answer);
      prepare?.(site);
      if (time) {
        // The clock also replaces the browser's list of what a page has loaded, by an empty one. The app reads that list.
        await context.addInitScript(() => Object.assign(globalThis, { __performance: performance }));
        await context.clock.install({ time });
        await context.addInitScript(() => {
          const real = (globalThis as unknown as { __performance: Performance }).__performance;
          performance.getEntriesByType = (type) => real.getEntriesByType(type);
        });
      }
      if (place) {
        places.push(place);
        await context.setGeolocation({ accuracy: 12, ...place });
      }
      if (location === "granted" || location === "silent") await context.grantPermissions(["geolocation"], { origin: site.origin });
      await context.addInitScript((mode) => {
        const counter = window as unknown as { __locationReads: number };
        counter.__locationReads = 0;
        for (const name of ["getCurrentPosition", "watchPosition"] as const) {
          const real = navigator.geolocation[name].bind(navigator.geolocation) as (...args: unknown[]) => number;
          Object.defineProperty(navigator.geolocation, name, {
            value: (...args: unknown[]) => {
              counter.__locationReads++;
              return mode === "silent" ? 0 : real(...args);
            },
          });
        }
        // Headless Chromium refuses either way, and may report the wrong one of these.
        const state = { denied: "denied", unasked: "prompt" }[mode as string];
        if (state) navigator.permissions.query = async () => ({ state }) as PermissionStatus;
        addEventListener("securitypolicyviolation", (e) => console.error(`content security policy: ${e.violatedDirective} stops ${e.blockedURI}`));
      }, location);

      const page = await context.newPage();
      const devtools = await context.newCDPSession(page);
      devtools.on("ServiceWorker.workerErrorReported", ({ errorMessage }) => {
        // Passing on a failed request is not a fault: the browser reports it like one.
        if (!/TypeError: Failed to fetch$/.test(errorMessage.errorMessage)) errors.push(`service worker: ${errorMessage.errorMessage}`);
      });
      await devtools.send("ServiceWorker.enable");
      await page.goto(site.url);
      return new Phone(page, site, upstreams, places);
    });

    // For errors that come just after the last thing a test looks at.
    if (sites.length) await new Promise((resolve) => setTimeout(resolve, 100));

    // These hold in every test, whatever it is about.
    const problems = [
      ...new Set([
        ...errors.map((e) => `error in the page: ${e}`),
        ...upstreams.unexpected.map((u) => `request without a stand-in: ${u}`),
        ...sites.flatMap((s) => s.missing).map((p) => `missing file: ${p}`),
        ...upstreams.seen.filter((s) => places.some((p) => leaks(s.sent, p))).map((s) => `location sent to ${new URL(s.url).host}`),
      ]),
    ];
    if (problems.length) throw new Error(problems.join("\n"));
  },
});

export { expect } from "@playwright/test";
