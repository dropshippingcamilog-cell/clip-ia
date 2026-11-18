import Anthropic from "@anthropic-ai/sdk";
import { ProviderError } from "@/lib/providers/deepgram";
import { filterDeepgramModels, filterGeminiModels, filterGroqModels, filterOpenAiModels, filterOpenRouterModels, type ProviderId, type ProviderModels } from "@/lib/ai/catalog";

const TIMEOUT_MS = 20_000;

async function getJson(url: string, headers: Record<string, string>) {
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ProviderError("No se pudo conectar con el proveedor.", "provider_network_error", true);
  }
  if (response.status === 401 || response.status === 403) throw new ProviderError("El proveedor rechazó la clave de API.", "provider_auth_error", false);
  if (!response.ok) throw new ProviderError(`El proveedor respondió con un error (${response.status}).`, `provider_http_${response.status}`, response.status >= 500 || response.status === 429);
  return response.json() as Promise<unknown>;
}

function dataIds(body: unknown) {
  const data = (body as { data?: Array<{ id?: unknown }> })?.data;
  if (!Array.isArray(data)) throw new ProviderError("La lista de modelos no tiene el formato esperado.", "provider_invalid_response", true);
  return data.map((item) => item.id).filter((id): id is string => typeof id === "string");
}

/** Asks the provider for its current model list, so new models appear without code changes. Also validates the key. */
export async function fetchProviderModels(provider: ProviderId, apiKey: string): Promise<ProviderModels> {
  switch (provider) {
    case "anthropic": {
      const client = new Anthropic({ apiKey, maxRetries: 1, timeout: TIMEOUT_MS });
      const models: Array<{ id: string; label: string }> = [];
      try {
        for await (const model of client.models.list({ limit: 100 })) {
          if (model.lifecycle === "retired") continue;
          models.push({ id: model.id, label: model.display_name ? `${model.display_name} (${model.id})` : model.id });
        }
      } catch (error) {
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) throw new ProviderError("Anthropic rechazó la clave de API.", "provider_auth_error", false);
        if (error instanceof Anthropic.APIError) throw new ProviderError("Anthropic no devolvió la lista de modelos.", `provider_http_${error.status ?? "unknown"}`, true);
        throw new ProviderError("No se pudo conectar con Anthropic.", "provider_network_error", true);
      }
      return { clips: models, transcription: [] };
    }
    case "openai":
      return filterOpenAiModels(dataIds(await getJson("https://api.openai.com/v1/models", { Authorization: `Bearer ${apiKey}` })));
    case "groq": {
      const body = await getJson("https://api.groq.com/openai/v1/models", { Authorization: `Bearer ${apiKey}` });
      const ids = new Set(dataIds(body));
      // Groq reports each model's context window, which the filter uses to drop models too small for a transcript.
      const listed = ((body as { data: Array<{ id?: unknown; context_window?: unknown }> }).data)
        .filter((item): item is { id: string; context_window?: unknown } => typeof item.id === "string" && ids.has(item.id))
        .map((item) => ({ id: item.id, context_window: typeof item.context_window === "number" ? item.context_window : undefined }));
      return filterGroqModels(listed);
    }
    case "openrouter": {
      // The catalog is public; the key check is a separate call so a bad key is reported instead of silently accepted.
      await getJson("https://openrouter.ai/api/v1/key", { Authorization: `Bearer ${apiKey}` });
      const body = await getJson("https://openrouter.ai/api/v1/models", { Authorization: `Bearer ${apiKey}` }) as { data?: unknown };
      if (!Array.isArray(body?.data)) throw new ProviderError("La lista de modelos no tiene el formato esperado.", "provider_invalid_response", true);
      return filterOpenRouterModels(body.data as Parameters<typeof filterOpenRouterModels>[0]);
    }
    case "gemini": {
      const models: Parameters<typeof filterGeminiModels>[0] = [];
      let pageToken = "";
      for (let page = 0; page < 10; page += 1) {
        const query = new URLSearchParams({ pageSize: "1000", ...(pageToken ? { pageToken } : {}) });
        const body = await getJson(`https://generativelanguage.googleapis.com/v1beta/models?${query}`, { "x-goog-api-key": apiKey }) as { models?: typeof models; nextPageToken?: string };
        models.push(...(body.models ?? []));
        if (!body.nextPageToken) break;
        pageToken = body.nextPageToken;
      }
      return filterGeminiModels(models);
    }
    case "deepgram": {
      const body = await getJson("https://api.deepgram.com/v1/models", { Authorization: `Token ${apiKey}` }) as { stt?: unknown };
      // /v1/models does not require auth, so confirm the key against an authenticated endpoint.
      await getJson("https://api.deepgram.com/v1/projects", { Authorization: `Token ${apiKey}` });
      return filterDeepgramModels(Array.isArray(body?.stt) ? body.stt as Parameters<typeof filterDeepgramModels>[0] : []);
    }
  }
}
