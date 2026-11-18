import { DETECT_HEIGHT, DETECT_WIDTH, toSourceX, toSourceY } from "@/lib/video/reframe";
import type { ClipScan, ScanFace } from "./clip-scan";
import { grabFrame, sharpness, toGray, videoSize } from "./frames";
import { getDetector } from "./models";
import { expressionAt, medianOf, type ExpressionSeries } from "./cover-expression";
import { detectFaces } from "./face-detector";

/** A moment of the clip that would make a good thumbnail, with where the face is in the source picture. */
export type ThumbnailMoment = {
  t: number;
  score: number;
  /** Face centre and height as fractions of the source width/height; null when no face was found. */
  face: { cx: number; cy: number; height: number } | null;
  /** People with a clear face in the frame (more than one makes an arrow at "the face" unclear). */
  faces?: number;
  sourceWidth: number;
  sourceHeight: number;
};

/**
 * What makes one frame a better cover than another, beyond a big, sharp face with open eyes (each factor around 1):
 *  - a box wider than a face is tall is two people or hands in front of it (a kiss, a hug), not a clean portrait;
 *  - a face filling more than half the picture is cut by the cover's window;
 *  - eyes clearly less open than in the rest of the clip are a blink or closed eyes;
 *  - a moving mouth is an expressive moment, and a loud one (the clip's peaks) an emotional one;
 *  - near the clip's hook the picture matches what the cover text is about;
 *  - two people in the frame make an unclear subject.
 */
export function coverFactors(face: { aspect: number; heightShare: number; eyesVersusClip: number; lips: number | null; faces: number; voice: number | null; nearHook: boolean }) {
  let factor = 1;
  if (face.aspect > 0.98) factor *= 0.45;
  else if (face.aspect < 0.5) factor *= 0.6;
  if (face.heightShare > 0.55) factor *= 0.6;
  if (face.eyesVersusClip < 0.8) factor *= 0.6;
  if (face.lips !== null && face.lips >= 2 && face.lips <= 14) factor *= 1.1;
  if (face.voice !== null) factor *= 1 + 0.2 * Math.min(1, Math.max(0, face.voice));
  if (face.nearHook) factor *= 1.2;
  if (face.faces > 1) factor *= 0.9;
  return factor;
}

