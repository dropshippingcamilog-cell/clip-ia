"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { DeleteProjectButton } from "@/app/dashboard/delete-project";
import { Icon } from "@/app/icons";

export type MediaItem = {
  id: string;
  projectId: string;
  title: string;
  isAudio: boolean;
  sizeBytes: number;
  durationSeconds: number | null;
  source: string;
  sourceUrl: string | null;
  ready: boolean;
  transcribed: boolean;
  working: string | null;
  clips: number;
  createdAt: string;
};

const workingLabel: Record<string, string> = { import: "Importando…", transcribe: "Transcribiendo…", clips: "Buscando clips…" };

function duration(seconds: number | null) {
  if (!seconds) return null;
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

function size(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

function Thumbnail({ item }: { item: MediaItem }) {
  const [failed, setFailed] = useState(false);
  const length = duration(item.durationSeconds);
  return <div className="media-thumb">
    {item.ready && !item.isAudio && !failed
      // eslint-disable-next-line @next/next/no-img-element -- private, generated on demand; next/image would proxy it through the optimizer.
      ? <img src={`/api/assets/${item.id}/thumbnail`} alt="" loading="lazy" onError={() => setFailed(true)} />
      : <span className="media-thumb-icon" aria-hidden="true">{item.isAudio ? "♫" : "▶"}</span>}
    {length && <span className="media-duration">{length}</span>}
    {item.clips > 0 && <span className="project-badge">{item.clips} clips</span>}
  </div>;
}

export function MediaLibrary({ items }: { items: MediaItem[] }) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? items.filter((item) => item.title.toLowerCase().includes(term) || item.source.toLowerCase().includes(term)) : items;
  }, [items, query]);

  if (!items.length) return <div className="empty-state"><span aria-hidden="true"><Icon name="library" size={24} /></span><p>Todavía no tienes videos guardados. Sube uno o importa un enlace desde Inicio y aparecerá aquí.</p><Link className="button button-primary button-small" href="/dashboard">Ir a Inicio</Link></div>;

  return <>
    {items.length > 6 && <input className="field media-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar por nombre o plataforma…" aria-label="Buscar videos" />}
    {visible.length === 0 && <p className="empty-audit">Ningún video coincide con «{query}».</p>}
    <div className="media-grid">{visible.map((item) => <article className="media-card project-card-wrap" key={item.id}>
      <Link href={`/dashboard/projects/${item.projectId}#asset-${item.id}`} className="media-card-link" aria-label={`Abrir ${item.title}`}><Thumbnail item={item} /></Link>
      <div className="media-card-body">
        <h3 title={item.title}>{item.title}</h3>
        <p>{item.sourceUrl ? <a href={item.sourceUrl} target="_blank" rel="noreferrer">{item.source} ↗</a> : item.source} · {size(item.sizeBytes)} · {new Intl.DateTimeFormat("es-CO", { dateStyle: "medium" }).format(new Date(item.createdAt))}</p>
        <div className="media-status">
          {item.working ? <span className="media-chip busy">{workingLabel[item.working] ?? "Procesando…"}</span>
            : item.transcribed ? <span className="media-chip ok">Transcrito</span>
            : <span className="media-chip">Sin transcribir</span>}
          <span className="media-chip">{item.clips ? `${item.clips} clips` : "Sin clips"}</span>
        </div>
        <div className="media-actions">
          <Link className="button button-primary button-small" href={`/dashboard/projects/${item.projectId}#asset-${item.id}`}>{item.clips ? "Crear más clips" : "Crear clips"}</Link>
        </div>
      </div>
      <DeleteProjectButton projectId={item.projectId} name={item.title} />
    </article>)}</div>
  </>;
}
