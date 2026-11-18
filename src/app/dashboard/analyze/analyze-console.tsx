"use client";

import { DragEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ACCEPTED_MEDIA, createProject, uploadMedia } from "@/app/dashboard/upload-client";
import { Icon } from "@/app/icons";
import { DURATION_PRESETS, type ClipGenerationPreferences, type DurationPreset } from "@/lib/clips/select";
import type { ClipSelectionPolicy } from "@/lib/clips/select";
import { SelectionPolicyControl } from "@/app/dashboard/selection-policy-control";

type TrackedJob = { id: string; state: string; progress: number; errorMessage: string | null } | null;
type Recommendation = { layout: "follow" | "motion" | "crop" | "blur"; contentMode: "general" | "kick_streamer"; motionTarget: "auto" | "action" | "ball"; confidence: number; reason: string; source: "ai" | "heuristic" };
type Snapshot = { asset: { projectId: string; originalName: string; state: string }; importJob: TrackedJob; transcriptionJob: TrackedJob; clipJob: TrackedJob; recommendation: Recommendation | null };
type Target = { assetId: string; projectId: string; name: string };
type AvailableVideo = { id: string; projectId: string; title: string; projectName: string; durationSeconds: number | null; createdAt: string; transcribed: boolean; working: string | null };

const modeNames: Record<Recommendation["layout"] | "kick_streamer", string> = {
  follow: "Seguir al hablante",
  motion: "Seguir la acción",
  crop: "Recorte fijo 9:16",
  blur: "Cuadro completo",
  kick_streamer: "Streamer de Kick",
};

async function readJson(response: Response) {
  return response.json().catch(() => ({} as Record<string, unknown>));
}

