// "Follow the action": movement cues, camera pan compensation, split screens for two marked subjects.

import * as ort from "onnxruntime-node";
import { cropExpression, cropKeyPositionAt, medianSmooth, planCrop, verticalCropWidth, type CropKey, type CutMarks, type SplitPlan } from "@/lib/video/reframe";
import { describeSportsObjective, identifySportsProfile, shouldTrackSoccerBall, type SportsProfile } from "@/lib/video/sports";
import { analyseFrames, grabFrame, MAX_ANALYSIS_SECONDS, videoSize } from "./frames";
import { getHumanSegmentationSession, getPersonReidSession, getSoccerBallDetector, getVitTrackSession } from "./models";
import type { ClipScan } from "./clip-scan";
import { planWideSpans } from "@/lib/video/framing/fast-play";
import { densestPeopleGroup, fitPlayersInCrop, measureSceneColors, venueFromColors } from "@/lib/video/framing/sports-play";
import { CAMERA_STYLES, calmPath } from "@/lib/video/framing/calm-camera";
import { createScoreboardTiles, findScoreboard, flagsToSpans, replaySpans, scoreboardPresence, scoreboardSignature, typicalSignature, type ScoreboardRect } from "@/lib/video/framing/scoreboard";
import { detectSportsObjects, getSportsDetector, SPORTS_INPUT, sportsFrameSize, type SportsObject } from "./sports-detector";
import { applyBallTrack, BALL_INPUT_SIZE, type BallCandidate, decodeBallCandidates, type ManualMotionTarget, MOTION_HEIGHT, MOTION_TILE, MOTION_WIDTH, type MotionAction, motionContentRect, type MotionRect, trackGoalScorer, trackManualMotionObject, VIT_TRACK_HEIGHT, VIT_TRACK_WIDTH } from "./object-tracking";
import { type ManualMotionTrack, type PersonReidEmbeddingCache, type SegmentedPeopleCache, trackManualObjectWithVitTrack } from "./people-tracking";
import { actionUncertaintySpans, planActionTargetPath, shouldSampleAdaptiveAction } from "./action-target";
import { blendShotCropKeys, planSoccerShotFollow } from "./soccer-shot-follow";

/** Smooth noisy ball/action detections over a short window without blending across a camera cut. */
function smoothMotionPath(points: Array<{ t: number; cx: number }>, cuts: CutMarks, radius = 2) {
  const result = points.map((point) => ({ ...point }));
  let segmentStart = 0;
  for (let segmentEnd = 1; segmentEnd <= points.length; segmentEnd += 1) {
    if (segmentEnd < points.length && cuts[segmentEnd] == null) continue;
    for (let index = segmentStart; index < segmentEnd; index += 1) {
      const from = Math.max(segmentStart, index - radius);
      const to = Math.min(segmentEnd - 1, index + radius);
      const window = points.slice(from, to + 1).map((point) => point.cx).sort((a, b) => a - b);
      result[index].cx = window[Math.floor(window.length / 2)];
    }
    segmentStart = segmentEnd;
  }
  return result;
}

/** Gives a moving target a little clear space in front of its direction of travel. */
function addMotionLeadRoom(
  points: Array<{ t: number; cx: number }>,
  cuts: CutMarks,
  cropWidth: number,
  sourceWidth: number,
  options: { maxLeadCropFraction?: number; lookaheadSeconds?: number } = {},
) {
  const maxLead = (cropWidth / sourceWidth) * (options.maxLeadCropFraction ?? 0.12);
  const lookaheadSeconds = options.lookaheadSeconds ?? 0.35;
  return points.map((point, index) => {
    let from = Math.max(0, index - 2);
    let to = Math.min(points.length - 1, index + 2);
    for (let boundary = index; boundary > from; boundary -= 1) {
      if (cuts[boundary] != null) { from = boundary; break; }
    }
    for (let boundary = index + 1; boundary <= to; boundary += 1) {
      if (cuts[boundary] != null) { to = boundary - 1; break; }
    }
    const elapsed = points[to].t - points[from].t;
    if (elapsed <= 0 || from === to) return point;
    const speed = (points[to].cx - points[from].cx) / elapsed;
    const lead = Math.max(-maxLead, Math.min(maxLead, speed * lookaheadSeconds));
    return { t: point.t, cx: point.cx + lead };
  });
}

/** Keeps a manually selected target's last known position through brief loss or shot boundaries. */
/** Seconds after the goal moment the ball is still followed: the roar starts when it is already in the net. */
export const GOAL_NET_SECONDS = 0.3;
/** The dedicated ball mode keeps the ball as the focus a little longer through a shot before handing off. */
export const BALL_MODE_GOAL_HANDOFF_SECONDS = 0.72;
/** Seconds the camera takes to move from the ball to the celebration. */
const CELEBRATION_BLEND_SECONDS = 0.8;

/**
 * The ball's path until the goal, then the identified scorer (or the action path when no scorer is clear).
 * Both paths have the same samples.
 */
export function followCelebration(ballPath: Array<{ t: number; cx: number }>, actionPath: Array<{ t: number; cx: number }>, goalAt: number, scorerPath?: Array<{ t: number; cx: number } | null>, handoffDelaySeconds = GOAL_NET_SECONDS) {
  const from = goalAt + Math.max(0, Math.min(3, Number.isFinite(handoffDelaySeconds) ? handoffDelaySeconds : GOAL_NET_SECONDS));
  return ballPath.map((point, index) => {
    const weight = Math.max(0, Math.min(1, (point.t - from) / CELEBRATION_BLEND_SECONDS));
    const celebration = scorerPath?.[index]?.cx ?? actionPath[index]?.cx ?? point.cx;
    return weight === 0 ? point : { ...point, cx: point.cx * (1 - weight) + celebration * weight };
  });
}

export function fillMissingManualTrack(points: Array<number | null>, cuts: CutMarks, fallbackCenter: number, maxInterpolationGap = 8) {
  const result = [...points];
  let segmentStart = 0;
  let lastCenter = fallbackCenter;
  for (let segmentEnd = 1; segmentEnd <= points.length; segmentEnd += 1) {
    if (segmentEnd < points.length && cuts[segmentEnd] == null) continue;
    const tracked = [];
    for (let index = segmentStart; index < segmentEnd; index += 1) {
      if (points[index] != null && Number.isFinite(points[index])) tracked.push(index);
    }
    if (!tracked.length) {
      for (let index = segmentStart; index < segmentEnd; index += 1) result[index] = lastCenter;
      segmentStart = segmentEnd;
      continue;
    }
    const firstTracked = tracked[0];
    const firstCenter = points[firstTracked]!;
    for (let index = segmentStart; index < firstTracked; index += 1) result[index] = firstCenter;
    for (let known = 0; known < tracked.length - 1; known += 1) {
      const left = tracked[known];
      const right = tracked[known + 1];
      const gap = right - left - 1;
      if (gap > 0 && gap <= maxInterpolationGap) {
        const from = points[left]!;
        const to = points[right]!;
        for (let index = left + 1; index < right; index += 1) {
          const ratio = (index - left) / (right - left);
          result[index] = from + (to - from) * ratio;
        }
      } else if (gap > 0) {
        for (let index = left + 1; index < right; index += 1) result[index] = points[left]!;
      }
    }
    const finalTracked = tracked[tracked.length - 1];
    lastCenter = points[finalTracked]!;
    for (let index = finalTracked; index < segmentEnd; index += 1) result[index] = points[index] ?? lastCenter;
    segmentStart = segmentEnd;
  }
  return result;
}

