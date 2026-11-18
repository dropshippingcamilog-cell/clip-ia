"use client";

import { ChangeEvent, useState } from "react";
import { useRouter } from "next/navigation";

/** Small menu on a project card to move it to another channel profile (or to "Sin canal"). */
export function MoveProjectMenu({ projectId, name, current, channels }: { projectId: string; name: string; current: string | null; channels: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function move(event: ChangeEvent<HTMLSelectElement>) {
    const value = event.target.value;
    event.target.value = "";
    if (!value) return;
    const channelId = value === "none" ? null : value;
    setBusy(true);
    try {
      const response = await fetch(`/api/projects/${projectId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo mover el proyecto.");
      router.refresh();
    } catch (caught) {
      alert(caught instanceof Error ? caught.message : "No se pudo mover el proyecto.");
    } finally {
      setBusy(false);
    }
  }

  return <label className="project-move" title="Mover a otro canal">
    <span aria-hidden="true">{busy ? "…" : "⇄"}</span>
    <select value="" onChange={move} disabled={busy} aria-label={`Mover el proyecto ${name} a otro canal`}>
      <option value="">Mover a…</option>
      {channels.filter((channel) => channel.id !== current).map((channel) => <option key={channel.id} value={channel.id}>{channel.name}</option>)}
      {current && <option value="none">Sin canal</option>}
    </select>
  </label>;
}
