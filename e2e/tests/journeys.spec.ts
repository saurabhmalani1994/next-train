/** Whole journeys: the built app, the real providers and the real Worker code, on made-up feeds. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppScreen } from "../support/app.ts";
import { NEXT_WORKER, WORKER, builds } from "../support/builds.ts";
import { PLACES, type Place } from "../support/places.ts";
import { expect, leaks, test as base, type Phone, type PhoneOptions } from "../support/test.ts";
import { down, hangs, type Upstreams } from "../support/upstreams.ts";
import { BUS_TIME, SAVED_AT, madeSite, railAlert } from "../support/made.ts";
import { DATAMALL, LTA_KEY, MTA, PATH_FEED, afterTheEnd, allFeeds, bayAreaDay, dayOf, firstTrain, hasBuiltData, madeFeed, newYorkFeeds, quietFeeds, runWorker, singaporeFeeds } from "../support/worker.ts";

/** How often the phone has asked for one of the subway's feeds ("" is the one without a suffix). */
const askedFor = (upstreams: Upstreams, feed: string) =>
  upstreams.asked(`${WORKER}/v1/subway-feeds`).filter((url) => new URL(url).searchParams.get("feeds")!.split(",").includes(feed.slice(1) || "main")).length;

interface Journey {
  phone: Phone;
  app: AppScreen;
  /** Moves every clock ahead at once. */
  later: (minutes: number) => Promise<void>;
  /** Lets the time pass while the app is open. */
  wait: (minutes: number) => Promise<void>;
}
/**
 * `phoneFastBy` is how many minutes the phone's clock is ahead of everyone else's. `builtData` uses
 * the station lists and timetable inside the build, not the made-up ones.
 */
type Options = Partial<PhoneOptions> & { allow?: string; ltaKey?: string; noWorker?: boolean; phoneFastBy?: number; builtData?: boolean };
type Start = (place: Place, options?: Options) => Promise<Journey>;

const test = base.extend<{ start: Start }>({
  start: async ({ openPhone, upstreams }, use) => {
    await use(async (place, { allow, ltaKey, noWorker, phoneFastBy = 0, builtData, time = SAVED_AT, ...options } = {}) => {
      const began = Date.now();
      let skipped = 0;
      upstreams.now = () => new Date(time.getTime() + Date.now() - began + skipped);
      const prepare = noWorker ? undefined : await runWorker(upstreams, { allow, ltaKey });
      const phone = await openPhone({
        dir: noWorker ? builds.withoutWorker : builds.withWorker,
        place, prepare, files: builtData ? undefined : madeSite(), time: new Date(time.getTime() + phoneFastBy * 60_000), ...options,
      });
      const pass = (how: "later" | "wait") => async (minutes: number) => {
        skipped += minutes * 60_000;
        await phone[how](minutes);
      };
      return { phone, app: new AppScreen(phone.page), later: pass("later"), wait: pass("wait") };
    });
  },
});

