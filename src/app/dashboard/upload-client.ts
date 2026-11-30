// Browser-side upload flow shared by the dashboard quick start and the project upload form.
import type { ClipGenerationRequest } from "@/lib/clips/select";

export const ACCEPTED_MEDIA = "video/mp4,video/quicktime,video/webm,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/flac,audio/ogg,.m4a";
export type HookPanelSelection = { file: File; startSeconds: number };

export function fileMime(file: File) {
  if (file.type) return file.type;
  const extension = file.name.toLowerCase().split(".").pop();
  const types: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", m4a: "audio/mp4" };
  return types[extension ?? ""] ?? "application/octet-stream";
}

const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const UPLOAD_CONTROL_TIMEOUT_MS = 30_000;
const UPLOAD_CHUNK_TIMEOUT_MS = 120_000;
const UPLOAD_FINALIZE_TIMEOUT_MS = 15 * 60_000;

async function uploadFetch(input: RequestInfo | URL, init: RequestInit, timeoutMs: number, timeoutMessage: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) throw new Error(timeoutMessage);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function uploadSessionStorageKey(projectId: string, file: File, purpose = "source") {
  const purposePart = purpose === "source" ? "" : `:${purpose}`;
  return `clip-ia-upload:${projectId}${purposePart}:${file.name}:${file.size}:${file.lastModified}`;
}

function getUploadSessionKey(projectId: string, file: File, purpose = "source") {
  const storageKey = uploadSessionStorageKey(projectId, file, purpose);
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) return { key: saved, storageKey };
    const key = crypto.randomUUID();
    localStorage.setItem(storageKey, key);
    return { key, storageKey };
  } catch {
    return { key: crypto.randomUUID(), storageKey: null };
  }
}

async function uploadOffset(assetId: string) {
  const response = await uploadFetch(`/api/uploads/${assetId}/chunks`, { cache: "no-store" }, UPLOAD_CONTROL_TIMEOUT_MS, "El servidor no respondió al consultar el avance. Vuelve a intentarlo para reanudar la carga.");
  const body = await json(response);
  if (!response.ok || typeof body.offset !== "number") throw new Error((body.message as string) ?? "No se pudo consultar la carga reanudable.");
  return body.offset;
}

/** Resumes an upload from its confirmed byte offset and retries interrupted chunks. */
async function putFileResumably(assetId: string, file: File, onProgress: (value: number) => void) {
  let offset = await uploadOffset(assetId);
  if (!Number.isInteger(offset) || offset < 0 || offset > file.size) throw new Error("El avance guardado no coincide con este archivo. Vuelve a seleccionarlo.");
  onProgress(Math.round((offset / file.size) * 100));
  let retries = 0;
  while (offset < file.size) {
    const end = Math.min(file.size, offset + UPLOAD_CHUNK_BYTES);
    try {
      const response = await uploadFetch(`/api/uploads/${assetId}/chunks`, {
        method: "PUT",
        headers: { "Content-Range": `bytes ${offset}-${end - 1}/${file.size}`, "Content-Type": fileMime(file) },
        body: file.slice(offset, end),
      }, UPLOAD_CHUNK_TIMEOUT_MS, "La conexión dejó de responder durante la carga. Vuelve a intentarlo; se continuará desde los bytes recibidos.");
      const body = await json(response);
      if (!response.ok) {
        if (typeof body.offset === "number" && body.offset >= 0 && body.offset <= file.size) {
          offset = body.offset;
          onProgress(Math.round((offset / file.size) * 100));
          if (offset === end) { retries = 0; continue; }
        }
        throw new Error((body.message as string) ?? "No se pudo enviar este fragmento.");
      }
      offset = typeof body.offset === "number" ? body.offset : end;
      retries = 0;
      onProgress(Math.round((offset / file.size) * 100));
    } catch (error) {
      if (retries >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400 * (retries + 1)));
      offset = await uploadOffset(assetId);
      retries += 1;
    }
  }
}

async function json(response: Response) {
  return response.json().catch(() => ({} as Record<string, unknown>));
}

export async function createProject(name: string) {
  const response = await fetch("/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.slice(0, 100) || "Proyecto sin nombre" }) });
  const body = await json(response);
  if (!response.ok) throw new Error((body.message as string) ?? "No se pudo crear el proyecto.");
  return (body.project as { id: string }).id;
}

/** Reserves the asset, transfers the bytes and asks the server to verify the real content. Returns the asset id. */
export async function uploadMedia(projectId: string, file: File, onProgress: (value: number) => void, hookPanel?: HookPanelSelection, kingLeagueLogo?: File) {
  const session = getUploadSessionKey(projectId, file);
  const setup = await uploadFetch("/api/uploads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, name: file.name, size: file.size, type: fileMime(file), sessionKey: session.key }),
  }, UPLOAD_CONTROL_TIMEOUT_MS, "El servidor tardó demasiado en preparar la carga. Vuelve a intentarlo.");
  const setupBody = await json(setup);
  if (!setup.ok) throw new Error((setupBody.message as string) ?? "No se pudo preparar el archivo.");
  const { asset } = setupBody as { asset: { id: string } };
  await putFileResumably(asset.id, file, onProgress);
  const complete = await uploadFetch(`/api/uploads/${asset.id}/complete`, { method: "POST" }, UPLOAD_FINALIZE_TIMEOUT_MS, "La verificación del archivo tardó demasiado. Recarga el proyecto para comprobar si terminó antes de volver a cargarlo.");
  const completeBody = await json(complete);
  if (!complete.ok) throw new Error((completeBody.message as string) ?? "No se pudo verificar la carga.");
  if (session.storageKey) localStorage.removeItem(session.storageKey);
  if (kingLeagueLogo) await uploadKingLeagueLogo(asset.id, kingLeagueLogo);
  if (hookPanel) await uploadHookPanel(projectId, asset.id, hookPanel, onProgress);
  return asset.id;
}

