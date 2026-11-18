"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SearchModeSelector } from "@/app/dashboard/search-mode-selector";
import { clipDurationPreset, DURATION_PRESETS, EDITORIAL_PROFILE_LABELS, type EditorialProfile, type ClipContentMode, type ClipGenerationRequest, type ClipLayout, type DurationPreset, type KickStreamerProfile, type MovieHighlightType, type MotionTarget } from "@/lib/clips/select";
import { ClipSummaryCard } from "@/app/dashboard/projects/[projectId]/clip-summary-card";
import { Icon } from "@/app/icons";
import { TopicSelector, type TopicSelectionMode } from "@/app/dashboard/topic-selector";
import type { ManualEditSettings } from "@/lib/clips/manual-edit";
import type { MemeOption, MemeStyle, MemeText } from "@/lib/clips/humor";
import { HookMediaPicker } from "@/app/dashboard/hook-media-picker";
import { KingLeagueLogoPicker } from "@/app/dashboard/king-league-logo-picker";
import { uploadHookPanel, uploadKingLeagueLogo, type HookPanelSelection } from "@/app/dashboard/upload-client";
import { CLIP_REVIEW_LABELS, CLIP_REVIEW_STATUSES, matchesClipReviewFilters, type ClipReviewStatus } from "@/lib/clips/review";
import { MovieNarrationVoiceControl } from "@/app/dashboard/movie-narration-voice-control";
import { MovieHighlightOptions } from "@/app/dashboard/movie-highlight-options";
import { SelectionPolicyControl } from "@/app/dashboard/selection-policy-control";
import { ViralEditControls } from "@/app/dashboard/viral-edit-controls";
import type { ViralEditOptions, ViralEditRequest } from "@/lib/viral-edit/plan";
import type { ClipSelectionPolicy } from "@/lib/clips/select";
import { DEFAULT_MOVIE_NARRATION_VOICE, type MovieNarrationVoice } from "@/lib/clips/movie-narration-voices";
import type { ClipTechnicalQuality } from "@/lib/db/schema";
import type { CaptionCustomization, CaptionStyle } from "@/lib/clips/caption-style";
import type { RenderPreset } from "@/lib/video/render-presets";

export type ClipView = {
  id: string;
  assetId?: string;
  rank: number;
  startSeconds: number;
  endSeconds: number;
  title: string;
  hook: string;
  reason: string;
  score: number;
  reviewStatus: ClipReviewStatus;
  hashtags: string[];
  excerpt: string;
  /** Absolute seconds of the line shown first as a flash-forward hook, when the AI found one. */
  teaser?: { start: number; end: number } | null;
  /** Other title options proposed by the AI. */
  titleOptions?: string[] | null;
  /** How the clip did once published, as noted by the creator. */
  performance?: { rating: "great" | "ok" | "poor"; views?: number; notedAt: string } | null;
  renderState: string;
  renderProgress: number;
  renderErrorMessage: string | null;
  renderOptions: { viralEdit?: ViralEditOptions; layout: "crop" | "blur" | "follow" | "exterior" | "motion" | "kick_streamer"; contentMode?: "kick_streamer" | "music" | "hook" | "humor" | "king_league_italy" | "movie_story" | "movie_highlights"; hookBottomStartSeconds?: number; kickStreamerProfile?: KickStreamerProfile; storyNarrationText?: string; storyNarrationVoice?: MovieNarrationVoice; storyNarrationAudioKey?: string; storyNarrationDuration?: number; storyNarrationSegments?: Array<{ start: number; end: number; text: string }>; memeText?: MemeText; memeStyle?: MemeStyle; memeOptions?: MemeOption[]; captions: boolean; captionStyle: CaptionStyle; captionCustomization?: CaptionCustomization; renderPreset?: RenderPreset; autoZoom?: boolean; tightenPauses?: boolean; coldOpen?: boolean; fps60?: boolean; smoothCamera?: boolean; busyScene?: boolean; wideShotFaces?: boolean; streamerLayout?: boolean; captionKeywords?: boolean; softColorCorrection?: boolean; audioNoiseReduction?: boolean; captionOverrides?: Array<{ start: number; end: number; text: string }>; splitMode?: "auto" | "never" | "always"; focusMonologues?: boolean; autoLayout?: boolean; autoLayoutReason?: string; autoAlternatives?: Array<{ layout: "follow" | "motion" | "kick_streamer" | "blur"; reason: string }>; autoTried?: Array<"follow" | "motion" | "kick_streamer" | "blur">; tightened?: { removedSeconds: number; pauses: number; fillers: number }; motionTarget?: "auto" | "ball" | "action"; motionObjective?: string; followTarget?: { t: number; cx: number; cy: number }; followTargets?: Array<{ t: number; cx: number; cy: number }>; motionFollowTarget?: { t: number; cx: number; cy: number; width: number; height: number }; motionFollowTargets?: Array<{ t: number; cx: number; cy: number; width: number; height: number }>; manualEdit?: ManualEditSettings; fallback?: "full_frame_blur" | "center_crop"; qualityWarnings?: string[]; technicalQuality?: ClipTechnicalQuality } | null;
  renderVersion: number;
  thumbnailState: string;
  thumbnailObjectKey: string | null;
  thumbnailText: string | null;
  thumbnailVariant: number;
  thumbnailErrorMessage: string | null;
};

