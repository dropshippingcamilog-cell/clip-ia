import "server-only";

import { eq, inArray } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { adminAuditLog, aiProviders, systemSettings } from "@/lib/db/schema";
import { DEFAULT_MODELS, parseAiFallbackSelections, PROVIDERS, PROVIDER_IDS, isProviderId, type AiSelection, type Capability, type ProviderId } from "@/lib/ai/catalog";
import { decryptSecret, encryptSecret, keyHint } from "@/lib/ai/crypto";
import { fetchProviderModels } from "@/lib/ai/models";
import { runConfiguredAiFallback } from "@/lib/ai/fallback";
import { ProviderError } from "@/lib/providers/deepgram";

export const MODELS_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const warnedUnavailableFallbacks = new Set<string>();
const selectionKey = (capability: Capability) => `ai.${capability}`;
export const MODEL_ID_PATTERN = /^[\w.:/@+-]{1,200}$/;

export type ResolvedAi = AiSelection & { apiKey: string; source: "panel" | "env" };

async function audit(actorId: string, action: string, resourceId: string, outcome: string, details?: Record<string, unknown>) {
  await getDatabase().insert(adminAuditLog).values({ actorId, action, resourceType: "ai_provider", resourceId, outcome, details }).catch(() => undefined);
}

export async function listProviderStatus() {
  const rows = await getDatabase().select({
    provider: aiProviders.provider,
    keyHint: aiProviders.keyHint,
    models: aiProviders.models,
    modelsFetchedAt: aiProviders.modelsFetchedAt,
    modelsError: aiProviders.modelsError,
    updatedAt: aiProviders.updatedAt,
  }).from(aiProviders);
  const byId = new Map(rows.map((row) => [row.provider, row]));
  return PROVIDER_IDS.map((id) => ({ ...PROVIDERS[id], configured: byId.has(id), ...(byId.get(id) ?? {}) }));
}

/** Validates the key by listing the provider's models, then stores it encrypted together with that list. */
export async function saveProviderKey(provider: ProviderId, apiKey: string, actorId: string) {
  const models = await fetchProviderModels(provider, apiKey);
  const now = new Date();
  const values = { encryptedKey: encryptSecret(apiKey), keyHint: keyHint(apiKey), models, modelsFetchedAt: now, modelsError: null, updatedAt: now, updatedBy: actorId };
  await getDatabase().insert(aiProviders).values({ provider, ...values }).onConflictDoUpdate({ target: aiProviders.provider, set: values });
  await audit(actorId, "ai_provider.key_saved", provider, "success", { clipModels: models.clips.length, transcriptionModels: models.transcription.length });
  return models;
}

export async function removeProvider(provider: ProviderId, actorId: string) {
  await getDatabase().delete(aiProviders).where(eq(aiProviders.provider, provider));
  await audit(actorId, "ai_provider.key_removed", provider, "success");
}

async function storedKey(provider: ProviderId) {
  const [row] = await getDatabase().select({ encryptedKey: aiProviders.encryptedKey }).from(aiProviders).where(eq(aiProviders.provider, provider)).limit(1);
  if (!row) return null;
  try { return decryptSecret(row.encryptedKey); }
  catch { return null; }
}

export async function refreshProviderModels(provider: ProviderId) {
  const apiKey = await storedKey(provider);
  if (!apiKey) throw new ProviderError("Este proveedor no tiene una clave guardada o no se pudo descifrar.", "provider_not_configured", false);
  try {
    const models = await fetchProviderModels(provider, apiKey);
    await getDatabase().update(aiProviders).set({ models, modelsFetchedAt: new Date(), modelsError: null }).where(eq(aiProviders.provider, provider));
    return models;
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo actualizar la lista de modelos.";
    await getDatabase().update(aiProviders).set({ modelsError: message }).where(eq(aiProviders.provider, provider));
    throw error;
  }
}

/** Keeps model lists current so newly released models show up on their own. */
export async function refreshStaleProviderModels(maxAgeMs = MODELS_MAX_AGE_MS) {
  const rows = await getDatabase().select({ provider: aiProviders.provider, modelsFetchedAt: aiProviders.modelsFetchedAt }).from(aiProviders);
  const cutoff = Date.now() - maxAgeMs;
  let refreshed = 0;
  for (const row of rows) {
    if (!isProviderId(row.provider) || (row.modelsFetchedAt && row.modelsFetchedAt.getTime() > cutoff)) continue;
    await refreshProviderModels(row.provider).then(() => { refreshed += 1; }).catch(() => undefined);
  }
  return refreshed;
}

export async function getSelections(): Promise<Partial<Record<Capability, AiSelection>>> {
  const rows = await getDatabase().select({ key: systemSettings.key, value: systemSettings.value }).from(systemSettings).where(inArray(systemSettings.key, [selectionKey("clips"), selectionKey("transcription")]));
  const result: Partial<Record<Capability, AiSelection>> = {};
  for (const row of rows) {
    const value = row.value as Partial<AiSelection> | null;
    const capability = row.key === selectionKey("clips") ? "clips" : "transcription";
    if (value && isProviderId(value.provider) && typeof value.model === "string") result[capability] = { provider: value.provider, model: value.model };
  }
  return result;
}