test.describe("New York and New Jersey", () => {
  test.beforeEach(({ upstreams }) => newYorkFeeds(upstreams));

  test("Times Sq is one station, with the right trains from every feed it needs", async ({ start, upstreams }) => {
    const { app, phone } = await start(PLACES.timesSq);
    await expect(app.title).toHaveText(/^Times Sq-42.St$/);
    await expect(app.live).toBeVisible();
    // The 2 leaves at 4:46:43, the 3 at 4:45:53, the C from Port Authority at 4:43:43. It is 4:42:33.
    await expect(app.towards("Downtown").filter({ hasText: /^2/ })).toHaveText(/Flatbush Av-Brooklyn.College.*[^\d]4 min$/);
    await expect(app.towards("Uptown").filter({ hasText: /^3/ })).toHaveText(/Harlem-148.St.*[^\d]3 min$/);
    await expect(app.towards("Downtown").filter({ hasText: /^C/ })).toHaveText(/Euclid.Av/);
    expect(await phone.locationReads()).toBe(1);
    for (const feed of ["", "-ace", "-nqrw", "-bdfm"]) expect(askedFor(upstreams, feed), feed).toBe(1);
  });

  test("Times Sq with one feed down says which lines are missing", async ({ start, upstreams }) => {
    upstreams.on(`${MTA}-nqrw`, down);
    const { app } = await start(PLACES.timesSq);
    await expect(app.incomplete).toBeVisible();
    await expect(app.incomplete).toContainText(/N, Q, R, W/);
    await expect(app.departures.first()).toBeVisible();
  });

  test("Newark Penn: the right PATH train live, and the right NJ Transit train from the timetable, which says so", async ({ start }) => {
    const { app } = await start(PLACES.newarkPenn);
    await app.show("path");
    // Leaves 545 seconds after 4:40:58.
    await expect(app.towards("To New York")).toHaveText(/World Trade.Center.*[^\d]7 min$/);
    await expect(app.live).toBeVisible();
    await app.show("njt");
    await expect(app.title).toHaveText(/^Newark Penn.Station$/);
    await expect(app.departure(/New York Penn/)).toHaveText(/^North Jersey Coast Line.*4:46 PM\s*scheduled/);
    await expect(app.departure(/Trenton Transit/)).toHaveText(/^Northeast Corridor.*5:25 PM\s*scheduled/);
    await expect(app.countdowns).toHaveCount(0);
    await expect(app.live).toHaveCount(0);
  });

  test("PATH down leaves NJ Transit working at the same station", async ({ start, upstreams }) => {
    upstreams.on(PATH_FEED, down);
    const { app } = await start(PLACES.newarkPenn);
    await app.show("njt");
    await expect(app.departure(/New York/)).toBeVisible();
    await app.show("path");
    await expect(app.departures).toHaveCount(0);
    await expect(app.failed).toBeVisible();
  });

  test("without a Worker: NJ Transit scheduled, PATH not connected, and nobody else is asked", async ({ start, upstreams }) => {
    const { app, phone } = await start(PLACES.newarkPenn, { noWorker: true });
    await app.show("path");
    await expect(app.notConnected).toBeVisible();
    await app.show("njt");
    await expect(app.departure(/New York/)).toContainText(/scheduled/i);
    expect(upstreams.asked("").filter((url) => !url.startsWith(phone.site.origin))).toEqual([]);
  });

  test("with the subway read through the Worker, the phone never asks the MTA itself", async ({ start, upstreams }) => {
    const { app } = await start(PLACES.timesSq);
    await expect(app.live).toBeVisible();
    expect(upstreams.reached(MTA)).not.toEqual([]);
    expect(upstreams.asked("").filter((url) => url.includes("mta"))).toEqual([]);
  });
  test("with the subway read through the Worker, an app without one says it is not connected", async ({ start }) => {
    const { app } = await start(PLACES.timesSq, { noWorker: true });
    await expect(app.notConnected).toBeVisible();
    await expect(app.failed).toHaveCount(0);
  });

  test("a Worker that refuses this site's address gives no subway or PATH times", async ({ start }) => {
    const { app } = await start(PLACES.path33, { allow: "https://someone-else.example" });
    await app.show("subway");
    await expect(app.failed).toBeVisible();
    await expect(app.departures).toHaveCount(0);
    await app.show("path");
    await expect(app.departures).toHaveCount(0);
  });

  for (const [name, phoneFastBy] of [["5 minutes fast", 5], ["5 minutes slow", -5], ["20 minutes fast", 20], ["20 minutes slow", -20], ["right", 0]] as const) {
    test(`a phone whose clock is ${name} shows live subway times and the true minutes`, async ({ start, upstreams }) => {
      await madeFeed(upstreams, "-jz", [{ route: "J", stops: [["M16S", 510], ["M23S", 1500]] }]);
      const { app } = await start(PLACES.marcyAv, { phoneFastBy });
      await expect(app.live).toBeVisible();
      await expect(app.departure(/Broad/)).toHaveText(/[^\d]8 min$/);
    });
  }
  for (const [name, phoneFastBy] of [["20 minutes fast", 20], ["20 minutes slow", -20]] as const) {
    test(`a phone whose clock is ${name}, next to PATH, still shows the true minutes`, async ({ start }) => {
      const { app } = await start(PLACES.newarkPenn, { phoneFastBy });
      await app.show("path");
      await expect(app.live).toBeVisible();
      await expect(app.towards("To New York")).toHaveText(/World Trade.Center.*[^\d]7 min$/);
    });
  }

  test("times fetched while a slow clock was corrected still grow old", async ({ start, upstreams }) => {
    const { app, later } = await start(PLACES.newarkPenn, { phoneFastBy: -20 });
    await app.show("path");
    await expect(app.live).toBeVisible();
    upstreams.on(PATH_FEED, down);
    upstreams.on(WORKER, down);
    await later(6);
    await expect(app.old).toBeVisible();
    await expect(app.live).toHaveCount(0);
  });

  test("Marcy Av: M trains stand under where they go, not where the J goes from that platform", async ({ start, upstreams }) => {
    await madeFeed(upstreams, "-jz", [
      { route: "J", stops: [["M16S", 300], ["M23S", 1500]] },
      { route: "J", stops: [["M16N", 360], ["G05N", 1500]] },
    ]);
    await madeFeed(upstreams, "-bdfm", [
      { route: "M", stops: [["M16N", 420], ["G08N", 3000]] },
      { route: "M", stops: [["M16S", 480], ["M01S", 1500]] },
    ]);
    const { app } = await start(PLACES.marcyAv);
    await expect(app.title).toHaveText(/Marcy/);
    await expect(app.towards("Manhattan")).toHaveCount(2);
    await expect(app.towards("Manhattan").filter({ hasText: /^M/ })).toContainText(/Forest Hills/);
    await expect(app.towards("Middle Village")).toContainText([/Middle Village/]);
    await expect(app.towards("Outbound")).toContainText([/Jamaica/]);
  });

  test("a train past its time that has not left is delayed, not gone, and has no countdown", async ({ start, upstreams }) => {
    await madeFeed(upstreams, "-l", [{ route: "L", stops: [["L03S", -240], ["L29S", 1800]] }]);
    const { app } = await start(PLACES.unionSq);
    await app.pickLine("L");
    await expect(app.departure(/Canarsie/)).toContainText(/delayed, was due 4:38\sPM/);
    await expect(app.countdowns).toHaveCount(0);
  });

  test("a train rerouted from another line is found in the background, and stays through the next refresh", async ({ start, upstreams }) => {
    await madeFeed(upstreams, "-jz", [{ route: "J", stops: [["M16S", 900], ["M23S", 1500]] }]);
    // Slow, so there is time to see it missing.
    await madeFeed(upstreams, "-ace", [{ route: "A", stops: [["M16S", 650], ["A02S", 3000]] }], { delayMs: 400 });
    const { app, phone, later } = await start(PLACES.marcyAv);
    await expect(app.departure(/^J/)).toBeVisible();
    const rerouted = app.departures.filter({ hasText: /^A/ });
    await expect(rerouted).toHaveText(/10 min$/);
    // Feeds the first look did not need are down, which says nothing about this station's own lines.
    await expect(app.incomplete).toHaveCount(0);

    await phone.page.evaluate(() => {
      const w = window as unknown as { __gone: number };
      w.__gone = 0;
      const look = () => {
        if (![...document.querySelectorAll("section.station.current li.row")].some((row) => row.textContent!.startsWith("A"))) w.__gone++;
      };
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await later(0.5); // past the Worker's own short memory
    await app.refresh();
    // Three times, if the app's own refresh after 30 seconds has begun before the tap.
    await expect.poll(() => askedFor(upstreams, "-ace")).toBeGreaterThanOrEqual(2);
    await phone.page.waitForTimeout(700);
    await expect(rerouted).toHaveCount(1);
    expect(await phone.page.evaluate(() => (window as unknown as { __gone: number }).__gone)).toBe(0);
  });

  test("left open: times are fetched every 30 seconds, countdowns run in between, and the location is not read again", async ({ start, upstreams }) => {
    await quietFeeds(upstreams);
    // At 4:42:33 this leaves in 30 minutes and 20 seconds.
    await madeFeed(upstreams, "-jz", [{ route: "J", stops: [["M16S", 1820], ["M23S", 2500]] }]);
    const { app, phone, wait } = await start(PLACES.marcyAv);
    const train = app.departure(/Broad/);
    await expect(train).toHaveText(/30 min$/);
    const asked = () => askedFor(upstreams, "-jz");
    expect(asked()).toBe(1);
    await wait(0.4);
    await expect(train).toHaveText(/29 min$/);
    expect(asked()).toBe(1);
    for (let minute = 1; minute <= 3; minute++) {
      await wait(1);
      await expect.poll(asked).toBeGreaterThan(minute);
      await expect(train).toHaveText(new RegExp(`${29 - minute} min$`));
    }
    // Twice a minute, a little less when a fetch waits for the next tick: more than once a minute would give.
    expect(asked()).toBeGreaterThanOrEqual(6);
    expect(asked()).toBeLessThanOrEqual(9);
    await expect(app.live).toBeVisible();
    expect(await phone.locationReads()).toBe(1);
  });

  test("left open: a failing feed that only a station lower on the page needs does not slow this one", async ({ start, upstreams }) => {
    await quietFeeds(upstreams);
    await madeFeed(upstreams, "-jz", [{ route: "J", stops: [["M16S", 1820], ["M23S", 2500]] }]);
    upstreams.on(`${MTA}-g`, down);
    const { app, wait } = await start(PLACES.marcyAv);
    await expect(app.live).toBeVisible();
    const asked = () => askedFor(upstreams, "-jz");
    for (let minute = 1; minute <= 3; minute++) {
      await wait(1.1);
      await expect.poll(asked).toBeGreaterThan(minute);
    }
  });

  test("back in the app after a while: new times at once, and none were fetched meanwhile", async ({ start, upstreams }) => {
    await quietFeeds(upstreams);
    await madeFeed(upstreams, "-jz", [{ route: "J", stops: [["M16S", 1820], ["M23S", 2500]] }]);
    const { app, phone, wait, later } = await start(PLACES.marcyAv);
    await expect(app.departure(/Broad/)).toHaveText(/30 min$/);
    const asked = () => askedFor(upstreams, "-jz");
    await phone.background();
    await wait(2.5);
    expect(asked()).toBe(1);
    await madeFeed(upstreams, "-jz", [{ route: "Z", stops: [["M16S", 1200], ["M23S", 2500]] }]);
    await phone.background(false);
    await expect(app.departure(/Broad/)).toHaveText(/^Z.*17 min$/);
    expect(asked()).toBe(2);
    // Also after so long that every timer has been asleep.
    await phone.background();
    await later(4);
    await phone.background(false);
    await expect(app.departure(/Broad/)).toHaveText(/^Z.*13 min$/);
    await expect(app.live).toBeVisible();
  });

  test("stations nearby show the right minutes too", async ({ start }) => {
    const { app } = await start(PLACES.path33);
    await app.show("subway");
    // From 33rd Street PATH's trains leave 330 and 640 seconds after 4:40:58. It is 4:42:33.
    await expect(app.near("33rd Street")).toContainText(/Journal Square\D*3 min/);
    // From 34 St-Penn Station the 2 leaves in 340 seconds.
    await expect(app.near("34 St-Penn Station")).toContainText(/Flatbush\D*5 min/);
  });

  test("Refresh brings newer trains", async ({ start, upstreams }) => {
    await quietFeeds(upstreams);
    await madeFeed(upstreams, "-jz", [{ route: "J", stops: [["M16S", 300], ["M23S", 1500]] }]);
    const { app, later } = await start(PLACES.marcyAv);
    await expect(app.departure(/Broad/)).toHaveText(/5 min$|4 min$/);
    await madeFeed(upstreams, "-jz", [{ route: "Z", stops: [["M16S", 1500], ["M23S", 2500]] }]);
    await later(6);
    await app.refresh();
    await expect(app.departures).toHaveCount(1);
    await expect(app.departure(/Broad/)).toHaveText(/^Z.*1[89] min$/);
  });

  test("feeds that hang do not hold up another system, and end as a failure", async ({ start, upstreams }) => {
    test.slow();
    allFeeds(upstreams, hangs);
    const { app } = await start(PLACES.path33);
    await app.show("path");
    await expect(app.live).toBeVisible({ timeout: 4000 });
    await app.show("subway");
    await expect(app.failed).toBeVisible({ timeout: 20_000 });
    await expect(app.nothingRuns).toHaveCount(0);
  });

  test("the Android app's page, https://localhost, gets PATH from a Worker that allows both addresses", async ({ start, upstreams }) => {
    const { app } = await start(PLACES.path33, { address: "https://localhost/", allow: "https://someone.github.io,https://localhost" });
    await app.show("path");
    await expect(app.departures.first()).toBeVisible();
    await expect(app.live).toBeVisible();
    expect(upstreams.asked(WORKER)).not.toEqual([]);
  });

  test("Trenton, where only NJ Transit runs", async ({ start }) => {
    const { app } = await start(PLACES.trenton);
    await expect(app.title).toHaveText(/Trenton/);
    await expect(app.departure(/New York/)).toHaveText(/5:11 PM\s*scheduled/);
  });

  test("the day after the timetable ends says so, and does not say that nothing runs", async ({ start }) => {
    // The next test is the control: the same station, with trains.
    const { app } = await start(PLACES.trenton, { files: madeSite("20270501"), time: new Date("2027-05-03T16:00:00Z") });
    await expect(app.timetableEnded).toBeVisible();
    await expect(app.failed).toHaveCount(0);
    await expect(app.nothingRuns).toHaveCount(0);
    await expect(app.departures).toHaveCount(0);
  });
  test("three days before the timetable ends there are trains", async ({ start }) => {
    const { app } = await start(PLACES.trenton, { files: madeSite("20270501"), time: new Date("2027-04-28T16:00:00Z") });
    await expect(app.departure(/New York/)).toHaveText(/12:16 PM\s*scheduled/); // by summer time
  });
  test("a weekday has its own timetable, and a train after midnight belongs to the day before", async ({ start }) => {
    const { app, later } = await start(PLACES.trenton, { time: new Date("2026-12-28T04:50:00Z") });
    // 11:50 PM on Sunday. The day's last train leaves at 12:31 AM.
    await expect(app.departure(/New York/)).toHaveText(/12:31 AM\s*scheduled/);
    await later(20);
    await expect(app.departure(/New York/)).toHaveText(/12:31 AM\s*scheduled/);
    await later(30);
    await expect(app.departure(/New York/)).toHaveText(/5:20 AM\s*scheduled/); // on weekends at 5:11
    await later(23 * 60 + 40);
    await expect(app.departure(/New York/)).toHaveText(/12:52 AM\s*scheduled/); // Monday's last one
  });

  test("the station lists and timetable that will be published work in the app", async ({ start }) => {
    test.skip(process.env.NJ_TRANSIT === "off", "NJ_TRANSIT is off");
    test.skip(!hasBuiltData(), "NJ Transit's data has not been built here");
    const at = dayOf(builds.withWorker);
    const { app } = await start(PLACES.newarkPenn, { builtData: true, time: at });
    await app.show("njt");
    await expect(app.title).toHaveText(/Newark/);
    await expect(app.departure(/New York/)).toContainText(firstTrain(builds.withWorker, "107", "New York Penn Station", at));
    await app.show("path");
    await expect(app.title).toHaveText(/Newark/);
  });

  test("location refused: search, pick, and see times", async ({ start }) => {
    const { app } = await start(PLACES.timesSq, { location: "denied" });
    await expect(app.search).toBeVisible();
    await expect(app.departures).toHaveCount(0);
    await app.pick("times", /Times Sq/);
    await expect(app.title).toHaveText(/Times Sq/);
    await expect(app.departures.first()).toBeVisible();
  });

  test("a location that never comes ends in the search, not in waiting", async ({ start }) => {
    const { app, later } = await start(PLACES.timesSq, { location: "silent" });
    await expect(app.departures).toHaveCount(0);
    await later(1);
    await expect(app.search).toBeVisible();
  });

  test("first use asks before the system does", async ({ start }) => {
    const { app, phone } = await start(PLACES.timesSq, { location: "unasked" });
    await expect(app.title).toBeVisible();
    expect(await phone.locationReads()).toBe(0);
    await app.useMyLocation();
    await expect(app.search).toBeVisible();
    expect(await phone.locationReads()).toBe(1);
  });

  test("offline: opens, and shows the saved times as old", async ({ start }) => {
    const { app, phone } = await start(PLACES.timesSq);
    await expect(app.departures.first()).toBeVisible();
    await phone.installed();
    // The station list is kept just after the first use.
    await expect.poll(() => phone.page.evaluate(async () => !!(await caches.match(new URL("stations.json", location.href).href)))).toBe(true);
    await phone.offline();
    await phone.reopen();
    await expect(app.title).toHaveText(/Times Sq/);
    await expect(app.offline).toBeVisible();
    await expect(app.old).toBeVisible();
    await expect(app.live).toHaveCount(0);
  });

  // On a first visit the app is read before its offline part is in charge, which must then be told what to keep.
  for (const late of [false, true])
    test(`one visit is enough to keep a timetable that arrived ${late ? "after" : "before"} the offline part`, async ({ start }) => {
      const FILE = "njt/stations/148.json";
      const gate = () => {
        let open = () => {};
        return { opened: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
      };
      const [asked, shown, installed] = [gate(), gate(), gate()];
      const { app, phone, later } = await start(PLACES.trenton, {
        noWorker: true,
        prepare: (site) => {
          site.before = (name) => {
            if (name === "sw.js") return late ? asked.opened : shown.opened;
            if (name !== FILE) return;
            asked.open();
            return late ? installed.opened : undefined;
          };
        },
      });
      const saved = () => phone.page.evaluate(async (file) => !!(await caches.match(new URL(file, location.href).href)), FILE);
      const train = app.departure(/New York/);
      if (!late) {
        await expect(train).toBeVisible();
        shown.open();
        await phone.installed();
      } else {
        await phone.installed();
        installed.open();
        await expect(train).toBeVisible();
        expect(await saved()).toBe(false);
        await later(0.3); // told again after 15 seconds
      }
      await expect.poll(saved).toBe(true);
    });

  test("offline: NJ Transit's timetable goes on, and says what it is", async ({ start }) => {
    const { app, phone, later } = await start(PLACES.trenton);
    await expect(app.departure(/New York/)).toHaveText(/5:11 PM\s*scheduled/);
    await phone.installed();
    // One visit is enough. The app hands over what it has read when it is installed, and what came later after 15 seconds.
    await later(0.3);
    const saved = () => phone.page.evaluate(async () => !!(await caches.match(new URL("./njt/stations/148.json", location.href).href)));
    await expect.poll(saved).toBe(true);
    await phone.offline();
    await phone.forgetCache();
    await phone.reopen();
    await expect(app.offline).toBeVisible();
    await expect(app.departure(/New York/)).toHaveText(/5:11 PM\s*scheduled/);
    // A day later the list that the app remembers is used up. Only the saved timetable knows Monday's trains.
    await later(24 * 60);
    await phone.reopen();
    await expect(app.departure(/New York/)).toHaveText(/5:20 PM\s*scheduled/);
    await expect(app.live).toHaveCount(0);
  });

  test("back online: Refresh brings live times again", async ({ start }) => {
    const { app, phone } = await start(PLACES.newarkPenn);
    await app.show("path");
    await expect(app.live).toBeVisible();
    await phone.offline();
    await app.refresh();
    await expect(app.old).toBeVisible();
    await phone.offline(false);
    await app.refresh();
    await expect(app.live).toBeVisible();
  });

  test("installed: the manifest opens the app inside the repository's folder, also offline", async ({ start }) => {
    const { app, phone } = await start(PLACES.timesSq);
    await expect(app.departures.first()).toBeVisible();
    await phone.installed();
    const { start: opens, scope, display } = await phone.page.evaluate(async () => {
      const at = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href;
      const manifest = await (await fetch(at)).json();
      return { start: new URL(manifest.start_url, at).href, scope: new URL(manifest.scope, at).href, display: manifest.display };
    });
    expect([scope, display]).toEqual([phone.site.url, "standalone"]);
    expect(opens.startsWith(scope)).toBe(true);
    await phone.offline();
    const icon = await phone.context.newPage();
    await icon.goto(opens);
    await expect(new AppScreen(icon).title).toHaveText(/Times Sq/);
  });

  // In real time, because the browser's own cache does not follow the page's clock.
  test("an installed app moves to a newly published version, past the browser's cache", async ({ start, upstreams }) => {
    const { app, phone } = await start(PLACES.newarkPenn, { time: new Date() });
    await expect(app.title).toHaveText(/Newark/);
    await phone.installed();
    const caches = () => phone.page.evaluate(async () => (await window.caches.keys()).filter((k) => !k.endsWith("stations")).join());
    const before = await caches();
    phone.site.deploy(builds.next);
    // The first open may still use the old files; the one after that may not.
    await phone.reopen();
    await phone.page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await expect.poll(caches).not.toContain(before);
    upstreams.seen.length = 0;
    await phone.reopen();
    await expect(app.title).toHaveText(/Newark/);
    await expect.poll(() => upstreams.asked(NEXT_WORKER).length).toBeGreaterThan(0);
    expect(upstreams.asked(`${WORKER}/`)).toEqual([]);
    // The new version opens offline too.
    await phone.offline();
    await phone.reopen();
    await expect(app.title).toBeVisible();
  });

  // Coming back looks for a new version and for new times at once, and a request can keep the old version going. With a
  // timetable that has ended, the requests fell so that the new version was often left waiting.
  test("a rider who comes back to the open app gets the new version, also when the timetable has ended", async ({ start, upstreams }) => {
    const { app, phone, later } = await start(PLACES.newarkPenn, { time: new Date(), files: madeSite("20261226") });
    await expect(app.title).toHaveText(/Newark/);
    await phone.installed();
    const caches = () => phone.page.evaluate(async () => (await window.caches.keys()).filter((k) => !k.endsWith("stations")).join());
    const before = await caches();
    // Requests just as the new version is ready. By themselves they fall there only now and then.
    await phone.page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      registration.addEventListener("updatefound", () => {
        const next = registration.installing!;
        next.addEventListener("statechange", async () => {
          if (next.state === "installed") for (let i = 0; i < 3; i++) await fetch("./njt/index.json").catch(() => {});
        });
      });
    });
    phone.site.deploy(builds.next);
    await phone.background();
    await later(5);
    upstreams.seen.length = 0;
    await phone.background(false);
    await expect.poll(caches, { timeout: 12_000 }).not.toContain(before);
    expect(upstreams.asked(`${WORKER}/`)).not.toEqual([]); // it did refresh
    upstreams.seen.length = 0;
    await phone.reopen();
    await expect.poll(() => upstreams.asked(NEXT_WORKER).length).toBeGreaterThan(0);
    expect(upstreams.asked(`${WORKER}/`)).toEqual([]);
  });

  test("a changed station list arrives, without a new version of the app", async ({ start }) => {
    const { app, phone } = await start(PLACES.timesSq, { time: new Date() });
    await expect(app.title).toHaveText(/Times Sq/);
    await phone.installed();
    const renamed = madeSite().get("stations.json")!.toString().replaceAll("Times Sq-42 St", "Longacre Sq");
    phone.site.files = new Map([...madeSite(), ["stations.json", Buffer.from(renamed)]]);
    await expect(async () => {
      await phone.reopen();
      await expect(app.title).toHaveText(/Longacre/, { timeout: 500 });
    }).toPass({ timeout: 8000 });
  });

  test("feeds that stop answering: the last times stay, marked old, and never count down", async ({ start, upstreams }) => {
    const { app, later } = await start(PLACES.timesSq);
    await expect(app.live).toBeVisible();
    allFeeds(upstreams, down);
    await later(4);
    await app.refresh();
    await expect(app.old).toBeVisible();
    await expect(app.live).toHaveCount(0);
    await expect(app.countdowns).toHaveCount(0);
  });

  test("a feed that answers with frozen data is not called live", async ({ start }) => {
    const { app } = await start(PLACES.timesSq, { time: new Date(SAVED_AT.getTime() + 40 * 60_000) });
    await expect(app.title).toHaveText(/Times Sq/);
    await expect(app.old.or(app.failed)).toBeVisible();
    await expect(app.live).toHaveCount(0);
    await expect(app.countdowns).toHaveCount(0);
  });

  test("nothing kept on the phone tells where the rider was", async ({ start }) => {
    const { app, phone, wait } = await start(PLACES.timesSq);
    await expect(app.departures.first()).toBeVisible();
    await phone.installed();
    await phone.move(PLACES.trenton);
    await app.refresh();
    await expect(app.title).toHaveText(/Trenton/);
    await phone.background();
    await wait(0.2);
    await phone.background(false);
    const kept = await phone.page.evaluate(async () => {
      const found: [where: string, what: string][] = [["address", location.href], ["history", JSON.stringify(history.state)], ["cookies", document.cookie], ["name", window.name]];
      for (const [name, store] of Object.entries({ localStorage, sessionStorage })) for (const key of Object.keys(store)) found.push([name, `${key}=${store.getItem(key)}`]);
      for (const { name } of await indexedDB.databases()) found.push(["indexedDB", name ?? ""]);
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          found.push(["cache address", request.url], [`cache ${request.url}`, await (await cache.match(request))!.text()]);
        }
      }
      return found;
    });
    // A copy of a file that everybody gets says nothing about the rider, though it may hold the places of stations.
    const own: typeof kept = [];
    for (const [where, what] of kept) {
      const file = /^cache (https:.*)$/.exec(where)?.[1];
      if (!file || (await (await phone.site.answer(new Request(file))).text()) !== what) own.push([where, what]);
    }
    // It looked in the right places: something is kept.
    for (const where of ["localStorage", "cache address", "cache https:"]) expect(kept.some(([w]) => w.startsWith(where)), where).toBe(true);
    expect(kept.filter(([where]) => where === "indexedDB")).toEqual([]);
    for (const place of [PLACES.timesSq, PLACES.trenton]) expect(own.filter(([, what]) => leaks(what, place)).map(([where]) => where)).toEqual([]);
  });

  test("moving on: Refresh shows the new nearest station", async ({ start }) => {
    const { app, phone } = await start(PLACES.timesSq);
    await expect(app.title).toHaveText(/Times Sq/);
    await phone.move(PLACES.trenton);
    await app.refresh();
    await expect(app.title).toHaveText(/Trenton/);
    expect(await phone.locationReads()).toBe(2);
  });

  test("far from every station", async ({ start }) => {
    const { app } = await start(PLACES.denver);
    await expect(app.outsideArea).toBeVisible();
    await expect(app.departures).toHaveCount(0);
  });

  test.describe("a phone still set to Tokyo's time", () => {
    test.use({ timezoneId: "Asia/Tokyo" });
    test("shows New York's times", async ({ start }) => {
      const { app } = await start(PLACES.newarkPenn);
      await app.show("njt");
      await expect(app.departure(/Trenton Transit/)).toHaveText(/5:25 PM\s*scheduled/);
    });
  });
});