export function AnalyzeConsole({ ready, transcriptionReady, clipsReady, availableVideos }: { ready: boolean; transcriptionReady: boolean; clipsReady: boolean; availableVideos: AvailableVideo[] }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"file" | "link" | "library">("file");
  const [selectedVideoId, setSelectedVideoId] = useState(availableVideos.find((video) => !video.working)?.id ?? "");
  const [url, setUrl] = useState("");
  const [rights, setRights] = useState(false);
  const [maxClips, setMaxClips] = useState(8);
  const [selectionPolicy, setSelectionPolicy] = useState<ClipSelectionPolicy>("quality");
  const [duration, setDuration] = useState<DurationPreset>("auto");
  const [target, setTarget] = useState<Target | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [error, setError] = useState("");
  const [linkRightsError, setLinkRightsError] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);
  const preferences: ClipGenerationPreferences = { maxClips, selectionPolicy, duration, layout: "follow", contentMode: "general", motionTarget: "auto", autoLayout: true };

  useEffect(() => {
    if (!target) return;
    let active = true;
    const poll = async () => {
      try {
        const response = await fetch(`/api/assets/${target.assetId}/recommendation`, { cache: "no-store" });
        const body = await readJson(response) as Snapshot & { message?: string };
        if (active && response.ok) setSnapshot(body);
        if (!response.ok && active && response.status !== 503) setError(body.message ?? "No se pudo consultar el análisis.");
      } catch {
        // A temporary connection loss should not interrupt the worker; polling continues.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [target]);

  useEffect(() => {
    // A file upload uses the browser's direct storage transfer. Keep the user from leaving by
    // accident before the server has accepted the file and queued its background analysis.
    if (!busy || tab !== "file" || target) return;
    const guardNavigation = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.target || anchor.origin !== window.location.origin || anchor.href === window.location.href) return;
      event.preventDefault();
      setPendingNavigation(`${anchor.pathname}${anchor.search}${anchor.hash}`);
    };
    const guardUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    document.addEventListener("click", guardNavigation, true);
    window.addEventListener("beforeunload", guardUnload);
    return () => {
      document.removeEventListener("click", guardNavigation, true);
      window.removeEventListener("beforeunload", guardUnload);
    };
  }, [busy, tab, target]);

  async function beginFile(file: File | undefined) {
    if (!file || busy || !ready) return;
    setBusy(true);
    setError("");
    setSnapshot(null);
    setUploadProgress(0);
    try {
      const projectId = await createProject(file.name.replace(/\.[^.]+$/, "").trim() || "Video analizado");
      const assetId = await uploadMedia(projectId, file, setUploadProgress);
      const response = await fetch(`/api/assets/${assetId}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ autoRecommend: true, clipRequest: preferences }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error((body.message as string) ?? "No se pudo iniciar el análisis.");
      setTarget({ assetId, projectId, name: file.name });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo analizar el archivo.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    void beginFile(event.dataTransfer.files?.[0]);
  }

  async function beginLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ready) return;
    if (!rights) { setLinkRightsError(true); return; }
    setBusy(true);
    setError("");
    setSnapshot(null);
    try {
      const response = await fetch("/api/imports", {
        method: "POST",
        // Keep this short queue-creation request alive if the user navigates away mid-import.
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, confirmRights: true, autoRecommend: true, clipRequest: preferences }),
      });
      const body = await readJson(response) as { assetId?: string; projectId?: string; message?: string };
      if (!response.ok || !body.assetId || !body.projectId) throw new Error(body.message ?? "No se pudo iniciar la importación.");
      setTarget({ assetId: body.assetId, projectId: body.projectId, name: url });
      setUrl("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo importar el enlace.");
    } finally {
      setBusy(false);
    }
  }

  async function beginSavedVideo() {
    const video = availableVideos.find((item) => item.id === selectedVideoId);
    if (!video || video.working || busy || !ready) return;
    setBusy(true);
    setError("");
    setSnapshot(null);
    try {
      const endpoint = video.transcribed ? `/api/assets/${video.id}/clips` : `/api/assets/${video.id}/analyze`;
      const response = await fetch(endpoint, {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ autoRecommend: true, clipRequest: preferences }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error((body.message as string) ?? "No se pudo iniciar el análisis de este video.");
      setTarget({ assetId: video.id, projectId: video.projectId, name: video.title });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo analizar el video guardado.");
    } finally {
      setBusy(false);
    }
  }

  const importJob = snapshot?.importJob;
  const transcriptionJob = snapshot?.transcriptionJob;
  const clipJob = snapshot?.clipJob;
  const failedJob = [importJob, transcriptionJob, clipJob].find((job) => job?.state === "failed");
  const recommendedMode = snapshot?.recommendation?.contentMode === "kick_streamer" ? "kick_streamer" : snapshot?.recommendation?.layout;
  const progress = importJob && ["queued", "running", "retrying"].includes(importJob.state)
    ? Math.min(34, Math.round(importJob.progress * 0.34))
    : transcriptionJob && ["queued", "running", "retrying"].includes(transcriptionJob.state)
      ? 35 + Math.round(transcriptionJob.progress * 0.4)
      : clipJob && ["queued", "running", "retrying"].includes(clipJob.state)
        ? 76 + Math.round(clipJob.progress * 0.24)
        : snapshot?.recommendation ? 100 : 0;
  const stage = failedJob ? "El proceso se detuvo" : importJob && ["queued", "running", "retrying"].includes(importJob.state) ? "Importando video" : transcriptionJob && ["queued", "running", "retrying"].includes(transcriptionJob.state) ? "Transcribiendo y eligiendo encuadre" : clipJob && ["queued", "running", "retrying"].includes(clipJob.state) ? "Buscando y creando clips" : snapshot?.recommendation ? "Análisis listo" : busy ? tab === "file" ? uploadProgress < 100 ? `Subiendo video · ${uploadProgress}%` : "Preparando análisis" : tab === "library" ? "Preparando análisis del video guardado" : "Enviando enlace" : "";

  return <section className="analyze-console">
    {!ready && <div className="analyze-config-warning" role="status">
      <b>Falta configurar el análisis automático.</b>
      <p>{!transcriptionReady && !clipsReady ? "Configura transcripción y un proveedor de IA para clips." : !transcriptionReady ? "Configura un proveedor de transcripción." : "Configura un modelo compatible para elegir el encuadre y generar clips."}</p>
      <Link href="/admin">Ir a Administración</Link>
    </div>}

    <div className="analyze-settings">
      <div><span className="eyebrow">ANTES DE EMPEZAR</span><h2>Deja que la IA elija el encuadre</h2><p>Solo define cuántos clips quieres. El modo se decide con el contexto del título y la transcripción.</p></div>
      <label className="generation-control"><span>Cantidad máxima de clips</span><select value={maxClips} onChange={(event) => setMaxClips(Number(event.target.value))} disabled={busy || Boolean(target)}>{[3, 5, 8, 12, 20].map((value) => <option key={value} value={value}>{value} clips</option>)}</select></label>
      <SelectionPolicyControl value={selectionPolicy} onChange={setSelectionPolicy} disabled={busy || Boolean(target)} />
      <label className="generation-control"><span>Duración por clip</span><select value={duration} onChange={(event) => setDuration(event.target.value as DurationPreset)} disabled={busy || Boolean(target)}>{Object.entries(DURATION_PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.label}</option>)}</select></label>
    </div>

    {!target && <>
      <div className="analyze-tabs" role="tablist" aria-label="Origen del video">
        <button type="button" role="tab" aria-selected={tab === "file"} onClick={() => setTab("file")} disabled={busy}>Subir video</button>
        <button type="button" role="tab" aria-selected={tab === "link"} onClick={() => setTab("link")} disabled={busy}>Pegar enlace</button>
        <button type="button" role="tab" aria-selected={tab === "library"} onClick={() => setTab("library")} disabled={busy}>De Multimedia</button>
      </div>
      {tab === "file" ? <div
        className={`analyze-dropzone${dragging ? " dragging" : ""}${busy ? " busy" : ""}`}
        onDragOver={(event) => { event.preventDefault(); if (ready && !busy) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
        onClick={() => ready && !busy && inputRef.current?.click()}
        onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && ready && !busy) inputRef.current?.click(); }}
        role="button"
        tabIndex={ready && !busy ? 0 : -1}
        aria-label="Seleccionar un video para analizar"
      >
        <input ref={inputRef} type="file" accept={ACCEPTED_MEDIA} hidden onChange={(event) => void beginFile(event.target.files?.[0])} />
        {busy ? <><span className="dropzone-spinner" aria-hidden="true" /><b>{stage}</b>{tab === "file" && <div className="upload-progress" role="progressbar" aria-valuenow={uploadProgress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${uploadProgress}%` }} /></div>}</> : <>
          <span className="analyze-upload-icon" aria-hidden="true">↑</span>
          <b>Arrastra tu video aquí o <span className="gradient-text">elige un archivo</span></b>
          <small>MP4, MOV, WebM · MP3, M4A, WAV, FLAC y OGG</small>
          <span className="button button-primary">Analizar video</span>
        </>}
      </div> : tab === "link" ? <form className="analyze-link-form" onSubmit={beginLink}>
        <label className="analyze-url-label" htmlFor="analyze-video-url">Enlace del video</label>
        <div className="analyze-url-row"><input id="analyze-video-url" className="field" type="url" inputMode="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="Pega un enlace compatible de YouTube, TikTok, Instagram…" required disabled={busy || !ready} /><button type="submit" className="button button-primary" disabled={busy || !ready || !url.trim()}>{busy ? "Enviando…" : "Analizar enlace"}</button></div>
        <label className="rights-check"><input type="checkbox" checked={rights} onChange={(event) => { setRights(event.target.checked); setLinkRightsError(false); }} disabled={busy || !ready} /> Confirmo que el video es mío o tengo permiso para usarlo.</label>
        {linkRightsError && <p className="form-error" role="alert">Confirma que tienes permiso para usar este video.</p>}
      </form> : <div className="analyze-saved-video">
        {availableVideos.length ? <>
          <label htmlFor="analyze-saved-video-select">Video guardado en Multimedia</label>
          <select id="analyze-saved-video-select" value={selectedVideoId} onChange={(event) => setSelectedVideoId(event.target.value)} disabled={busy || !ready}>
            {availableVideos.map((video) => <option key={video.id} value={video.id} disabled={Boolean(video.working)}>{video.title} · {video.projectName}{video.working ? " · En proceso" : ""}</option>)}
          </select>
          {availableVideos.find((video) => video.id === selectedVideoId)?.transcribed
            ? <p>Ya tiene transcripción: se reutilizará para elegir el encuadre y generar clips sin transcribirlo otra vez.</p>
            : <p>Se analizará el video guardado y quedará en el mismo proyecto de Multimedia.</p>}
          <button type="button" className="button button-primary" onClick={() => void beginSavedVideo()} disabled={busy || !ready || !selectedVideoId || Boolean(availableVideos.find((video) => video.id === selectedVideoId)?.working)}>{busy ? "Iniciando análisis…" : "Analizar video guardado"}</button>
        </> : <div className="analyze-library-empty"><span className="analyze-upload-icon" aria-hidden="true"><Icon name="library" size={24} /></span><b>Aún no hay videos listos en Multimedia</b><p>Importa o sube un video y luego podrás seleccionarlo aquí.</p><Link className="button button-secondary" href="/dashboard/media">Abrir Multimedia</Link></div>}
      </div>}
    </>}

    {error && <p className="form-error analyze-error" role="alert">{error}</p>}

    {target && <div className="analyze-progress-card" aria-live="polite">
      <div className="analyze-progress-heading"><span className="analyze-progress-icon" aria-hidden="true">{failedJob ? "!" : snapshot?.recommendation ? "✓" : <span className="dropzone-spinner" />}</span><div><small>VIDEO EN ANÁLISIS</small><h2>{target.name}</h2><p>{failedJob?.errorMessage ?? stage}</p></div></div>
      <div className="analyze-progress-track" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.max(progress, busy ? 4 : 0)}%` }} /></div>
      {snapshot?.recommendation && <div className="analyze-recommendation">
        <div className="analyze-recommendation-top"><span className="eyebrow">ENCUADRE RECOMENDADO</span><span className={`analyze-confidence${snapshot.recommendation.confidence >= 75 ? " high" : ""}`}>{snapshot.recommendation.confidence}% de confianza</span></div>
        <h3>{modeNames[recommendedMode ?? "follow"]}</h3>
        <p>{snapshot.recommendation.reason}</p>
        <small>{snapshot.recommendation.source === "ai" ? "Recomendación del modelo seleccionado" : "Recomendación automática de respaldo"}</small>
      </div>}
      {snapshot?.recommendation && !failedJob && <p className="analyze-finish-note">El modo ya se aplicó a la búsqueda automática. Puedes abrir el proyecto mientras termina el procesamiento.</p>}
      <div className="analyze-progress-actions"><Link className="button button-primary" href={`/dashboard/projects/${target.projectId}`}>Abrir proyecto</Link><button type="button" className="button button-secondary" onClick={() => { setTarget(null); setSnapshot(null); setError(""); setUploadProgress(0); }}>Analizar otro video</button></div>
    </div>}
    {pendingNavigation && <div className="analyze-leave-overlay">
      <section className="analyze-leave-dialog" role="dialog" aria-modal="true" aria-labelledby="analyze-leave-title">
        <span className="analyze-upload-icon" aria-hidden="true">↑</span>
        <h2 id="analyze-leave-title">La carga sigue en curso</h2>
        <p>Este video todavía se está transfiriendo desde tu PC. Si sales ahora, la carga se interrumpirá. Cuando termine, el análisis continuará en segundo plano y podrás ir a Inicio.</p>
        <div><button type="button" className="button button-primary" onClick={() => setPendingNavigation(null)}>Seguir aquí</button><button type="button" className="button button-secondary" onClick={() => { const destination = pendingNavigation; setPendingNavigation(null); router.push(destination); }}>Salir y cancelar la carga</button></div>
      </section>
    </div>}
    <p className="analyze-privacy-note">El análisis usa los proveedores de IA configurados en Administración. La elección del encuadre no reemplaza la revisión del clip antes de publicarlo.</p>
  </section>;
}
