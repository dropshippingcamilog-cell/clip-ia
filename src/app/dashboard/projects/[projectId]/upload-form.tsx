"use client";

import { ViralEditControls } from "@/app/dashboard/viral-edit-controls";
import type { ViralEditRequest } from "@/lib/viral-edit/plan";
import { ChangeEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ACCEPTED_MEDIA, clipPreferencesQuery, fileMime, startTranscription, uploadMedia, type HookPanelSelection } from "@/app/dashboard/upload-client";
import { SearchModeSelector } from "@/app/dashboard/search-mode-selector";
import { HookMediaPicker } from "@/app/dashboard/hook-media-picker";
import { KingLeagueLogoPicker } from "@/app/dashboard/king-league-logo-picker";
import { DURATION_PRESETS, type ClipContentMode, type ClipGenerationRequest, type ClipLayout, type DurationPreset, type KickStreamerProfile, type MovieHighlightType, type MotionTarget } from "@/lib/clips/select";
import { TopicSelector, type TopicSelectionMode } from "@/app/dashboard/topic-selector";
import { MovieNarrationVoiceControl } from "@/app/dashboard/movie-narration-voice-control";
import { MovieHighlightOptions } from "@/app/dashboard/movie-highlight-options";
import { SelectionPolicyControl } from "@/app/dashboard/selection-policy-control";
import type { ClipSelectionPolicy } from "@/lib/clips/select";
import { DEFAULT_MOVIE_NARRATION_VOICE, type MovieNarrationVoice } from "@/lib/clips/movie-narration-voices";