export function motionAnalysisFps(duration: number) {
  return duration > 300 ? 1 : duration > 180 ? 2 : duration > 90 ? 4 : duration > 30 ? 6 : 8;
}

export type VisualActionCue = { startSeconds: number; endSeconds: number; peakSeconds: number; strength: number };

/** Finds camera-compensated local-motion peaks to help place visually led sports clips on the source timeline. */
export async function sampleVisualActionCues(sourcePath: string, start: number, end: number, limit = 24, fpsOverride?: number): Promise<VisualActionCue[]> {
  const duration = Math.min(MAX_ANALYSIS_SECONDS, Math.max(0, end - start));
  if (!duration) return [];
  const { width, height } = await videoSize(sourcePath);
  const rect = motionContentRect(width, height);
  const fps = fpsOverride && Number.isFinite(fpsOverride) ? Math.max(1, Math.min(8, Math.round(fpsOverride))) : motionAnalysisFps(duration);
  const samples: Array<{ t: number; energy: number }> = [];
  let previous: Uint8Array | null = null;
  const sceneCuts = await analyseFrames(sourcePath, start, duration, async (frame) => {
    const current = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
    const t = start + samples.length / fps;
    if (!previous) {
      samples.push({ t, energy: 0 });
      previous = current;
      return;
    }
    const shift = estimateCameraShift(previous, current, rect);
    const isAbruptChange = shift.difference >= 48;
    const actions = isAbruptChange ? [] : findMovingActions(previous, current, rect, shift.dx, shift.dy);
    const energy = actions
      .filter((action) => action.energy >= 270)
      .sort((a, b) => b.energy - a.energy)
      .slice(0, 3)
      .reduce((sum, action) => sum + action.energy, 0);
    samples.push({ t, energy });
    previous = current;
  }, { width: MOTION_WIDTH, height: MOTION_HEIGHT, fps, pixelFormat: "gray" });

  const sceneNear = (time: number) => sceneCuts.some((cut) => Math.abs(cut - time) <= Math.max(0.2, 0.5 / fps));
  const energies = samples.map((sample) => sample.energy).filter((energy) => energy > 0).sort((a, b) => a - b);
  if (!energies.length) return [];
  const median = energies[Math.floor((energies.length - 1) * 0.5)];
  const upper = energies[Math.floor((energies.length - 1) * 0.75)];
  const threshold = Math.max(420, median + Math.max(120, (upper - median) * 0.7), upper * 0.9);
  const peaks = samples.filter((sample, index) => {
    if (sample.energy < threshold || sceneNear(sample.t)) return false;
    return sample.energy >= (samples[index - 1]?.energy ?? 0) && sample.energy >= (samples[index + 1]?.energy ?? 0);
  });
  const candidates = peaks.length ? peaks : samples.filter((sample) => sample.energy > 0 && !sceneNear(sample.t));
  if (!candidates.length) return [];

  const chosen: Array<{ t: number; energy: number }> = [];
  for (const peak of candidates.slice().sort((a, b) => b.energy - a.energy)) {
    if (chosen.some((other) => Math.abs(other.t - peak.t) < 5.5)) continue;
    chosen.push(peak);
    if (chosen.length >= Math.max(1, limit)) break;
  }
  const strongest = Math.max(...chosen.map((peak) => peak.energy));
  return chosen.sort((a, b) => a.t - b.t).map((peak) => ({
    startSeconds: Math.max(start, peak.t - 3.5),
    endSeconds: Math.min(start + duration, peak.t + 4.5),
    peakSeconds: peak.t,
    strength: Math.max(1, Math.round((peak.energy / strongest) * 100)),
  }));
}

/** Evenly distributes a fixed scan budget across long stream VODs instead of inspecting only their opening. */
export function streamerVisualScanWindows(start: number, end: number, maxWindows = 8, windowSeconds = 150) {
  const duration = Math.max(0, end - start);
  if (!Number.isFinite(start) || !Number.isFinite(end) || duration <= 0) return [];
  const windows = Number.isFinite(maxWindows) ? Math.max(1, Math.min(8, Math.floor(maxWindows))) : 8;
  const safeWindowSeconds = Number.isFinite(windowSeconds) ? Math.max(1, windowSeconds) : 150;
  const windowLength = Math.min(safeWindowSeconds, duration, Math.max(1, duration / Math.min(windows, Math.ceil(duration / safeWindowSeconds))));
  const count = Math.min(windows, Math.max(1, Math.ceil(duration / windowLength)));
  return Array.from({ length: count }, (_, index) => {
    const offset = count <= 1 ? 0 : (duration - windowLength) * index / (count - 1);
    const windowStart = start + offset;
    return { start: windowStart, end: Math.min(end, windowStart + windowLength) };
  });
}

/** Samples brief, evenly spaced sections of a Kick VOD at one frame per second to bound local CPU use. */
export async function sampleStreamerVisualActionCues(sourcePath: string, start: number, end: number, limit = 24): Promise<VisualActionCue[]> {
  const windows = streamerVisualScanWindows(start, end);
  if (!windows.length) return [];
  const perWindowLimit = Math.max(1, Math.ceil(limit / windows.length));
  const cues: VisualActionCue[] = [];
  for (const window of windows) {
    cues.push(...await sampleVisualActionCues(sourcePath, window.start, window.end, perWindowLimit, 1));
  }
  return cues.sort((a, b) => a.startSeconds - b.startSeconds).filter((cue, index, all) =>
    index === 0 || cue.peakSeconds - all[index - 1].peakSeconds >= 5.5,
  ).slice(0, Math.max(1, limit));
}

/**
 * Takes a bounded, time-spread motion sample for ordinary videos and sports with little commentary.
 * The fixed frame budget keeps analysis responsive on a personal PC while covering the whole source,
 * instead of repeatedly inspecting only its opening minutes.
 */
export async function sampleSparseVisualActionCues(sourcePath: string, start: number, end: number, limit = 16): Promise<VisualActionCue[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(32, Math.floor(limit))) : 16;
  const maxWindows = Math.min(8, safeLimit);
  const windows = streamerVisualScanWindows(start, end, maxWindows, 30);
  if (!windows.length) return [];
  const perWindowLimit = Math.max(1, Math.ceil(safeLimit / windows.length));
  const cues: VisualActionCue[] = [];
  for (const window of windows) {
    cues.push(...await sampleVisualActionCues(sourcePath, window.start, window.end, perWindowLimit, 1));
  }
  return cues
    .sort((a, b) => a.startSeconds - b.startSeconds)
    .filter((cue, index, all) => index === 0 || cue.peakSeconds - all[index - 1].peakSeconds >= 5.5)
    .slice(0, safeLimit);
}

