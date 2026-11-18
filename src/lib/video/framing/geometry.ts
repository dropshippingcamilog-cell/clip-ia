// Face detector input, face boxes and conversions between detector and source coordinates.

export const DETECT_WIDTH = 320;
export const DETECT_HEIGHT = 240;

export type FaceBox = { x1: number; y1: number; x2: number; y2: number; score: number; appearance?: number[]; /** YuNet only: right eye, left eye, nose tip, right and left mouth corner (x, y pairs, same fractions as the box). */ landmarks?: number[] };
export type TrackSample = { t: number; cx: number | null; left?: number | null; right?: number | null; confidence?: number | null; /** Music mode only: this sample belongs to a directly confirmed or safely reidentified singer. */ musicSinger?: boolean };
/** Camera position x at time t. `linear`: the move from the previous key runs at constant speed (dense, smooth paths);
 * otherwise it eases in and out (a single deliberate pan). */
export type CropKey = { t: number; x: number; linear?: boolean };
/** Per analysis sample: the exact time (s, from the clip start) of a camera cut just before it, or null/undefined. */
export type CutMarks = Array<number | null | undefined>;

/** Ultra-Light face detector output: scores [N,2] (background, face) and boxes [N,4] normalised to the 320x240 input. */
export function decodeFaces(scores: Float32Array, boxes: Float32Array, threshold = 0.7, iouLimit = 0.3): FaceBox[] {
  const found: FaceBox[] = [];
  for (let index = 0; index < scores.length / 2; index += 1) {
    const score = scores[index * 2 + 1];
    if (score < threshold) continue;
    found.push({ x1: boxes[index * 4], y1: boxes[index * 4 + 1], x2: boxes[index * 4 + 2], y2: boxes[index * 4 + 3], score });
  }
  found.sort((a, b) => b.score - a.score);
  const kept: FaceBox[] = [];
  for (const box of found) if (kept.every((other) => iou(box, other) < iouLimit)) kept.push(box);
  return kept;
}

function iou(a: FaceBox, b: FaceBox) {
  const width = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const height = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = width * height;
  const union = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
  return union > 0 ? inter / union : 0;
}

/** Maps a horizontal position in the letterboxed 320x240 detector frame back to the source width (0..1). */
export function toSourceX(detectorX: number, sourceWidth: number, sourceHeight: number) {
  const scale = Math.min(DETECT_WIDTH / sourceWidth, DETECT_HEIGHT / sourceHeight);
  const padX = (DETECT_WIDTH - sourceWidth * scale) / 2;
  return Math.min(1, Math.max(0, (detectorX * DETECT_WIDTH - padX) / (sourceWidth * scale)));
}

/** Same for a vertical position (0..1 of the source height). */
export function toSourceY(detectorY: number, sourceWidth: number, sourceHeight: number) {
  const scale = Math.min(DETECT_WIDTH / sourceWidth, DETECT_HEIGHT / sourceHeight);
  const padY = (DETECT_HEIGHT - sourceHeight * scale) / 2;
  return Math.min(1, Math.max(0, (detectorY * DETECT_HEIGHT - padY) / (sourceHeight * scale)));
}

/** Maps a source-space horizontal fraction into the detector's letterboxed 320x240 frame. */
export function toDetectorX(sourceX: number, sourceWidth: number, sourceHeight: number) {
  const scale = Math.min(DETECT_WIDTH / sourceWidth, DETECT_HEIGHT / sourceHeight);
  const padX = (DETECT_WIDTH - sourceWidth * scale) / 2;
  return (padX + sourceX * sourceWidth * scale) / DETECT_WIDTH;
}

/** Maps a source-space vertical fraction into the detector's letterboxed 320x240 frame. */
export function toDetectorY(sourceY: number, sourceWidth: number, sourceHeight: number) {
  const scale = Math.min(DETECT_WIDTH / sourceWidth, DETECT_HEIGHT / sourceHeight);
  const padY = (DETECT_HEIGHT - sourceHeight * scale) / 2;
  return (padY + sourceY * sourceHeight * scale) / DETECT_HEIGHT;
}

export type FaceObservation = FaceBox & { activity: number; /** Positive lip/audio agreement; 1 means unknown or neutral. */ voiceSync?: number; /** Music mode only: sustained face-to-vocal synchronization confirmed this performer. */ musicSinger?: boolean };
export type SpeakerInterval = { start: number; end: number; speaker: string };
export type SpeechInterval = { start: number; end: number };
export type ManualFaceTarget = { t: number; cx: number; cy: number };

/** Similarity for the normalized RGB appearance histogram sampled around a face and upper body. */
export function faceAppearanceSimilarity(first?: number[] | null, second?: number[] | null) {
  if (!first || !second || first.length !== second.length || !first.length) return null;
  let difference = 0;
  for (let index = 0; index < first.length; index += 1) difference += Math.abs(first[index] - second[index]);
  return Math.max(0, Math.min(1, 1 - difference / 6));
}
