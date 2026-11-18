"use client";

import { ViralEditControls } from "@/app/dashboard/viral-edit-controls";
import type { ViralEditRequest } from "@/lib/viral-edit/plan";
import { DragEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ACCEPTED_MEDIA, clipPreferencesQuery, createProject, fileMime, startTranscription, uploadMedia, type HookPanelSelection } from "@/app/dashboard/upload-client";
import { ImportLinkForm } from "@/app/dashboard/import-link";
import { HookMediaPicker } from "@/app/dashboard/hook-media-picker";
import { KingLeagueLogoPicker } from "@/app/dashboard/king-league-logo-picker";
import { TopicSelector, type TopicSelectionMode } from "@/app/dashboard/topic-selector";
import { SearchModeSelector } from "@/app/dashboard/search-mode-selector";
import { MovieNarrationVoiceControl } from "@/app/dashboard/movie-narration-voice-control";
import { MovieHighlightOptions } from "@/app/dashboard/movie-highlight-options";
import { SelectionPolicyControl } from "@/app/dashboard/selection-policy-control";
import { CLIP_COUNT_OPTIONS } from "@/lib/channels";
import { DURATION_PRESETS, type ClipContentMode, type ClipGenerationRequest, type ClipLayout, type ClipSelectionPolicy, type DurationPreset, type KickStreamerProfile, type MovieHighlightType, type MotionTarget } from "@/lib/clips/select";
import { DEFAULT_MOVIE_NARRATION_VOICE, type MovieNarrationVoice } from "@/lib/clips/movie-narration-voices";

type Stage = "idle" | "project" | "upload" | "analyze" | "done";
const stageLabel: Record<Stage, string> = {
  idle: "",
  project: "Creando proyecto…",
  upload: "Subiendo video",
  analyze: "Iniciando análisis con IA…",
  done: "Listo, abriendo el proyecto…",
};

