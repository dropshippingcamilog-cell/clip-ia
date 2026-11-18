"use client";

import Link from "next/link";
import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { DeleteProjectButton } from "@/app/dashboard/delete-project";
import { MoveProjectMenu } from "@/app/dashboard/move-project";
import { ProjectCardPreview } from "@/app/dashboard/project-card-preview";

export type ProjectBrowserItem = {
  id: string;
  channelId: string | null;
  name: string;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
  assets: number;
  clips: number;
  previewAssetId: string | null;
};

function ProjectTags({ project }: { project: ProjectBrowserItem }) {
  const router = useRouter();
  const [tags, setTags] = useState(project.tags ?? []);
  const [draft, setDraft] = useState((project.tags ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    const next = [...new Set(draft.split(/[,\n]+/).map((tag) => tag.replace(/^#/, "").trim()).filter(Boolean))].slice(0, 12);
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: next }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudieron guardar las etiquetas.");
      setTags(next);
      setDraft(next.join(", "));
      setMessage("Etiquetas guardadas.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudieron guardar las etiquetas.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="project-tags-editor" onSubmit={save}>
    {tags.length > 0 && <div className="project-tags-list">{tags.map((tag) => <span key={tag}>#{tag}</span>)}</div>}
    <details><summary>{tags.length ? "Editar etiquetas" : "Añadir etiquetas"}</summary>
      <label><span>Separadas por comas</span><input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={300} placeholder="Podcast, finanzas, fútbol" disabled={busy} /></label>
      <button type="submit" className="clip-link" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button>
      {message && <small role="status">{message}</small>}
    </details>
  </form>;
}

/** Searchable project library with lightweight tag filters; projects remain in their current channel. */
export function ProjectBrowser({ projects, channels }: { projects: ProjectBrowserItem[]; channels: Array<{ id: string; name: string }> }) {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("all");
  const tags = useMemo(() => [...new Set(projects.flatMap((project) => project.tags ?? []))].sort((a, b) => a.localeCompare(b, "es")), [projects]);
  const filtered = projects.filter((project) => {
    const matchesQuery = `${project.name} ${(project.tags ?? []).join(" ")}`.toLocaleLowerCase("es").includes(query.trim().toLocaleLowerCase("es"));
    return matchesQuery && (tag === "all" || project.tags?.includes(tag));
  });

  return <>
    <div className="project-browser-toolbar" role="search" aria-label="Buscar proyectos">
      <label><span>Buscar proyecto</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Nombre o etiqueta" /></label>
      <label><span>Etiqueta</span><select value={tag} onChange={(event) => setTag(event.target.value)}><option value="all">Todas</option>{tags.map((item) => <option key={item} value={item}>#{item}</option>)}</select></label>
      <small>{filtered.length} de {projects.length} proyectos</small>
    </div>
    {filtered.length === 0
      ? <div className="empty-state"><p>No hay proyectos que coincidan con la búsqueda. Puedes borrar el filtro para verlos todos.</p></div>
      : <div className="project-grid">{filtered.map((project) => {
        const originalIndex = projects.findIndex((item) => item.id === project.id);
        return <div className="project-card-wrap" key={project.id}>
          <Link className="project-card" href={`/dashboard/projects/${project.id}`}>
            <ProjectCardPreview assetId={project.previewAssetId} clipCount={project.clips} hue={(originalIndex * 47) % 360} />
            <div className="project-card-body"><h3>{project.name}</h3><p>{project.assets} {project.assets === 1 ? "archivo" : "archivos"} · {new Intl.DateTimeFormat("es-CO", { dateStyle: "medium" }).format(project.updatedAt)}</p></div>
          </Link>
          <ProjectTags project={project} />
          <DeleteProjectButton projectId={project.id} name={project.name} />
          {channels.length > 0 && <MoveProjectMenu projectId={project.id} name={project.name} current={project.channelId} channels={channels} />}
        </div>;
      })}</div>}
  </>;
}
