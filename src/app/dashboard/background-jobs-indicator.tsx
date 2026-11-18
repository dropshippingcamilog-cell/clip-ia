"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

type ActiveJob = { id: string; projectId: string; kind: string; state: string; progress: number; title: string };
const names: Record<string, string> = { import: "Importando video", transcribe: "Analizando video", clips: "Buscando clips" };

export function BackgroundJobsIndicator() {
  const [jobs, setJobs] = useState<ActiveJob[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch("/api/work/active", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { jobs?: ActiveJob[] };
        if (active) setJobs(body.jobs ?? []);
      } catch { /* The indicator is optional; the persistent worker continues independently. */ }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  if (!jobs.length) return null;
  return <div className="background-jobs">
    <button type="button" className="background-jobs-trigger" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <i aria-hidden="true" />{jobs.length} {jobs.length === 1 ? "proceso activo" : "procesos activos"}
    </button>
    {open && <div className="background-jobs-popover" role="region" aria-label="Procesos en segundo plano">
      <div className="background-jobs-heading"><b>Siguen en segundo plano</b><button type="button" aria-label="Cerrar" onClick={() => setOpen(false)}>×</button></div>
      <p>Puedes cambiar de sección; estos procesos continúan.</p>
      {jobs.map((job) => <Link className="background-job" key={job.id} href={`/dashboard/projects/${job.projectId}`} onClick={() => setOpen(false)}>
        <span className="background-job-copy"><b>{names[job.kind] ?? "Procesando video"}</b><small title={job.title}>{job.title}</small></span>
        <span className="background-job-progress">{Math.max(0, Math.min(100, job.progress))}%</span>
        <span className="background-job-track"><i style={{ width: `${Math.max(3, Math.min(100, job.progress))}%` }} /></span>
      </Link>)}
    </div>}
  </div>;
}
