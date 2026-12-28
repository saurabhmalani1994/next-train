import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// This file is read again in every worker process, which must find the same folder.
process.env.TRAIN_TIME_BUILDS ??= mkdtempSync(join(tmpdir(), "tt-e2e-"));

export default defineConfig({
  testDir: "tests",
  outputDir: "test-results",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  forbidOnly: !!process.env.CI,
  retries: 0,
  // Tests share nothing but the finished builds.
  fullyParallel: true,
  reporter: "list",
  use: {
    actionTimeout: 5_000,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
  projects: [
    { name: "harness", testMatch: "harness.spec.ts" },
    { name: "build", testMatch: "build.setup.ts", teardown: "remove builds" },
    { name: "remove builds", testMatch: "build.teardown.ts" },
    { name: "app", testMatch: "journeys.spec.ts", dependencies: ["build"] },
  ],
});
