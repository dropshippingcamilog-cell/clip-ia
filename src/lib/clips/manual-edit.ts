import { z } from "zod";
import { CAMERA_PANEL_HEIGHT, CAMERA_SHARE, GAME_PANEL_HEIGHT, MAX_CAMERA_SHARE, MIN_CAMERA_SHARE, OUTPUT_WIDTH, streamerPanelHeights } from "@/lib/video/tracking/streamer-panels";

// Automatic camera paths import at most 200 points (camera-path.ts); leave room for manual corrections afterward.
export const MAX_MANUAL_KEYFRAMES = 240;

const manualPointSchema = z.object({
  cx: z.number().finite().min(0).max(1),
  cy: z.number().finite().min(0).max(1),
}).strict();

export const manualKeyframeSchema = manualPointSchema.extend({
  t: z.number().finite().nonnegative(),
  /** Straight move into this point, as in the automatic path it came from; otherwise an eased move. */
  linear: z.boolean().optional(),
  /** Streamer layout: zoom of the game panel at this point (1–2). Without it the clip's general zoom applies. */
  zoom: z.number().finite().min(1).max(2).optional(),
}).strict();

export const manualSplitShotSchema = z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  top: manualPointSchema,
  bottom: manualPointSchema,
}).strict();

/**
 * Streamer layout in the manual editor: the webcam overlay goes on top and the game below (always portrait).
 * The webcam box stays put, as the overlay does; the keyframes move the game panel.
 */
const manualCameraBoxSchema = manualPointSchema.extend({
  /** Box height as a fraction of the source height; its width follows the top panel's shape. */
  height: z.number().finite().min(0.05).max(1),
}).strict();

/** The webcam box in another place for a stretch of the clip (the stream changed scene and moved it). */
export const manualCameraShotSchema = manualPointSchema.extend({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  height: z.number().finite().min(0.05).max(1),
}).strict();

/** A stretch where one view fills the whole frame: the webcam alone ("camera", around cx/cy) or the game alone ("game"). */
export const manualStreamerSceneSchema = z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  mode: z.enum(["camera", "game"]),
  cx: z.number().finite().min(0).max(1).optional(),
  cy: z.number().finite().min(0).max(1).optional(),
}).strict();

export const MAX_STREAMER_CAMERA_SHOTS = 12;
export const MAX_STREAMER_SCENES = 20;

export const manualStreamerSchema = z.object({
  camera: manualCameraBoxSchema,
  /** Share of the 9:16 frame given to the webcam panel (0.4 when omitted). */
  share: z.number().finite().min(MIN_CAMERA_SHARE).max(MAX_CAMERA_SHARE).optional(),
  /** Other places of the webcam box over time; outside these stretches `camera` is used. */
  cameraShots: z.array(manualCameraShotSchema).max(MAX_STREAMER_CAMERA_SHOTS).optional(),
  /** Stretches shown as a single full-frame view instead of the stacked layout. */
  scenes: z.array(manualStreamerSceneSchema).max(MAX_STREAMER_SCENES).optional(),
}).strict();

export const manualEditSchema = z.object({
  format: z.enum(["portrait", "square", "landscape"]),
  zoom: z.number().finite().min(1).max(2),
  keyframes: z.array(manualKeyframeSchema).max(MAX_MANUAL_KEYFRAMES),
  splitShots: z.array(manualSplitShotSchema).max(20),
  streamer: manualStreamerSchema.optional(),
}).strict();

export type ManualPoint = z.infer<typeof manualPointSchema>;
export type ManualKeyframe = z.infer<typeof manualKeyframeSchema>;
export type ManualSplitShot = z.infer<typeof manualSplitShotSchema>;
export type ManualEditSettings = z.infer<typeof manualEditSchema>;
export type ManualStreamerCamera = z.infer<typeof manualStreamerSchema>["camera"];
export type ManualStreamer = z.infer<typeof manualStreamerSchema>;
export type ManualCameraShot = z.infer<typeof manualCameraShotSchema>;
export type ManualStreamerScene = z.infer<typeof manualStreamerSceneSchema>;

/** Shapes of the two streamer panels (width / height): webcam on top, game below. */
export const STREAMER_CAMERA_ASPECT = OUTPUT_WIDTH / CAMERA_PANEL_HEIGHT;
export const STREAMER_GAME_ASPECT = OUTPUT_WIDTH / GAME_PANEL_HEIGHT;
/** The same shapes for the webcam share the creator chose (the default share gives the two constants above). */
export const streamerCameraAspect = (share: number = CAMERA_SHARE) => OUTPUT_WIDTH / streamerPanelHeights(share).camera;
export const streamerGameAspect = (share: number = CAMERA_SHARE) => OUTPUT_WIDTH / streamerPanelHeights(share).game;
/** Where the webcam box starts when no webcam overlay was detected: the usual top-right corner. */
export const DEFAULT_STREAMER_CAMERA: ManualStreamerCamera = { cx: 0.84, cy: 0.2, height: 0.36 };