/** Upload-first entry point: drop a file and the project, upload and analysis are created in one go. */
export function QuickStart({ analysisConfigured, defaults, movieNarrationVoices = [] }: { analysisConfigured: boolean; defaults?: { layout: ClipLayout; contentMode: ClipContentMode; duration: DurationPreset; maxClips: number; autoLayout?: boolean }; movieNarrationVoices?: MovieNarrationVoice[] }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"file" | "link">("file");
  const [stage, setStage] = useState<Stage>("idle");
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [maxClips, setMaxClips] = useState(defaults?.maxClips ?? 8);
  const [selectionPolicy, setSelectionPolicy] = useState<ClipSelectionPolicy>("quality");
  const [layout, setLayout] = useState<ClipLayout>(defaults?.layout ?? "follow");
  const [duration, setDuration] = useState<DurationPreset>(defaults?.duration ?? "auto");
  const [contentMode, setContentMode] = useState<ClipContentMode>(defaults?.contentMode ?? "general");
  const [kickStreamerProfile, setKickStreamerProfile] = useState<KickStreamerProfile>("normal");
  const [movieNarrationVoice, setMovieNarrationVoice] = useState<MovieNarrationVoice>(movieNarrationVoices.includes(DEFAULT_MOVIE_NARRATION_VOICE) ? DEFAULT_MOVIE_NARRATION_VOICE : movieNarrationVoices[0] ?? DEFAULT_MOVIE_NARRATION_VOICE);
  const [movieHighlightTypes, setMovieHighlightTypes] = useState<MovieHighlightType[]>([]);
  const [movieHighlightSpoilerSafe, setMovieHighlightSpoilerSafe] = useState(false);
  const [autoLayout, setAutoLayout] = useState(defaults?.autoLayout ?? false);
  const [busyScene, setBusyScene] = useState(false);
  const [viralEdit, setViralEdit] = useState<ViralEditRequest | null>(null);
  const [motionTarget, setMotionTarget] = useState<MotionTarget>("auto");
  const [focus, setFocus] = useState("");
  const [focusMode, setFocusMode] = useState<TopicSelectionMode>("automatic");
  const [hookMedia, setHookMedia] = useState<HookPanelSelection | null>(null);
  const [kingLeagueLogo, setKingLeagueLogo] = useState<File | null>(null);
  const busy = stage !== "idle";
  const preferences: ClipGenerationRequest = { ...(viralEdit && contentMode !== "movie_story" ? { viralEdit } : {}), maxClips, selectionPolicy, layout, duration, contentMode, ...(contentMode === "kick_streamer" ? { kickStreamerProfile } : {}), motionTarget, ...(contentMode === "movie_story" ? { movieNarrationVoice } : {}), ...(contentMode === "movie_highlights" && movieHighlightTypes.length ? { movieHighlightTypes } : {}), ...(contentMode === "movie_highlights" && movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: true } : {}), ...(autoLayout ? { autoLayout: true } : {}), ...(busyScene && layout === "follow" && !autoLayout ? { busyScene: true } : {}), ...(focusMode === "specific" && focus.trim() ? { focus: focus.trim() } : {}) };

  async function handle(file: File | undefined) {
    if (!file || busy) return;
    if (focusMode === "specific" && !focus.trim()) {
      setError("Escribe el tema que quieres priorizar o elige la búsqueda automática.");
      return;
    }
    if (contentMode === "hook" && !hookMedia) {
      setError("El modo Hook necesita una imagen o un video para el panel inferior.");
      return;
    }
    if (contentMode === "hook" && fileMime(file).startsWith("audio/")) {
      setError("El modo Hook necesita un video para seguir al hablante.");
      return;
    }
    if (contentMode === "king_league_italy" && fileMime(file).startsWith("audio/")) {
      setError("King League Italy necesita un video para detectar jugadas y reacciones.");
      return;
    }
    if (contentMode === "kick_streamer" && kickStreamerProfile === "gtavi" && !fileMime(file).startsWith("video/")) {
      setError("El perfil GTAVI necesita un video con gameplay.");
      return;
    }
    if (contentMode === "king_league_italy" && !kingLeagueLogo) {
      setError("Espera a que cargue el logo de campaña o adjunta uno propio.");
      return;
    }
    setError("");
    setProgress(0);
    try {
      setStage("project");
      const projectId = await createProject(file.name.replace(/\.[^.]+$/, "").trim());
      setStage("upload");
      const assetId = await uploadMedia(projectId, file, setProgress, contentMode === "hook" ? hookMedia ?? undefined : undefined, contentMode === "king_league_italy" ? kingLeagueLogo ?? undefined : undefined);
      if (analysisConfigured) {
        setStage("analyze");
        // The upload already succeeded; an analysis problem is shown on the project page instead of blocking here.
        await startTranscription(assetId, preferences).catch(() => undefined);
      }
      setStage("done");
      router.push(`/dashboard/projects/${projectId}?${clipPreferencesQuery(preferences)}`);
    } catch (caught) {
      setStage("idle");
      setError(caught instanceof Error ? caught.message : "No se pudo subir el archivo.");
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    void handle(event.dataTransfer.files?.[0]);
  }

  return <section className="quick-start">
    <section className="generation-settings" aria-label="Opciones de generación automática">
      <header className="generation-settings-heading"><div><span className="eyebrow">CONFIGURACIÓN DEL PROYECTO</span><h2>Define cómo encontrar tus clips</h2><p>La IA usará estas preferencias al analizar el video.</p></div><span className="generation-settings-badge">IA</span></header>
      <div className="generation-basic-options">
        <label className="generation-control"><span>Cantidad máxima</span><select value={maxClips} onChange={(event) => setMaxClips(Number(event.target.value))} disabled={busy}>{CLIP_COUNT_OPTIONS.map((value) => <option key={value} value={value}>{value} clips</option>)}</select></label>
        {contentMode === "movie_story"
          ? <div className="generation-control"><span>Duración de cada parte</span><small>Partes narradas de 2 a 5.5 minutos para contar la secuencia como en tus ejemplos.</small></div>
          : <label className="generation-control"><span>Duración de cada clip</span><select value={duration} onChange={(event) => setDuration(event.target.value as DurationPreset)} disabled={busy}>{Object.entries(DURATION_PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.label}</option>)}</select><small>En RUNIT, automático busca una ronda completa y breve.</small></label>}
      </div>
      <SelectionPolicyControl value={selectionPolicy} onChange={setSelectionPolicy} disabled={busy} />
      <TopicSelector mode={focusMode} onModeChange={setFocusMode} focus={focus} onFocusChange={setFocus} name="quick-start-topic-mode" disabled={busy} />
      {contentMode !== "movie_story" && <ViralEditControls value={viralEdit} onChange={setViralEdit} disabled={busy} />}
    </section>
    <div className="quick-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === "file"} onClick={() => setTab("file")}>Subir archivo</button>
      <button type="button" role="tab" aria-selected={tab === "link"} onClick={() => setTab("link")}>Pegar enlace</button>
    </div>
    {contentMode === "movie_story" && <MovieNarrationVoiceControl voices={movieNarrationVoices} value={movieNarrationVoice} onChange={setMovieNarrationVoice} disabled={busy} />}
    {tab === "file" ? <>
    <SearchModeSelector layout={layout} contentMode={contentMode} motionTarget={motionTarget} kickStreamerProfile={kickStreamerProfile} busyScene={busyScene} onLayoutChange={setLayout} onContentModeChange={setContentMode} onMotionTargetChange={setMotionTarget} onKickStreamerProfileChange={setKickStreamerProfile} onBusySceneChange={setBusyScene} autoLayout={autoLayout} onAutoLayoutChange={setAutoLayout} disabled={busy} />
    {contentMode === "movie_highlights" && <MovieHighlightOptions types={movieHighlightTypes} onTypesChange={setMovieHighlightTypes} spoilerSafe={movieHighlightSpoilerSafe} onSpoilerSafeChange={setMovieHighlightSpoilerSafe} disabled={busy} />}
    {contentMode === "hook" && <HookMediaPicker value={hookMedia} onChange={setHookMedia} disabled={busy} />}
    {contentMode === "king_league_italy" && <KingLeagueLogoPicker image={kingLeagueLogo} onChange={setKingLeagueLogo} disabled={busy} />}
    <div
      className={`dropzone${dragging ? " dragging" : ""}${busy ? " busy" : ""}`}
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={drop}
      onClick={() => !busy && inputRef.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") inputRef.current?.click(); }}
      aria-label="Arrastra un video o haz clic para elegirlo"
    >
      <input ref={inputRef} type="file" accept={ACCEPTED_MEDIA} hidden onChange={(event) => void handle(event.target.files?.[0])} />
      {busy ? <div className="dropzone-progress">
        <span className="dropzone-spinner" aria-hidden="true" />
        <b>{stageLabel[stage]}{stage === "upload" ? ` ${progress}%` : ""}</b>
        {stage === "upload" && <div className="upload-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${progress}%` }} /></div>}
      </div> : <>
        <span className="dropzone-icon" aria-hidden="true">↑</span>
        <b>Arrastra tu video aquí o <span className="gradient-text">elige un archivo</span></b>
        <small>MP4, MOV, WebM · MP3, M4A, WAV, FLAC, OGG</small>
        <span className="button button-primary">Subir y generar clips</span>
      </>}
    </div></> : <ImportLinkForm preferences={preferences} requireFocus={focusMode === "specific"} hookMedia={hookMedia} onHookMediaChange={setHookMedia} kingLeagueLogo={kingLeagueLogo} onKingLeagueLogoChange={setKingLeagueLogo} movieHighlightOptions={{ types: movieHighlightTypes, onTypesChange: setMovieHighlightTypes, spoilerSafe: movieHighlightSpoilerSafe, onSpoilerSafeChange: setMovieHighlightSpoilerSafe }} modeControls={{ layout, contentMode, motionTarget, kickStreamerProfile, busyScene, onLayoutChange: setLayout, onContentModeChange: setContentMode, onMotionTargetChange: setMotionTarget, onKickStreamerProfileChange: setKickStreamerProfile, onBusySceneChange: setBusyScene, autoLayout, onAutoLayoutChange: setAutoLayout }} />}
    {error && <p className="form-message form-error" role="alert">{error}</p>}
    {!analysisConfigured && <p className="quick-note">El video se subirá, pero el análisis con IA está pendiente hasta configurar las claves de transcripción y clips.</p>}
  </section>;
}
