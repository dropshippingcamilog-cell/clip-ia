// Streams a ZIP archive built from files on disk, without compressing (MP4 files do not shrink) and without knowing the
// files in advance: each entry opens its file only when the archive reaches it, so a download can start at once while
// later files are still being prepared (clips with a cover appended, for example). ZIP64 records are added when the
// archive passes 4 GB; a single entry must stay under 4 GB.
import { createReadStream } from "node:fs";
import { crc32 } from "node:zlib";

export type ZipSource = { path: string; cleanup?: () => Promise<void> };
export type ZipEntry = { name: string; open: () => Promise<ZipSource> };

const MAX32 = 0xffffffff;
const FLAGS = 0x0808; // bit 3: sizes and CRC follow the data; bit 11: UTF-8 names.

function dosDateTime(date: Date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

type Written = { name: Buffer; crc: number; size: number; offset: number };

/** The archive's bytes, in order. Stopping the iteration (a cancelled download) still runs each entry's cleanup. */
export async function* zipChunks(entries: Iterable<ZipEntry> | AsyncIterable<ZipEntry>, now = new Date()): AsyncGenerator<Uint8Array> {
  const { time, day } = dosDateTime(now);
  const written: Written[] = [];
  let offset = 0;
  for await (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAGS, 6);
    header.writeUInt16LE(0, 8); // stored
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(day, 12);
    header.writeUInt16LE(name.length, 26);
    const start = offset;
    // The header goes out before the file is prepared, so the browser starts the download right away (sizes and
    // checksum follow the data). open() must therefore not fail: the caller falls back to another file instead.
    yield Buffer.concat([header, name]);
    offset += header.length + name.length;
    const source = await entry.open();
    try {
      let crc = 0;
      let size = 0;
      for await (const chunk of createReadStream(source.path)) {
        const bytes = chunk as Buffer;
        crc = crc32(bytes, crc);
        size += bytes.length;
        if (size >= MAX32) throw new Error(`${entry.name} is too large for a ZIP entry`);
        yield bytes;
      }
      offset += size;
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc >>> 0, 4);
      descriptor.writeUInt32LE(size, 8);
      descriptor.writeUInt32LE(size, 12);
      yield descriptor;
      offset += descriptor.length;
      written.push({ name, crc: crc >>> 0, size, offset: start });
    } finally {
      await source.cleanup?.().catch(() => undefined);
    }
  }

  const directoryStart = offset;
  for (const file of written) {
    const zip64 = file.offset >= MAX32;
    const extra = zip64 ? Buffer.alloc(12) : Buffer.alloc(0);
    if (zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(file.offset), 4);
    }
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(zip64 ? 45 : 20, 4);
    header.writeUInt16LE(zip64 ? 45 : 20, 6);
    header.writeUInt16LE(FLAGS, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(file.crc, 16);
    header.writeUInt32LE(file.size, 20);
    header.writeUInt32LE(file.size, 24);
    header.writeUInt16LE(file.name.length, 28);
    header.writeUInt16LE(extra.length, 30);
    header.writeUInt32LE(zip64 ? MAX32 : file.offset, 42);
    const record = Buffer.concat([header, file.name, extra]);
    yield record;
    offset += record.length;
  }
  const directorySize = offset - directoryStart;

  if (written.length >= 0xffff || directoryStart >= MAX32 || directorySize >= MAX32) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(BigInt(44), 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(written.length), 24);
    record.writeBigUInt64LE(BigInt(written.length), 32);
    record.writeBigUInt64LE(BigInt(directorySize), 40);
    record.writeBigUInt64LE(BigInt(directoryStart), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset), 8);
    locator.writeUInt32LE(1, 16);
    yield Buffer.concat([record, locator]);
    offset += record.length + locator.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(written.length, 0xffff), 8);
  end.writeUInt16LE(Math.min(written.length, 0xffff), 10);
  end.writeUInt32LE(Math.min(directorySize, MAX32), 12);
  end.writeUInt32LE(Math.min(directoryStart, MAX32), 16);
  yield end;
}

/** Names that repeat get "-2", "-3"… before the extension, as file managers do. */
export function uniqueNames(names: string[]) {
  const used = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    let candidate = name;
    for (let copy = 2; used.has(candidate.toLowerCase()); copy += 1) candidate = `${base}-${copy}${extension}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
