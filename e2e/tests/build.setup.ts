import { test } from "@playwright/test";
import { buildAll } from "../support/builds.ts";

test("build the web app three times", async () => {
  test.setTimeout(120_000);
  await buildAll();
});
