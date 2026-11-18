import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uniqueNames, zipChunks, type ZipEntry } from "@/lib/zip-stream";

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "zip-stream-test-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

async function collect(entries: ZipEntry[]) {
  const chunks: Buffer[] = [];
  for await (const chunk of zipChunks(entries, new Date(2026, 10, 12, 10, 30, 0))) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Reads the archive back from its central directory, as unzip tools do. */
function readZip(zip: Buffer) {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files: Array<{ name: string; data: Buffer; crc: number }> = [];
  for (let index = 0; index < count; index += 1) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const crc = zip.readUInt32LE(at + 16);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    expect(zip.readUInt32LE(offset)).toBe(0x04034b50);
    const dataStart = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    files.push({ name, data: zip.subarray(dataStart, dataStart + size), crc });
    at += 46 + nameLength + extraLength;
  }
  return files;
}

describe("zipChunks", () => {
  it("stores each file with its name, bytes and checksum", async () => {
    await writeFile(join(directory, "a.mp4"), Buffer.alloc(200_000, 7));
    await writeFile(join(directory, "b.mp4"), "segundo");
    const zip = await collect([
      { name: "Primer-clip-con-portada.mp4", open: async () => ({ path: join(directory, "a.mp4") }) },
      { name: "Canción-ñandú.mp4", open: async () => ({ path: join(directory, "b.mp4") }) },
    ]);
    const files = readZip(zip);
    expect(files.map((file) => file.name)).toEqual(["Primer-clip-con-portada.mp4", "Canción-ñandú.mp4"]);
    expect(files[0].data.equals(Buffer.alloc(200_000, 7))).toBe(true);
    expect(files[1].data.toString()).toBe("segundo");
    for (const file of files) expect(file.crc).toBe(crc32(file.data) >>> 0);
  });

  it("opens each file only when the archive reaches it and cleans it up afterwards", async () => {
    await writeFile(join(directory, "a.mp4"), "uno");
    const events: string[] = [];
    const entry = (name: string): ZipEntry => ({
      name,
      open: async () => { events.push(`open ${name}`); return { path: join(directory, "a.mp4"), cleanup: async () => { events.push(`cleanup ${name}`); } }; },
    });
    const iterator = zipChunks([entry("1.mp4"), entry("2.mp4")]);
    // The first bytes (the entry header) go out before the file is prepared, so the download starts at once.
    const first = await iterator.next();
    expect(Buffer.from(first.value as Uint8Array).readUInt32LE(0)).toBe(0x04034b50);
    expect(events).toEqual([]);
    await iterator.next();
    expect(events).toEqual(["open 1.mp4"]);
    // A cancelled download stops the iteration: the file being sent is still cleaned up and the next one never opens.
    await iterator.return(undefined);
    expect(events).toEqual(["open 1.mp4", "cleanup 1.mp4"]);
  });

  it("makes an empty but valid archive when there is nothing to add", async () => {
    expect(readZip(await collect([]))).toEqual([]);
  });
});

describe("uniqueNames", () => {
  it("numbers repeated names before the extension", () => {
    expect(uniqueNames(["clip.mp4", "Clip.mp4", "clip.mp4", "otro.mp4"])).toEqual(["clip.mp4", "Clip-2.mp4", "clip-3.mp4", "otro.mp4"]);
  });
});
