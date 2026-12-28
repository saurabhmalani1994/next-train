/** What the tests know about the screen. When the design changes, only this file should. */
import type { Locator, Page } from "@playwright/test";

const SYSTEM_NAME = { subway: "Subway", path: "PATH", njt: "NJ Transit", sgbus: "Bus stop", sgrail: "MRT/LRT" };

export class AppScreen {
  readonly page: Page;
  readonly title: Locator;
  /** Trains or buses at the station shown in full, not those nearby. */
  readonly departures: Locator;
  /** Those of them with minutes to go, which only live and current ones may have. */
  readonly countdowns: Locator;
  readonly scheduled: Locator;
  readonly search: Locator;
  /** The sign says the times are live, or that some are and the others are marked. */
  readonly live: Locator;
  /** The times are marked as old. */
  readonly old: Locator;
  readonly offline: Locator;
  /** The system has no source in this build. */
  readonly notConnected: Locator;
  /** There should be times, but they could not be had. */
  readonly failed: Locator;
  /** The claim that nothing runs. */
  readonly nothingRuns: Locator;
  /** Some lines have no data. */
  readonly incomplete: Locator;
  readonly alertsUnknown: Locator;
  readonly outsideArea: Locator;
  readonly timetableEnded: Locator;

  constructor(page: Page) {
    this.page = page;
    const station = page.locator("section.station.current");
    this.title = page.locator("main h1");
    this.departures = station.locator("li.row:not(.info)");
    this.countdowns = this.departures.filter({ has: page.locator(".when:not(.clock)") });
    this.scheduled = this.departures.filter({ hasText: "scheduled" });
    this.search = page.getByRole("searchbox");
    this.live = station.locator(".sign .state", { hasText: /^Live( and scheduled)?$/ });
    this.old = station.locator(".band", { hasText: /^Old (times|information), from/ });
    this.offline = page.locator(".band", { hasText: "You are offline" }).first();
    this.notConnected = station.locator(".band", { hasText: /(?:is not connected|are not in this app) yet/ });
    this.failed = station.locator(".band", { hasText: "times are not available" });
    this.nothingRuns = station.locator(".note", { hasText: /No (trains|buses) listed/ });
    this.incomplete = station.locator(".band", { hasText: "This list is incomplete" });
    this.alertsUnknown = station.getByText("Disruption status not known").first();
    this.timetableEnded = station.locator(".band", { hasText: "This timetable has ended" });
    this.outsideArea = page.getByRole("heading", { name: "No stations near you" });
  }

  departure(text: string | RegExp): Locator {
    return this.departures.filter({ hasText: text }).first();
  }
  /** The trains under a direction heading, as on the platform sign. */
  towards(direction: string): Locator {
    return this.page.locator("section.station.current h2.dir", { hasText: new RegExp(`^${direction}$`) }).locator("xpath=following-sibling::ul[1]").locator("li.row");
  }
  /** The row for a bus service, by its number. */
  bus(number: string): Locator {
    return this.departures.filter({ hasText: new RegExp(`^Bus ${number} to`) }).first();
  }
  /** A station under "Also nearby", with its next trains. */
  near(name: string): Locator {
    return this.page.locator("section.near", { has: this.page.getByRole("button", { name, exact: true }) }).first();
  }
  text(text: string | RegExp): Locator {
    return this.page.locator("main").getByText(text).first();
  }
  /** Shows the given system's nearest station, whether or not it is the one already on screen. */
  async show(system: keyof typeof SYSTEM_NAME): Promise<void> {
    const meta = this.page.locator("section.station.current .sign .meta");
    await meta.waitFor();
    if (!(await meta.textContent())!.startsWith(SYSTEM_NAME[system])) {
      await this.page.locator(`section.near button[data-id^="${system}:"]`).first().click();
    }
  }
  /** Shows only one line of the station. */
  async pickLine(name: string): Promise<void> {
    await this.page.getByRole("group", { name: "Show one line" }).getByRole("button", { name, exact: true }).click();
  }
  async refresh(): Promise<void> {
    await this.page.getByRole("navigation", { name: "Actions" }).getByRole("button", { name: "Refresh", exact: true }).click();
  }
  async useMyLocation(): Promise<void> {
    await this.page.getByRole("button", { name: /use my location/i }).click();
  }
  async pick(query: string, name: string | RegExp): Promise<void> {
    await this.search.fill(query);
    await this.page.locator('[data-action="pick"]').filter({ hasText: name }).first().click();
  }
}