test.describe("Singapore", () => {
  test("a bus stop: live and scheduled buses, seats, and the licence notice", async ({ start, upstreams }) => {
    singaporeFeeds(upstreams);
    const { app } = await start(PLACES.jooChiatBusStop, { time: BUS_TIME, ltaKey: LTA_KEY });
    await expect(app.title).toHaveText(/Aft Joo Chiat.Pl/);
    // At 4:40:30 PM the 901 is due at 4:42:15, 4:49:50 and 5:04:50, and the 902 is planned for 4:54:30.
    await expect(app.bus("901")).toHaveText(/Pasir Ris.Int.*Seats.*then 9, 24 min.*(1 min|Now)$/);
    await expect(app.bus("902")).toHaveText(/Eunos.Int.*4:54 PM\s*scheduled/);
    await expect(app.page.locator('a[href*="SingaporeOpenDataLicence"]')).toBeVisible();
    // The key goes from the Worker to LTA only.
    expect(upstreams.seen.filter((s) => s.from === "browser" && s.sent.includes(LTA_KEY))).toEqual([]);
    expect(upstreams.asked(DATAMALL)).toEqual([]);
  });

  test("an MRT station: lines, crowding and disruption, and no invented times", async ({ start, upstreams }) => {
    singaporeFeeds(upstreams, { alerts: railAlert, crowd: { NS24: "h" }, now: SAVED_AT });
    const { app } = await start(PLACES.dhobyGhaut, { ltaKey: LTA_KEY });
    await app.show("sgrail");
    await expect(app.title).toHaveText(/Dhoby.Ghaut/);
    await expect(app.text(/15 minutes longer from Farrer Park/i)).toBeVisible();
    await expect(app.text(/high crowding/i)).toBeVisible();
    await expect(app.departures).toHaveCount(0);
  });

  test("alerts down does not read as normal service", async ({ start, upstreams }) => {
    singaporeFeeds(upstreams, { crowd: { NS24: "l" }, now: SAVED_AT });
    upstreams.on(`${DATAMALL}TrainServiceAlerts`, down);
    const { app } = await start(PLACES.dhobyGhaut, { ltaKey: LTA_KEY });
    await app.show("sgrail");
    await expect(app.alertsUnknown).toBeVisible();
    await expect(app.text(/no disruption reported/i)).toHaveCount(0);
  });

  test("a Worker without LTA's key says there are no times, not no buses", async ({ start }) => {
    const { app } = await start(PLACES.jooChiatBusStop, { time: BUS_TIME });
    await expect(app.title).toHaveText(/Aft Joo Chiat.Pl/);
    await expect(app.failed.or(app.notConnected)).toBeVisible();
    await expect(app.departures).toHaveCount(0);
  });
});

