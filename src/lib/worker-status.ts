import "server-only";

import { eq } from "drizzle-orm";
import { Client } from "pg";
import { getDatabase } from "@/lib/db";
import { systemSettings } from "@/lib/db/schema";

// The worker writes this every 30 s; the web uses it to warn when queued videos have nobody to process them.
const HEARTBEAT_KEY = "worker.heartbeat";
export const HEARTBEAT_INTERVAL_MS = 30_000;
const STALE_AFTER_MS = 90_000;

export async function recordWorkerHeartbeat() {
  const value = { at: new Date().toISOString(), pid: process.pid };
  // During ball tracking the worker is so busy that logging in to PostgreSQL again takes 15 s or more, and the
  // heartbeat then went missing. The lock connection stays open for the worker's whole life, so it needs no login.
  if (lockClient) {
    await lockClient.query(
      "insert into system_settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()",
      [HEARTBEAT_KEY, JSON.stringify(value)],
    );
    return;
  }
  await getDatabase().insert(systemSettings).values({ key: HEARTBEAT_KEY, value })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedAt: new Date() } });
}

export async function isWorkerAlive() {
  const [row] = await getDatabase().select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, HEARTBEAT_KEY)).limit(1);
  const at = Date.parse((row?.value as { at?: string } | undefined)?.at ?? "");
  return Number.isFinite(at) && Date.now() - at < STALE_AFTER_MS;
}

/** Exit code a worker uses when another one is already running; the restart loops then wait longer before retrying. */
export const WORKER_BUSY_EXIT_CODE = 3;

let lockClient: Client | undefined;

/**
 * Makes this the only worker: a PostgreSQL advisory lock held on its own connection for the whole life of the
 * process. Two workers started in the same second (two "npm run dev", or a launcher and a dev server) both passed
 * the heartbeat check and then took each other's jobs; the lock lets exactly one through. The database releases it
 * by itself when the process dies, so a crash never leaves it stuck. False when another worker holds it.
 */
export async function acquireSingleWorkerLock() {
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000 });
  await client.connect();
  const result = await client.query<{ locked: boolean }>("select pg_try_advisory_lock(hashtext('clip-ia-video-worker')) as locked");
  if (!result.rows[0]?.locked) {
    await client.end().catch(() => undefined);
    return false;
  }
  // Losing the connection means losing the lock: stop rather than risk a second worker taking over the same jobs.
  client.on("error", (error) => {
    console.error("Worker lock connection lost; stopping so only one worker runs", { error: error.message });
    process.exit(1);
  });
  lockClient = client;
  return true;
}

export async function releaseSingleWorkerLock() {
  await lockClient?.end().catch(() => undefined);
  lockClient = undefined;
}

/** PID of another worker that is alive right now (fresh heartbeat and its process still exists), or null. */
export async function otherLiveWorker() {
  const [row] = await getDatabase().select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, HEARTBEAT_KEY)).limit(1);
  const value = row?.value as { at?: string; pid?: number } | undefined;
  const at = Date.parse(value?.at ?? "");
  const pid = value?.pid;
  if (!pid || pid === process.pid || !Number.isFinite(at) || Date.now() - at >= STALE_AFTER_MS) return null;
  try {
    // Signal 0 only checks that the process exists; a worker that was just killed no longer blocks its replacement.
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}
