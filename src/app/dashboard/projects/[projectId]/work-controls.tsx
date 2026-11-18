"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Pause, resume or cancel everything the project still has pending. Shown only while there is something to act on.
 * `waitingOnly`: the only pending work is waiting for a retry (e.g. a platform block), so "resume" means "try now".
 */
export function ProjectWorkControls({ projectId, active, paused, waitingOnly }: { projectId: string; active: boolean; paused: boolean; waitingOnly: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"" | "pause" | "resume" | "cancel">("");
  const [error, setError] = useState("");
  if (!active && !paused) return null;

  async function act(action: "pause" | "resume" | "cancel") {
    if (action === "cancel" && !confirm("¿Cancelar todo lo pendiente de este proyecto?\n\nSe detiene lo que esté en curso (importación, transcripción, búsqueda de clips, renders y miniaturas). Lo que ya terminó se conserva.")) return;
    setBusy(action);
    setError("");
    try {
      const response = await fetch(`/api/projects/${projectId}/work`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo aplicar la acción.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo aplicar la acción.");
    } finally {
      setBusy("");
    }
  }

  return <div className="work-controls">
    {paused || waitingOnly
      ? <button type="button" className="button button-primary button-small" disabled={Boolean(busy)} onClick={() => void act("resume")}>{busy === "resume" ? "Reanudando…" : paused ? "▶ Reanudar" : "↻ Reintentar ahora"}</button>
      : <button type="button" className="button button-soft button-small" disabled={Boolean(busy)} onClick={() => void act("pause")}>{busy === "pause" ? "Pausando…" : "❚❚ Pausar"}</button>}
    {paused && active && <button type="button" className="button button-soft button-small" disabled={Boolean(busy)} onClick={() => void act("pause")}>{busy === "pause" ? "Pausando…" : "❚❚ Pausar el resto"}</button>}
    <button type="button" className="button button-soft button-small work-cancel" disabled={Boolean(busy)} onClick={() => void act("cancel")}>{busy === "cancel" ? "Cancelando…" : "✕ Cancelar"}</button>
    {error && <p className="form-error">{error}</p>}
  </div>;
}
