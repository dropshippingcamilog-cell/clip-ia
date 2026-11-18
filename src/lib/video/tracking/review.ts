// Checks the rendered portrait and, when the evidence is clear, corrects the camera path once.

import { cropExpression, cropKeyPositionAt, DETECT_HEIGHT, DETECT_WIDTH, toSourceX, toSourceY, type CropKey } from "@/lib/video/reframe";
import { run } from "@/lib/video/ffmpeg";
import { parsePictureProblems, type PictureProblem } from "@/lib/video/framing/plan-check";
import type { ClipScan } from "./clip-scan";
import type { FollowCrop } from "./follow";
import { analyseFrames, videoSize } from "./frames";
import { getDetector } from "./models";
import { estimateCameraShift, findMovingActions, type MotionCrop } from "./motion";
import { median, MOTION_HEIGHT, MOTION_WIDTH, motionContentRect } from "./object-tracking";
import { cameraMotion } from "@/lib/video/framing/calm-camera";
import { linkFaceTracks, speakingSync } from "@/lib/video/framing/av-sync";
import { scanCutMarks } from "./clip-scan";
import { detectFaces } from "./face-detector";

/** cy: height of the face in the output (0 top … 1 bottom). */
export type RenderedFaceObservation = { t: number; cx: number; left: number; right: number; score: number; cy?: number; layout?: "camera" | "wide" | "split" | "full" };
export type RenderedFaceReview = { samples: number; observations: RenderedFaceObservation[]; planned?: boolean };
export type FollowCropReview = { tracking: FollowCrop; faceCoverage: number; faceEdgeRisk: number; medianCenterOffset: number; adjusted: boolean };
export type FixedCropReview = FollowCropReview;

/** «Rostro seguro»: share of frames with the face near the edge from which the follow camera is corrected. */
export const EDGE_SAFETY_LIMIT = 0.025;

function faceReviewMetrics(review: RenderedFaceReview, observations: RenderedFaceObservation[]) {
  const faceCoverage = review.samples ? observations.length / review.samples : 0;
  const faceEdgeRisk = observations.length
    ? observations.filter((face) => face.left < 0.025 || face.right > 0.975).length / observations.length
    : 0;
  const offsets = observations.map((face) => Math.abs(face.cx - 0.5));
  const medianCenterOffset = offsets.length ? median(offsets) : 0;
  return { faceCoverage, faceEdgeRisk, medianCenterOffset };
}

/**
 * Longest stretch of the output (seconds) in which no face was seen at all. The review samples twice a second, so a
 * stretch between two sightings lasts the gap minus one sample. Clip-wide coverage hides it: 8 s of an empty sofa in a
 * 40 s clip still reads as 80 % coverage.
 */
export function longestFacelessSeconds(review: Pick<RenderedFaceReview, "samples" | "observations">, ignore: Array<{ start: number; end: number }> = []): number {
  if (!review.samples) return 0;
  const interval = 0.5;
  const end = review.samples * interval;
  const times = [...review.observations.map((face) => face.t)].sort((a, b) => a - b);
  const gaps: Array<[number, number]> = [];
  if (!times.length) gaps.push([0, end]);
  else {
    gaps.push([0, times[0]]);
    for (let index = 1; index < times.length; index += 1) gaps.push([times[index - 1] + interval, times[index]]);
    gaps.push([times[times.length - 1] + interval, end]);
  }
  // Stretches planned on purpose without faces (the whole picture for a faceless cutaway) are not the camera's miss.
  const blocked = ignore.filter((range) => range.end > range.start).sort((a, b) => a.start - b.start);
  let longest = 0;
  for (const [from, to] of gaps) {
    let cursor = from;
    for (const block of blocked) {
      if (block.end <= cursor || block.start >= to) continue;
      if (block.start > cursor) longest = Math.max(longest, block.start - cursor);
      cursor = Math.max(cursor, block.end);
    }
    if (to > cursor) longest = Math.max(longest, to - cursor);
  }
  return Math.max(0, Number(longest.toFixed(2)));
}

