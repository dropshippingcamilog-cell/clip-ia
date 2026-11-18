import "server-only";

import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { adminAuditLog, systemSettings } from "@/lib/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/ai/crypto";
import type { ParsedCookies } from "@/lib/imports";

// Browser cookies for link imports are session secrets: stored encrypted like provider API keys, never sent back.
const COOKIES_KEY = "import.cookies";
type StoredCookies = { sealed: string; count: number; domains: string[] };

export async function getImportCookiesStatus() {
  const [row] = await getDatabase().select({ value: systemSettings.value, updatedAt: systemSettings.updatedAt }).from(systemSettings).where(eq(systemSettings.key, COOKIES_KEY)).limit(1);
  if (!row) return { configured: false as const };
  const value = row.value as StoredCookies;
  return { configured: true as const, count: value.count, domains: value.domains, updatedAt: row.updatedAt.toISOString() };
}

/** Decrypted cookies.txt content for the worker, or null when none are stored or they cannot be read. */
export async function getImportCookies() {
  const [row] = await getDatabase().select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, COOKIES_KEY)).limit(1);
  if (!row) return null;
  try { return decryptSecret((row.value as StoredCookies).sealed); }
  catch { return null; }
}

export async function saveImportCookies(cookies: ParsedCookies, actorId: string) {
  const value: StoredCookies = { sealed: encryptSecret(cookies.content), count: cookies.count, domains: cookies.domains };
  const db = getDatabase();
  await db.insert(systemSettings).values({ key: COOKIES_KEY, value, updatedBy: actorId })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
  await db.insert(adminAuditLog).values({ actorId, action: "import.cookies_saved", resourceType: "import_settings", resourceId: "cookies", outcome: "success", details: { count: cookies.count, domains: cookies.domains } }).catch(() => undefined);
}

export async function removeImportCookies(actorId: string) {
  const db = getDatabase();
  await db.delete(systemSettings).where(eq(systemSettings.key, COOKIES_KEY));
  await db.insert(adminAuditLog).values({ actorId, action: "import.cookies_removed", resourceType: "import_settings", resourceId: "cookies", outcome: "success" }).catch(() => undefined);
}
