"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ClipGenerationRequest } from "@/lib/clips/select";

export function AnalysisButton({ assetId, disabled = false, retry = false, clipRequest }: { assetId: string; disabled?: boolean; retry?: boolean; clipRequest: ClipGenerationRequest }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const router = useRouter();
  async function analyze() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/assets/${assetId}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify(clipRequest),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message ?? "No se pudo iniciar el análisis.");
      setMessage(retry ? "Reintento en cola. Se conservarán los segmentos ya completados." : "Tarea creada en la cola.");
      router.refresh();
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo iniciar el análisis.");
    } finally {
      setBusy(false);
    }
  }
  return <div className="asset-actions"><button type="button" className="asset-action-button" disabled={disabled || busy} onClick={analyze}>{busy ? "Enviando…" : "Analizar con IA"}</button>{message && <span className="asset-action-message" role="status">{message}</span>}</div>;
}
