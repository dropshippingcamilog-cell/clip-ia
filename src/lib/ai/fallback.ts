import { isCancelled } from "@/lib/cancellation";
import { ProviderError } from "@/lib/providers/deepgram";

export type AiFallbackCandidate = { provider: string; model: string };
type FallbackLogger<TCandidate extends AiFallbackCandidate> = (failed: TCandidate, next: TCandidate, error: ProviderError) => void;

function isProviderFailure(error: unknown): error is ProviderError {
  if (!(error instanceof ProviderError)) return false;
  return error.retryable || error.code === "llm_auth_error" || error.code === "llm_model_not_found"
    || /_http_(401|403|404|408|429|5\d\d)$/.test(error.code);
}

/** Tries explicitly supplied providers in order, switching only after a provider-level failure. */
export async function runConfiguredAiFallback<T, TCandidate extends AiFallbackCandidate>(
  candidates: TCandidate[],
  operation: (candidate: TCandidate) => Promise<T>,
  onFallback?: FallbackLogger<TCandidate>,
): Promise<{ value: T; candidate: TCandidate }> {
  let lastError: unknown;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    try {
      return { value: await operation(candidate), candidate };
    } catch (error) {
      lastError = error;
      const next = candidates[index + 1];
      // Stopped by the user: never switch provider, just stop.
      if (!next || !isProviderFailure(error) || isCancelled()) throw error;
      onFallback?.(candidate, next, error);
    }
  }
  throw lastError ?? new ProviderError("No hay un proveedor de IA disponible para esta tarea.", "provider_not_configured", false);
}
