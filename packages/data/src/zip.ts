/** Minimal zip reader that checks each entry's size and CRC-32, so a damaged download cannot build. */
import { crc32, inflateRawSync } from "node:zlib";

/** No file in these feeds is near this; a header asking for more is not to be trusted. */
const MAX_ENTRY = 256 * 1024 * 1024;

export function unzip(zip: Uint8Array, wanted: readonly string[]): Record<string, Uint8Array> {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  // End of central directory record: 22 bytes, then a comment whose length it states, up to the end of the file.
  let end = buf.length - 22;
  while (end >= 0 && !(buf.readUInt32LE(end) === 0x06054b50 && end + 22 + buf.readUInt16LE(end + 20) === buf.length)) end--;
  if (end < 0) throw new Error("Not a zip file, or it is truncated");

  const out: Record<string, Uint8Array> = {};
  // Walk the whole directory by its size, then compare with the stated count, so no entry is skipped unnoticed.
  let at = buf.readUInt32LE(end + 16);
  const directoryEnd = at + buf.readUInt32LE(end + 12);
  if (directoryEnd !== end) throw new Error("Damaged zip directory: wrong size or offset");
  let entries = 0;
  for (; at < directoryEnd; entries++) {
    if (at + 46 > directoryEnd || buf.readUInt32LE(at) !== 0x02014b50) throw new Error("Damaged zip directory");
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    // The name is stored twice. If they differ, a wanted file could be passed over as some other file.
    if (buf.readUInt32LE(local) !== 0x04034b50 || buf.toString("utf8", local + 30, local + 30 + buf.readUInt16LE(local + 26)) !== name) {
      throw new Error(`Damaged zip entry ${name}: its two headers disagree`);
    }
    if (!wanted.includes(name)) continue;
    if (size > MAX_ENTRY) throw new Error(`${name} claims ${size} bytes, over the limit`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error(`${name} uses unsupported zip method ${method}`);
    // Stop inflating at the stated size, so a small download cannot fill memory.
    const bytes = method === 8 ? inflateRawSync(data, { maxOutputLength: Math.max(size, 1) }) : data;
    if (bytes.length !== size || crc32(bytes) !== crc) throw new Error(`${name} is corrupt (size or CRC-32 mismatch)`);
    out[name] = bytes;
  }
  if (entries !== buf.readUInt16LE(end + 10)) throw new Error("Damaged zip directory: wrong entry count");
  return out;
}
