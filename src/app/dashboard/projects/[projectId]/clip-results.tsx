"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import { Icon, type IconName } from "@/app/icons";

type Rating = "great" | "ok" | "poor";
const OPTIONS: Array<{ rating: Rating; label: string; icon: IconName }> = [
  { rating: "great", label: "Funcionó", icon: "trendUp" },
  { rating: "ok", label: "Normal", icon: "minus" },
  { rating: "poor", label: "No funcionó", icon: "trendDown" },
];

/** "How did it do?": the creator notes the result of a published clip; new clip searches learn from these notes. */
export function ClipResults({ clip }: { clip: ClipView }) {
  const router = useRouter();
  const saved = clip.performance ?? null;
  const [views, setViews] = useState(saved?.views !== undefined ? String(saved.views) : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function save(rating: Rating | null) {
    setBusy(true);
    setMessage("");
    try {
      const count = Number(views.replace(/[.\s,]/g, ""));
      const response = await fetch(`/api/clips/${clip.id}/performance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating, ...(rating && views.trim() && Number.isFinite(count) ? { views: Math.max(0, Math.round(count)) } : {}) }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo guardar el resultado.");
      setMessage(rating ? "Guardado: las próximas búsquedas tendrán en cuenta este resultado." : "Resultado borrado.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo guardar el resultado.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="clip-results">
    <span className="clip-panel-label">¿Cómo le fue al publicarlo?</span>
    <div className="clip-results-options" role="group" aria-label="Resultado del clip publicado">
      {OPTIONS.map((option) => <button key={option.rating} type="button" data-rating={option.rating} className={`clip-result-option${saved?.rating === option.rating ? " is-selected" : ""}`} aria-pressed={saved?.rating === option.rating} disabled={busy} onClick={() => void save(option.rating)}><Icon name={option.icon} size={22} />{option.label}</button>)}
    </div>
    <div className="clip-results-row">
      <label className="clip-results-views">Vistas<input inputMode="numeric" value={views} maxLength={14} placeholder="Opcional" onChange={(event) => setViews(event.target.value)} disabled={busy} /></label>
      {saved && <button type="button" className="clip-chip-button" disabled={busy} onClick={() => void save(null)}>Borrar</button>}
    </div>
    <small className="clip-results-hint">La IA aprende de tus resultados al buscar nuevos clips. Escribe las vistas antes de elegir el resultado.</small>
    {message && <p className="clips-message" role="status">{message}</p>}
  </div>;
}
