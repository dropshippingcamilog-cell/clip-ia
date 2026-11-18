"use client";

import { ViralEditControls } from "@/app/dashboard/viral-edit-controls";
import type { ViralEditRequest } from "@/lib/viral-edit/plan";
import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { clipPreferencesQuery, fileMime, uploadHookPanel, type HookPanelSelection } from "@/app/dashboard/upload-client";
import { SearchModeSelector } from "@/app/dashboard/search-mode-selector";
import { HookMediaPicker } from "@/app/dashboard/hook-media-picker";
import { KingLeagueLogoPicker } from "@/app/dashboard/king-league-logo-picker";
import { DURATION_PRESETS, type ClipContentMode, type ClipGenerationRequest, type ClipLayout, type DurationPreset, type KickStreamerProfile, type MovieHighlightType, type MotionTarget } from "@/lib/clips/select";
import { TopicSelector, type TopicSelectionMode } from "@/app/dashboard/topic-selector";
import { MovieNarrationVoiceControl } from "@/app/dashboard/movie-narration-voice-control";
import { MovieHighlightOptions } from "@/app/dashboard/movie-highlight-options";
import { DEFAULT_MOVIE_NARRATION_VOICE, type MovieNarrationVoice } from "@/lib/clips/movie-narration-voices";
import { SelectionPolicyControl } from "@/app/dashboard/selection-policy-control";
import type { ClipSelectionPolicy } from "@/lib/clips/select";

type SearchModeControls = {
  autoLayout?: boolean;
  onAutoLayoutChange?: (value: boolean) => void;
  layout: ClipLayout;
  contentMode: ClipContentMode;
  kickStreamerProfile: KickStreamerProfile;
  motionTarget: MotionTarget;
  busyScene: boolean;
  onLayoutChange: (layout: ClipLayout) => void;
  onContentModeChange: (mode: ClipContentMode) => void;
  onKickStreamerProfileChange: (profile: KickStreamerProfile) => void;
  onMotionTargetChange: (target: MotionTarget) => void;
  onBusySceneChange: (value: boolean) => void;
};