/** A short camera shot can be badly framed even when its error disappears in clip-wide averages. */
function sustainedCriticalEdgeRuns(observations: RenderedFaceObservation[], minimumCenterOffset = 0.32) {
  const critical = observations
    .filter((face) => (face.left < -0.08 || face.right > 1.08)
      || ((face.left < 0.025 || face.right > 0.975) && Math.abs(face.cx - 0.5) >= minimumCenterOffset))
    .sort((a, b) => a.t - b.t);
  const runs: RenderedFaceObservation[][] = [];
  let run: RenderedFaceObservation[] = [];
  for (let index = 1; index < critical.length; index += 1) {
    const previous = critical[index - 1];
    const current = critical[index];
    if (current.t - previous.t <= 0.75 && (current.cx - 0.5) * (previous.cx - 0.5) > 0) {
      if (!run.length) run.push(previous);
      run.push(current);
      continue;
    }
    if (run.length >= 2) runs.push(run);
    run = [];
  }
  if (run.length >= 2) runs.push(run);
  return runs;
}

/** Recenter every key in the affected camera shot, stopping exactly at the next source cut. */
function criticalEdgeShotCorrections(keys: CropKey[], observations: RenderedFaceObservation[], minimumCenterOffset = 0.32) {
  const runs = sustainedCriticalEdgeRuns(observations, minimumCenterOffset);
  const cutTimes = keys.slice(1).flatMap((key, index) => key.t - keys[index].t <= 0.12 ? [key.t] : []);
  const shots = new Map<string, { start: number; end: number }>();
  for (const run of runs) {
    const first = run[0];
    const last = run.at(-1)!;
    const start = [...cutTimes].filter((time) => time <= first.t).at(-1) ?? Math.max(0, first.t - 0.5);
    const end = cutTimes.find((time) => time > last.t) ?? last.t + 0.5;
    shots.set(`${start}:${end}`, { start, end });
  }
  return [...shots.values()].flatMap(({ start, end }) => {
    const faces = observations.filter((face) => face.t >= start && face.t < end);
    return faces.length >= 2 ? [{ start, end, offset: median(faces.map((face) => face.cx - 0.5)) }] : [];
  });
}

/** Keep the first render unless output evidence shows the correction made framing measurably better. */
export function shouldKeepFramingCorrection(before: number, after: number, minimumGain = 0.015) {
  return Number.isFinite(before) && Number.isFinite(after) && after > before + minimumGain;
}

export function faceFramingQuality(review: Pick<FollowCropReview, "faceCoverage" | "faceEdgeRisk" | "medianCenterOffset">) {
  return review.faceCoverage - review.faceEdgeRisk * 0.7 - review.medianCenterOffset * 0.45;
}

export function actionFramingQuality(review: RenderedActionReview, metrics: Pick<MotionCropReview, "samplesWithAction" | "medianCenterOffset"> & { tracking?: MotionCrop }) {
  const actionCoverage = review.samples ? metrics.samplesWithAction / review.samples : 0;
  const camera = metrics.tracking ? cameraMotion(metrics.tracking.keys, metrics.tracking.sourceWidth, review.samples / 2) : null;
  const cameraPenalty = camera ? Math.min(0.08, camera.reversalsPerMinute * 0.001 + camera.movesPerMinute * 0.0001) : 0;
  return actionCoverage - metrics.medianCenterOffset * 0.6 - cameraPenalty;
}

function shiftCropKeysFromCenteredObservations(keys: CropKey[], sourceWidth: number, cropWidth: number, observations: Array<{ t: number; cx: number }>, maxOffset = 0.25) {
  const samples = observations.map((item) => ({ t: item.t, offset: Math.max(-maxOffset, Math.min(maxOffset, item.cx - 0.5)) }));
  const smoothed = samples.map((sample, index) => ({
    ...sample,
    offset: median(samples.slice(Math.max(0, index - 1), Math.min(samples.length, index + 2)).map((item) => item.offset)),
  }));
  const offsetAt = (t: number) => {
    if (!smoothed.length) return 0;
    if (t <= smoothed[0].t) return t - smoothed[0].t <= 0.75 ? smoothed[0].offset : 0;
    for (let index = 1; index < smoothed.length; index += 1) {
      const before = smoothed[index - 1];
      const after = smoothed[index];
      if (t > after.t) continue;
      const span = after.t - before.t;
      if (span > 1.5) return 0;
      const ratio = span > 0 ? (t - before.t) / span : 0;
      return before.offset + (after.offset - before.offset) * ratio;
    }
    const last = smoothed[smoothed.length - 1];
    return t - last.t <= 0.75 ? last.offset : 0;
  };
  const maxX = Math.max(0, sourceWidth - cropWidth);
  const corrected = keys.map((key) => ({
    ...key,
    x: Math.round(Math.max(0, Math.min(maxX, key.x + offsetAt(key.t) * cropWidth))),
  }));
  return { keys: corrected, adjusted: corrected.some((key, index) => Math.abs(key.x - keys[index].x) >= 2) };
}

