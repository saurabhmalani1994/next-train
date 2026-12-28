import assert from "node:assert/strict";
import { test } from "node:test";
import { unzip } from "../src/zip.ts";
import { zip } from "./zips.ts";

const content = "trip_id,departure_time\n1,10:00:00\n".repeat(20);
const read = (z: Uint8Array, names = ["a.txt", "b.txt"]) =>
  Object.fromEntries(Object.entries(unzip(z, names)).map(([n, b]) => [n, Buffer.from(b).toString()]));
const two = () => zip([{ name: "a.txt", content, extra: [7, 11] }, { name: "b.txt", content: "b", method: 0, extra: [3, 5] }]);

test("reads stored and deflated entries, with extra fields, and only those asked for", () => {
  assert.deepEqual(read(two()), { "a.txt": content, "b.txt": "b" });
  assert.deepEqual(read(two(), ["b.txt"]), { "b.txt": "b" });
  assert.deepEqual(read(zip([{ name: "a.txt", content }], "a comment with PK\x05\x06 in it")), { "a.txt": content });
});

test("a one-bit flip fails the CRC check", () => {
  const bad = zip([{ name: "a.txt", content, method: 0 }]);
  bad[30 + "a.txt".length + 40] ^= 1;
  assert.throws(() => unzip(bad, ["a.txt"]), /CRC-32 mismatch/);
});

test("a truncated file fails", () => {
  assert.throws(() => unzip(two().subarray(0, 60), ["a.txt"]), /truncated/);
});

test("a wrong entry count fails instead of skipping files", () => {
  for (const count of [1, 3]) {
    const bad = two();
    bad.writeUInt16LE(count, bad.length - 12);
    assert.throws(() => unzip(bad, ["a.txt"]), /wrong entry count/);
  }
});

test("a damaged name fails instead of hiding the file", () => {
  for (const which of ["indexOf", "lastIndexOf"] as const) {
    const bad = two();
    bad[bad[which]("b.txt")] ^= 1;
    assert.throws(() => unzip(bad, ["b.txt"]), /two headers disagree/);
  }
});

test("a wrong directory size fails", () => {
  const bad = two();
  bad.writeUInt32LE(10, bad.length - 10);
  assert.throws(() => unzip(bad, ["a.txt"]), /wrong size or offset/);
});

test("inflating stops at the stated size", () => {
  const bomb = zip([{ name: "a.txt", content: "0".repeat(1_000_000), claim: 10 }]);
  assert.throws(() => unzip(bomb, ["a.txt"]), { code: "ERR_BUFFER_TOO_LARGE" });
  assert.throws(() => unzip(zip([{ name: "a.txt", content, claim: 0x7fffffff }]), ["a.txt"]), /over the limit/);
});