/** Estimate and remove a camera pan before looking for independently moving players or game action. */
export function estimateCameraShift(previous: Uint8Array, current: Uint8Array, rect: MotionRect) {
  let best = { dx: 0, dy: 0, difference: Number.POSITIVE_INFINITY };
  const compare = (dx: number, dy: number, stride: number) => {
    const left = Math.ceil(Math.max(rect.left + 2, rect.left + 2 + dx));
    const right = Math.floor(Math.min(rect.right - 2, rect.right - 2 + dx));
    const top = Math.ceil(Math.max(rect.top + 2, rect.top + 2 + dy));
    const bottom = Math.floor(Math.min(rect.bottom - 2, rect.bottom - 2 + dy));
    let sum = 0;
    let count = 0;
    for (let y = top; y < bottom; y += stride) {
      const currentRow = y * MOTION_WIDTH;
      const previousRow = (y - dy) * MOTION_WIDTH;
      for (let x = left; x < right; x += stride) {
        sum += Math.min(48, Math.abs(current[currentRow + x] - previous[previousRow + x - dx]));
        count += 1;
      }
    }
    return count ? sum / count : Number.POSITIVE_INFINITY;
  };
  const consider = (dx: number, dy: number, stride: number) => {
    const difference = compare(dx, dy, stride);
    const previousMagnitude = Math.abs(best.dx) + Math.abs(best.dy);
    const magnitude = Math.abs(dx) + Math.abs(dy);
    if (difference < best.difference - 0.01 || (Math.abs(difference - best.difference) <= 0.01 && magnitude < previousMagnitude)) best = { dx, dy, difference };
  };

  // Search the same number of offsets over a wider range. Sports cameras can pan quickly, and a narrow search
  // leaves most of the field looking like residual motion instead of separating the players from the camera.
  for (let dy = -28; dy <= 28; dy += 4) for (let dx = -28; dx <= 28; dx += 4) consider(dx, dy, 8);
  const coarse = best;
  for (let dy = coarse.dy - 2; dy <= coarse.dy + 2; dy += 1) {
    for (let dx = coarse.dx - 2; dx <= coarse.dx + 2; dx += 1) consider(dx, dy, 4);
  }
  return best;
}

/** Find coherent residual movement, then score it by strength and continuity from the last action location. */
export function findMovingActions(previous: Uint8Array, current: Uint8Array, rect: MotionRect, dx: number, dy: number): MotionAction[] {
  const columns = Math.ceil(MOTION_WIDTH / MOTION_TILE);
  const rows = Math.ceil(MOTION_HEIGHT / MOTION_TILE);
  const cells: Array<{ column: number; row: number; score: number; x: number; y: number }> = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const left = column * MOTION_TILE;
      const top = row * MOTION_TILE;
      const right = left + MOTION_TILE;
      const bottom = top + MOTION_TILE;
      const centerX = (left + right) / 2;
      const centerY = (top + bottom) / 2;
      if (centerX < rect.left || centerX >= rect.right || centerY < rect.top || centerY >= rect.bottom) continue;
      let sum = 0;
      let count = 0;
      const fromX = Math.max(left, Math.ceil(rect.left + 1), Math.ceil(rect.left + 1 + dx));
      const toX = Math.min(right, Math.floor(rect.right - 1), Math.floor(rect.right - 1 + dx));
      const fromY = Math.max(top, Math.ceil(rect.top + 1), Math.ceil(rect.top + 1 + dy));
      const toY = Math.min(bottom, Math.floor(rect.bottom - 1), Math.floor(rect.bottom - 1 + dy));
      for (let y = fromY; y < toY; y += 1) {
        const currentRow = y * MOTION_WIDTH;
        const previousRow = (y - dy) * MOTION_WIDTH;
        for (let x = fromX; x < toX; x += 1) {
          sum += Math.abs(current[currentRow + x] - previous[previousRow + x - dx]);
          count += 1;
        }
      }
      if (count < MOTION_TILE * MOTION_TILE * 0.4) continue;
      cells.push({ column, row, score: sum / count, x: centerX, y: centerY });
    }
  }
  if (!cells.length) return [];
  const sorted = cells.map((cell) => cell.score).sort((a, b) => a - b);
  const median = sorted[Math.floor((sorted.length - 1) * 0.5)];
  const upper = sorted[Math.floor((sorted.length - 1) * 0.75)];
  const threshold = Math.max(8, median + Math.max(3, (upper - median) * 0.7));
  const active = new Map(cells.filter((cell) => cell.score >= threshold).map((cell) => [`${cell.column}:${cell.row}`, cell]));
  const visited = new Set<string>();
  const actions: MotionAction[] = [];
  for (const key of active.keys()) {
    if (visited.has(key)) continue;
    const stack = [key];
    const component: typeof cells = [];
    visited.add(key);
    while (stack.length) {
      const at = stack.pop()!;
      const cell = active.get(at);
      if (!cell) continue;
      component.push(cell);
      for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) for (let columnOffset = -1; columnOffset <= 1; columnOffset += 1) {
        if (!rowOffset && !columnOffset) continue;
        const neighbor = `${cell.column + columnOffset}:${cell.row + rowOffset}`;
        if (active.has(neighbor) && !visited.has(neighbor)) { visited.add(neighbor); stack.push(neighbor); }
      }
    }
    let energy = 0;
    let weightedX = 0;
    let weightedY = 0;
    let totalMass = 0;
    for (const cell of component) {
      const x = Math.min(1, Math.max(0, (cell.x - rect.left) / rect.width));
      const y = (cell.y - rect.top) / rect.height;
      // Scoreboards and HUD animations tend to sit at the frame edge; keep them from winning over the field.
      const edgeWeight = x < 0.04 || x > 0.96 || y < 0.09 || y > 0.94 ? 0.45 : 1;
      const mass = Math.max(0.1, cell.score - threshold) * edgeWeight;
      energy += mass * MOTION_TILE * MOTION_TILE;
      weightedX += x * mass;
      weightedY += Math.min(1, Math.max(0, y)) * mass;
      totalMass += mass;
    }
    if (component.length === 1) energy *= 0.55;
    if (energy >= 260) actions.push({ cx: weightedX / Math.max(0.001, totalMass), cy: weightedY / Math.max(0.001, totalMass), energy });
  }
  return actions;
}

/** Motion tracker output can switch to split-screen when two manually marked subjects cannot fit one vertical crop. */
export type MotionCrop = { goalFollow?: { at: number }; calmCamera?: boolean; actionConfidence?: number; targetSwitches?: number; footballGroupSamples?: number; wideBase?: boolean; fullShots?: Array<{ start: number; end: number }>; playersDetected?: number; scoreboardArea?: { rect: ScoreboardRect; spans: Array<{ start: number; end: number }> } | null; replays?: Array<{ start: number; end: number }>; wide?: { expression: string; cropWidth: number; shots: Array<{ start: number; end: number }> } | null; expression: string; sourceWidth: number; cropWidth: number; height: number; keys: CropKey[]; keyframes: number; samples: number; cuts: number; sport?: SportsProfile["sport"] | null; objective?: string; ballDetections?: number; soccerSegments?: number; manualTrackedSamples?: number; manualTrackedTargets?: number; split?: SplitPlan | null };

/** Centers the visible union of two marked boxes so one large target cannot pull the pair off-center. */
export function combineManualTargetCenters(paths: Array<Array<number | null>>, targetWidths: number[] = []) {
  const frameCount = Math.max(0, ...paths.map((path) => path.length));
  return Array.from({ length: frameCount }, (_, index) => {
    const centers = paths.map((path) => path[index]).filter((center): center is number => center != null && Number.isFinite(center));
    if (centers.length === 2 && targetWidths.length >= 2) {
      const halfWidths = targetWidths.slice(0, 2).map((width) => Math.max(0, width) / 2);
      const left = Math.min(centers[0] - halfWidths[0], centers[1] - halfWidths[1]);
      const right = Math.max(centers[0] + halfWidths[0], centers[1] + halfWidths[1]);
      return (left + right) / 2;
    }
    return centers.length ? centers.reduce((sum, center) => sum + center, 0) / centers.length : null;
  });
}

