import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, projects, transcripts, videoJobs } from "@/lib/db/schema";
import { UploadForm } from "@/app/dashboard/projects/[projectId]/upload-form";
import { AnalysisButton } from "@/app/dashboard/projects/[projectId]/analysis-button";
import { AutoRefresh, ClipsPanel, type ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import { clipDetectionConfigured, transcriptionConfigured as isTranscriptionConfigured } from "@/lib/clips/jobs";
import { AppShell } from "@/app/dashboard/app-shell";
import { ImportLinkForm } from "@/app/dashboard/import-link";
import { DeleteProjectButton } from "@/app/dashboard/delete-project";
import { ProjectWorkControls } from "@/app/dashboard/projects/[projectId]/work-controls";
import { WorkerWarning } from "@/app/dashboard/worker-warning";
import { isWorkerAlive } from "@/lib/worker-status";
import { clipRequestSchema } from "@/lib/clips/select";
import { installedMovieNarrationVoices } from "@/lib/ai/movie-narration";

export const dynamic = "force-dynamic";

function formatBytes(bytes: number) {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getSession(await headers()).catch(() => null);
  if (!session) redirect("/login");
  const { projectId } = await params;
  const query = await searchParams;
  const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
  const parsedPreferences = clipRequestSchema.safeParse({ maxClips: Number(first(query.maxClips) ?? "8"), selectionPolicy: first(query.selectionPolicy) ?? "quality", layout: first(query.layout) ?? "follow", duration: first(query.duration) ?? "auto", contentMode: first(query.contentMode) ?? "general", ...(first(query.kickStreamerProfile) ? { kickStreamerProfile: first(query.kickStreamerProfile) } : {}), motionTarget: first(query.motionTarget) ?? "auto", ...(first(query.focus) ? { focus: first(query.focus) } : {}), ...(first(query.autoLayout) === "1" ? { autoLayout: true } : {}), ...(first(query.busyScene) === "1" ? { busyScene: true } : {}), ...(first(query.movieNarrationVoice) ? { movieNarrationVoice: first(query.movieNarrationVoice) } : {}), ...(first(query.movieHighlightTypes) ? { movieHighlightTypes: first(query.movieHighlightTypes)!.split(",") } : {}), ...(first(query.movieHighlightSpoilerSafe) === "1" ? { movieHighlightSpoilerSafe: true } : {}) });
  const initialPreferences = parsedPreferences.success ? parsedPreferences.data : clipRequestSchema.parse({});
  const movieNarrationVoices = installedMovieNarrationVoices();
  const alreadyImported = first(query.existente) === "1";
  const db = getDatabase();
  const [project] = await db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.ownerId, session.user.id))).limit(1);
  if (!project) notFound();
  const assets = await db.select({ id: mediaAssets.id, originalName: mediaAssets.originalName, mediaType: mediaAssets.mediaType, sizeBytes: mediaAssets.sizeBytes, state: mediaAssets.state, hasVideo: mediaAssets.hasVideo, sourceUrl: mediaAssets.sourceUrl, hookImageObjectKey: mediaAssets.hookImageObjectKey, hookPanelKind: mediaAssets.hookPanelKind, hookVideoAssetId: mediaAssets.hookVideoAssetId, kingLeagueLogoObjectKey: mediaAssets.kingLeagueLogoObjectKey, createdAt: mediaAssets.createdAt })
    .from(mediaAssets).where(and(eq(mediaAssets.projectId, project.id), eq(mediaAssets.ownerId, session.user.id), isNull(mediaAssets.hookVideoParentAssetId))).orderBy(desc(mediaAssets.createdAt));
  const jobs = await db.select({ id: videoJobs.id, assetId: videoJobs.assetId, kind: videoJobs.kind, state: videoJobs.state, progress: videoJobs.progress, errorCode: videoJobs.errorCode, errorMessage: videoJobs.errorMessage, updatedAt: videoJobs.updatedAt }).from(videoJobs).where(and(eq(videoJobs.ownerId, session.user.id), eq(videoJobs.projectId, project.id))).orderBy(desc(videoJobs.updatedAt)).limit(100);
  const jobByAsset = new Map<string, (typeof jobs)[number]>();
  const clipJobByAsset = new Map<string, (typeof jobs)[number]>();
  const importJobByAsset = new Map<string, (typeof jobs)[number]>();
  for (const job of jobs) {
    const target = job.kind === "clips" ? clipJobByAsset : job.kind === "import" ? importJobByAsset : jobByAsset;
    if (!target.has(job.assetId)) target.set(job.assetId, job);
  }
  const clipRows = await db.select({ id: clips.id, assetId: clips.assetId, rank: clips.rank, startSeconds: clips.startSeconds, endSeconds: clips.endSeconds, title: clips.title, hook: clips.hook, reason: clips.reason, score: clips.score, reviewStatus: clips.reviewStatus, hashtags: clips.hashtags, excerpt: clips.excerpt, teaser: clips.teaser, titleOptions: clips.titleOptions, performance: clips.performance, renderState: clips.renderState, renderProgress: clips.renderProgress, renderErrorMessage: clips.renderErrorMessage, renderOptions: clips.renderOptions, updatedAt: clips.updatedAt, thumbnailState: clips.thumbnailState, thumbnailObjectKey: clips.thumbnailObjectKey, thumbnailText: clips.thumbnailText, thumbnailVariant: clips.thumbnailVariant, thumbnailErrorMessage: clips.thumbnailErrorMessage })
    .from(clips).where(and(eq(clips.ownerId, session.user.id), eq(clips.projectId, project.id))).orderBy(desc(clips.score), asc(clips.rank)).limit(500);
  const clipsByAsset = new Map<string, ClipView[]>();
  for (const clip of clipRows) {
    const { updatedAt, renderOptions, ...view } = clip;
    // The saved render camera can hold hundreds of points; the editor fetches it only when manual editing opens,
    // so it stays out of this page (which refreshes every few seconds while work is running).
    const lightOptions = renderOptions ? { ...renderOptions, renderedPath: undefined } : null;
    clipsByAsset.set(clip.assetId, [...(clipsByAsset.get(clip.assetId) ?? []), { ...view, renderOptions: lightOptions, renderVersion: updatedAt.getTime() }]);
  }
  for (const [assetId, assetClips] of clipsByAsset) {
    const movieClips = assetClips.filter((clip) => clip.renderOptions?.contentMode === "movie_story" || clip.renderOptions?.contentMode === "movie_highlights").sort((left, right) => left.startSeconds - right.startSeconds);
    if (movieClips.length) clipsByAsset.set(assetId, [...movieClips, ...assetClips.filter((clip) => clip.renderOptions?.contentMode !== "movie_story" && clip.renderOptions?.contentMode !== "movie_highlights")]);
  }
  const busyStates = new Set(["queued", "running", "retrying"]);
  const hasActiveWork = jobs.some((job) => busyStates.has(job.state)) || clipRows.some((clip) => busyStates.has(clip.renderState) || busyStates.has(clip.thumbnailState));
  // While the only pending work is a pause (rate limit, a platform block), refresh slowly: the next try can be hours away.
  const onlyWaiting = hasActiveWork && !clipRows.some((clip) => busyStates.has(clip.renderState) || busyStates.has(clip.thumbnailState)) && jobs.filter((job) => busyStates.has(job.state)).every((job) => job.state === "retrying" && job.errorCode === "waiting_rate_limit");
  const hasPausedWork = jobs.some((job) => job.state === "paused") || clipRows.some((clip) => clip.renderState === "paused" || clip.thumbnailState === "paused");
  const [clipsConfigured, transcriptionConfigured, workerAlive] = await Promise.all([clipDetectionConfigured(), isTranscriptionConfigured(), isWorkerAlive().catch(() => true)]);
  const transcriptRows = jobs.length ? await db.select({ jobId: transcripts.jobId, provider: transcripts.provider, model: transcripts.model, language: transcripts.language, text: transcripts.text, timedSegments: transcripts.timedSegments }).from(transcripts).where(and(eq(transcripts.ownerId, session.user.id), inArray(transcripts.jobId, jobs.map((job) => job.id)))) : [];
  const transcriptByJob = new Map(transcriptRows.map((transcript) => [transcript.jobId, transcript]));

  const stepClass = (state: "done" | "active" | "error" | "idle") => `pipeline-step ${state}`;

  return <AppShell user={session.user} active="project" crumbs={[{ label: "Inicio", href: "/dashboard" }, { label: project.name }]}>
    <AutoRefresh active={hasActiveWork} intervalMs={onlyWaiting ? 30_000 : 4000} />
    {!workerAlive && <WorkerWarning />}
    {alreadyImported && <p className="already-imported" role="status">Este video ya estaba en tu Multimedia, así que no se descargó otra vez. Usa «Buscar más clips» para sacar clips nuevos.</p>}
    <div className="project-header">
      <div><span className="eyebrow">Proyecto</span><h1>{project.name}</h1><p>{assets.length} {assets.length === 1 ? "archivo" : "archivos"} · {clipRows.length} clips · actualizado {new Intl.DateTimeFormat("es-CO", { dateStyle: "medium" }).format(project.updatedAt)}</p></div>
      <div className="project-header-actions"><ProjectWorkControls projectId={project.id} active={hasActiveWork} paused={hasPausedWork} waitingOnly={onlyWaiting} /><UploadForm key={`${initialPreferences.maxClips}:${initialPreferences.selectionPolicy}:${initialPreferences.layout}:${initialPreferences.duration}:${initialPreferences.contentMode}:${initialPreferences.kickStreamerProfile ?? "normal"}:${initialPreferences.motionTarget}:${initialPreferences.focus ?? ""}:${initialPreferences.movieHighlightTypes?.join(",") ?? ""}:${initialPreferences.movieHighlightSpoilerSafe ?? false}`} projectId={project.id} analysisConfigured={transcriptionConfigured} initialPreferences={initialPreferences} movieNarrationVoices={movieNarrationVoices} /><DeleteProjectButton projectId={project.id} name={project.name} variant="button" redirectTo="/dashboard" /></div>
    </div>
    <details className="project-import"><summary>Importar otro video desde un enlace</summary><ImportLinkForm projectId={project.id} compact movieNarrationVoices={movieNarrationVoices} /></details>
    {assets.length === 0 ? <div className="empty-state"><span aria-hidden="true">↑</span><p>Este proyecto todavía no tiene archivos. Sube un video para que la IA encuentre los mejores momentos.</p></div> : <div className="asset-list">{assets.map((asset) => {
      const job = jobByAsset.get(asset.id);
      const transcript = job ? transcriptByJob.get(job.id) : undefined;
      const clipJob = clipJobByAsset.get(asset.id);
      const importJob = importJobByAsset.get(asset.id);
      const assetClips = clipsByAsset.get(asset.id) ?? [];
      const isAudio = asset.mediaType.startsWith("audio");
      // Older assets can have a stale `hasVideo=false` value even though their MIME type is video/*.
      // Keep per-clip framing controls available for those videos; the renderer probes the source again.
      const supportsVideoLayout = asset.mediaType.startsWith("video/") || asset.hasVideo === true;
      const stopped = (state?: string) => state === "paused" || state === "cancelled";
      const transcriptionStep = !job || job.state === "cancelled" ? "idle" : job.state === "completed" ? "done" : job.state === "failed" ? "error" : "active";
      const clipsStep = assetClips.length ? "done" : !clipJob || clipJob.state === "cancelled" ? "idle" : clipJob.state === "failed" ? "error" : clipJob.state === "completed" ? "done" : "active";
      const importLabel = importJob?.state === "paused" ? "Importación en pausa" : importJob?.state === "retrying" ? "Reintentando importación" : (importJob?.progress ?? 0) >= 86 && (importJob?.progress ?? 0) < 90 ? "Convirtiendo el video para procesarlo más rápido…" : `Importando ${importJob?.progress ?? 0}%`;
      return <article className="asset-card" id={`asset-${asset.id}`} key={asset.id}>
        <div className="asset-row">
          <div className="asset-preview">{asset.state === "uploaded" && !isAudio ? <video src={`/api/assets/${asset.id}/download`} preload="metadata" muted playsInline controls /> : <span aria-hidden="true">{isAudio ? "♫" : "▶"}</span>}</div>
          <div className="asset-details">
            <b>{asset.originalName}</b>
            <span>{isAudio ? "Audio" : "Video"}{asset.sizeBytes > 0 ? ` · ${formatBytes(asset.sizeBytes)}` : ""}</span>
            <div className="pipeline">
              <span className={stepClass(asset.state === "uploaded" ? "done" : asset.state === "failed" ? "error" : asset.state === "cancelled" ? "idle" : "active")}>{asset.state === "uploaded" ? (asset.sourceUrl ? "Importado" : "Subido") : asset.state === "importing" ? importLabel : asset.state === "cancelled" ? "Importación cancelada" : asset.state === "failed" ? (asset.sourceUrl ? "Importación fallida" : "Carga no válida") : "Subiendo"}</span>
              <span className={stepClass(transcriptionStep)}>{!job ? "Transcripción" : job.state === "completed" ? "Transcrito" : job.state === "failed" ? "Transcripción fallida" : job.state === "paused" ? "Transcripción en pausa" : job.state === "cancelled" ? "Transcripción cancelada" : `Transcribiendo ${job.progress}%`}</span>
              <span className={stepClass(clipsStep)}>{assetClips.length && !stopped(clipJob?.state) ? `${assetClips.length} clips` : !clipJob ? "Clips" : clipJob.state === "failed" ? "Clips fallidos" : clipJob.state === "completed" ? (assetClips.length ? `${assetClips.length} clips` : "Sin clips") : clipJob.state === "paused" ? "Búsqueda en pausa" : clipJob.state === "cancelled" ? (assetClips.length ? `${assetClips.length} clips` : "Búsqueda cancelada") : `Buscando clips ${clipJob.progress}%`}</span>
            </div>
            {asset.sourceUrl && <a className="asset-source" href={asset.sourceUrl} target="_blank" rel="noreferrer noopener">{asset.sourceUrl}</a>}
            {[importJob, job, clipJob].map((item) => item && item.errorCode === "waiting_rate_limit" && item.state !== "completed" && item.state !== "failed" ? <p className="asset-info" key={item.id}>{item.errorMessage}</p> : null)}
            {importJob?.state === "failed" && <p className="asset-error">{importJob.errorMessage}</p>}
            {job?.state === "failed" && <p className="asset-error">{job.errorMessage}</p>}
          </div>
          <div className="asset-actions-col">
            {asset.state === "uploaded" && (!job || job.state === "failed" || job.state === "cancelled") && (transcriptionConfigured ? <AnalysisButton assetId={asset.id} retry={job?.state === "failed"} clipRequest={initialPreferences} /> : <a className="asset-pending" href="/admin">Configura la transcripción</a>)}
            {asset.state === "uploaded" && <a className="asset-download" href={`/api/assets/${asset.id}/download`}>Descargar original</a>}
          </div>
        </div>
        {transcript && <details className="transcript-preview"><summary>Transcripción <span>{transcript.language ? `Idioma: ${transcript.language}` : "Idioma sin determinar"} · {transcript.timedSegments?.length ?? 0} segmentos</span></summary><p>{transcript.text || "No se detectaron palabras en este audio."}</p><div className="transcript-exports"><a href={`/api/jobs/${job!.id}/export?format=txt`}>TXT</a><a href={`/api/jobs/${job!.id}/export?format=srt`}>SRT</a><a href={`/api/jobs/${job!.id}/export?format=vtt`}>VTT</a></div></details>}
        {transcript && <ClipsPanel key={`${asset.id}:${initialPreferences.maxClips}:${initialPreferences.selectionPolicy}:${initialPreferences.layout}:${initialPreferences.duration}:${initialPreferences.contentMode}:${initialPreferences.kickStreamerProfile ?? "normal"}:${initialPreferences.motionTarget}:${initialPreferences.focus ?? ""}:${initialPreferences.movieHighlightTypes?.join(",") ?? ""}:${initialPreferences.movieHighlightSpoilerSafe ?? false}`} projectId={project.id} assetId={asset.id} clips={assetClips} job={clipJob ? { state: clipJob.state, progress: clipJob.progress, errorCode: clipJob.errorCode, errorMessage: clipJob.errorMessage } : null} configured={clipsConfigured} hasVideo={supportsVideoLayout} hasHookImage={asset.hookPanelKind === "video" ? Boolean(asset.hookVideoAssetId) : Boolean(asset.hookImageObjectKey)} hasKingLeagueLogo={Boolean(asset.kingLeagueLogoObjectKey)} initialPreferences={initialPreferences} movieNarrationVoices={movieNarrationVoices} />}
      </article>;
    })}</div>}
  </AppShell>;
}
