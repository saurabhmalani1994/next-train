import assert from "node:assert/strict";
import { test } from "node:test";
import { csvRecords } from "@train-time/data/csv";
import { zip } from "@train-time/data/test-zips";
import { unzip } from "@train-time/data/zip";

test("the readers other packages use are exported by name", () => {
  const files = unzip(zip([{ name: "a.txt", content: "a,b\n1,2\n" }]), ["a.txt"]);
  assert.deepEqual([...csvRecords(Buffer.from(files["a.txt"]).toString(), ["a"])], [{ a: "1", b: "2" }]);
});