export function planManualSubjectSplit(targets: ManualMotionTarget[], paths: Array<Array<number | null>>, times: number[], cuts: CutMarks, sourceWidth: number, sourceHeight: number, cropWidth: number, duration: number, pathsY?: Array<Array<number | null>>): SplitPlan | null {
  if (targets.length < 2 || paths.length < 2 || !times.length) return null;
  const biggestTarget = Math.max(...targets.map((target) => target.height * sourceHeight));
  let windowHeight = Math.floor(Math.min(sourceHeight, Math.max(sourceHeight * 0.42, biggestTarget * 1.2)) / 2) * 2;
  let windowWidth = Math.floor(windowHeight * 9 / 8 / 2) * 2;
  if (windowWidth > sourceWidth) {
    windowWidth = Math.floor(sourceWidth / 2) * 2;
    windowHeight = Math.floor(windowWidth * 8 / 9 / 2) * 2;
  }
  const subjectPaths = paths.slice(0, 2).map((centers, subjectIndex) => {
    const fallback = targets[subjectIndex].cx;
    const filled = fillMissingManualTrack(centers, cuts, fallback);
    const points = times.map((t, index) => ({ t, cx: filled[index] ?? fallback }));
    const smooth = smoothMotionPath(points, cuts, 1);
    return medianSmooth(smooth, cuts);
  });
  const verticalPaths = pathsY && pathsY.length >= 2 ? pathsY : targets.slice(0, 2).map((target, subjectIndex) => paths[subjectIndex].map(() => target.cy));
  const subjectYPaths = verticalPaths.slice(0, 2).map((centers, subjectIndex) => {
    const fallback = targets[subjectIndex].cy;
    const filled = fillMissingManualTrack(centers, cuts, fallback);
    const points = times.map((t, index) => ({ t, cx: filled[index] ?? fallback }));
    return medianSmooth(smoothMotionPath(points, cuts, 1), cuts);
  });
  const sampleStep = times.length > 1 ? times[1] - times[0] : duration;
  const targetHeights = targets.slice(0, 2).map((target) => Math.max(0.005, target.height));
  const relativeScaleDifference = Math.max(...targetHeights) / Math.min(...targetHeights);
  // If one marked person is much closer to the camera, a shared crop makes them dominate even when both
  // centers fit. Give each person a panel so the selected pair receives equal camera attention.
  const splitForScaleBalance = relativeScaleDifference >= 1.8;
  const panelWindows = splitForScaleBalance
    ? targets.slice(0, 2).map((target) => {
        // Normalize both marked boxes to about half of their panel height so a close subject does not loom
        // over a distant one. Include the marked width as well, since each panel has a 9:8 aspect ratio.
        const boxHeight = Math.max(target.height * sourceHeight, target.width * sourceWidth * 8 / 9);
        let height = Math.floor(Math.min(sourceHeight, boxHeight * 2) / 2) * 2;
        let width = Math.floor(height * 9 / 8 / 2) * 2;
        if (width > sourceWidth) {
          width = Math.floor(sourceWidth / 2) * 2;
          height = Math.floor(width * 8 / 9 / 2) * 2;
        }
        return { width, height };
      })
    : [{ width: windowWidth, height: windowHeight }, { width: windowWidth, height: windowHeight }];
  const cropTracks = subjectPaths.map((path, index) => planCrop(path, sourceWidth, panelWindows[index].width, duration, cuts, { deadZoneFraction: 0.08, panSeconds: 0.45 }));
  const yCropTracks = subjectYPaths.map((path, index) => planCrop(path, sourceHeight, panelWindows[index].height, duration, cuts, { deadZoneFraction: 0.08, panSeconds: 0.45 }));
  const cropExpressions = cropTracks.map(cropExpression);
  const yExpressions = yCropTracks.map(cropExpression);
  const splitFlags = Array.from({ length: times.length }, () => false);
  let isSplit = false;
  let missingSamples = 0;
  for (let index = 0; index < times.length; index += 1) {
    if (cuts[index] != null) {
      isSplit = false;
      missingSamples = 0;
    }
    const first = paths[0][index];
    const second = paths[1][index];
    if (first != null && second != null) {
      missingSamples = 0;
      const halfWidths = targets.slice(0, 2).map((target) => Math.max(0, target.width) / 2);
      const subjectsSpan = Math.abs(first - second) + halfWidths[0] + halfWidths[1];
      const cropFraction = cropWidth / sourceWidth;
      // Reserve a small safety margin around the marked boxes. Center-only distance missed this render:
      // the large first box and small second box together were wider than the crop, despite close centers.
      const enterSplit = cropFraction * 0.94;
      const leaveSplit = cropFraction * 0.88;
      isSplit = splitForScaleBalance || (isSplit ? subjectsSpan > leaveSplit : subjectsSpan > enterSplit);
    } else if (isSplit && missingSamples < 2) {
      // Hold the split briefly through tracker dropouts, but never carry it across a camera cut.
      missingSamples += 1;
    } else {
      isSplit = false;
      missingSamples = 0;
    }
    splitFlags[index] = isSplit;
  }
  const shots: SplitPlan["shots"] = [];
  let splitStart = -1;
  const appendShot = (from: number, to: number) => {
    const start = Math.max(0, times[from]);
    const end = Math.min(duration, times[to] + sampleStep);
    if (end - start >= Math.min(0.75, duration)) shots.push({ start, end });
  };
  for (let index = 0; index <= splitFlags.length; index += 1) {
    if (index < splitFlags.length && splitFlags[index]) {
      if (splitStart < 0) splitStart = index;
    } else if (splitStart >= 0) {
      appendShot(splitStart, index - 1);
      splitStart = -1;
    }
  }
  if (!shots.length) return null;
  const centersFor = (index: number) => times.map((t) => ({
    t,
    cx: (cropKeyPositionAt(cropTracks[index], t) + panelWindows[index].width / 2) / sourceWidth,
    cy: (cropKeyPositionAt(yCropTracks[index], t) + panelWindows[index].height / 2) / sourceHeight,
  }));
  return {
    shots,
    windowWidth,
    windowHeight,
    top: { x: cropExpressions[0], y: yExpressions[0], width: panelWindows[0].width, height: panelWindows[0].height, centers: centersFor(0) },
    bottom: { x: cropExpressions[1], y: yExpressions[1], width: panelWindows[1].width, height: panelWindows[1].height, centers: centersFor(1) },
  };
}

/**
 * Tracks the strongest moving region for sports, gameplay, and other clips without depending on face detection.
 * Camera translation is compensated first; coherent local movement is then smoothed and followed with a quicker
 * pan than speaker mode. Long clips use fewer grayscale samples to keep render latency predictable.
 */