/** Checks the actual portrait output at low resolution; this catches framing errors that source-path stats miss. */
export async function reviewRenderedFaces(renderPath: string, duration: number): Promise<RenderedFaceReview | null> {
  const detector = await getDetector();
  if (!detector || duration <= 0) return null;
  const { width, height } = await videoSize(renderPath);
  const observations: RenderedFaceObservation[] = [];
  let samples = 0;
  await analyseFrames(renderPath, 0, duration, async (frame) => {
    const t = samples / 2;
    samples += 1;
    const faces = (await detectFaces(detector, frame, 0.6)).map((face) => {
      const left = toSourceX(face.x1, width, height);
      const right = toSourceX(face.x2, width, height);
      return { cx: (left + right) / 2, cy: (toSourceY(face.y1, width, height) + toSourceY(face.y2, width, height)) / 2, left, right, score: face.score };
    }).filter((face) => face.right > face.left);
    // Prefer the strongest face that is already near the expected centre; this also works when the output
    // briefly shows two people in stacked panels.
    const chosen = faces.sort((a, b) => (b.score - Math.abs(b.cx - 0.5) * 0.15) - (a.score - Math.abs(a.cx - 0.5) * 0.15))[0];
    if (chosen) observations.push({ t, ...chosen });
  }, { width: DETECT_WIDTH, height: DETECT_HEIGHT, fps: 2 });
  return { samples, observations };
}

/** Left edge of the planned crop at `t`, kept inside the picture as FFmpeg does. */
const plannedCropX = (keys: CropKey[], t: number, sourceWidth: number, cropWidth: number) =>
  Math.max(0, Math.min(Math.max(0, sourceWidth - cropWidth), cropKeyPositionAt(keys, t)));

function reviewLayoutAt(plan: FollowCrop, t: number): "camera" | "wide" | "split" | "full" {
  const segment = plan.layout?.find((item) => t >= item.start && t < item.end);
  if (segment) return segment.state;
  if (plan.split?.shots.some((shot) => t >= shot.start && t < shot.end)) return "split";
  if (plan.wide?.shots.some((shot) => t >= shot.start && t < shot.end)) return "wide";
  if (plan.fullShots?.some((shot) => t >= shot.start && t < shot.end)) return "full";
  return "camera";
}

/**
 * The face review of the output, worked out before rendering: the faces the clip's scan found, seen through the
 * planned camera (where each one lands in the portrait). Same samples (two per second) and the same choice of face
 * as reviewRenderedFaces, so a correction goes into the first render instead of needing a second one.
 */
export function plannedFaceReview(scan: ClipScan, plan: FollowCrop, duration: number): RenderedFaceReview {
  const { sourceWidth: width, sourceHeight: height } = scan;
  const observations: RenderedFaceObservation[] = [];
  const cuts = scanCutMarks(scan);
  const trackIds = linkFaceTracks(scan.faces, cuts);
  const sync = speakingSync(scan.faces.map((faces) => faces.map((face) => face.lips)), trackIds, scan.voice, scan.fps, { allowSingleFace: true });
  let samples = 0;
  for (let t = 0; t < duration - 1e-6 && scan.times.length; t += 0.5) {
    samples += 1;
    const index = Math.min(scan.times.length - 1, Math.round(t * scan.fps));
    const layout = reviewLayoutAt(plan, t);
    const wide = layout === "wide" ? plan.wide : null;
    const keys = wide?.keys ?? plan.keys;
    const cropWidth = wide?.cropWidth ?? plan.cropWidth;
    const cropX = plannedCropX(keys, t, width, cropWidth);
    const faces = (scan.faces[index] ?? []).flatMap((face, faceIndex) => {
      if (face.score < 0.6) return [];
      const left = (toSourceX(face.x1, width, height) * width - cropX) / cropWidth;
      const right = (toSourceX(face.x2, width, height) * width - cropX) / cropWidth;
      if (right <= left) return [];
      return [{
        cx: (left + right) / 2,
        cy: (toSourceY(face.y1, width, height) + toSourceY(face.y2, width, height)) / 2,
        left,
        right,
        score: face.score,
        activity: face.activity,
        voiceSync: sync.factors[index]?.[faceIndex] ?? 1,
        layout,
      }];
    });
    const [bestSynchronized, runnerUpSynchronized] = [...faces].sort((a, b) => b.voiceSync - a.voiceSync || b.activity - a.activity);
    const hasClearSpeaker = Boolean(bestSynchronized
      && bestSynchronized.activity >= 4.2
      && bestSynchronized.voiceSync >= 1.2
      && (!runnerUpSynchronized || bestSynchronized.voiceSync - runnerUpSynchronized.voiceSync >= 0.15));
    // Prefer a face whose mouth moves in time with the voice. If that evidence is unclear, retain the
    // existing nearest-to-camera choice, but include faces completely outside the crop so they can be recovered.
    const chosen = hasClearSpeaker
      ? bestSynchronized
      : faces.sort((a, b) => (b.score - Math.abs(b.cx - 0.5) * 0.15) - (a.score - Math.abs(a.cx - 0.5) * 0.15))[0];
    if (chosen) observations.push({ t, ...chosen });
  }
  return { samples, observations, planned: true };
}