export type ClipJobView = { state: string; progress: number; errorCode: string | null; errorMessage: string | null } | null;
async function send(url: string, method: "POST" | "PATCH", body: unknown) {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message ?? "La solicitud no se pudo completar.");
  return payload;
}

/** Refreshes server data while background work is running, then stops. */
export function AutoRefresh({ active, intervalMs = 4000 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs, router]);
  return null;
}

export function ClipsPanel({ projectId, assetId, clips, job, configured, hasVideo, hasHookImage: initialHasHookImage, hasKingLeagueLogo: initialHasKingLeagueLogo, initialPreferences, movieNarrationVoices }: { projectId: string; assetId: string; clips: ClipView[]; job: ClipJobView; configured: boolean; hasVideo: boolean; hasHookImage: boolean; hasKingLeagueLogo: boolean; initialPreferences: ClipGenerationRequest; movieNarrationVoices: MovieNarrationVoice[] }) {
  const router = useRouter();
  const hasKickStreamerClips = clips.some((clip) => clip.renderOptions?.layout === "kick_streamer" || clip.renderOptions?.contentMode === "kick_streamer");
  const savedKickProfile = clips.find((clip) => clip.renderOptions?.layout === "kick_streamer" || clip.renderOptions?.contentMode === "kick_streamer")?.renderOptions?.kickStreamerProfile;
  const useKickDefaults = hasKickStreamerClips && initialPreferences.contentMode === "general" && initialPreferences.layout === "follow" && !initialPreferences.autoLayout;
  const [open, setOpen] = useState(hasKickStreamerClips);
  const autoOpenedForKick = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [maxClips, setMaxClips] = useState(initialPreferences.maxClips);
  const [selectionPolicy, setSelectionPolicy] = useState<ClipSelectionPolicy>(initialPreferences.selectionPolicy ?? "quality");
  const [layout, setLayout] = useState<ClipLayout>(initialPreferences.layout);
  const [duration, setDuration] = useState<DurationPreset>(initialPreferences.duration ?? "auto");
  const [contentModeOverride, setContentMode] = useState<ClipContentMode | null>(null);
  const contentMode = contentModeOverride ?? (useKickDefaults ? "kick_streamer" : initialPreferences.contentMode ?? "general");
  const [editorialProfile, setEditorialProfile] = useState<EditorialProfile>(initialPreferences.editorialProfile ?? "general");
  const [kickStreamerProfileOverride, setKickStreamerProfile] = useState<KickStreamerProfile | null>(null);
  const kickStreamerProfile = kickStreamerProfileOverride ?? initialPreferences.kickStreamerProfile ?? savedKickProfile ?? "normal";
  const [movieNarrationVoice, setMovieNarrationVoice] = useState<MovieNarrationVoice>(initialPreferences.movieNarrationVoice && movieNarrationVoices.includes(initialPreferences.movieNarrationVoice) ? initialPreferences.movieNarrationVoice : movieNarrationVoices[0] ?? DEFAULT_MOVIE_NARRATION_VOICE);
  const [movieHighlightTypes, setMovieHighlightTypes] = useState<MovieHighlightType[]>(initialPreferences.movieHighlightTypes ?? []);
  const [movieHighlightSpoilerSafe, setMovieHighlightSpoilerSafe] = useState(initialPreferences.movieHighlightSpoilerSafe ?? false);
  const [hookMedia, setHookMedia] = useState<HookPanelSelection | null>(null);
  const [hasHookImage, setHasHookImage] = useState(initialHasHookImage);
  const [kingLeagueLogo, setKingLeagueLogo] = useState<File | null>(null);
  const [hasKingLeagueLogo, setHasKingLeagueLogo] = useState(initialHasKingLeagueLogo);
  const [autoLayout, setAutoLayout] = useState(initialPreferences.autoLayout ?? false);
  const [busyScene, setBusyScene] = useState(initialPreferences.busyScene ?? false);
  const [viralEdit, setViralEdit] = useState<ViralEditRequest | null>(initialPreferences.viralEdit ?? null);
  const [motionTarget, setMotionTarget] = useState<MotionTarget>(initialPreferences.motionTarget ?? "auto");
  const [focus, setFocus] = useState(initialPreferences.focus ?? "");
  const [focusMode, setFocusMode] = useState<TopicSelectionMode>(initialPreferences.focus ? "specific" : "automatic");
  useEffect(() => {
    if (!hasKickStreamerClips || autoOpenedForKick.current) return;
    autoOpenedForKick.current = true;
    setOpen(true);
  }, [hasKickStreamerClips]);
  const [clipQuery, setClipQuery] = useState("");
  const [reviewFilter, setReviewFilter] = useState("all");
  const [modeFilter, setModeFilter] = useState("all");
  const [renderFilter, setRenderFilter] = useState("all");
  const detecting = job?.state === "queued" || job?.state === "running" || job?.state === "retrying";
  const visibleClips = clips
    .filter((clip) => matchesClipReviewFilters(clip, { query: clipQuery, review: reviewFilter, mode: modeFilter === "movie" ? "all" : modeFilter, render: renderFilter }))
    .filter((clip) => modeFilter !== "movie" || clip.renderOptions?.contentMode === "movie_story" || clip.renderOptions?.contentMode === "movie_highlights");
  // "Descargar todos": the rendered clips on screen in one ZIP, each with its cover when it has one.
  const downloadable = visibleClips.filter((clip) => clip.renderState === "completed");
  const withCover = downloadable.filter((clip) => clip.thumbnailState === "completed" && clip.thumbnailObjectKey).length;
  const zipUrl = `/api/assets/${assetId}/clips/zip?cover=${withCover ? 1 : 0}&ids=${downloadable.map((clip) => clip.id).join(",")}`;
  const modes = [...new Set(clips.map((clip) => {
    const mode = clip.renderOptions?.contentMode ?? clip.renderOptions?.layout ?? "pending";
    return mode === "movie_story" || mode === "movie_highlights" ? "movie" : mode;
  }))];

  async function generate() {
    if (focusMode === "specific" && !focus.trim()) {
      setMessage("Escribe el tema que quieres priorizar o elige la búsqueda automática.");
      return;
    }
    if (contentMode === "hook" && !hasHookImage && !hookMedia) {
      setMessage("Adjunta una imagen o un video para el panel inferior del modo Hook.");
      return;
    }
    if (contentMode === "king_league_italy" && !hasKingLeagueLogo && !kingLeagueLogo) {
      setMessage("Adjunta el logo de campaña antes de buscar momentos de King League Italy.");
      return;
    }
    if (contentMode === "kick_streamer" && kickStreamerProfile === "gtavi" && !hasVideo) {
      setMessage("El perfil GTAVI necesita un video con gameplay.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      if (contentMode === "hook" && hookMedia) {
        await uploadHookPanel(projectId, assetId, hookMedia);
        setHasHookImage(true);
        setHookMedia(null);
      }
      if (contentMode === "king_league_italy" && kingLeagueLogo) {
        await uploadKingLeagueLogo(assetId, kingLeagueLogo);
        setHasKingLeagueLogo(true);
        setKingLeagueLogo(null);
      }
      await send(`/api/assets/${assetId}/clips`, "POST", { ...(viralEdit && contentMode !== "movie_story" ? { viralEdit } : {}), maxClips, selectionPolicy, duration, layout, contentMode, editorialProfile: contentMode === "general" ? editorialProfile : "general", ...(contentMode === "kick_streamer" ? { kickStreamerProfile } : {}), motionTarget, ...(contentMode === "movie_story" ? { movieNarrationVoice } : {}), ...(contentMode === "movie_highlights" && movieHighlightTypes.length ? { movieHighlightTypes } : {}), ...(contentMode === "movie_highlights" && movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: true } : {}), ...(autoLayout && contentMode !== "movie_story" ? { autoLayout: true } : {}), ...(busyScene && layout === "follow" && !autoLayout && contentMode !== "movie_story" ? { busyScene: true } : {}), ...(contentMode !== "movie_story" && focusMode === "specific" && focus.trim() ? { focus: focus.trim() } : {}) });
      setOpen(false);
      router.refresh();
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo iniciar la búsqueda de clips.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="clips-panel">
    <header className="clips-header">
      <div><h3>Clips con IA</h3><span>{clips.length ? `${clips.length} momentos detectados` : "Momentos listos para formato vertical 9:16"}</span></div>
      {configured
        ? <button type="button" className="asset-action-button" disabled={busy || detecting} onClick={() => {
          if (!open && hasKickStreamerClips && contentMode === "general" && layout === "follow" && !autoLayout) {
            setContentMode("kick_streamer");
          }
          setOpen(!open);
        }}>{detecting ? `Buscando momentos ${job?.progress ?? 0}%` : clips.length ? "Buscar más clips" : "Generar clips"}</button>
        : <a className="asset-pending" href="/admin">Configura un proveedor de IA</a>}
    </header>
    {open && <div className="clips-form">
      <label>{contentMode === "movie_story" ? "Partes" : "Cantidad"}<select value={maxClips} onChange={(event) => setMaxClips(Number(event.target.value))}>{[3, 5, 8, 12, 20].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      {contentMode !== "movie_story" && <SelectionPolicyControl value={selectionPolicy} onChange={setSelectionPolicy} disabled={busy} compact />}
      {contentMode === "movie_story" ? <p className="movie-story-duration-note">Cada parte dura de 2 a 5.5 minutos y se narra de principio a fin.</p> : <label>Duración<select value={duration} onChange={(event) => setDuration(event.target.value as DurationPreset)}>{Object.entries(DURATION_PRESETS).map(([key, preset]) => <option key={key} value={key}>{key === "auto" ? clipDurationPreset({ duration: "auto", layout, contentMode, editorialProfile: contentMode === "general" ? editorialProfile : "general", focus: focusMode === "specific" ? focus : undefined }).label : preset.label}</option>)}</select></label>}
      {contentMode === "general" && <label>Perfil de detección<select value={editorialProfile} onChange={(event) => setEditorialProfile(event.target.value as EditorialProfile)} disabled={busy}>{Object.entries(EDITORIAL_PROFILE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><small className="clip-editorial-profile-note">Adapta la selección, duración automática y estilo de subtítulos al formato.</small></label>}
      <SearchModeSelector layout={layout} contentMode={contentMode} motionTarget={motionTarget} kickStreamerProfile={kickStreamerProfile} busyScene={busyScene} onLayoutChange={setLayout} onContentModeChange={(mode) => { setContentMode(mode); if (mode !== "general") setEditorialProfile("general"); }} onMotionTargetChange={setMotionTarget} onKickStreamerProfileChange={setKickStreamerProfile} onBusySceneChange={setBusyScene} autoLayout={autoLayout} onAutoLayoutChange={setAutoLayout} disabled={busy} compact allowHook={hasVideo} allowKingLeagueItaly={hasVideo} allowMovieStory={hasVideo} allowMovieHighlights={hasVideo} />
      {contentMode === "movie_story" && <MovieNarrationVoiceControl voices={movieNarrationVoices} value={movieNarrationVoice} onChange={setMovieNarrationVoice} disabled={busy} />}
      {contentMode === "movie_highlights" && <MovieHighlightOptions types={movieHighlightTypes} onTypesChange={setMovieHighlightTypes} spoilerSafe={movieHighlightSpoilerSafe} onSpoilerSafeChange={setMovieHighlightSpoilerSafe} disabled={busy} />}
      {contentMode === "hook" && <HookMediaPicker value={hookMedia} onChange={setHookMedia} disabled={busy} compact hasCurrentMedia={hasHookImage} />}
      {contentMode === "king_league_italy" && <KingLeagueLogoPicker image={kingLeagueLogo} onChange={setKingLeagueLogo} existingLogo={hasKingLeagueLogo} disabled={busy} compact />}
      {contentMode !== "movie_story" && <TopicSelector mode={focusMode} onModeChange={setFocusMode} focus={focus} onFocusChange={setFocus} name={`clips-topic-mode-${assetId}`} compact />}
      {contentMode !== "movie_story" && <ViralEditControls value={viralEdit} onChange={setViralEdit} disabled={busy} compact />}
      <button type="button" className="asset-action-button" disabled={busy} onClick={generate}>{busy ? "Enviando…" : contentMode === "movie_story" ? "Crear partes narradas" : contentMode === "movie_highlights" ? "Buscar mejores escenas" : "Buscar momentos"}</button>
    </div>}
    {message && <p className="clips-message" role="status">{message}</p>}
    {job?.state === "failed" && <p className="clips-message clips-error">{job.errorMessage ?? "La búsqueda de clips falló."}</p>}
    {job?.state === "completed" && job.errorCode === "no_clips_found" && <p className="clips-message">{job.errorMessage}</p>}
    {clips.length > 0 && <>
      <div className="clip-review-toolbar" role="search" aria-label="Filtrar clips del proyecto">
        <label className="clip-review-search"><span>Buscar</span><Icon name="search" size={16} /><input type="search" value={clipQuery} onChange={(event) => setClipQuery(event.target.value)} placeholder="Título del clip" /></label>
        <label><span>Revisión</span><select value={reviewFilter} onChange={(event) => setReviewFilter(event.target.value)}><option value="all">Todos los estados</option>{CLIP_REVIEW_STATUSES.map((status) => <option key={status} value={status}>{CLIP_REVIEW_LABELS[status]}</option>)}</select></label>
        <label><span>Encuadre</span><select value={modeFilter} onChange={(event) => setModeFilter(event.target.value)}><option value="all">Todos los modos</option>{modes.map((mode) => <option key={mode} value={mode}>{mode === "pending" ? "Sin renderizar" : mode === "music" ? "Música" : mode === "hook" ? "Hook" : mode === "humor" ? "Humor" : mode === "king_league_italy" ? "King League Italy" : mode === "movie" ? "Película" : mode}</option>)}</select></label>
        <label><span>Render</span><select value={renderFilter} onChange={(event) => setRenderFilter(event.target.value)}><option value="all">Todos</option><option value="completed">Listo</option><option value="queued">En cola</option><option value="running">Renderizando</option><option value="failed">Fallido</option><option value="none">Sin render</option></select></label>
        <small>{visibleClips.length} de {clips.length} clips</small>
        {downloadable.length > 0 && <a className="asset-action-button clip-review-download" href={zipUrl} download title={withCover === downloadable.length ? "Un solo ZIP con todos los clips listos de esta vista, cada uno con su portada al final." : `Un solo ZIP con los clips listos de esta vista. ${withCover} llevan portada; ${downloadable.length - withCover} no tienen miniatura y van sin portada.`}>
          <Icon name="download" size={17} />{withCover ? `Descargar todos con portada (${downloadable.length})` : `Descargar todos (${downloadable.length})`}
        </a>}
      </div>
      {visibleClips.length
        ? <div className="clip-grid">{visibleClips.map((clip) => <ClipSummaryCard key={`${clip.id}:${clip.reviewStatus}:${JSON.stringify(clip.renderOptions ?? {})}`} projectId={projectId} clip={clip} hasVideo={hasVideo} hasHookImage={hasHookImage} hasKingLeagueLogo={hasKingLeagueLogo} />)}</div>
        : <p className="clip-review-empty">No hay clips que coincidan con estos filtros. Cambiar los filtros solo modifica la vista.</p>}
    </>}
  </section>;
}