export async function saveSelection(capability: Capability, selection: AiSelection, actorId: string) {
  if (!PROVIDERS[selection.provider].capabilities.includes(capability)) throw new Error(`${PROVIDERS[selection.provider].label} no se puede usar para esta función.`);
  if (!MODEL_ID_PATTERN.test(selection.model)) throw new Error("El identificador del modelo no es válido.");
  if (!(await storedKey(selection.provider))) throw new Error("Primero guarda una clave válida para este proveedor.");
  const db = getDatabase();
  await db.insert(systemSettings).values({ key: selectionKey(capability), value: selection, updatedBy: actorId })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value: selection, updatedBy: actorId, updatedAt: new Date() } });
  await audit(actorId, "ai_selection.saved", capability, "success", { provider: selection.provider, model: selection.model });
}

/** Stored key for a provider, or the .env key for the providers that have one. */
export async function getProviderKey(provider: ProviderId) {
  const stored = await storedKey(provider);
  if (stored) return stored;
  if (provider === "anthropic") return process.env.ANTHROPIC_API_KEY || null;
  if (provider === "deepgram") return process.env.DEEPGRAM_API_KEY || null;
  return null;
}

function envFallback(capability: Capability): ResolvedAi | null {
  if (capability === "clips" && process.env.ANTHROPIC_API_KEY) return { provider: "anthropic", model: process.env.CLIP_MODEL || "claude-opus-5-5", apiKey: process.env.ANTHROPIC_API_KEY, source: "env" };
  if (capability === "transcription" && process.env.DEEPGRAM_API_KEY) return { provider: "deepgram", model: process.env.TRANSCRIPTION_MODEL || "nova-3", apiKey: process.env.DEEPGRAM_API_KEY, source: "env" };
  return null;
}

/**
 * Provider, model and key to use for a capability: the admin panel choice first, then the .env keys,
 * then any configured provider that supports the capability.
 */
export async function resolveAi(capability: Capability): Promise<ResolvedAi | null> {
  const selection = (await getSelections())[capability];
  if (selection) {
    const apiKey = await storedKey(selection.provider);
    if (apiKey) return { ...selection, apiKey, source: "panel" };
  }
  const fromEnv = envFallback(capability);
  if (fromEnv) return fromEnv;
  const rows = await getDatabase().select({ provider: aiProviders.provider, models: aiProviders.models }).from(aiProviders);
  for (const id of PROVIDER_IDS) {
    const row = rows.find((item) => item.provider === id);
    if (!row || !PROVIDERS[id].capabilities.includes(capability)) continue;
    const listed = row.models?.[capability] ?? [];
    const preferred = DEFAULT_MODELS[id]?.[capability];
    const model = preferred && listed.some((item) => item.id === preferred) ? preferred : listed[0]?.id ?? preferred;
    const apiKey = model ? await storedKey(id) : null;
    if (model && apiKey) return { provider: id, model, apiKey, source: "panel" };
  }
  return null;
}

/**
 * Adds only explicitly configured backup models. There is no implicit provider switch, which avoids unexpected
 * charges when a different provider or model is selected.
 */
export async function resolveAiChain(capability: Capability, primary?: ResolvedAi | null): Promise<ResolvedAi[]> {
  const selected = primary === undefined ? await resolveAi(capability) : primary;
  if (!selected) return [];
  const envName = capability === "clips" ? "AI_CLIPS_FALLBACKS" : "AI_TRANSCRIPTION_FALLBACKS";
  const seen = new Set([`${selected.provider}:${selected.model}`]);
  const chain: ResolvedAi[] = [selected];
  for (const fallback of parseAiFallbackSelections(capability, process.env[envName])) {
    const key = `${fallback.provider}:${fallback.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const apiKey = await getProviderKey(fallback.provider);
    if (apiKey) chain.push({ ...fallback, apiKey, source: "env" });
    else if (!warnedUnavailableFallbacks.has(`${envName}:${key}`)) {
      warnedUnavailableFallbacks.add(`${envName}:${key}`);
      console.warn("Configured AI fallback has no saved provider key", { capability, provider: fallback.provider, model: fallback.model, setting: envName });
    }
  }
  return chain;
}

/** Runs an AI operation on the selected model and any explicitly configured backups, returning the successful model. */
export async function withConfiguredAiFallback<T>(capability: Capability, primary: ResolvedAi, operation: (ai: ResolvedAi) => Promise<T>): Promise<{ value: T; ai: ResolvedAi }> {
  const chain = await resolveAiChain(capability, primary);
  const result = await runConfiguredAiFallback(chain, operation, (failed, next, error) => {
    console.warn("AI provider failed; trying an explicitly configured backup", {
      capability,
      failedProvider: failed.provider,
      failedModel: failed.model,
      fallbackProvider: next.provider,
      fallbackModel: next.model,
      errorCode: error.code,
    });
  });
  return { value: result.value, ai: result.candidate };
}

export async function isConfigured(capability: Capability) {
  return Boolean(await resolveAi(capability).catch(() => null));
}