export function UploadForm({ projectId, analysisConfigured = false, initialPreferences, movieNarrationVoices }: { projectId: string; analysisConfigured?: boolean; initialPreferences: ClipGenerationRequest; movieNarrationVoices: MovieNarrationVoice[] }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [maxClips, setMaxClips] = useState(initialPreferences.maxClips);
  const [selectionPolicy, setSelectionPolicy] = useState<ClipSelectionPolicy>(initialPreferences.selectionPolicy ?? "quality");
  const [layout, setLayout] = useState<ClipLayout>(initialPreferences.layout);
  const [duration, setDuration] = useState<DurationPreset>(initialPreferences.duration ?? "auto");
  const [contentMode, setContentMode] = useState<ClipContentMode>(initialPreferences.contentMode ?? "general");
  const [kickStreamerProfile, setKickStreamerProfile] = useState<KickStreamerProfile>(initialPreferences.kickStreamerProfile ?? "normal");
  const [movieNarrationVoice, setMovieNarrationVoice] = useState<MovieNarrationVoice>(initialPreferences.movieNarrationVoice && movieNarrationVoices.includes(initialPreferences.movieNarrationVoice) ? initialPreferences.movieNarrationVoice : movieNarrationVoices[0] ?? DEFAULT_MOVIE_NARRATION_VOICE);
  const [movieHighlightTypes, setMovieHighlightTypes] = useState<MovieHighlightType[]>(initialPreferences.movieHighlightTypes ?? []);
  const [movieHighlightSpoilerSafe, setMovieHighlightSpoilerSafe] = useState(initialPreferences.movieHighlightSpoilerSafe ?? false);
  const [autoLayout, setAutoLayout] = useState(initialPreferences.autoLayout ?? false);
  const [busyScene, setBusyScene] = useState(initialPreferences.busyScene ?? false);
  const [viralEdit, setViralEdit] = useState<ViralEditRequest | null>(initialPreferences.viralEdit ?? null);
  const [motionTarget, setMotionTarget] = useState<MotionTarget>(initialPreferences.motionTarget ?? "auto");
  const [focus, setFocus] = useState(initialPreferences.focus ?? "");
  const [focusMode, setFocusMode] = useState<TopicSelectionMode>(initialPreferences.focus ? "specific" : "automatic");
  const [hookMedia, setHookMedia] = useState<HookPanelSelection | null>(null);
  const [kingLeagueLogo, setKingLeagueLogo] = useState<File | null>(null);
  const router = useRouter();

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (contentMode !== "movie_story" && focusMode === "specific" && !focus.trim()) {
      setError("Escribe el tema que quieres priorizar o elige la búsqueda automática.");
      event.target.value = "";
      return;
    }
    if (contentMode === "hook" && !hookMedia) {
      setError("El modo Hook necesita una imagen o un video para el panel inferior.");
      event.target.value = "";
      return;
    }
    if (contentMode === "hook" && fileMime(file).startsWith("audio/")) {
      setError("El modo Hook necesita un video para seguir al hablante.");
      event.target.value = "";
      return;
    }
    if (contentMode === "king_league_italy" && fileMime(file).startsWith("audio/")) {
      setError("King League Italy necesita un video para detectar jugadas y reacciones.");
      event.target.value = "";
      return;
    }
    if (contentMode === "kick_streamer" && kickStreamerProfile === "gtavi" && !fileMime(file).startsWith("video/")) {
      setError("El perfil GTAVI necesita un video con gameplay.");
      event.target.value = "";
      return;
    }
    if (contentMode === "movie_story" && !fileMime(file).startsWith("video/")) {
      setError("El resumen narrado de Película necesita un archivo de video.");
      event.target.value = "";
      return;
    }
    if (contentMode === "king_league_italy" && !kingLeagueLogo) {
      setError("Espera a que cargue el logo de campaña o adjunta uno propio.");
      event.target.value = "";
      return;
    }
    setBusy(true);
    setProgress(0);
    setError("");
    try {
      const assetId = await uploadMedia(projectId, file, setProgress, contentMode === "hook" ? hookMedia ?? undefined : undefined, contentMode === "king_league_italy" ? kingLeagueLogo ?? undefined : undefined);
      const preferences: ClipGenerationRequest = { ...(viralEdit && contentMode !== "movie_story" ? { viralEdit } : {}), maxClips, selectionPolicy, layout, duration, contentMode, ...(contentMode === "kick_streamer" ? { kickStreamerProfile } : {}), motionTarget, ...(contentMode === "movie_story" ? { movieNarrationVoice } : {}), ...(contentMode === "movie_highlights" && movieHighlightTypes.length ? { movieHighlightTypes } : {}), ...(contentMode === "movie_highlights" && movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: true } : {}), ...(autoLayout ? { autoLayout: true } : {}), ...(busyScene && layout === "follow" && !autoLayout ? { busyScene: true } : {}), ...(contentMode !== "movie_story" && focusMode === "specific" && focus.trim() ? { focus: focus.trim() } : {}) };
      router.replace(`/dashboard/projects/${projectId}?${clipPreferencesQuery(preferences)}`);
      if (analysisConfigured) await startTranscription(assetId, preferences).catch(() => undefined);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo cargar el archivo.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return <div className="upload-box">
    <input ref={inputRef} type="file" accept={ACCEPTED_MEDIA} onChange={upload} disabled={busy} hidden aria-label="Selecciona un archivo de video o audio" />
    <div className="clips-form upload-clip-options" aria-label="Opciones de generación">
      <label>Clips<select value={maxClips} onChange={(event) => setMaxClips(Number(event.target.value))} disabled={busy}>{[3, 5, 8, 12, 20].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      {contentMode !== "movie_story" && <SelectionPolicyControl value={selectionPolicy} onChange={setSelectionPolicy} disabled={busy} compact />}
      {contentMode === "movie_story" ? <p className="movie-story-duration-note">Partes narradas de 2 a 5.5 minutos</p> : <label>Duración<select value={duration} onChange={(event) => setDuration(event.target.value as DurationPreset)} disabled={busy}>{Object.entries(DURATION_PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.label}</option>)}</select></label>}
      <SearchModeSelector layout={layout} contentMode={contentMode} motionTarget={motionTarget} kickStreamerProfile={kickStreamerProfile} busyScene={busyScene} onLayoutChange={setLayout} onContentModeChange={setContentMode} onMotionTargetChange={setMotionTarget} onKickStreamerProfileChange={setKickStreamerProfile} onBusySceneChange={setBusyScene} autoLayout={autoLayout} onAutoLayoutChange={setAutoLayout} disabled={busy} compact />
      {contentMode === "movie_highlights" && <MovieHighlightOptions types={movieHighlightTypes} onTypesChange={setMovieHighlightTypes} spoilerSafe={movieHighlightSpoilerSafe} onSpoilerSafeChange={setMovieHighlightSpoilerSafe} disabled={busy} />}
      {contentMode === "movie_story" && <MovieNarrationVoiceControl voices={movieNarrationVoices} value={movieNarrationVoice} onChange={setMovieNarrationVoice} disabled={busy} />}
      {contentMode === "hook" && <HookMediaPicker value={hookMedia} onChange={setHookMedia} disabled={busy} compact />}
      {contentMode === "king_league_italy" && <KingLeagueLogoPicker image={kingLeagueLogo} onChange={setKingLeagueLogo} disabled={busy} compact />}
      {contentMode !== "movie_story" && <TopicSelector mode={focusMode} onModeChange={setFocusMode} focus={focus} onFocusChange={setFocus} name={`upload-topic-mode-${projectId}`} disabled={busy} compact />}
      {contentMode !== "movie_story" && <ViralEditControls value={viralEdit} onChange={setViralEdit} compact />}
    </div>
    <button className="button button-primary button-small" type="button" disabled={busy} onClick={() => inputRef.current?.click()}>{busy ? `Subiendo ${progress}%` : "Subir otro video"}<span aria-hidden="true">↥</span></button>
    {busy && <div className="upload-progress" role="progressbar" aria-label="Progreso de carga" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${progress}%` }} /></div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