/** Paste a YouTube/Facebook/… link. Without projectId a new project is created and opened. */
export function ImportLinkForm({ projectId, compact = false, preferences: providedPreferences, requireFocus = false, modeControls, hookMedia: providedHookMedia, onHookMediaChange, kingLeagueLogo: providedKingLeagueLogo, onKingLeagueLogoChange, movieNarrationVoices = [], movieHighlightOptions }: { projectId?: string; compact?: boolean; preferences?: ClipGenerationRequest; requireFocus?: boolean; modeControls?: SearchModeControls; hookMedia?: HookPanelSelection | null; onHookMediaChange?: (selection: HookPanelSelection | null) => void; kingLeagueLogo?: File | null; onKingLeagueLogoChange?: (file: File | null) => void; movieNarrationVoices?: MovieNarrationVoice[]; movieHighlightOptions?: { types: MovieHighlightType[]; onTypesChange: (types: MovieHighlightType[]) => void; spoilerSafe: boolean; onSpoilerSafeChange: (value: boolean) => void } }) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [rights, setRights] = useState(false);
  const [maxClips, setMaxClips] = useState(8);
  const [selectionPolicy, setSelectionPolicy] = useState<ClipSelectionPolicy>("quality");
  const [layout, setLayout] = useState<ClipLayout>("follow");
  const [duration, setDuration] = useState<DurationPreset>("auto");
  const [contentMode, setContentMode] = useState<ClipContentMode>("general");
  const [kickStreamerProfile, setKickStreamerProfile] = useState<KickStreamerProfile>("normal");
  const [movieNarrationVoice, setMovieNarrationVoice] = useState<MovieNarrationVoice>(movieNarrationVoices.includes(DEFAULT_MOVIE_NARRATION_VOICE) ? DEFAULT_MOVIE_NARRATION_VOICE : movieNarrationVoices[0] ?? DEFAULT_MOVIE_NARRATION_VOICE);
  const [movieHighlightTypes, setMovieHighlightTypes] = useState<MovieHighlightType[]>([]);
  const [movieHighlightSpoilerSafe, setMovieHighlightSpoilerSafe] = useState(false);
  const [autoLayout, setAutoLayout] = useState(false);
  const [busyScene, setBusyScene] = useState(false);
  const [viralEdit, setViralEdit] = useState<ViralEditRequest | null>(null);
  const [motionTarget, setMotionTarget] = useState<MotionTarget>("auto");
  const [focus, setFocus] = useState("");
  const [focusMode, setFocusMode] = useState<TopicSelectionMode>("automatic");
  const [localHookMedia, setLocalHookMedia] = useState<HookPanelSelection | null>(null);
  const [localKingLeagueLogo, setLocalKingLeagueLogo] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const preferences: ClipGenerationRequest = providedPreferences ?? { ...(viralEdit && contentMode !== "movie_story" ? { viralEdit } : {}), maxClips, selectionPolicy, layout, duration, contentMode, ...(contentMode === "kick_streamer" ? { kickStreamerProfile } : {}), motionTarget, ...(contentMode === "movie_story" ? { movieNarrationVoice } : {}), ...(contentMode === "movie_highlights" && movieHighlightTypes.length ? { movieHighlightTypes } : {}), ...(contentMode === "movie_highlights" && movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: true } : {}), ...(autoLayout ? { autoLayout: true } : {}), ...(busyScene && layout === "follow" && !autoLayout ? { busyScene: true } : {}), ...(focusMode === "specific" && focus.trim() ? { focus: focus.trim() } : {}) };
  const hookMedia = providedHookMedia ?? localHookMedia;
  const setHookMedia = onHookMediaChange ?? setLocalHookMedia;
  const kingLeagueLogo = providedKingLeagueLogo ?? localKingLeagueLogo;
  const setKingLeagueLogo = onKingLeagueLogoChange ?? setLocalKingLeagueLogo;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if ((requireFocus || (!providedPreferences && focusMode === "specific")) && !preferences.focus?.trim()) {
      setError("Escribe el tema que quieres priorizar o elige la búsqueda automática.");
      return;
    }
    if (preferences.contentMode === "hook" && !hookMedia) {
      setError("El modo Hook necesita una imagen o un video para el panel inferior.");
      return;
    }
    if (preferences.contentMode === "king_league_italy" && !kingLeagueLogo) {
      setError("Espera a que cargue el logo de campaña o adjunta uno propio.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const requestBody = { url, confirmRights: rights, clipRequest: preferences, ...(projectId ? { projectId } : {}) };
      const hookImage = hookMedia && !fileMime(hookMedia.file).startsWith("video/") ? hookMedia.file : null;
      const response = preferences.contentMode === "hook" || preferences.contentMode === "king_league_italy"
        ? await (() => { const data = new FormData(); data.set("url", url); data.set("confirmRights", "true"); data.set("clipRequest", JSON.stringify(preferences)); if (projectId) data.set("projectId", projectId); if (hookImage && preferences.contentMode === "hook") data.set("hookImage", hookImage); if (kingLeagueLogo && preferences.contentMode === "king_league_italy") data.set("kingLeagueLogo", kingLeagueLogo); return fetch("/api/imports", { method: "POST", body: data }); })()
        : await fetch("/api/imports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(requestBody) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo iniciar la importación.");
      if (preferences.contentMode === "hook" && hookMedia && fileMime(hookMedia.file).startsWith("video/")) {
        await uploadHookPanel(body.projectId, body.assetId, hookMedia);
      }
      setUrl("");
      // A video imported before opens where it already is, with a note that it was not downloaded again.
      const query = clipPreferencesQuery(preferences);
      if (body.existing) router.push(`/dashboard/projects/${body.projectId}?existente=1&${query}#asset-${body.assetId}`);
      else if (projectId) {
        router.replace(`/dashboard/projects/${projectId}?${query}`);
        router.refresh();
      } else router.push(`/dashboard/projects/${body.projectId}?${query}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo iniciar la importación.");
    } finally {
      setBusy(false);
    }
  }

  return <form className={`link-import${compact ? " compact" : ""}`} onSubmit={submit}>
    <input className="field" type="url" inputMode="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="Pega un enlace de YouTube, Facebook, Instagram, TikTok, Vimeo, X, Twitch…" aria-label="Enlace del video" required />
    <button type="submit" className="button button-primary" disabled={busy || !url.trim() || !rights}>{busy ? "Enviando…" : "Importar"}</button>
    {providedPreferences && modeControls && <SearchModeSelector {...modeControls} disabled={busy} compact={compact} />}
    {providedPreferences && preferences.contentMode === "movie_highlights" && movieHighlightOptions && <MovieHighlightOptions {...movieHighlightOptions} disabled={busy} />}
    {!providedPreferences && <>
      <label className="link-option">Cantidad de clips<select value={maxClips} onChange={(event) => setMaxClips(Number(event.target.value))} disabled={busy}>{[3, 5, 8, 12, 20].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <SelectionPolicyControl value={selectionPolicy} onChange={setSelectionPolicy} disabled={busy} compact={compact} />
      {contentMode === "movie_story" ? <p className="movie-story-duration-note">Partes narradas de 2 a 5.5 minutos</p> : <label className="link-option">Duración<select value={duration} onChange={(event) => setDuration(event.target.value as DurationPreset)} disabled={busy}>{Object.entries(DURATION_PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.label}</option>)}</select></label>}
      <SearchModeSelector layout={layout} contentMode={contentMode} motionTarget={motionTarget} kickStreamerProfile={kickStreamerProfile} busyScene={busyScene} onLayoutChange={setLayout} onContentModeChange={setContentMode} onMotionTargetChange={setMotionTarget} onKickStreamerProfileChange={setKickStreamerProfile} onBusySceneChange={setBusyScene} autoLayout={autoLayout} onAutoLayoutChange={setAutoLayout} disabled={busy} compact={compact} />
      {contentMode === "movie_highlights" && <MovieHighlightOptions types={movieHighlightTypes} onTypesChange={setMovieHighlightTypes} spoilerSafe={movieHighlightSpoilerSafe} onSpoilerSafeChange={setMovieHighlightSpoilerSafe} disabled={busy} />}
      <TopicSelector mode={focusMode} onModeChange={setFocusMode} focus={focus} onFocusChange={setFocus} name={projectId ? `import-topic-mode-${projectId}` : "import-topic-mode"} disabled={busy} compact={compact} />
      {contentMode !== "movie_story" && <ViralEditControls value={viralEdit} onChange={setViralEdit} disabled={busy} compact />}
    </>}
    {!providedPreferences && preferences.contentMode === "movie_story" && <MovieNarrationVoiceControl voices={movieNarrationVoices} value={movieNarrationVoice} onChange={setMovieNarrationVoice} disabled={busy} />}
    {preferences.contentMode === "hook" && <HookMediaPicker value={hookMedia ?? null} onChange={setHookMedia} disabled={busy} compact={compact} />}
    {preferences.contentMode === "king_league_italy" && <KingLeagueLogoPicker image={kingLeagueLogo ?? null} onChange={setKingLeagueLogo} disabled={busy} compact={compact} />}
    <label className="rights-check"><input type="checkbox" checked={rights} onChange={(event) => setRights(event.target.checked)} /> Confirmo que el video es mío o tengo permiso para usarlo.</label>
    {error && <p className="form-error">{error}</p>}
  </form>;
}
