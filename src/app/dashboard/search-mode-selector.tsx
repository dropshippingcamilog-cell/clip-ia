"use client";

import type { ClipContentMode, ClipLayout, KickStreamerProfile, MotionTarget } from "@/lib/clips/select";

type SearchMode = ClipLayout | "kick_streamer" | "music" | "hook" | "humor" | "king_league_italy" | "movie" | "auto";

export function SearchModeSelector({
  layout,
  contentMode,
  motionTarget,
  kickStreamerProfile = "normal",
  busyScene,
  onLayoutChange,
  onContentModeChange,
  onMotionTargetChange,
  onKickStreamerProfileChange,
  onBusySceneChange,
  autoLayout = false,
  onAutoLayoutChange,
  disabled = false,
  compact = false,
  allowHook = true,
  allowKingLeagueItaly = true,
  allowMovieStory = true,
  allowMovieHighlights = true,
}: {
  layout: ClipLayout;
  contentMode: ClipContentMode;
  motionTarget: MotionTarget;
  kickStreamerProfile?: KickStreamerProfile;
  busyScene: boolean;
  onLayoutChange: (layout: ClipLayout) => void;
  onContentModeChange: (mode: ClipContentMode) => void;
  onMotionTargetChange: (target: MotionTarget) => void;
  onKickStreamerProfileChange?: (profile: KickStreamerProfile) => void;
  onBusySceneChange: (value: boolean) => void;
  /** "Automático": every clip gets the mode that suits its picture (offered when this is given). */
  autoLayout?: boolean;
  onAutoLayoutChange?: (value: boolean) => void;
  disabled?: boolean;
  compact?: boolean;
  allowHook?: boolean;
  allowKingLeagueItaly?: boolean;
  allowMovieStory?: boolean;
  allowMovieHighlights?: boolean;
}) {
  const mode: SearchMode = contentMode === "movie_story" || contentMode === "movie_highlights" ? "movie" : contentMode === "king_league_italy" ? "king_league_italy" : autoLayout && onAutoLayoutChange ? "auto" : contentMode === "hook" ? "hook" : contentMode === "humor" ? "humor" : contentMode === "music" ? "music" : contentMode === "kick_streamer" ? "kick_streamer" : layout;
  const movieVariant = contentMode === "movie_highlights" ? "movie_highlights" : "movie_story";

  function selectMode(next: SearchMode) {
    onAutoLayoutChange?.(next === "auto");
    onBusySceneChange(false);
    if (next !== "kick_streamer") onKickStreamerProfileChange?.("normal");
    if (next === "auto") {
      onLayoutChange("follow");
      onContentModeChange("general");
      return;
    }
    if (next === "kick_streamer") {
      onLayoutChange("follow");
      onContentModeChange("kick_streamer");
      return;
    }
    if (next === "music") {
      onLayoutChange("follow");
      onContentModeChange("music");
      return;
    }
    if (next === "hook") {
      onLayoutChange("follow");
      onContentModeChange("hook");
      return;
    }
    if (next === "humor") {
      onLayoutChange("follow");
      onContentModeChange("humor");
      return;
    }
    if (next === "king_league_italy") {
      onLayoutChange("follow");
      onContentModeChange("king_league_italy");
      return;
    }
    if (next === "movie") {
      onLayoutChange("follow");
      onContentModeChange(contentMode === "movie_highlights" ? "movie_highlights" : "movie_story");
      return;
    }
    onLayoutChange(next);
    onContentModeChange("general");
  }

  return <div className={`search-mode-selector${compact ? " search-mode-selector-compact" : ""}`}>
    <label className="search-mode-control">
      <span>Modo de encuadre</span>
      <select value={mode} onChange={(event) => selectMode(event.target.value as SearchMode)} disabled={disabled}>
        {onAutoLayoutChange && <option value="auto">Automático (recomendado)</option>}
        <option value="follow">Seguir al hablante</option>
        <option value="exterior">Cámara exterior</option>
        <option value="motion">Seguir la acción</option>
        <option value="crop">Recorte fijo 9:16</option>
        <option value="blur">Cuadro completo</option>
        <option value="kick_streamer">Streamer de Kick</option>
        <option value="music">Música</option>
        <option value="hook" disabled={!allowHook}>{allowHook ? "Hook" : "Hook (solo video)"}</option>
        <option value="humor">Humor</option>
        <option value="king_league_italy" disabled={!allowKingLeagueItaly}>{allowKingLeagueItaly ? "King League Italy" : "King League Italy (solo video)"}</option>
        <option value="movie" disabled={!allowMovieStory && !allowMovieHighlights}>{allowMovieStory || allowMovieHighlights ? "Película" : "Película (solo video)"}</option>
      </select>
    </label>
    {mode === "movie" && <label className="search-mode-control search-mode-tracking">
      <span>Modalidad de película</span>
      <select value={movieVariant} onChange={(event) => onContentModeChange(event.target.value as "movie_story" | "movie_highlights")} disabled={disabled}>
        <option value="movie_story" disabled={!allowMovieStory}>Resumen narrado</option>
        <option value="movie_highlights" disabled={!allowMovieHighlights}>Mejores escenas</option>
      </select>
    </label>}
    {mode === "motion" && <label className="search-mode-control search-mode-tracking">
      <span>Seguimiento</span>
      <select value={motionTarget} onChange={(event) => onMotionTargetChange(event.target.value as MotionTarget)} disabled={disabled}>
        <option value="auto">Detectar deporte y jugada</option>
        <option value="action">Seguir la acción principal</option>
        <option value="ball">Seguir el balón (fútbol)</option>
      </select>
      <small>La selección se aplica al render. Automático reconoce el deporte y prioriza la jugada.</small>
    </label>}
    {(mode === "follow" || mode === "hook" || mode === "humor") && <label className="search-mode-control search-mode-tracking">
      <span>Seguimiento</span>
      <select value={busyScene ? "scene" : "normal"} onChange={(event) => onBusySceneChange(event.target.value === "scene")} disabled={disabled}>
        <option value="normal">Normal</option>
        <option value="scene">Escena movida</option>
      </select>
      <small>{busyScene ? "Reduce saltos y cambios de encuadre en videos movidos o con cortes frecuentes." : "Sigue al hablante con el ajuste estándar."}</small>
    </label>}
    {mode === "kick_streamer" && <label className="search-mode-control search-mode-tracking">
      <span>Perfil de Streamer de Kick</span>
      <select value={kickStreamerProfile} onChange={(event) => onKickStreamerProfileChange?.(event.target.value as KickStreamerProfile)} disabled={disabled}>
        <option value="normal">Normal</option>
        <option value="gtavi">GTAVI</option>
        <option value="charla">Charla y reacciones</option>
      </select>
      <small>{kickStreamerProfile === "gtavi" ? "Busca momentos de gameplay de GTA VI y valida los hallazgos visuales con un modelo compatible con imágenes; conserva el encuadre de Streamer de Kick." : kickStreamerProfile === "charla" ? "Busca reacciones, opiniones y anécdotas con frases completas y buen remate. La cámara del streamer ocupa más espacio y el contenido que reacciona queda más pequeño abajo." : "Usa la selección actual de Streamer de Kick."}</small>
    </label>}
    {mode === "auto" && <p className="search-mode-note"><b>Automático:</b> cada clip usa el encuadre que mejor le queda: personas hablando, juego con la cámara del streamer, deporte o acción.</p>}
    {mode === "exterior" && <p className="search-mode-note"><b>Cámara exterior:</b> sigue al hablante con movimientos suaves, mantiene un plano contextual si la detección duda y no divide la pantalla automáticamente.</p>}
    {mode === "kick_streamer" && <p className="search-mode-note"><b>Seguimiento:</b> centra al streamer; la búsqueda prioriza gameplay, reacciones, chat, retos e IRL.</p>}
    {mode === "music" && <p className="search-mode-note"><b>Música:</b> busca frases memorables, cambios de energía y pasajes destacados de cualquier género; sigue al intérprete con cámara suave y evita dividir la pantalla.</p>}
    {mode === "humor" && <p className="search-mode-note"><b>Humor:</b> para videos tipo meme. Busca momentos graciosos o de doble sentido (un video corto se usa completo), sigue a la persona con cámara suave y escribe un texto de meme arriba, en dos tiempos. En Editar puedes cambiarlo, elegir otra versión y ajustar la picardía.</p>}
    {mode === "hook" && <p className="search-mode-note"><b>Hook:</b> la parte superior sigue al hablante; la imagen que adjuntes ocupa abajo y conserva su proporción. La división se mantiene durante todo el clip.</p>}
    {mode === "king_league_italy" && <p className="search-mode-note"><b>King League Italy:</b> busca momentos de la edición 2026/27 y cambia automáticamente entre jugada, reacción y cámara de streamer dentro del mismo clip. Máximo 60 s; audio original y textos de campaña en italiano. Adjunta el logo; se coloca en la zona con menos contenido importante.</p>}
    {mode === "king_league_italy" && <p className="search-mode-note">Antes de publicar, verifica que el canal y el material cumplen los requisitos de la campaña; la plataforma no puede comprobar el historial del canal.</p>}
    {mode === "movie" && movieVariant === "movie_story" && <p className="search-mode-note"><b>Película · resumen narrado:</b> divide la historia en partes cronológicas y crea un clip representativo por tramo con resumen narrado en español y subtítulos. La voz Piper se genera localmente y no cobra por audio. Instálala una vez con <code>python -m pip install -r requirements-movie-voice.txt</code> y <code>npm run models:install:movie-voice</code>.</p>}
    {mode === "movie" && movieVariant === "movie_highlights" && <p className="search-mode-note"><b>Película · mejores escenas:</b> elige escenas destacadas por emoción, humor, tensión, sorpresa, acción o actuaciones memorables. Conserva el audio original y no agrega narración ni resume la trama.</p>}
  </div>;
}