/**
 * The action review of the output, worked out before rendering from the movement the clip's scan measured: where the
 * strongest movement of each half second lands in the planned portrait (like reviewRenderedAction).
 */
export function plannedActionReview(scan: ClipScan, plan: { keys: CropKey[]; cropWidth: number }, duration: number): RenderedActionReview {
  const width = scan.sourceWidth;
  const observations: RenderedActionObservation[] = [];
  let samples = 0;
  for (let t = 0; t < duration - 1e-6 && scan.times.length; t += 0.5) {
    samples += 1;
    if (t === 0) continue;
    const index = Math.min(scan.times.length - 1, Math.round(t * scan.fps));
    const cropX = plannedCropX(plan.keys, t, width, plan.cropWidth);
    const visible = (scan.motion[index]?.actions ?? [])
      .map((action) => ({ cx: (action.cx * width - cropX) / plan.cropWidth, energy: action.energy }))
      .filter((action) => action.cx >= 0 && action.cx <= 1)
      .sort((a, b) => b.energy - a.energy)[0];
    if (visible) observations.push({ t, ...visible });
  }
  return { samples, observations };
}

/**
 * Uses detected output-face offsets to make one bounded correction pass on the original camera path. `strict`: the
 * plan was already corrected before rendering, so only a clear problem left in the output is worth another render.
 * `edgeSafety` (opt-in «Rostro seguro»): act on a smaller share of frames with the face near the edge. Off by default,
 * so the established thresholds are unchanged.
 */
