"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Version = { id: string; version: number; sizeBytes: number | null; createdAt: string };

function fileSize(bytes: number | null) {
  if (!bytes || bytes < 1) return "Tamaño sin registrar";
  return bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MiB` : `${Math.round(bytes / 1024)} KiB`;
}

/** On-demand history keeps the project page's normal refresh payload small. */
export function ClipVersionHistory({ clipId }: { clipId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    setOpen((current) => !current);
    if (loaded) return;
    setBusy("load");
    try {
      const response = await fetch(`/api/clips/${clipId}/versions`, { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo cargar el historial.");
      setVersions(body.versions ?? []);
      setLoaded(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo cargar el historial.");
    } finally {
      setBusy("");
    }
  }

  async function restore(versionId: string) {
    if (!confirm("¿Restaurar esta versión? El render actual quedará guardado en el historial.")) return;
    setBusy(versionId);
    setMessage("");
    try {
      const response = await fetch(`/api/clips/${clipId}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo restaurar la versión.");
      setLoaded(false);
      setMessage("Versión restaurada.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo restaurar la versión.");
    } finally {
      setBusy("");
    }
  }

  return <section className="clip-version-history" aria-label="Historial de renders">
    <button type="button" className="clip-version-toggle" onClick={() => void load()} aria-expanded={open}>
      <span>Historial de versiones</span><small>{busy === "load" ? "Cargando…" : loaded ? `${versions.length} anteriores` : "Ver renders anteriores"}</small>
    </button>
    {open && <div className="clip-version-list">
      {!busy && loaded && versions.length === 0 && <p>Aún no hay versiones anteriores. Se guardará una al volver a renderizar este clip.</p>}
      {versions.map((version) => <article className="clip-version-item" key={version.id}>
        <div><b>Versión {version.version}</b><small>{new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short" }).format(new Date(version.createdAt))} · {fileSize(version.sizeBytes)}</small></div>
        <a className="clip-link" href={`/api/clips/${clipId}/file?version=${version.id}`} target="_blank" rel="noreferrer">Ver</a>
        <button type="button" className="clip-link" disabled={Boolean(busy)} onClick={() => void restore(version.id)}>{busy === version.id ? "Restaurando…" : "Restaurar"}</button>
      </article>)}
      {message && <p className="clips-message" role="status">{message}</p>}
    </div>}
  </section>;
}
