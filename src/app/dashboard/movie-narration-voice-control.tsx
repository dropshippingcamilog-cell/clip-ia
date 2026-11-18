"use client";

import { useEffect, useState } from "react";
import { DEFAULT_MOVIE_NARRATION_VOICE, MOVIE_NARRATION_VOICE_LABELS, type MovieNarrationVoice } from "@/lib/clips/movie-narration-voices";

export function MovieNarrationVoiceControl({ voices, value, onChange, disabled = false }: {
  voices: MovieNarrationVoice[];
  value: MovieNarrationVoice;
  onChange: (voice: MovieNarrationVoice) => void;
  disabled?: boolean;
}) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedVoice = voices.includes(value) ? value : voices[0] ?? DEFAULT_MOVIE_NARRATION_VOICE;

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  async function preview() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/movie-narration/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voice: selectedVoice }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body.message === "string" ? body.message : "No se pudo generar la muestra de voz.");
      }
      const url = URL.createObjectURL(await response.blob());
      setPreviewUrl(url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo generar la muestra de voz.");
    } finally {
      setBusy(false);
    }
  }

  if (!voices.length) return <p className="movie-narration-voice-message">Instala las voces locales de Película para escuchar muestras y generar el resumen narrado.</p>;

  return <div className="movie-narration-voice-control">
    <label><span>Voz del resumen narrado</span><select value={selectedVoice} onChange={(event) => { setPreviewUrl(null); onChange(event.target.value as MovieNarrationVoice); }} disabled={disabled || busy}>
      {voices.map((voice) => <option key={voice} value={voice}>{MOVIE_NARRATION_VOICE_LABELS[voice]}</option>)}
    </select></label>
    <button type="button" className="asset-action-button" onClick={preview} disabled={disabled || busy}>{busy ? "Preparando muestra…" : "Escuchar muestra"}</button>
    <p className="movie-narration-voice-message">La voz se genera localmente, sin cargos por audio. Esta elección se aplica a las nuevas partes narradas.</p>
    {previewUrl && <audio className="movie-narration-voice-audio" controls autoPlay src={previewUrl} aria-label="Muestra de la voz narradora" />}
    {error && <p className="movie-narration-voice-error" role="alert">{error}</p>}
  </div>;
}
