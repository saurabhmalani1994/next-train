/** Builds zip files for tests. */
import { crc32, deflateRawSync } from "node:zlib";

export interface Entry {
  name: string;
  content: string;
  method?: 0 | 8;
  /** Bytes of extra field in the local and central headers. */
  extra?: [local: number, central: number];
  /** Size to claim instead of the true one. */
  claim?: number;
}

export function zip(entries: Entry[], comment = ""): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, content, method = 8, extra = [0, 0], claim } of entries) {
    const raw = Buffer.from(content);
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra[0], 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(claim ?? raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra[1], 30);
    central.writeUInt32LE(offset, 42);
    files.push(local, Buffer.from(name), Buffer.alloc(extra[0]), data);
    directory.push(central, Buffer.from(name), Buffer.alloc(extra[1]));
    offset += 30 + name.length + extra[0] + data.length;
  }
  const size = directory.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...files, ...directory, end, Buffer.from(comment)]);
}
