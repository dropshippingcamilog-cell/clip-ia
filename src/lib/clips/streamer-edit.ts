// What the manual editor does to a streamer edit: change where the webcam is during part of the clip, give a stretch a
// single full-frame view, pick the webcam share of the frame and a zoom for a moment of the game. All pure: each takes
// an edit and returns a new one (the editor keeps its undo history on top of that).

import {
  MAX_MANUAL_KEYFRAMES,
  MAX_STREAMER_CAMERA_SHOTS,
  MAX_STREAMER_SCENES,
  streamerCameraSegments,
  type ManualEditSettings,
  type ManualKeyframe,
  type ManualStreamer,
  type ManualStreamerCamera,
  type ManualStreamerScene,
} from "./manual-edit";
import { CAMERA_SHARE, MAX_CAMERA_SHARE, MIN_CAMERA_SHARE } from "@/lib/video/tracking/streamer-panels";

/** A change closer than this to the start, the end or another change makes a stretch too short to be useful (seconds). */
export const MIN_STREAMER_STRETCH_SECONDS = 0.5;
const round = (value: number, digits = 3) => Number(value.toFixed(digits));

export type StreamerEditResult = { edit: ManualEditSettings; problem?: undefined } | { edit: ManualEditSettings; problem: string };

const withStreamer = (edit: ManualEditSettings, streamer: ManualStreamer): ManualEditSettings => ({ ...edit, streamer });
const refuse = (edit: ManualEditSettings, problem: string): StreamerEditResult => ({ edit, problem });
const NO_STREAMER = "Activa primero la cámara del streamer arriba y el juego abajo.";

type Stretch = { start: number; end: number; box: ManualStreamerCamera };

/** Builds the streamer's base box and webcam shots back from contiguous stretches (the first one is the base box). */
function fromSegments(streamer: ManualStreamer, segments: Stretch[]): ManualStreamer {
  const rest = { ...streamer };
  delete rest.cameraShots;
  const shots = segments.slice(1).map((segment) => ({ start: round(segment.start), end: round(segment.end), ...segment.box }));
  return { ...rest, camera: segments[0].box, ...(shots.length ? { cameraShots: shots } : {}) };
}

/** The index of the stretch of the webcam path that contains `time` (the last one when it is at the very end). */
export function activeCameraSegment(streamer: ManualStreamer, duration: number, time: number): number {
  const segments = streamerCameraSegments(streamer, duration);
  const found = segments.findIndex((segment) => time >= segment.start && time < segment.end);
  return found >= 0 ? found : Math.max(0, segments.length - 1);
}

/** Starts a new webcam position at `time`: the stretch that contains it is split in two, both with the same box for now. */
export function addCameraChange(edit: ManualEditSettings, duration: number, time: number): StreamerEditResult {
  const streamer = edit.streamer;
  if (!streamer) return refuse(edit, NO_STREAMER);
  const segments = streamerCameraSegments(streamer, duration);
  const index = segments.findIndex((segment) => time > segment.start + MIN_STREAMER_STRETCH_SECONDS - 1e-9 && time < segment.end - MIN_STREAMER_STRETCH_SECONDS + 1e-9);
  if (index < 0) return refuse(edit, "Ese momento queda demasiado cerca del inicio, del final o de otro cambio. Elige otro con el video.");
  if (segments.length > MAX_STREAMER_CAMERA_SHOTS) return refuse(edit, `Llegaste al límite de ${MAX_STREAMER_CAMERA_SHOTS} cambios de posición de la cámara.`);
  const at = round(time);
  const next = [...segments.slice(0, index), { ...segments[index], end: at }, { ...segments[index], start: at }, ...segments.slice(index + 1)];
  return { edit: withStreamer(edit, fromSegments(streamer, next)) };
}

/** Removes the change that starts stretch `index` (1 or more): the stretch before it goes on through it. */
export function removeCameraChange(edit: ManualEditSettings, duration: number, index: number): StreamerEditResult {
  const streamer = edit.streamer;
  if (!streamer) return refuse(edit, NO_STREAMER);
  const segments = streamerCameraSegments(streamer, duration);
  if (index < 1 || index >= segments.length) return refuse(edit, "Ese cambio no existe.");
  const next = [...segments.slice(0, index - 1), { ...segments[index - 1], end: segments[index].end }, ...segments.slice(index + 1)];
  return { edit: withStreamer(edit, fromSegments(streamer, next)) };
}

/** Puts the webcam box of the stretch `index` somewhere else (its centre, and its size when given). */
export function setCameraBox(edit: ManualEditSettings, duration: number, index: number, box: Partial<ManualStreamerCamera>): StreamerEditResult {
  const streamer = edit.streamer;
  if (!streamer) return refuse(edit, NO_STREAMER);
  const segments = streamerCameraSegments(streamer, duration);
  if (index < 0 || index >= segments.length) return refuse(edit, "Ese tramo no existe.");
  const next = segments.map((segment, position) => {
    if (position !== index) return segment;
    const changed = { ...segment.box, ...box };
    return { ...segment, box: { cx: round(changed.cx, 4), cy: round(changed.cy, 4), height: round(changed.height, 4) } };
  });
  return { edit: withStreamer(edit, fromSegments(streamer, next)) };
}