export async function planMotionCrop(sourcePath: string, start: number, end: number, options: { trackSoccerBall?: boolean; motionTarget?: "auto" | "ball" | "action"; contextText?: string; manualTarget?: ManualMotionTarget; manualTargets?: ManualMotionTarget[]; onProgress?: (fraction: number) => void; scan?: ClipScan | null; sportSeen?: boolean; footballWide?: boolean; maxAutoFrameCoverage?: number; /** Second of the clip where a goal is scored: the ball is followed until then, and the celebration after it. */ goalAt?: number | null } = {}): Promise<MotionCrop | null> {
  const { width, height } = await videoSize(sourcePath);
  const cropWidth = verticalCropWidth(width, height);
  if (!cropWidth) return null;
  const duration = Math.max(0, end - start);
  if (!duration) return null;
  // More samples make short clips track naturally without multiplying the cost of long analyses.
  // Subject tracking benefits from denser samples at social-video lengths. Keep longer media
  // bounded so analysis time and memory stay predictable.
  let fps = motionAnalysisFps(duration);
  const rect = motionContentRect(width, height);
  const manualTargets = options.manualTargets?.slice(0, 2) ?? (options.manualTarget ? [options.manualTarget] : []);
  const hasManualTargets = manualTargets.length > 0;
  let sportsProfile = identifySportsProfile(options.contextText ?? "");
  // The sport from the picture when the title and the talk do not say it: a grass field, an indoor court.
  if (!sportsProfile && !hasManualTargets) {
    const venue = venueFromColors(await sampleSceneColors(sourcePath, start, duration).catch(() => ({ grass: 0, wood: 0, blueCourt: 0, samples: 0 })));
    if (venue) sportsProfile = venue === "field" ? { sport: "soccer", label: "deporte de campo", focus: "team", confidence: 0.4 } : { sport: "basketball", label: "deporte de cancha", focus: "team", confidence: 0.4 };
  }
  const motionTarget = options.motionTarget ?? (options.trackSoccerBall ? "ball" : "auto");
  const vitTrackSession = hasManualTargets ? await getVitTrackSession() : null;
  const humanSegmentationSession = vitTrackSession ? await getHumanSegmentationSession() : null;
  const personReidSession = vitTrackSession && humanSegmentationSession ? await getPersonReidSession() : null;
  // The optional model recognizes soccer balls only. Other sports use the context-aware play/player tracker,
  // while a manually marked subject always has priority over automatic detection.
  // Automatic mode invokes the soccer-only model only when the source identifies football. An explicit
  // ball choice is stronger evidence of user intent and can work even when the title/transcript is vague.
  const trackSoccerBall = !hasManualTargets && shouldTrackSoccerBall(motionTarget, sportsProfile?.sport ?? null, options.trackSoccerBall === true);
  const soccerDetector = trackSoccerBall ? await getSoccerBallDetector() : null;
  // Balls and players in any sport (lib/video/tracking/sports-detector), when the football model is not in use.
  // `sportSeen`: "Automático" already saw players and a ball in a few frames, though the title names no sport.
  // Action mode can reuse player detections when the sport is known; its crop still follows the action path, never a ball-only path.
  const sportsDetector = !hasManualTargets && !soccerDetector && (motionTarget !== "action" || Boolean(sportsProfile)) && (sportsProfile || motionTarget === "ball" || options.sportSeen === true) && process.env.CLIPS_SPORTS_DETECTOR !== "false" ? await getSportsDetector() : null;
  const sportsFrame = sportsDetector ? sportsFrameSize(width, height) : null;
  const sportsBuffer = sportsDetector ? new Float32Array(3 * SPORTS_INPUT * SPORTS_INPUT) : undefined;
  const peopleObservations: Array<SportsObject[] | null> = [];
  const scoreTiles = sportsFrame ? createScoreboardTiles(sportsFrame.width, sportsFrame.height) : null;
  const scoreFrames: Array<{ index: number; gray: Uint8Array }> = [];
  let sportsFrameIndex = 0;
  const actions: MotionAction[][] = [];
  const ballObservations: BallCandidate[][] = [];
  const manualFrames: Uint8Array[] = [];
  const manualFrameStream = hasManualTargets ? {
    width: vitTrackSession ? VIT_TRACK_WIDTH : MOTION_WIDTH,
    height: vitTrackSession ? VIT_TRACK_HEIGHT : MOTION_HEIGHT,
    pixelFormat: "rgb24" as const,
    onFrame: async (frame: Buffer) => { manualFrames.push(Uint8Array.from(frame)); },
  } : undefined;
  const jumps: boolean[] = [];
  let previous: Uint8Array | null = null;
  let ballFrameIndex = 0;
  // YOLO runs at 1280x1280 on the CPU here; half-rate still captures ball movement well and avoids
  // making a short clip spend several minutes in detector inference.
  const ballSampleStride = Math.max(2, Math.ceil((fps * duration) / 240));
  const adaptiveBallBudget = Math.min(24, Math.ceil(Math.min(duration, MAX_ANALYSIS_SECONDS) * fps * 0.05));
  let adaptiveBallSamples = 0;
  let lastBallSample = Number.NEGATIVE_INFINITY;
  const ballPlane = BALL_INPUT_SIZE * BALL_INPUT_SIZE;
  const ballInput = soccerDetector ? new Float32Array(ballPlane * 3) : null;
  // The clip's shared scan already measured the movement: reuse it unless the ball detector or marked subjects need
  // their own pictures.
  const fromScan = options.scan && !soccerDetector && !sportsDetector && !hasManualTargets && options.scan.motion.length ? options.scan : null;
  // About 180 detector frames per clip (0.3 s each on a laptop CPU); the camera fills in between them.
  const detectStride = Math.max(1, Math.ceil((fps * duration) / 180));
  const adaptiveSportsBudget = Math.min(32, Math.ceil(Math.min(duration, MAX_ANALYSIS_SECONDS) * fps * 0.08));
  let adaptiveSportsSamples = 0;
  let lastSportsSample = Number.NEGATIVE_INFINITY;
  const highActionAt = (index: number) => !jumps[index] && (actions[index] ?? []).reduce((sum, action) => sum + action.energy, 0) >= 1600;
  const stride = fromScan ? Math.max(1, Math.round(fromScan.fps / fps)) : 1;
  if (fromScan) {
    fps = fromScan.fps / stride;
    for (let index = 0; index < fromScan.motion.length; index += stride) {
      const motion = fromScan.motion[index];
      const abrupt = index > 0 && fromScan.motion.slice(Math.max(1, index - stride + 1), index + 1).some((step) => step.difference >= 48);
      jumps.push(abrupt);
      actions.push(index === 0 || abrupt ? [] : motion.actions);
    }
    options.onProgress?.(1);
  }
  const sceneCuts = fromScan ? fromScan.sceneCuts : await analyseFrames(sourcePath, start, duration, async (frame) => {
    const current = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
    if (!previous) {
      actions.push([]);
      jumps.push(false);
      previous = current;
      return;
    }
    const shift = estimateCameraShift(previous, current, rect);
    // A moderate residual often means a fast broadcast pan, not a cut. Keep tracking local player motion there;
    // only suppress the frame when the change is large enough to be a likely cut/flash.
    const abruptChange = shift.difference >= 48;
    jumps.push(abruptChange);
    actions.push(abruptChange ? [] : findMovingActions(previous, current, rect, shift.dx, shift.dy));
    previous = current;
  }, {
    width: MOTION_WIDTH,
    height: MOTION_HEIGHT,
    fps,
    pixelFormat: "gray",
    onProgress: options.onProgress,
    ...(soccerDetector ? {
      secondary: {
        width: BALL_INPUT_SIZE,
        height: BALL_INPUT_SIZE,
        pixelFormat: "rgb24" as const,
        onFrame: async (frame: Buffer) => {
          if (!ballInput || !soccerDetector) return;
          const index = ballFrameIndex++;
          const regular = index % ballSampleStride === 0;
          const adaptive = !regular && shouldSampleAdaptiveAction(index, highActionAt(index), lastBallSample, adaptiveBallSamples, adaptiveBallBudget);
          if (!regular && !adaptive) {
            ballObservations.push([]);
            return;
          }
          if (adaptive) adaptiveBallSamples += 1;
          lastBallSample = index;
          for (let index = 0; index < ballPlane; index += 1) {
            ballInput[index] = frame[index * 3] / 255;
            ballInput[ballPlane + index] = frame[index * 3 + 1] / 255;
            ballInput[ballPlane * 2 + index] = frame[index * 3 + 2] / 255;
          }
          const tensor = new ort.Tensor("float32", ballInput, [1, 3, BALL_INPUT_SIZE, BALL_INPUT_SIZE]);
          const output = await soccerDetector.run({ [soccerDetector.inputNames[0]]: tensor });
          ballObservations.push(decodeBallCandidates(output[soccerDetector.outputNames[0]]));
        },
      },
    } : sportsDetector && sportsFrame ? {
      secondary: {
        width: sportsFrame.width,
        height: sportsFrame.height,
        pixelFormat: "rgb24" as const,
        onFrame: async (frame: Buffer) => {
          const index = sportsFrameIndex++;
          const regular = index % detectStride === 0;
          const adaptive = !regular && shouldSampleAdaptiveAction(index, highActionAt(index), lastSportsSample, adaptiveSportsSamples, adaptiveSportsBudget);
          if (!regular && !adaptive) { ballObservations.push([]); peopleObservations.push(null); return; }
          if (adaptive) adaptiveSportsSamples += 1;
          lastSportsSample = index;
          const rgb = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
          const found = await detectSportsObjects(sportsDetector, rgb, sportsFrame, sportsBuffer);
          ballObservations.push(found.balls);
          peopleObservations.push(found.people);
          const gray = rgbToGrayBytes(rgb);
          scoreTiles?.add(gray);
          scoreFrames.push({ index, gray: halveGrayBytes(gray, sportsFrame.width, sportsFrame.height) });
        },
      },
    } : manualFrameStream ? { secondary: manualFrameStream } : {}),
  });

  const times = actions.map((_, index) => index / fps);
  const cuts: CutMarks = times.map(() => null);
  const halfInterval = 0.5 / fps;
  for (const cut of sceneCuts) {
    const index = times.findIndex((time) => time >= cut - halfInterval);
    if (index > 0) cuts[index] = cut;
  }
  jumps.forEach((jump, index) => {
    if (!jump || index === 0) return;
    const nearSceneCut = cuts.some((cut, cutIndex) => cut != null && Math.abs(cutIndex - index) <= 1);
    if (!nearSceneCut) cuts[index] = Math.max(0, times[index] - halfInterval);
  });

  const teamPlay = sportsProfile?.focus === "team";
  const rallyPlay = sportsProfile?.focus === "rally";
  const combatPlay = sportsProfile?.focus === "combat";
  const collisionPlay = sportsProfile?.focus === "collision";
  // Contact sports need a stable frame around both participants and their impact zone;
  // RUNIT in particular is a runner-versus-tackler collision, not a solo running race.
  const groupRadius = collisionPlay ? 0.3 : teamPlay ? 0.23 : combatPlay ? 0.25 : rallyPlay ? 0.17 : 0.14;
  const continuityRadius = collisionPlay ? 0.29 : teamPlay || combatPlay ? 0.25 : rallyPlay ? 0.19 : 0.16;
  const targetBlend = collisionPlay || combatPlay ? 0.72 : teamPlay ? 0.78 : rallyPlay ? 0.82 : 0.88;
  const minimumActionEnergy = sportsProfile ? 270 : 300;
  // Require a strong alternative to persist before changing action groups; cuts reset the identity immediately.
  // General action waits for a little more evidence before switching to a distant movement spike.
  // Sports and manually marked subjects keep the faster existing handoff because their target is clearer.
  const actionPlan = planActionTargetPath(actions, times, cuts, {
    groupRadius, continuityRadius, targetBlend, minimumEnergy: minimumActionEnergy, fps,
    handoffSeconds: sportsProfile || hasManualTargets ? 0.25 : 0.4,
  });
  const path = actionPlan.points;
  // Only the explicit action mode plus a confident soccer profile uses this ball handoff. It reuses the existing
  // sports detector samples and keeps the same portrait crop width, so other modes retain their current camera path.
  const actionSoccerShotFollow = !hasManualTargets && motionTarget === "action" && sportsProfile?.sport === "soccer"
    && sportsProfile.confidence >= 0.55 && Boolean(sportsDetector);
  const actionShotPlan = actionSoccerShotFollow
    ? planSoccerShotFollow(path, ballObservations, peopleObservations, actions, cuts, { fps, verticalScale: height / width, maximumLockSeconds: 5.8 })
    : null;
  // A goal in this clip (the caller found where): the ball is followed until it is in the net, whatever it takes (when it
  // goes out of sight the camera keeps leading it), and after that the camera goes to the celebration.
  const goalAt = !hasManualTargets && options.goalAt != null && Number.isFinite(options.goalAt) && options.goalAt > 0.5 && options.goalAt < duration - 0.5 ? options.goalAt : null;
  const ballModeGoalHandoff = motionTarget === "ball" ? BALL_MODE_GOAL_HANDOFF_SECONDS : GOAL_NET_SECONDS;
  const ballTrackOptions = {
    ...(goalAt != null ? { holdUntil: goalAt + ballModeGoalHandoff } : {}),
    ...(motionTarget === "ball" ? { soccerBallTracking: true, verticalScale: height / width } : {}),
  };
  const ballTrack = soccerDetector || (sportsDetector && motionTarget !== "action") ? applyBallTrack(path, ballObservations, cuts, ballTrackOptions) : { path, ballDetections: 0, soccerSegments: 0 };
  const ballFollowed = ballTrack.soccerSegments ? ballTrack.path : path;
  const goalFollow = goalAt != null && ballTrack.soccerSegments > 0;
  // The ball-only model cannot see players. In football mode, reuse the existing light player pass to identify
  // the player nearest the ball on its final approach and keep that player as the celebration target.
  const sparsePeople: Array<SportsObject[] | null> = [];
  const autoWideLimit = options.maxAutoFrameCoverage == null ? width : Math.floor(width * Math.min(0.7, Math.max(0.1, options.maxAutoFrameCoverage)) / 2) * 2;
  const footballWideCropWidth = Math.min(width - (width % 2), Math.round((cropWidth * 1.75) / 2) * 2, autoWideLimit);
  const automaticSoccerGoal = goalFollow && motionTarget === "auto" && sportsProfile?.sport === "soccer";
  if ((options.footballWide === true || automaticSoccerGoal) && !hasManualTargets && !sportsDetector && process.env.CLIPS_SPORTS_DETECTOR !== "false" && (options.footballWide === true ? footballWideCropWidth > cropWidth : true)) {
    const detector = await getSportsDetector().catch(() => null);
    if (detector) {
      const frameSize = sportsFrameSize(width, height);
      const buffer = new Float32Array(3 * SPORTS_INPUT * SPORTS_INPUT);
      sparsePeople.push(...actions.map(() => null));
      const peopleStart = options.footballWide ? 0 : Math.max(0, goalAt! - 3.2);
      const peopleEnd = options.footballWide ? duration : Math.min(duration, goalAt! + 5);
      let second = 0;
      await analyseFrames(sourcePath, start + peopleStart, peopleEnd - peopleStart, async (rgbFrame) => {
        const index = Math.min(actions.length - 1, Math.round((peopleStart + second) * fps));
        second += 1;
        const found = await detectSportsObjects(detector, new Uint8Array(rgbFrame.buffer, rgbFrame.byteOffset, rgbFrame.byteLength), frameSize, buffer);
        sparsePeople[index] = found.people;
      }, { width: frameSize.width, height: frameSize.height, fps: 1, pixelFormat: "rgb24" }).catch((error: unknown) => console.warn("Players pass for the football view failed; following the ball only", error instanceof Error ? error.message : String(error)));
    }
  }
  const celebrationPlayerFrames = sportsDetector ? peopleObservations : sparsePeople;
  const scorerPath = goalFollow && (options.footballWide === true || automaticSoccerGoal)
    ? trackGoalScorer(times, cuts, celebrationPlayerFrames, ballObservations.map((frame) => frame.map((ball) => ({
      ...ball,
      width: soccerDetector ? ball.width / BALL_INPUT_SIZE : ball.width,
      height: soccerDetector ? ball.height / BALL_INPUT_SIZE : ball.height,
    }))), goalAt!)
    : null;
  const automaticPath = goalFollow
    ? followCelebration(ballFollowed, path, goalAt!, scorerPath ?? undefined, ballModeGoalHandoff)
    : actionShotPlan?.shotCount ? actionShotPlan.path : ballFollowed;
  const manualTracks: ManualMotionTrack[] = [];
  const peopleCache: SegmentedPeopleCache = new Map();
  const reidCache: PersonReidEmbeddingCache = new Map();
  for (const target of manualTargets) {
    const tracked = await trackManualObjectWithVitTrack(manualFrames, target, fps, width, height, cuts, vitTrackSession, humanSegmentationSession, personReidSession, peopleCache, reidCache, manualTracks);
    manualTracks.push(tracked ?? trackManualMotionObject(manualFrames, target, fps, width, height, cuts));
  }
  const manualPoints = manualTracks.map((track, index) => ({
    points: fillMissingManualTrack(track.points, cuts, manualTargets[index].cx, fps),
    pointsY: fillMissingManualTrack(track.pointsY, cuts, manualTargets[index].cy, fps),
  }));
  const manualCenters = manualTracks.length
    ? combineManualTargetCenters(manualPoints.map((track) => track.points), manualTargets.map((target) => target.width))
    : null;
  const manualSplit = manualTargets.length > 1
    ? planManualSubjectSplit(manualTargets, manualPoints.map((track) => track.points), times, cuts, width, height, cropWidth, duration, manualPoints.map((track) => track.pointsY))
    : null;
  const manualTrackedSamples = manualTracks.reduce((sum, track) => sum + track.samples, 0);
  const manualTrackedTargets = manualTracks.filter((track) => track.samples > 1).length;
  const trackingPath = manualCenters
    ? automaticPath.map((point, index) => ({ ...point, cx: manualCenters[index] ?? point.cx }))
    : addMotionLeadRoom(automaticPath, cuts, cropWidth, width, sportsProfile ? { maxLeadCropFraction: 0.34, lookaheadSeconds: 0.48 } : undefined);
  // The players of the play stay whole in the shot (not cut in half); when they cannot fit, the shot opens up.
  const cropFraction = cropWidth / width;
  const groupTooWide: boolean[] = [];
  const peopleNear = (index: number) => {
    for (let offset = 0; offset <= detectStride; offset += 1) {
      for (const at of [index - offset, index + offset]) {
        if (at < 0 || at >= peopleObservations.length) continue;
        // Never across a camera cut: the players of another shot are elsewhere.
        const from = Math.min(at, index);
        const to = Math.max(at, index);
        if (cuts.slice(from + 1, to + 1).some((cut) => cut != null)) continue;
        const people = peopleObservations[at];
        if (people) return people;
      }
    }
    return null;
  };
  const framedPath = sportsDetector ? trackingPath.map((point, index) => {
    if ((actionShotPlan?.weights[index] ?? 0) >= 0.45) { groupTooWide.push(false); return point; }
    const people = peopleNear(index);
    if (!people?.length) { groupTooWide.push(false); return point; }
    const fit = fitPlayersInCrop(point.cx, people, cropFraction);
    groupTooWide.push(!fit.fits && people.length >= 2);
    return { ...point, cx: fit.cx };
  }) : trackingPath;
  // Smooth small detector fluctuations, then pan promptly enough to keep fast action inside a portrait frame.
  const smoothedPath = smoothMotionPath(framedPath, cuts, hasManualTargets || sportsProfile ? 1 : 2);
  const ballConfirmed = ballTrack.soccerSegments > 0;
  // Fast plays and a lost ball open the shot (a wider picture over a blurred background) until the play calms down.
  const wideCropWidth = Math.min(width - (width % 2), Math.round((cropWidth * 1.75) / 2) * 2, autoWideLimit);
  const actionLostSpans = hasManualTargets ? [] : actionUncertaintySpans(actionPlan.uncertain, times, cuts, duration);
  const plannedWideSpans = hasManualTargets || wideCropWidth <= cropWidth || process.env.CLIPS_FAST_PLAY_WIDE === "false"
    ? []
    : planWideSpans(smoothedPath, cuts, duration, { speed: ballConfirmed ? 0.3 : 0.22, extra: [...("lostSpans" in ballTrack ? ballTrack.lostSpans : []), ...flagsToSpans(groupTooWide, times, 1, duration), ...actionLostSpans] });
  const wideSpans = actionShotPlan?.shotCount
    ? plannedWideSpans.flatMap((span) => {
      let pieces = [span];
      for (const shot of actionShotPlan.shots) {
        pieces = pieces.flatMap((piece) => piece.end <= shot.start || piece.start >= shot.end
          ? [piece]
          : [
            ...(piece.start < shot.start ? [{ start: piece.start, end: shot.start }] : []),
            ...(piece.end > shot.end ? [{ start: shot.end, end: piece.end }] : []),
          ]);
      }
      return pieces.filter((piece) => piece.end - piece.start >= 1.5);
    })
    : plannedWideSpans;
  const wide = wideSpans.length ? {
    expression: cropExpression(planCrop(medianSmooth(smoothMotionPath(framedPath, cuts, 3), cuts), width, wideCropWidth, duration, cuts, { deadZoneFraction: 0.14, panSeconds: 0.9, responsive: "smooth" })),
    cropWidth: wideCropWidth,
    shots: wideSpans,
  } : null;
  // The broadcast scoreboard: shown in the vertical clip while it is on screen; the moments it hides are replays.
  let scoreboardArea: { rect: ScoreboardRect; spans: Array<{ start: number; end: number }> } | null = null;
  let replays: Array<{ start: number; end: number }> = [];
  if (scoreTiles && sportsFrame && scoreFrames.length >= 8 && process.env.CLIPS_SCOREBOARD !== "false") {
    const rect = findScoreboard(scoreTiles);
    if (rect) {
      const signatures = scoreFrames.map((frame) => scoreboardSignature(frame.gray, sportsFrame.width / 2, sportsFrame.height / 2, rect));
      const typical = typicalSignature(signatures);
      const present = typical ? scoreboardPresence(signatures, typical) : [];
      const sampleTimes = scoreFrames.map((frame) => frame.index / fps);
      if (present.filter(Boolean).length >= present.length * 0.4) {
        const step = detectStride / fps;
        scoreboardArea = { rect, spans: flagsToSpans(present, sampleTimes, 1, duration).map((span) => ({ start: Math.max(0, span.start - step / 2), end: Math.min(duration, span.end + step / 2) })) };
        replays = replaySpans(present, sampleTimes);
      }
    }
  }
  const objective = describeSportsObjective(sportsProfile, {
    targetMode: motionTarget,
    manualTargets: manualTargets.length,
    soccerBallConfirmed: ballConfirmed || Boolean(actionShotPlan?.shotCount),
  });
  // Marked subjects stay reliably framed, a confirmed ball gets a quick correction, and team/collision
  // sports keep enough room to read the play without chasing every motion spike. General action uses a
  // slower, steadier pan.
  let camera: { deadZoneFraction: number; panSeconds: number };
  if (hasManualTargets) camera = { deadZoneFraction: 0.08, panSeconds: 0.46 };
  else if (ballConfirmed) camera = { deadZoneFraction: 0.06, panSeconds: 0.42 };
  else if (collisionPlay) camera = { deadZoneFraction: 0.11, panSeconds: 0.62 };
  else if (teamPlay || combatPlay) camera = { deadZoneFraction: 0.1, panSeconds: 0.56 };
  else if (rallyPlay) camera = { deadZoneFraction: 0.08, panSeconds: 0.46 };
  else if (sportsProfile) camera = { deadZoneFraction: 0.08, panSeconds: 0.48 };
  else camera = { deadZoneFraction: 0.12, panSeconds: 0.68 };
  // Sports and action with no subject marked by hand: the calm camera (lib/video/framing/calm-camera). The classic one
  // re-aimed at every sample and made the picture shake (about 280 moves a minute in football).
  const actionStyle = CAMERA_STYLES.action;
  let keys = hasManualTargets
    ? planCrop(medianSmooth(smoothedPath, cuts), width, cropWidth, duration, cuts, { ...camera, responsive: true })
    : planCrop(calmPath(framedPath, cuts, actionStyle), width, cropWidth, duration, cuts, { deadZoneFraction: actionStyle.deadZone, panSeconds: actionStyle.panSeconds, responsive: "smooth" });
  if (actionShotPlan?.shotCount) {
    // The ordinary action camera stays calm. Inside a detected shot only, use a faster fixed-width pan so the ball
    // can cross the portrait crop in time; the close-in/out weights blend back to the original calm path.
    const shotKeys = planCrop(actionShotPlan.path, width, cropWidth, duration, cuts, { deadZoneFraction: 0.035, panSeconds: 0.34, responsive: true });
    keys = blendShotCropKeys(keys, shotKeys, actionShotPlan.path, actionShotPlan.weights);
  }
  // "Balón de fútbol" chosen by hand: the wide view (a nearly square crop over a blurred background) is the base of the
  // whole clip and never changes: no jumps to the whole picture. The camera is steady and aims at the ball, the player
  // who carries it (the players near it stay whole) and, after a goal, the likely scorer or the celebrating group.
  const peopleAround = (index: number) => {
    const direct = sportsDetector ? peopleNear(index) : null;
    if (direct || !sparsePeople.length) return direct;
    const radius = Math.max(1, Math.round(fps * 0.6));
    for (let offset = 0; offset <= radius; offset += 1) {
      for (const at of [index - offset, index + offset]) {
        if (at < 0 || at >= sparsePeople.length) continue;
        const from = Math.min(at, index);
        const to = Math.max(at, index);
        if (cuts.slice(from + 1, to + 1).some((cut) => cut != null)) continue;
        if (sparsePeople[at]) return sparsePeople[at];
      }
    }
    return null;
  };
  const wideBase = options.footballWide === true && !hasManualTargets && wideCropWidth > cropWidth ? (() => {
    const wideFraction = wideCropWidth / width;
    // Is the ball in sight around this sample (a second either way, never across a camera cut)?
    const window = Math.max(1, Math.round(fps));
    const ballNear = (index: number) => {
      for (let offset = 0; offset <= window; offset += 1) {
        for (const at of [index - offset, index + offset]) {
          if (at < 0 || at >= ballObservations.length) continue;
          const from = Math.min(at, index);
          const to = Math.max(at, index);
          if (cuts.slice(from + 1, to + 1).some((cut) => cut != null)) continue;
          if (ballObservations[at]?.length) return true;
        }
      }
      return false;
    };
    let groupSamples = 0;
    const widePath = sportsDetector || sparsePeople.length ? trackingPath.map((point, index) => {
      const people = peopleAround(index);
      let cx = point.cx;
      const beforeGoal = goalFollow && point.t <= goalAt! + ballModeGoalHandoff;
      const afterGoal = goalFollow && point.t > goalAt! + ballModeGoalHandoff + CELEBRATION_BLEND_SECONDS;
      const scorerTracked = goalFollow && point.t > goalAt! + ballModeGoalHandoff && scorerPath?.[index] != null;
      // Until the goal the ball leads; after it, keep the identified scorer instead of recentering on the whole group.
      if (people?.length && !scorerTracked && (afterGoal || (!beforeGoal && !ballNear(index)))) {
        const group = densestPeopleGroup(people);
        if (group && (group.count >= 2 || group.tallest >= 0.2)) { cx = cx * (afterGoal ? 0.25 : 0.35) + group.cx * (afterGoal ? 0.75 : 0.65); groupSamples += 1; }
      }
      return people?.length ? { ...point, cx: fitPlayersInCrop(cx, people, wideFraction).cx } : { ...point, cx };
    }) : trackingPath;
    const style = CAMERA_STYLES.football;
    const wideKeys = planCrop(calmPath(widePath, cuts, style), width, wideCropWidth, duration, cuts, { deadZoneFraction: style.deadZone, panSeconds: style.panSeconds, responsive: "smooth" });
    return { keys: wideKeys, expression: cropExpression(wideKeys), groupSamples };
  })() : null;
  return {
    expression: wideBase ? wideBase.expression : cropExpression(keys), sourceWidth: width, cropWidth: wideBase ? wideCropWidth : cropWidth, height, keys: wideBase ? wideBase.keys : keys, keyframes: wideBase ? wideBase.keys.length : keys.length, samples: actions.length, cuts: cuts.filter((cut) => cut != null).length,
    ...(wideBase ? { wideBase: true, fullShots: [], footballGroupSamples: wideBase.groupSamples } : {}),
    ...(goalFollow ? { goalFollow: { at: goalAt! } } : {}),
    ...(hasManualTargets ? {} : { actionConfidence: actionPlan.confidence.reduce((sum, value) => sum + value, 0) / Math.max(1, actionPlan.confidence.length), targetSwitches: actionPlan.switches }),
    ...(hasManualTargets ? {} : { calmCamera: true }),
    sport: sportsProfile?.sport ?? null,
    objective,
    ballDetections: actionShotPlan?.shotCount ? actionShotPlan.ballDetections : ballTrack.ballDetections,
    soccerSegments: actionShotPlan?.shotCount ? actionShotPlan.shotCount : ballTrack.soccerSegments,
    ...(hasManualTargets ? { manualTrackedSamples, manualTrackedTargets } : {}),
    split: manualSplit,
    wide: wideBase ? null : wide,
    ...(sportsDetector ? { playersDetected: peopleObservations.filter((people) => people?.length).length, scoreboardArea, replays } : {}),
  };
}