export function correctFollowCropFromRenderedFaces(plan: FollowCrop, review: RenderedFaceReview, strict = false, edgeSafety = false): FollowCropReview {
  // Split and full-picture layouts intentionally show more than one person. Wide shots still follow the speaker,
  // so review and correct their independent crop path instead of discarding their face evidence.
  const relevant = review.observations.flatMap((face) => {
    const layout = face.layout ?? reviewLayoutAt(plan, face.t);
    return layout === "split" || layout === "full" ? [] : [{ ...face, layout: layout === "wide" ? "wide" as const : "camera" as const }];
  });
  const { faceCoverage, faceEdgeRisk, medianCenterOffset } = faceReviewMetrics(review, relevant);
  const cameraObservations = relevant.filter((face) => face.layout === "camera");
  const wideObservations = relevant.filter((face) => face.layout === "wide");
  const pathNeedsCorrection = (observations: RenderedFaceObservation[]) => {
    if (observations.length < 3) return false;
    const { faceEdgeRisk: edgeRisk, medianCenterOffset: centerOffset } = faceReviewMetrics(review, observations);
    const minimumCenterOffset = edgeSafety ? 0.2 : 0.32;
    const critical = sustainedCriticalEdgeRuns(observations, minimumCenterOffset).length > 0;
    // The calm camera holds still inside its dead zone; a sustained edge failure always overrides that tolerance.
    const tolerant = strict || plan.calmCamera === true;
    const edgeLimit = edgeSafety ? EDGE_SAFETY_LIMIT : tolerant ? 0.2 : 0.12;
    return critical || edgeRisk >= edgeLimit || centerOffset >= (strict ? 0.15 : plan.calmCamera ? 0.18 : 0.09);
  };
  const correctCamera = pathNeedsCorrection(cameraObservations);
  // Output-only face detection cannot distinguish the speaker from a listener in a wide two-person shot.
  // The pre-render review has lip/audio evidence, so only it may steer the wide crop toward a face.
  const correctWide = Boolean(review.planned && plan.wide?.keys.length && pathNeedsCorrection(wideObservations));
  if (!correctCamera && !correctWide) {
    return { tracking: plan, faceCoverage, faceEdgeRisk, medianCenterOffset, adjusted: false };
  }

  const correctPath = (keys: CropKey[], cropWidth: number, observations: RenderedFaceObservation[]) => {
    const criticalShots = criticalEdgeShotCorrections(keys, observations, edgeSafety ? 0.2 : 0.32);
    // A severe face miss after a camera cut belongs to that shot. Feeding those observations into
    // the whole-path smoother lets its three-sample median drag the previous shot toward the new
    // face, then the second review rejects the useful correction as a clip-wide regression.
    // Correct keyed critical shots locally and let the smoother handle only the remaining samples.
    const localCriticalShots = criticalShots.filter((shot) => keys.some((key) => key.t >= shot.start && key.t < shot.end));
    const globalObservations = localCriticalShots.length
      ? observations.filter((face) => !localCriticalShots.some((shot) => face.t >= shot.start && face.t < shot.end))
      : observations;
    const smoothed = shiftCropKeysFromCenteredObservations(keys, plan.sourceWidth, cropWidth, globalObservations, review.planned ? 3 : 0.25);
    const maxX = Math.max(0, plan.sourceWidth - cropWidth);
    const correctedKeys = smoothed.keys.map((key, index) => {
      const shot = localCriticalShots.find((candidate) => key.t >= candidate.start && key.t < candidate.end);
      if (!shot) return key;
      const offset = Math.max(-3, Math.min(3, shot.offset));
      return { ...keys[index], x: Math.round(Math.max(0, Math.min(maxX, keys[index].x + offset * cropWidth))) };
    });
    return { keys: correctedKeys, adjusted: correctedKeys.some((key, index) => Math.abs(key.x - keys[index].x) >= 2) };
  };
  const camera = correctCamera ? correctPath(plan.keys, plan.cropWidth, cameraObservations) : null;
  const wide = correctWide && plan.wide ? correctPath(plan.wide.keys, plan.wide.cropWidth, wideObservations) : null;
  const adjusted = Boolean(camera?.adjusted || wide?.adjusted);
  const tracking: FollowCrop = adjusted ? {
    ...plan,
    ...(camera?.adjusted ? { keys: camera.keys, keyframes: camera.keys.length, expression: cropExpression(camera.keys) } : {}),
    ...(wide?.adjusted && plan.wide ? { wide: { ...plan.wide, keys: wide.keys, expression: cropExpression(wide.keys) } } : {}),
  } : plan;
  return { tracking, faceCoverage, faceEdgeRisk, medianCenterOffset, adjusted };
}

/** Correct a face-aware fixed crop from the actual output: every shot moves by the same amount and stays still. */
export function correctFixedCropFromRenderedFaces(plan: FollowCrop, review: RenderedFaceReview, strict = false): FixedCropReview {
  const metrics = faceReviewMetrics(review, review.observations);
  const signedOffsets = review.observations.map((face) => face.cx - 0.5);
  const signedMedianOffset = signedOffsets.length ? median(signedOffsets) : 0;
  if (!plan.keys.length || review.observations.length < 3 || Math.abs(signedMedianOffset) < (strict ? 0.18 : 0.12)) {
    return { tracking: plan, ...metrics, adjusted: false };
  }

  const maxX = Math.max(0, plan.sourceWidth - plan.cropWidth);
  const shift = signedMedianOffset * plan.cropWidth * 0.82;
  const keys: CropKey[] = plan.keys.map((key) => ({ ...key, x: Math.round(Math.max(0, Math.min(maxX, key.x + shift))) }));
  if (keys.every((key, index) => Math.abs(key.x - plan.keys[index].x) < 2)) return { tracking: plan, ...metrics, adjusted: false };
  const tracking = { ...plan, keys, keyframes: keys.length, expression: cropExpression(keys) };
  return { tracking, ...metrics, adjusted: true };
}

export type RenderedActionObservation = { t: number; cx: number; energy: number };
export type RenderedActionReview = { samples: number; observations: RenderedActionObservation[] };
export type MotionCropReview = { tracking: MotionCrop; samplesWithAction: number; medianCenterOffset: number; adjusted: boolean };