/** The webcam box as source fractions, kept inside the picture and with the top panel's shape. */
export function streamerCameraWindow(camera: ManualStreamerCamera | ManualCameraShot, sourceAspect: number, share?: number) {
  const safeSourceAspect = Math.max(0.01, sourceAspect);
  const cameraAspect = streamerCameraAspect(share);
  let height = Math.max(0.05, Math.min(1, camera.height));
  let width = height * cameraAspect / safeSourceAspect;
  if (width > 1) { width = 1; height = safeSourceAspect / cameraAspect; }
  const left = Math.max(0, Math.min(1 - width, camera.cx - width / 2));
  const top = Math.max(0, Math.min(1 - height, camera.cy - height / 2));
  return { left, top, width, height };
}

/** Omitted means keep the saved edit; null explicitly removes it. */
export function resolveManualEdit(requested: ManualEditSettings | null | undefined, saved: ManualEditSettings | null | undefined) {
  return requested === undefined ? saved ?? null : requested;
}

export const DEFAULT_MANUAL_EDIT: ManualEditSettings = {
  format: "portrait",
  zoom: 1,
  keyframes: [],
  splitShots: [],
};

export function manualOutputSize(format: ManualEditSettings["format"]) {
  if (format === "square") return { width: 1080, height: 1080 };
  if (format === "landscape") return { width: 1920, height: 1080 };
  return { width: 1080, height: 1920 };
}

/** Normalized source rectangle used by FFmpeg for one manual crop. */
export function manualCropWindow(point: ManualPoint, sourceAspect: number, outputAspect: number) {
  const safeSourceAspect = Math.max(0.01, sourceAspect);
  const safeOutputAspect = Math.max(0.01, outputAspect);
  const width = Math.min(1, safeOutputAspect / safeSourceAspect);
  const height = Math.min(1, safeSourceAspect / safeOutputAspect);
  const left = Math.max(0, Math.min(1 - width, point.cx - width / 2));
  const top = Math.max(0, Math.min(1 - height, point.cy - height / 2));
  return { left, top, right: left + width, bottom: top + height, width, height };
}

/** Returns how much of the smaller panel crop is shared by the two split views. */
export function manualSplitOverlap(top: ManualPoint, bottom: ManualPoint, sourceAspect: number, format: ManualEditSettings["format"]) {
  const { width, height } = manualOutputSize(format);
  const panelAspect = width / (height / 2);
  const first = manualCropWindow(top, sourceAspect, panelAspect);
  const second = manualCropWindow(bottom, sourceAspect, panelAspect);
  const overlapWidth = Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left));
  const overlapHeight = Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top));
  const sharedArea = overlapWidth * overlapHeight;
  const smallerArea = Math.min(first.width * first.height, second.width * second.height);
  return smallerArea > 0 ? sharedArea / smallerArea : 0;
}

export function validateManualSplitAreas(top: ManualPoint, bottom: ManualPoint, sourceAspect: number, format: ManualEditSettings["format"]) {
  return manualSplitOverlap(top, bottom, sourceAspect, format) >= 0.82
    ? "Las dos vistas muestran casi la misma zona. Ajusta una de ellas para que cada panel muestre un sujeto o área distinta."
    : null;
}

export function validateManualSplitGeometry(settings: ManualEditSettings, sourceAspect: number) {
  for (const [index, shot] of settings.splitShots.entries()) {
    const problem = validateManualSplitAreas(shot.top, shot.bottom, sourceAspect, settings.format);
    if (problem) return `División ${index + 1}: ${problem}`;
  }
  return null;
}