// Set by the publishing workflow to the folder it is about to publish, built with the real Worker's address.
const PUBLISHED = process.env.E2E_PUBLISHED;
/** Midday in San Francisco, with the build's own timetable. As text, any time in the hour that follows. */
const midday = (dir: string, system: Parameters<typeof bayAreaDay>[1]) => noon(bayAreaDay(dir, system)!);
const noon = (time: Date) => {
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric" }).formatToParts(time)[0]!.value;
  return { time, soon: new RegExp(`, ${hour}:\\d\\d\\s*PM, scheduled`) };
};
const hasMuni = (dir: string) => existsSync(join(dir, "bayarea/muni/index.json"));

test.describe("San Francisco Bay Area", () => {
  test("Millbrae: BART and Caltrain in one station, from their timetables", async ({ start, upstreams }) => {
    const day = bayAreaDay(builds.withWorker, "bart", "caltrain");
    test.skip(!day, "one of the two timetables ended before the other begins");
    const { time, soon } = noon(day!);
    const { app } = await start(PLACES.millbrae, { time });
    await expect(app.title).toHaveText(/^Millbrae$/);
    await expect(app.departure(/Richmond/)).toHaveText(soon);
    await expect(app.departure(/San Francisco/)).toHaveText(soon);
    await expect(app.live).toHaveCount(0);
    expect(upstreams.asked(MTA)).toEqual([]);
  });

  test("San Jose offline: Caltrain's timetable goes on", async ({ start }) => {
    const { time, soon } = midday(builds.withWorker, "caltrain");
    const { app, phone, later } = await start(PLACES.sanJose, { time });
    await expect(app.departure(/San Francisco/)).toHaveText(soon);
    await phone.installed();
    // One visit is enough. The app hands over what it has read when it is installed, and what came later after 15 seconds.
    await later(0.3);
    await expect.poll(() => phone.page.evaluate(async () => !!(await caches.match(new URL("./bayarea/caltrain/stations/sj_diridon.json", location.href).href)))).toBe(true);
    await phone.offline();
    await phone.forgetCache();
    await phone.reopen();
    await expect(app.offline).toBeVisible();
    await expect(app.departure(/San Francisco/)).toHaveText(soon);
    // A day later the list that the app remembers is used up. Only the saved timetable knows these trains.
    await later(24 * 60);
    await phone.reopen();
    await expect(app.departure(/San Francisco/)).toHaveText(soon);
  });

  test("a timetable that has ended says so, and the others go on", async ({ start }) => {
    const { app } = await start(PLACES.sanJose, { time: afterTheEnd(builds.withWorker, "caltrain") });
    await expect(app.title).toHaveText(/San Jose/);
    await expect(app.timetableEnded).toBeVisible();
    await expect(app.failed).toHaveCount(0);
    await expect(app.departures).toHaveCount(0);
  });

  test("Muni is there if its timetable was built, and else not mentioned", async ({ start }) => {
    const { time, soon } = midday(builds.withWorker, hasMuni(builds.withWorker) ? "muni" : "bart");
    const { app } = await start(PLACES.churchAndDuboce, { time });
    if (hasMuni(builds.withWorker)) {
      await expect(app.title).toHaveText(/Church St\s&\sDuboce/);
      await expect(app.departure(/Ocean Beach/)).toHaveText(soon);
    } else {
      await expect(app.departures.first()).toBeVisible();
      await expect(app.page.getByText(/Muni/)).toHaveCount(0);
    }
  });
});