/** Adds a stretch shown as one full-frame view. It cannot overlap the others or be shorter than half a second. */
export function addScene(edit: ManualEditSettings, duration: number, scene: ManualStreamerScene): StreamerEditResult {
  const streamer = edit.streamer;
  if (!streamer) return refuse(edit, NO_STREAMER);
  const start = round(Math.max(0, scene.start));
  const end = round(Math.min(duration, scene.end));
  if (end - start < MIN_STREAMER_STRETCH_SECONDS) return refuse(edit, "La escena debe durar al menos medio segundo y quedar dentro del clip.");
  const scenes = streamer.scenes ?? [];
  if (scenes.length >= MAX_STREAMER_SCENES) return refuse(edit, `Llegaste al límite de ${MAX_STREAMER_SCENES} escenas.`);
  if (scenes.some((other) => start < other.end - 1e-6 && end > other.start + 1e-6)) return refuse(edit, "Esa escena se superpone con otra. Quita o acorta la otra primero.");
  const added: ManualStreamerScene = { ...scene, start, end };
  return { edit: withStreamer(edit, { ...streamer, scenes: [...scenes, added].sort((a, b) => a.start - b.start) }) };
}

export function removeScene(edit: ManualEditSettings, index: number): StreamerEditResult {
  const streamer = edit.streamer;
  const scenes = streamer?.scenes ?? [];
  if (!streamer || index < 0 || index >= scenes.length) return refuse(edit, "Esa escena no existe.");
  const rest = scenes.filter((_, position) => position !== index);
  const next = { ...streamer };
  delete next.scenes;
  return { edit: withStreamer(edit, rest.length ? { ...next, scenes: rest } : next) };
}

/** Where a full-camera scene is centred (the webcam alone fills the frame around this point). */
export function setSceneCenter(edit: ManualEditSettings, index: number, center: { cx: number; cy: number }): StreamerEditResult {
  const streamer = edit.streamer;
  const scenes = streamer?.scenes ?? [];
  if (!streamer || index < 0 || index >= scenes.length) return refuse(edit, "Esa escena no existe.");
  if (scenes[index].mode !== "camera") return refuse(edit, "Solo las escenas de cámara tienen centro.");
  return { edit: withStreamer(edit, { ...streamer, scenes: scenes.map((scene, position) => position === index ? { ...scene, cx: round(center.cx, 4), cy: round(center.cy, 4) } : scene) }) };
}

/** The share of the frame for the webcam: back to the default it leaves no trace, so the edit keeps its original render. */
export function setCameraShare(edit: ManualEditSettings, share: number): ManualEditSettings {
  const streamer = edit.streamer;
  if (!streamer) return edit;
  const bounded = Math.max(MIN_CAMERA_SHARE, Math.min(MAX_CAMERA_SHARE, share));
  const without = { ...streamer };
  delete without.share;
  return withStreamer(edit, Math.abs(bounded - CAMERA_SHARE) < 0.005 ? without : { ...without, share: round(bounded, 3) });
}

/** The zoom of the game panel at `time`: eased between the points that have their own zoom, the general zoom elsewhere. */
export function manualZoomAt(keyframes: ManualKeyframe[], general: number, time: number): number {
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  if (!sorted.length) return general;
  const value = (keyframe: ManualKeyframe) => keyframe.zoom ?? general;
  if (time <= sorted[0].t) return value(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (time >= last.t) return value(last);
  const after = sorted.findIndex((keyframe) => keyframe.t >= time);
  const from = sorted[after - 1];
  const to = sorted[after];
  const progress = Math.min(1, Math.max(0, (time - from.t) / Math.max(1e-6, to.t - from.t)));
  const eased = to.linear ? progress : progress * progress * (3 - 2 * progress);
  return value(from) + (value(to) - value(from)) * eased;
}

/**
 * Gives the point at `time` (or a new one there, centred where the game panel is) its own zoom. Without a zoom it takes the
 * point's own away, so the general zoom applies again. Returns null when a new point would pass the limit of points.
 */
export function setPointZoom(edit: ManualEditSettings, time: number, zoom: number | undefined, center: { cx: number; cy: number }): ManualEditSettings | null {
  const at = round(Math.max(0, time));
  const existing = edit.keyframes.findIndex((keyframe) => Math.abs(keyframe.t - at) <= 0.08);
  const bounded = zoom === undefined ? undefined : round(Math.max(1, Math.min(2, zoom)), 2);
  if (existing >= 0) {
    const keyframes = edit.keyframes.map((keyframe, index) => {
      if (index !== existing) return keyframe;
      const rest = { ...keyframe };
      delete rest.zoom;
      return bounded === undefined ? rest : { ...rest, zoom: bounded };
    });
    return { ...edit, keyframes };
  }
  if (bounded === undefined) return edit;
  if (edit.keyframes.length >= MAX_MANUAL_KEYFRAMES) return null;
  const keyframes = [...edit.keyframes, { t: at, cx: round(center.cx, 4), cy: round(center.cy, 4), zoom: bounded }].sort((a, b) => a.t - b.t);
  return { ...edit, keyframes };
}