export function validateManualEditRange(settings: ManualEditSettings, duration: number) {
  // A millisecond of slack: clip ends are stored with full precision while points are rounded to milliseconds.
  if (settings.keyframes.some((keyframe) => keyframe.t > duration + 0.001)) return "Un punto de encuadre queda fuera del clip.";
  if (settings.splitShots.some((shot) => shot.start >= shot.end || shot.end > duration)) return "Una división debe tener inicio y final dentro del clip.";
  const sortedShots = [...settings.splitShots].sort((a, b) => a.start - b.start);
  if (sortedShots.some((shot, index) => index > 0 && shot.start < sortedShots[index - 1].end)) return "Las divisiones no pueden superponerse.";
  const spanProblem = (spans: Array<{ start: number; end: number }> | undefined, label: string) => {
    if (!spans?.length) return null;
    if (spans.some((span) => span.start >= span.end || span.end > duration + 0.001)) return `${label} debe tener inicio y final dentro del clip.`;
    const sorted = [...spans].sort((a, b) => a.start - b.start);
    return sorted.some((span, index) => index > 0 && span.start < sorted[index - 1].end - 0.001) ? `${label} no pueden superponerse.` : null;
  };
  const shotsProblem = spanProblem(settings.streamer?.cameraShots, "Un cambio de posición de la cámara");
  if (shotsProblem) return shotsProblem.replace("Un cambio de posición de la cámara no pueden", "Los cambios de posición de la cámara no pueden");
  const scenesProblem = spanProblem(settings.streamer?.scenes, "Una escena");
  if (scenesProblem) return scenesProblem.replace("Una escena no pueden", "Las escenas no pueden");
  if (settings.streamer && settings.format !== "portrait") return "La cámara del streamer arriba y el juego abajo solo funciona en vertical 9:16.";
  if (settings.streamer && settings.splitShots.length) return "Con la cámara del streamer arriba no se pueden usar divisiones de pantalla.";
  return null;
}

const clampShare = (share: number | undefined) => (typeof share === "number" && Number.isFinite(share) ? Math.max(MIN_CAMERA_SHARE, Math.min(MAX_CAMERA_SHARE, share)) : CAMERA_SHARE);
/** The share of the 9:16 frame the webcam panel gets in this streamer edit. */
export const streamerShareOf = (streamer: ManualStreamer) => clampShare(streamer.share);

export type StreamerCameraSegment = { start: number; end: number; box: ManualStreamerCamera };

/** The webcam box in force at `t` (clip seconds): the shot that contains it, or the base box. */
export function streamerCameraAt(streamer: ManualStreamer, t: number): ManualStreamerCamera {
  const shot = (streamer.cameraShots ?? []).find((candidate) => t >= candidate.start && t < candidate.end);
  return shot ? { cx: shot.cx, cy: shot.cy, height: shot.height } : streamer.camera;
}

/** Contiguous stretches from 0 to `duration`, each with its webcam box (the base box fills what no shot covers). */
export function streamerCameraSegments(streamer: ManualStreamer, duration: number): StreamerCameraSegment[] {
  if (!(duration > 0)) return [];
  const shots = [...(streamer.cameraShots ?? [])].sort((a, b) => a.start - b.start);
  const segments: StreamerCameraSegment[] = [];
  let cursor = 0;
  for (const shot of shots) {
    const start = Math.max(cursor, shot.start);
    const end = Math.min(duration, shot.end);
    if (end - start < 0.001) continue;
    if (start - cursor > 0.001) segments.push({ start: cursor, end: start, box: streamer.camera });
    segments.push({ start, end, box: { cx: shot.cx, cy: shot.cy, height: shot.height } });
    cursor = end;
  }
  if (duration - cursor > 0.001 || !segments.length) segments.push({ start: cursor, end: duration, box: streamer.camera });
  return segments;
}

/** The stretches where the stacked layout (webcam over game) shows: everything no scene covers. */
export function streamerStackSpans(streamer: ManualStreamer, duration: number): Array<{ start: number; end: number }> {
  const scenes = [...(streamer.scenes ?? [])].sort((a, b) => a.start - b.start);
  const spans: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const scene of scenes) {
    const start = Math.max(cursor, scene.start);
    const end = Math.min(duration, scene.end);
    if (end - start < 0.001) continue;
    if (start - cursor > 0.001) spans.push({ start: cursor, end: start });
    cursor = end;
  }
  if (duration - cursor > 0.001) spans.push({ start: cursor, end: duration });
  return spans;
}

/**
 * Whether a streamer edit uses anything beyond one webcam box, the default share and one general zoom. Edits that do not
 * keep their original render, exactly as before these options existed.
 */
export function usesAdvancedStreamer(settings: ManualEditSettings): boolean {
  const streamer = settings.streamer;
  if (!streamer) return false;
  return Math.abs(clampShare(streamer.share) - CAMERA_SHARE) > 1e-6
    || Boolean(streamer.cameraShots?.length)
    || Boolean(streamer.scenes?.length)
    || settings.keyframes.some((keyframe) => keyframe.zoom !== undefined);
}
