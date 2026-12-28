import { rmSync } from "node:fs";
import { test } from "@playwright/test";

test("remove the builds", () => rmSync(process.env.TRAIN_TIME_BUILDS!, { recursive: true, force: true }));
