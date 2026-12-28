import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLES, written } from "../scripts/make-samples.ts";
import { fixtureText } from "./helpers.ts";

test("the samples are what the script writes", () => {
  assert.equal(Object.keys(SAMPLES).length, 5);
  for (const [name, sample] of Object.entries(SAMPLES)) assert.equal(fixtureText(name), written(sample), name);
});