/** Stores the Hook lower panel as either a still image or a private, independently tracked video. */
export async function uploadHookPanel(projectId: string, assetId: string, selection: HookPanelSelection, onProgress: (value: number) => void = () => undefined) {
  if (!fileMime(selection.file).startsWith("video/")) {
    const data = new FormData();
    data.append("image", selection.file);
    const response = await uploadFetch(`/api/uploads/${assetId}/hook-image`, { method: "POST", body: data }, UPLOAD_FINALIZE_TIMEOUT_MS, "El servidor tardó demasiado en guardar el medio de Hook. Vuelve a intentarlo.");
    const body = await json(response);
    if (!response.ok) throw new Error((body.message as string) ?? "No se pudo guardar el medio del panel Hook.");
    return { kind: "image" as const, durationSeconds: null };
  }

  const session = getUploadSessionKey(projectId, selection.file, `hook-video:${assetId}`);
  const setup = await uploadFetch("/api/uploads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, name: selection.file.name, size: selection.file.size, type: fileMime(selection.file), sessionKey: session.key, hookVideoParentAssetId: assetId }),
  }, UPLOAD_CONTROL_TIMEOUT_MS, "El servidor tardó demasiado en preparar el video inferior de Hook. Vuelve a intentarlo.");
  const setupBody = await json(setup);
  if (!setup.ok) throw new Error((setupBody.message as string) ?? "No se pudo preparar el video inferior de Hook.");
  const { asset } = setupBody as { asset: { id: string } };
  await putFileResumably(asset.id, selection.file, onProgress);
  const complete = await uploadFetch(`/api/uploads/${asset.id}/complete`, { method: "POST" }, UPLOAD_FINALIZE_TIMEOUT_MS, "La verificación del video inferior tardó demasiado. Recarga el proyecto para comprobar si terminó antes de volver a cargarlo.");
  const completeBody = await json(complete);
  if (!complete.ok) throw new Error((completeBody.message as string) ?? "No se pudo verificar el video inferior.");
  if (session.storageKey) localStorage.removeItem(session.storageKey);
  const response = await uploadFetch(`/api/uploads/${assetId}/hook-video`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ videoAssetId: asset.id, startSeconds: selection.startSeconds }),
  }, UPLOAD_FINALIZE_TIMEOUT_MS, "El servidor tardó demasiado en preparar el video inferior de Hook. Vuelve a intentarlo.");
  const body = await json(response);
  if (!response.ok) throw new Error((body.message as string) ?? "No se pudo asociar el video al panel Hook.");
  return { kind: "video" as const, durationSeconds: Number(body.durationSeconds) };
}

/** Uploads or replaces the private campaign logo associated with a video. */
export async function uploadKingLeagueLogo(assetId: string, image: File) {
  const data = new FormData();
  data.append("image", image);
  const response = await fetch(`/api/uploads/${assetId}/king-league-logo`, { method: "POST", body: data });
  const body = await json(response);
  if (!response.ok) throw new Error((body.message as string) ?? "No se pudo guardar el logo de King League Italy.");
}

/** Starts transcription; clip detection follows automatically on the worker when configured. */
export function clipPreferencesQuery(preferences: ClipGenerationRequest) {
  return new URLSearchParams({
    maxClips: String(preferences.maxClips),
    selectionPolicy: preferences.selectionPolicy ?? "quality",
    layout: preferences.layout,
    duration: preferences.duration ?? "auto",
    contentMode: preferences.contentMode ?? "general",
    ...(preferences.contentMode === "kick_streamer" && preferences.kickStreamerProfile ? { kickStreamerProfile: preferences.kickStreamerProfile } : {}),
    motionTarget: preferences.motionTarget ?? "auto",
    ...(preferences.contentMode === "movie_story" && preferences.movieNarrationVoice ? { movieNarrationVoice: preferences.movieNarrationVoice } : {}),
    ...(preferences.contentMode === "movie_highlights" && preferences.movieHighlightTypes?.length ? { movieHighlightTypes: preferences.movieHighlightTypes.join(",") } : {}),
    ...(preferences.contentMode === "movie_highlights" && preferences.movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: "1" } : {}),
    ...(preferences.focus?.trim() ? { focus: preferences.focus.trim() } : {}),
    ...(preferences.autoLayout ? { autoLayout: "1" } : {}),
    ...(preferences.busyScene ? { busyScene: "1" } : {}),
  }).toString();
}

export async function startTranscription(assetId: string, preferences?: ClipGenerationRequest) {
  const response = await fetch(`/api/assets/${assetId}/analyze`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(preferences ?? {}) });
  const body = await json(response);
  if (!response.ok) throw new Error((body.message as string) ?? "No se pudo iniciar el análisis.");
}