const median = (values: number[]) => {
  if (!values.length) return 1;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * The same choice as findThumbnailMoments, made from the clip's saved scan (lib/video/tracking/clip-scan) instead of
 * grabbing and analysing frames again: the scan looked at 8 frames per second and measured each face's size, sharpness
 * and open eyes, so more moments are compared and no video is opened. Null when the scan has no such measures (an
 * older one) or no usable face; the caller then uses findThumbnailMoments. `hook` is the clip's flash-forward line
 * (seconds of the whole video): frames next to it are preferred because the cover text usually tells that moment.
 */
export function momentsFromScan(scan: ClipScan, start: number, options: { hook?: { start: number; end: number } | null } = {}): ThumbnailMoment[] | null {
  const margin = scan.duration > 6 ? 1 : 0;
  const moments: ThumbnailMoment[] = [];
  const measuredOf = (faces: ScanFace[]) => faces.filter((face) => face.score >= 0.7 && face.sharp !== undefined && face.eyes !== undefined);
  const area = (face: ScanFace) => (face.x2 - face.x1) * (face.y2 - face.y1) * face.score;
  // The clip's own references: how open the eyes usually are, and how loud its loudest moments are.
  const mainFaces = scan.faces.map((faces) => { const measured = measuredOf(faces); return measured.length ? measured.reduce((best, item) => (area(item) > area(best) ? item : best)) : null; });
  const usualEyes = median(mainFaces.flatMap((face) => (face ? [face.eyes!] : [])));
  const voice = scan.voice;
  const loud = voice ? [...voice].sort((x, y) => x - y)[Math.floor(voice.length * 0.85)] || 0 : 0;
  // Surprise, a reaction under way, transitions and blur, read from the same scan (lib/video/tracking/cover-expression).
  const expressionSeries: ExpressionSeries | null = process.env.COVER_EXPRESSION === "false" ? null : {
    eyes: mainFaces.map((face) => (face ? face.eyes! : null)),
    lips: mainFaces.map((face) => (face ? face.lips : null)),
    voice: scan.times.map((_, index) => (voice && loud > 0 ? Math.min(1.5, (voice[index] ?? 0) / loud) : null)),
    faces: mainFaces.map((face) => (face ? { x: ((face.x1 + face.x2) / 2) * DETECT_WIDTH, y: ((face.y1 + face.y2) / 2) * DETECT_HEIGHT, height: (face.y2 - face.y1) * DETECT_HEIGHT } : null)),
    change: scan.times.map((_, index) => scan.motion?.[index]?.difference ?? null),
    jumps: scan.times.map((_, index) => Boolean(scan.jumps?.[index])),
    usualEyes,
    usualChange: medianOf((scan.motion ?? []).map((item) => item.difference), 0),
  };
  scan.faces.forEach((faces, index) => {
    const t = scan.times[index];
    if (t < margin || t > scan.duration - margin) return;
    const measured = measuredOf(faces);
    const face = mainFaces[index];
    if (!face) return;
    const cx = toSourceX((face.x1 + face.x2) / 2, scan.sourceWidth, scan.sourceHeight);
    const cy = toSourceY((face.y1 + face.y2) / 2, scan.sourceWidth, scan.sourceHeight);
    const height = toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight) - toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight);
    // Faces cut by the frame edge make poor covers.
    const inside = cx > 0.12 && cx < 0.88 && cy > 0.15 && cy < 0.8 ? 1 : 0.4;
    const sharp = Math.min(1.5, face.sharp! / 18);
    const eyes = Math.min(1.6, Math.max(0.5, face.eyes!));
    const faceWidth = (face.x2 - face.x1) * DETECT_WIDTH;
    const faceHeight = (face.y2 - face.y1) * DETECT_HEIGHT;
    const people = measured.filter((other) => area(other) >= area(face) * 0.35).length;
    const factors = coverFactors({
      aspect: faceWidth / Math.max(1, faceHeight),
      heightShare: height,
      eyesVersusClip: face.eyes! / Math.max(0.01, usualEyes),
      lips: face.lips,
      faces: people,
      voice: voice && loud > 0 ? (voice[index] ?? 0) / loud : null,
      nearHook: Boolean(options.hook && start + t >= options.hook.start - 1.5 && start + t <= options.hook.end + 1.5),
    });
    const expression = expressionSeries ? expressionAt(index, expressionSeries) : 1;
    moments.push({ t: start + t, score: Math.sqrt(faceWidth * faceHeight) * face.score * inside * (0.4 + sharp) * eyes * factors * expression, face: { cx, cy, height }, faces: people, sourceWidth: scan.sourceWidth, sourceHeight: scan.sourceHeight });
  });
  return moments.length ? pickSpreadMoments(moments) : null;
}

/** The best few moments that are not next to each other, so "another cover" really shows a different moment. */
function pickSpreadMoments(moments: ThumbnailMoment[]) {
  const picked: ThumbnailMoment[] = [];
  for (const moment of [...moments].sort((a, b) => b.score - a.score)) {
    if (picked.every((other) => Math.abs(other.t - moment.t) >= 3)) picked.push(moment);
    if (picked.length === 6) break;
  }
  return picked;
}

/**
 * Looks through the clip (2 frames per second) for frames where a face is big, sharp and well inside the picture,
 * best first. Without the face model, or with no faces, it suggests evenly spaced frames from the middle part.
 */
