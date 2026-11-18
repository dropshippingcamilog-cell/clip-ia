import { stat, statfs } from "node:fs/promises";
import { dirname } from "node:path";

// Free space on the disk. With no limit on the size of an import, the disk is what can run out: better a clear message
// before a long download or conversion than a half-written file and a failure in the middle of it.

/** Space always left free for the database, the logs and the next renders. */
export const DISK_RESERVE_BYTES = 10 * 1024 ** 3;

export type DiskNeed = { path: string; bytes: number };

/** Free bytes on the disk that holds `path` (or the nearest folder above it that exists); null when it cannot be read. */
export async function freeBytes(path: string): Promise<number | null> {
  let current = path;
  for (let step = 0; step < 12; step += 1) {
    try {
      const info = await statfs(current);
      return Number(info.bavail) * Number(info.bsize);
    } catch {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
  return null;
}

/** An id that is the same for every path on the same disk (null when unknown, then each path counts on its own). */
async function diskId(path: string): Promise<string | null> {
  let current = path;
  for (let step = 0; step < 12; step += 1) {
    try {
      return String((await stat(current)).dev);
    } catch {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
  return null;
}

/**
 * Bytes that are missing for these needs, each disk counted once with everything that has to fit on it plus the reserve;
 * 0 when everything fits or when the free space cannot be read (then nothing is blocked).
 */
export async function missingDiskSpace(needs: DiskNeed[], reserve = DISK_RESERVE_BYTES): Promise<number> {
  const groups = new Map<string, { path: string; bytes: number }>();
  for (const [index, need] of needs.entries()) {
    const key = (await diskId(need.path)) ?? `path-${index}`;
    const group = groups.get(key);
    if (group) group.bytes += need.bytes;
    else groups.set(key, { path: need.path, bytes: need.bytes });
  }
  let missing = 0;
  for (const group of groups.values()) {
    const free = await freeBytes(group.path);
    if (free === null) continue;
    missing = Math.max(missing, group.bytes + reserve - free);
  }
  return Math.max(0, Math.ceil(missing));
}

export const gigabytes = (bytes: number) => (bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1);