/** Measures where visible action lands in the rendered portrait, compensating for camera pans first. */
export async function reviewRenderedAction(renderPath: string, duration: number): Promise<RenderedActionReview> {
  const { width, height } = await videoSize(renderPath);
  const rect = motionContentRect(width, height);
  const fps = 2;
  let previous: Uint8Array | null = null;
  let samples = 0;
  const observations: RenderedActionObservation[] = [];
  await analyseFrames(renderPath, 0, duration, async (frame) => {
    const current = Uint8Array.from(frame);
    const t = samples / fps;
    samples += 1;
    if (previous) {
      const shift = estimateCameraShift(previous, current, rect);
      if (shift.difference < 48) {
        const candidates = findMovingActions(previous, current, rect, shift.dx, shift.dy);
        const strongest = candidates.sort((a, b) => b.energy - a.energy)[0];
        if (strongest) observations.push({ t, cx: strongest.cx, energy: strongest.energy });
      }
    }
    previous = current;
  }, { width: MOTION_WIDTH, height: MOTION_HEIGHT, fps, pixelFormat: "gray" });
  return { samples, observations };
}

/** Recentres an automatic action path once when output motion consistently lands near a portrait edge. */
export function correctMotionCropFromRenderedAction(plan: MotionCrop, review: RenderedActionReview, strict = false): MotionCropReview {
  const relevant = review.observations.filter((action) => !plan.split?.shots.some((shot) => action.t >= shot.start && action.t <= shot.end));
  const offsets = relevant.map((action) => Math.abs(action.cx - 0.5));
  const medianCenterOffset = offsets.length ? median(offsets) : 0;
  // Manual selections encode the user's chosen subject or pair; never let an unrelated moving region
  // override those explicit targets.
  // Automatic action paths are deliberately calm. Review them for coverage, but do not re-aim from a few peaks.
  if (plan.manualTrackedTargets || plan.calmCamera || relevant.length < 3 || medianCenterOffset < (strict ? 0.24 : 0.16)) {
    return { tracking: plan, samplesWithAction: relevant.length, medianCenterOffset, adjusted: false };
  }
  const { keys, adjusted } = shiftCropKeysFromCenteredObservations(plan.keys, plan.sourceWidth, plan.cropWidth, relevant);
  const tracking = adjusted ? { ...plan, keys, keyframes: keys.length, expression: cropExpression(keys) } : plan;
  return { tracking, samplesWithAction: relevant.length, medianCenterOffset, adjusted };
}

/**
 * Black screen and frozen picture in the finished clip (FFmpeg blackdetect and freezedetect on a small copy). These
 * come from the source itself (a fade, a paused stream): reframing cannot fix them, so they are reported.
 */
export async function reviewPictureProblems(renderPath: string, duration: number): Promise<{ black: PictureProblem[]; frozen: PictureProblem[] }> {
  const { stderr } = await run(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin", "-hide_banner", "-nostats", "-loglevel", "info", "-i", renderPath, "-an", "-sn",
    "-vf", "fps=10,scale=180:320,blackdetect=d=0.6:pix_th=0.08,freezedetect=n=0.003:d=2.5", "-f", "null", "-"], { timeoutMs: Math.max(60_000, duration * 4_000) });
  const parsed = parsePictureProblems(stderr);
  const frozen = parsed.openFreezeStart !== null ? [...parsed.frozen, { start: parsed.openFreezeStart, end: duration }] : parsed.frozen;
  return { black: parsed.black, frozen };
}

/**
 * Streamer layout check: during the stacked parts, is there a face in the webcam panel at the top of the output?
 * Returns the share of those samples with one (null when there was nothing to check). A low share means the webcam
 * box was put in the wrong place, and the clip is better with the normal speaker framing.
 */
export async function reviewStreamerCamera(renderPath: string, duration: number, stackSpans: Array<{ start: number; end: number }>, cameraShare: number): Promise<number | null> {
  const detector = await getDetector();
  if (!detector || duration <= 0) return null;
  const { width, height } = await videoSize(renderPath);
  let checked = 0;
  let withFace = 0;
  let samples = 0;
  await analyseFrames(renderPath, 0, duration, async (frame) => {
    const t = samples / 2;
    samples += 1;
    if (!stackSpans.some((span) => t >= span.start && t <= span.end)) return;
    checked += 1;
    const faces = await detectFaces(detector, frame, 0.6);
    if (faces.some((face) => (toSourceY(face.y1, width, height) + toSourceY(face.y2, width, height)) / 2 < cameraShare)) withFace += 1;
  }, { width: DETECT_WIDTH, height: DETECT_HEIGHT, fps: 2 });
  return checked >= 4 ? withFace / checked : null;
}