/** A few frames' colours (grass, wooden court…) to tell the kind of sport from the picture. */
async function sampleSceneColors(sourcePath: string, start: number, duration: number) {
  const frames: Uint8Array[] = [];
  for (let index = 0; index < 5; index += 1) {
    const frame = await grabFrame(sourcePath, start + duration * ((index + 0.5) / 5), { width: 192, height: 108 }).catch(() => null);
    if (frame) frames.push(frame);
  }
  return measureSceneColors(frames);
}

function rgbToGrayBytes(rgb: Uint8Array) {
  const gray = new Uint8Array(rgb.length / 3);
  for (let index = 0; index < gray.length; index += 1) gray[index] = (rgb[index * 3] * 77 + rgb[index * 3 + 1] * 150 + rgb[index * 3 + 2] * 29) >> 8;
  return gray;
}

/** Half-size grey copy (2×2 average). */
function halveGrayBytes(gray: Uint8Array, width: number, height: number) {
  const halfWidth = Math.floor(width / 2);
  const halfHeight = Math.floor(height / 2);
  const out = new Uint8Array(halfWidth * halfHeight);
  for (let y = 0; y < halfHeight; y += 1) for (let x = 0; x < halfWidth; x += 1) {
    const at = y * 2 * width + x * 2;
    out[y * halfWidth + x] = (gray[at] + gray[at + 1] + gray[at + width] + gray[at + width + 1] + 2) >> 2;
  }
  return out;
}
