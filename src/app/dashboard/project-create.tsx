"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { createProject } from "@/app/dashboard/upload-client";

export function ProjectCreate() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const id = await createProject(name.trim());
      router.push(`/dashboard/projects/${id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo crear el proyecto.");
      setBusy(false);
    }
  }

  return (
    <div className="project-create">
      {!open ? <button className="button button-soft button-small" onClick={() => setOpen(true)}>Proyecto vacío <span aria-hidden="true">＋</span></button> :
        <form onSubmit={submit} className="project-create-form">
          <input id="project-name" className="field" autoFocus value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} placeholder="Nombre del proyecto" aria-label="Nombre del proyecto" />
          <button className="button button-primary button-small" type="submit" disabled={busy}>{busy ? "Creando…" : "Crear"}</button>
          <button className="icon-button" type="button" onClick={() => { setOpen(false); setError(""); }} aria-label="Cancelar">×</button>
          {error && <p className="form-error" role="alert">{error}</p>}
        </form>}
    </div>
  );
}
