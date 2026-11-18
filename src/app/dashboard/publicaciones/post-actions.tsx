"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { PostState } from "@/lib/social/platforms";

/** Cancel a scheduled post, or remove a failed or cancelled one from the list. */
export function PostActions({ postId, state }: { postId: string; state: PostState }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  if (state !== "scheduled" && state !== "failed" && state !== "cancelled") return null;
  async function act() {
    if (state === "scheduled" && !confirm("¿Cancelar esta publicación programada?")) return;
    setBusy(true);
    const response = await fetch(`/api/social/posts/${postId}`, { method: "DELETE" });
    if (!response.ok) alert((await response.json().catch(() => ({}))).message ?? "No se pudo.");
    setBusy(false);
    router.refresh();
  }
  return <button type="button" className="text-link" onClick={() => void act()} disabled={busy}>{busy ? "…" : state === "scheduled" ? "Cancelar" : "Quitar"}</button>;
}

/** Reads the latest views, likes and comments from the networks now. */
export function RefreshStatsButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function refresh() {
    setBusy(true);
    setNote("");
    const response = await fetch("/api/social/stats", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const body = await response.json().catch(() => ({}));
    setNote(response.ok ? `${body.updated ?? 0} actualizadas${body.failures?.length ? ` · ${body.failures.length} con error` : ""}` : body.message ?? "No se pudo.");
    setBusy(false);
    router.refresh();
  }
  return <span className="publication-refresh"><button type="button" className="button button-soft button-small" onClick={() => void refresh()} disabled={busy}>{busy ? "Actualizando…" : "Actualizar resultados"}</button>{note && <small>{note}</small>}</span>;
}