test.describe("what will be published", () => {
  test.skip(!PUBLISHED, "E2E_PUBLISHED is not set");
  // With the folder's own station lists and timetable, on a day that they cover.
  const visit = async (start: Start, upstreams: Upstreams, place: Place) => {
    const time = dayOf(PUBLISHED!);
    await newYorkFeeds(upstreams, time);
    return { ...(await start(place, { dir: PUBLISHED!, builtData: true, time })), time };
  };

  test("without NJ Transit, nothing of it is on screen", async ({ start, upstreams }) => {
    test.skip(process.env.NJ_TRANSIT !== "off", "NJ_TRANSIT is not off");
    const { app } = await visit(start, upstreams, PLACES.newarkPenn);
    await expect(app.title).toHaveText(/^Newark$/);
    await expect(app.page.getByText(/NJ Transit|Northeast Corridor/)).toHaveCount(0);
    await app.page.getByRole("button", { name: "Stations" }).click();
    await app.search.fill("Trenton");
    await expect(app.page.getByText("No station or stop matches that name.")).toBeVisible();
    await app.search.fill("");
    await app.page.getByRole("button", { name: "Data and credits" }).click();
    await expect(app.page.getByRole("heading", { name: "Data and credits" })).toBeVisible();
    await expect(app.page.getByText(/NJ Transit/)).toHaveCount(0);
  });
  test("opens with the subway live and NJ Transit from its timetable", async ({ start, upstreams }) => {
    test.skip(process.env.NJ_TRANSIT === "off", "NJ_TRANSIT is off");
    const { app, phone, time } = await visit(start, upstreams, PLACES.timesSq);
    await expect(app.title).toHaveText(/^Times Sq-42.St$/);
    if (!process.env.WORKER_URL) await expect(app.notConnected).toBeVisible();
    else await expect(app.live).toBeVisible();
    await expect(app.page.locator("section.near", { hasText: "New York Penn Station" })).toContainText(/scheduled/);
    await phone.move(PLACES.trenton);
    await app.refresh();
    await expect(app.title).toHaveText(/Trenton/);
    await expect(app.departure(/New York/)).toContainText(firstTrain(PUBLISHED!, "148", "New York Penn Station", time));
  });
  test("has Singapore's stations", async ({ start, upstreams }) => {
    singaporeFeeds(upstreams);
    const { app } = await visit(start, upstreams, PLACES.dhobyGhaut);
    await expect(app.page.getByText(/Dhoby.Ghaut/).first()).toBeVisible();
  });
  // Each on a day of its own timetable: one that has ended must not keep a new version from being published.
  for (const [system, place, to] of [["bart", PLACES.millbrae, /Richmond/], ["caltrain", PLACES.sanJose, /San Francisco/]] as const)
    test(`has the timetable of ${system}`, async ({ start }) => {
      const { time, soon } = midday(PUBLISHED!, system);
      const { app } = await start(place, { dir: PUBLISHED!, builtData: true, time });
      await expect(app.departure(to)).toHaveText(soon);
    });
  test("has Muni only if it is on", async ({ start }) => {
    const isOn = process.env.MUNI === "on" || (process.env.MUNI !== "off" && hasMuni(PUBLISHED!));
    const { time, soon } = midday(PUBLISHED!, isOn ? "muni" : "bart");
    const { app } = await start(PLACES.churchAndDuboce, { dir: PUBLISHED!, builtData: true, time });
    if (isOn) {
      await expect(app.title).toHaveText(/Church St\s&\sDuboce/);
      await expect(app.departure(/Ocean Beach/)).toHaveText(soon);
      return;
    }
    await expect(app.departures.first()).toBeVisible();
    await expect(app.page.getByText(/Muni/)).toHaveCount(0);
    await app.page.getByRole("button", { name: "Stations" }).click();
    await app.page.getByRole("button", { name: "Data and credits" }).click();
    await expect(app.page.getByRole("heading", { name: "Data and credits" })).toBeVisible();
    await expect(app.page.getByText(/Muni\b|SFMTA/)).toHaveCount(0);
  });
  test("asks the right Worker for PATH", async ({ start, upstreams }) => {
    const { app } = await visit(start, upstreams, PLACES.newarkPenn);
    await app.show("path");
    if (process.env.WORKER_URL) await expect(app.live).toBeVisible();
    else await expect(app.notConnected).toBeVisible();
  });
});
