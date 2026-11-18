"use client";

import { MouseEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/app/icons";

/** Deletes a project after confirmation. On the project page it returns to the dashboard; on a card it refreshes the list. */
export function DeleteProjectButton({ projectId, name, variant = "icon", redirectTo }: { projectId: string; name: string; variant?: "icon" | "button"; redirectTo?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function remove(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!confirm(`¿Eliminar el proyecto «${name}»?\n\nSe borrarán sus videos, transcripciones y clips. Esta acción no se puede deshacer.`)) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo eliminar el proyecto.");
      if (redirectTo) router.push(redirectTo);
      router.refresh();
    } catch (caught) {
      alert(caught instanceof Error ? caught.message : "No se pudo eliminar el proyecto.");
      setBusy(false);
    }
  }

  return variant === "icon"
    ? <button type="button" className="project-delete" onClick={remove} disabled={busy} aria-label={`Eliminar el proyecto ${name}`} title="Eliminar proyecto">{busy ? "…" : <Icon name="trash" size={16} />}</button>
    : <button type="button" className="button button-soft button-small project-delete-button" onClick={remove} disabled={busy}>{busy ? "Eliminando…" : "Eliminar proyecto"}</button>;
}
