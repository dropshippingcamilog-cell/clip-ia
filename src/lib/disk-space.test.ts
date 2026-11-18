import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DISK_RESERVE_BYTES, freeBytes, gigabytes, missingDiskSpace } from "@/lib/disk-space";

describe("disk space", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
  const makeDir = () => (dir = mkdtempSync(join(tmpdir(), "disk-space-")));

  it("reads the free space of a folder, and of one that does not exist yet", async () => {
    const free = await freeBytes(makeDir());
    expect(free).toBeGreaterThan(0);
    expect(await freeBytes(join(dir, "not", "created", "yet"))).toBeGreaterThan(0);
  });

  it("asks for nothing when what is needed fits, with or without the reserve", async () => {
    expect(await missingDiskSpace([{ path: makeDir(), bytes: 1024 }], 0)).toBe(0);
    expect(await missingDiskSpace([], DISK_RESERVE_BYTES)).toBe(0);
  });

  it("says how much is missing when it does not fit", async () => {
    const free = (await freeBytes(makeDir()))!;
    const huge = free + 5 * 1024 ** 3;
    const missing = await missingDiskSpace([{ path: dir, bytes: huge }], 0);
    expect(missing).toBeGreaterThan(4.9 * 1024 ** 3);
    expect(missing).toBeLessThan(5.1 * 1024 ** 3);
  });

  it("counts everything that has to fit on the same disk together", async () => {
    const free = (await freeBytes(makeDir()))!;
    const half = Math.ceil(free * 0.6);
    expect(await missingDiskSpace([{ path: dir, bytes: half }], 0)).toBe(0);
    expect(await missingDiskSpace([{ path: dir, bytes: half }, { path: join(dir, "sub"), bytes: half }], 0)).toBeGreaterThan(0);
  });

  it("does not block anything when the free space cannot be read", async () => {
    expect(await missingDiskSpace([{ path: "Z:\\no-such-disk\\x", bytes: 1e15 }], 0)).toBe(0);
  });

  it("writes sizes in plain gigabytes", () => {
    expect(gigabytes(5 * 1024 ** 3)).toBe("5.0");
    expect(gigabytes(12 * 1024 ** 3)).toBe("12");
  });
});
