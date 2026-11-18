"use client";

import { useState } from "react";
import { clock } from "@/app/dashboard/projects/[projectId]/_clip-editor/helpers";
import type { ManualTool } from "@/app/dashboard/projects/[projectId]/_clip-editor/types";
import { streamerCameraSegments, streamerShareOf, type ManualEditSettings, type ManualStreamerScene } from "@/lib/clips/manual-edit";
import { activeCameraSegment, addCameraChange, addScene, manualZoomAt, removeCameraChange, removeScene, setCameraShare, setPointZoom, type StreamerEditResult } from "@/lib/clips/streamer-edit";
import { MAX_CAMERA_SHARE, MIN_CAMERA_SHARE } from "@/lib/video/tracking/streamer-panels";

const SCENE_LABELS: Record<ManualStreamerScene["mode"], string> = { camera: "Solo cámara", game: "Solo juego" };

/**
 * The extra controls of the manual streamer edit: how much of the frame the webcam takes, where the webcam is during each
 * stretch of the clip (the stream changes scene and moves it), a zoom for a moment of the game, and stretches shown as one
 * full-frame view. Everything is an edit of `edit` (see lib/clips/streamer-edit); nothing changes in the video until render.
 */
export function StreamerTools({ edit, duration, time, startAt, disabled, tool, onTool, onEdit, onMessage, onSeek, sceneIndex, onSceneIndex, gameCenter }: {
  edit: ManualEditSettings;
  /** Length of the clip, in seconds. */
  duration: number;
  /** Where the video is now, in seconds from the start of the clip. */
  time: number;
  /** Seconds of the whole video at which the clip starts (to show times as the player does). */
  startAt: number;
  disabled: boolean;
  tool: ManualTool;
  onTool: (tool: ManualTool) => void;
  /** `coalesce`: a slider being dragged is one step of the undo history, not one for every tick. */
  onEdit: (change: (current: ManualEditSettings) => ManualEditSettings, tag: string, coalesce?: boolean) => void;
  onMessage: (message: string) => void;
  onSeek: (clipSeconds: number) => void;
  /** The full-camera scene whose centre is being chosen on the picture, if any. */
  sceneIndex: number | null;
  onSceneIndex: (index: number | null) => void;
  /** Where the game panel looks at this moment (source fractions): a new zoom point starts there. */
  gameCenter: { cx: number; cy: number };
}) {
  const streamer = edit.streamer;
  const [draft, setDraft] = useState<{ start: number | null; end: number | null; mode: ManualStreamerScene["mode"] }>({ start: null, end: null, mode: "game" });
  if (!streamer) return null;

  const share = streamerShareOf(streamer);
  const sharePercent = Math.round(share * 100);
  const segments = streamerCameraSegments(streamer, duration);
  const activeSegment = activeCameraSegment(streamer, duration, time);
  const scenes = streamer.scenes ?? [];
  const zoomHere = manualZoomAt(edit.keyframes, edit.zoom, time);
  const ownZoomHere = edit.keyframes.some((keyframe) => Math.abs(keyframe.t - time) <= 0.08 && keyframe.zoom !== undefined);
  const shown = (seconds: number) => clock(startAt + seconds);

  function apply(result: StreamerEditResult, tag: string, done: string) {
    if (result.problem) {
      onMessage(result.problem);
      return;
    }
    onEdit(() => result.edit, tag);
    onMessage(done);
  }

  function changeZoom(value: number | undefined) {
    const next = setPointZoom(edit, time, value, gameCenter);
    if (!next) {
      onMessage("Llegaste al límite de puntos de encuadre por clip.");
      return;
    }
    onEdit(() => next, "streamer-zoom", true);
  }

  function addDraftScene() {
    if (draft.start === null || draft.end === null) {
      onMessage("Marca el inicio y el final de la escena con el video.");
      return;
    }
    const start = Math.min(draft.start, draft.end);
    const end = Math.max(draft.start, draft.end);
    const result = addScene(edit, duration, { start, end, mode: draft.mode });
    if (result.problem) {
      onMessage(result.problem);
      return;
    }
    onEdit(() => result.edit, "streamer-scene-add");
    setDraft({ start: null, end: null, mode: draft.mode });
    onMessage(draft.mode === "camera"
      ? "Escena de cámara añadida. Si el streamer no está en el centro, pulsa «Elegir centro» y luego sobre la imagen."
      : "Escena de juego añadida.");
  }

  return <div className="clip-editor-streamer-tools">
    <label className="clip-editor-zoom clip-editor-streamer-share">
      Tamaño de la cámara en pantalla <b>Cámara {sharePercent}% · Juego {100 - sharePercent}%</b>
      <small>Cuánto del alto del clip ocupa la webcam. Por defecto 40 % y 60 %.</small>
      <input type="range" min={MIN_CAMERA_SHARE} max={MAX_CAMERA_SHARE} step="0.01" value={share} disabled={disabled} onChange={(event) => { const value = Number(event.target.value); onEdit((current) => setCameraShare(current, value), "streamer-share", true); }} />
    </label>

    <section className="clip-editor-streamer-block" aria-label="Posición de la cámara a lo largo del clip">
      <div className="clip-editor-streamer-block-head">
        <div><b>La cámara cambia de lugar</b><small>Si el directo cambia de escena y mueve la webcam, marca el momento y coloca la cámara en su nueva posición.</small></div>
        <button type="button" className="clip-link" disabled={disabled} onClick={() => apply(addCameraChange(edit, duration, time), "streamer-camera-change", `Cambio marcado en ${shown(time)}. Pulsa sobre la webcam en su nueva posición.`)}>Cambiar de posición desde aquí</button>
      </div>
      <div className="clip-editor-manual-mark-list" aria-label="Tramos de la cámara">
        {segments.map((segment, index) => <div key={`${segment.start}-${index}`} className={index === activeSegment ? "is-selected" : ""}>
          <button type="button" className="clip-link" onClick={() => onSeek(segment.start)}>{index === 0 ? "Posición inicial" : `Cambio ${index}`} · {shown(segment.start)}–{shown(segment.end)}{index === activeSegment ? " · en pantalla" : ""}</button>
          {index > 0 && <button type="button" className="clip-editor-remove" aria-label={`Quitar el cambio ${index}`} disabled={disabled} onClick={() => apply(removeCameraChange(edit, duration, index), "streamer-camera-change-remove", "Cambio quitado: la posición anterior sigue hasta el final de ese tramo.")}>×</button>}
        </div>)}
      </div>
      {segments.length > 1 && <small className="clip-editor-streamer-note">La herramienta «Cámara del streamer» mueve y cambia el tamaño de la cámara del tramo en el que está el video ahora.</small>}
    </section>

    <section className="clip-editor-streamer-block" aria-label="Acercamiento del juego en este momento">
      <label className="clip-editor-zoom">
        Acercamiento del juego en este momento <b>{zoomHere.toFixed(1)}×{ownZoomHere ? "" : " (general)"}</b>
        <small>Se guarda en el punto de este momento (si no hay uno, se crea). Entre dos puntos el acercamiento cambia poco a poco.</small>
        <input type="range" min="1" max="2" step="0.1" value={Math.max(1, Math.min(2, zoomHere))} disabled={disabled} onChange={(event) => changeZoom(Number(event.target.value))} />
      </label>
      {ownZoomHere && <button type="button" className="clip-link" disabled={disabled} onClick={() => changeZoom(undefined)}>Usar el acercamiento general en este punto</button>}
    </section>

    <section className="clip-editor-streamer-block" aria-label="Escenas a pantalla completa">
      <div className="clip-editor-streamer-block-head"><div><b>Escenas a pantalla completa</b><small>Para cuando el directo cambia a solo la cámara (hablando al público) o a solo el juego: ese tramo ocupa todo el alto del clip.</small></div></div>
      <div className="clip-editor-hook-manual">
        <select aria-label="Qué se ve en la escena" value={draft.mode} disabled={disabled} onChange={(event) => setDraft({ ...draft, mode: event.target.value as ManualStreamerScene["mode"] })}>
          <option value="game">Solo juego</option>
          <option value="camera">Solo cámara</option>
        </select>
        <button type="button" className="clip-link" disabled={disabled} onClick={() => setDraft({ ...draft, start: Math.round(time * 100) / 100 })}>Inicio aquí{draft.start !== null ? ` (${shown(draft.start)})` : ""}</button>
        <button type="button" className="clip-link" disabled={disabled} onClick={() => setDraft({ ...draft, end: Math.round(time * 100) / 100 })}>Final aquí{draft.end !== null ? ` (${shown(draft.end)})` : ""}</button>
        <button type="button" className="clip-link" disabled={disabled || draft.start === null || draft.end === null} onClick={addDraftScene}>Añadir escena</button>
      </div>
      {scenes.length > 0 && <div className="clip-editor-manual-mark-list" aria-label="Escenas">
        {scenes.map((scene, index) => <div key={`${scene.start}-${index}`} className={sceneIndex === index && tool === "scene" ? "is-selected" : ""}>
          <button type="button" className="clip-link" onClick={() => onSeek(scene.start)}>{SCENE_LABELS[scene.mode]} · {shown(scene.start)}–{shown(scene.end)}</button>
          {scene.mode === "camera" && <button type="button" className="clip-link" disabled={disabled} onClick={() => { onSceneIndex(index); onTool("scene"); onSeek(scene.start); onMessage("Pulsa sobre el streamer en la imagen para centrar esta escena."); }}>{scene.cx !== undefined ? "Cambiar centro" : "Elegir centro"}</button>}
          <button type="button" className="clip-editor-remove" aria-label={`Quitar la escena ${index + 1}`} disabled={disabled} onClick={() => { if (sceneIndex === index) onSceneIndex(null); apply(removeScene(edit, index), "streamer-scene-remove", "Escena quitada."); }}>×</button>
        </div>)}
      </div>}
    </section>
  </div>;
}
