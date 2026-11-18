import "server-only";

import { eq, sql } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { systemSettings } from "@/lib/db/schema";
import type { ProviderId } from "@/lib/ai/catalog";

// Results of «Probar modelo», kept so the model list can show which models answered and which asked for payment.
const CHECKS_KEY = "ai.model-checks";

export type ModelCheck = { status: "ok" | "payment_required"; at: string };
export type ModelChecks = Record<string, ModelCheck>;

export const modelCheckKey = (provider: ProviderId, model: string) => `${provider}:${model}`;

export async function getModelChecks(): Promise<ModelChecks> {
  const [row] = await getDatabase().select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, CHECKS_KEY)).limit(1);
  const value = row?.value;
  return value && typeof value === "object" && !Array.isArray(value) ? value as ModelChecks : {};
}

export async function recordModelCheck(provider: ProviderId, model: string, status: ModelCheck["status"]) {
  const entry = { [modelCheckKey(provider, model)]: { status, at: new Date().toISOString() } };
  // Merged inside the database so two tests finishing at the same time do not overwrite each other.
  await getDatabase().insert(systemSettings).values({ key: CHECKS_KEY, value: entry })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value: sql`${systemSettings.value} || ${JSON.stringify(entry)}::jsonb`, updatedAt: new Date() } });
}