export async function findThumbnailMoments(sourcePath: string, start: number, end: number): Promise<ThumbnailMoment[]> {
  const { width, height } = await videoSize(sourcePath);
  const duration = Math.max(0.5, end - start);
  // The first and last second are often a cut or a blink away from the moment the clip is about.
  const margin = duration > 6 ? 1 : 0;
  const fallback = [0.35, 0.5, 0.65, 0.2, 0.8].map((fraction, index) => ({ t: start + duration * fraction, score: 1 - index * 0.1, face: null, sourceWidth: width, sourceHeight: height }));
  const detector = await getDetector();
  if (!detector) return fallback;

  // A handful of moments, each reached with a fast seek, instead of decoding the whole clip.
  const count = Math.max(6, Math.min(18, Math.round(duration / 2)));
  const span = duration - margin * 2;
  const times = Array.from({ length: count }, (_, index) => start + margin + (span * (index + 0.5)) / count);
  const frames: Array<{ t: number; frame: Buffer }> = [];
  for (let index = 0; index < times.length; index += 3) {
    const batch = await Promise.all(times.slice(index, index + 3).map((t) => grabFrame(sourcePath, t).then((frame) => (frame ? { t, frame } : null), () => null)));
    for (const item of batch) if (item) frames.push(item);
  }
  // Letterbox used for the detector input: maps detector pixels back to fractions of the source picture.
  const scale = Math.min(DETECT_WIDTH / width, DETECT_HEIGHT / height);
  const offsetX = (DETECT_WIDTH - width * scale) / 2;
  const offsetY = (DETECT_HEIGHT - height * scale) / 2;
  const moments: ThumbnailMoment[] = [];
  for (const { t, frame } of frames) {
    const faces = await detectFaces(detector, frame);
    if (!faces.length) continue;
    const face = faces.reduce((best, item) => (item.x2 - item.x1) * (item.y2 - item.y1) * item.score > (best.x2 - best.x1) * (best.y2 - best.y1) * best.score ? item : best);
    const gray = toGray(frame);
    // Boxes are fractions of the 320x240 detector frame; work in detector pixels from here.
    const box = { x1: face.x1 * DETECT_WIDTH, y1: face.y1 * DETECT_HEIGHT, x2: face.x2 * DETECT_WIDTH, y2: face.y2 * DETECT_HEIGHT };
    const faceWidth = box.x2 - box.x1;
    const faceHeight = box.y2 - box.y1;
    const cx = ((box.x1 + box.x2) / 2 - offsetX) / (width * scale);
    const cy = ((box.y1 + box.y2) / 2 - offsetY) / (height * scale);
    // Faces cut by the frame edge make poor covers.
    const inside = cx > 0.12 && cx < 0.88 && cy > 0.15 && cy < 0.8 ? 1 : 0.4;
    const sharp = Math.min(1.5, sharpness(gray, box.x1, box.y1, box.x2, box.y2) / 18);
    // Open eyes (pupils, eye whites) give the eye band more detail than the rest of the face; closed lids give less.
    const eyeBand = sharpness(gray, box.x1 + faceWidth * 0.15, box.y1 + faceHeight * 0.25, box.x2 - faceWidth * 0.15, box.y1 + faceHeight * 0.5);
    const lowerFace = sharpness(gray, box.x1 + faceWidth * 0.15, box.y1 + faceHeight * 0.55, box.x2 - faceWidth * 0.15, box.y1 + faceHeight * 0.85);
    const eyes = Math.min(1.6, Math.max(0.5, eyeBand / Math.max(1, lowerFace)));
    // The same cover rules as the saved scan can apply here: a box wider than a face (two people close together), a face
    // that fills the picture, and how many people are in the frame.
    const faceArea = (item: { x1: number; y1: number; x2: number; y2: number; score: number }) => (item.x2 - item.x1) * (item.y2 - item.y1) * item.score;
    const people = faces.filter((other) => faceArea(other) >= faceArea(face) * 0.35).length;
    const factors = coverFactors({ aspect: faceWidth / Math.max(1, faceHeight), heightShare: faceHeight / (height * scale), eyesVersusClip: 1, lips: null, faces: people, voice: null, nearHook: false });
    moments.push({
      t,
      score: Math.sqrt(faceWidth * faceHeight) * face.score * inside * (0.4 + sharp) * eyes * factors,
      face: { cx, cy, height: faceHeight / (height * scale) },
      faces: people,
      sourceWidth: width,
      sourceHeight: height,
    });
  }
  if (!moments.length) return fallback;
  moments.sort((a, b) => b.score - a.score);
  // Keep the best few that are not next to each other, so "another cover" really shows a different moment.
  const picked: ThumbnailMoment[] = [];
  for (const moment of moments) {
    if (picked.every((other) => Math.abs(other.t - moment.t) >= 3)) picked.push(moment);
    if (picked.length === 6) break;
  }
  return picked;
}
