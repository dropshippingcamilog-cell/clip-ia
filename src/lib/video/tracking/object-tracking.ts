// Tracking of a manually marked object by matching its texture and feature points; soccer ball detection.

import * as ort from "onnxruntime-node";
import type { CutMarks } from "@/lib/video/reframe";
import type { SportsObject } from "./sports-detector";

export const MOTION_WIDTH = 160;
export const MOTION_HEIGHT = 120;
export const VIT_TRACK_WIDTH = 320;
export const VIT_TRACK_HEIGHT = 180;
export const MOTION_TILE = 8;

export type MotionRect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
/** cy: height of the movement in the picture (0 top … 1 bottom), used to tell game action from overlays. */
export type MotionAction = { cx: number; energy: number; cy?: number };
export type BallCandidate = { cx: number; cy: number; width: number; height: number; confidence: number };
export type ManualMotionTarget = { t: number; cx: number; cy: number; width: number; height: number };

export const BALL_INPUT_SIZE = 1280;
const BALL_SCORE_THRESHOLD = 0.1;

/** Decode the published single-class YOLOv9 ONNX output and suppress duplicate boxes. */
export function decodeBallCandidates(output: ort.Tensor) {
  if (output.dims.length !== 3 || output.dims[0] !== 1 || output.dims[1] !== 5) return [];
  const anchors = output.dims[2];
  const data = output.data as Float32Array;
  const candidates: BallCandidate[] = [];
  for (let index = 0; index < anchors; index += 1) {
    const confidence = data[anchors * 4 + index];
    if (confidence < BALL_SCORE_THRESHOLD) continue;
    const cx = data[index];
    const cy = data[anchors + index];
    const width = data[anchors * 2 + index];
    const height = data[anchors * 3 + index];
    // Ignore malformed output and giant false positives; real soccer balls are small even in close play.
    if (![cx, cy, width, height, confidence].every(Number.isFinite) || width < 1 || height < 1 || width > 320 || height > 320) continue;
    candidates.push({ cx: cx / BALL_INPUT_SIZE, cy: cy / BALL_INPUT_SIZE, width, height, confidence });
  }
  candidates.sort((a, b) => b.confidence - a.confidence);
  const kept: BallCandidate[] = [];
  for (const candidate of candidates) {
    const overlaps = kept.some((other) => {
      const left = Math.max(candidate.cx * BALL_INPUT_SIZE - candidate.width / 2, other.cx * BALL_INPUT_SIZE - other.width / 2);
      const top = Math.max(candidate.cy * BALL_INPUT_SIZE - candidate.height / 2, other.cy * BALL_INPUT_SIZE - other.height / 2);
      const right = Math.min(candidate.cx * BALL_INPUT_SIZE + candidate.width / 2, other.cx * BALL_INPUT_SIZE + other.width / 2);
      const bottom = Math.min(candidate.cy * BALL_INPUT_SIZE + candidate.height / 2, other.cy * BALL_INPUT_SIZE + other.height / 2);
      const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
      const union = candidate.width * candidate.height + other.width * other.height - intersection;
      return union > 0 && intersection / union > 0.4;
    });
    if (!overlaps) kept.push(candidate);
    if (kept.length === 8) break;
  }
  return kept;
}

/**
 * Use detections only after a ball is confirmed more than once in the same camera shot. Between detections,
 * interpolate the trajectory; on long gaps, ease back to the generic action track instead of freezing the crop.
 */
export function applyBallTrack(
  basePath: Array<{ t: number; cx: number }>,
  observations: BallCandidate[][],
  cuts: CutMarks,
  /** Until this second (a goal is coming) the camera keeps leading the ball when it goes out of sight, instead of handing over to the generic action track. */
  options: { holdUntil?: number; soccerBallTracking?: boolean; verticalScale?: number } = {},
) {
  const path = basePath.map((sample) => ({ ...sample }));
  let ballDetections = 0;
  let soccerSegments = 0;
  let segmentStart = 0;
  // Moments the ball is out of sight (between detections, or after the last one): the shot opens up there.
  const lostSpans: Array<{ start: number; end: number }> = [];

  const applySegment = (start: number, end: number) => {
    const selected: Array<{ index: number; t: number; cx: number; cy: number; vx: number; vy: number; confidence: number }> = [];
    let last: { t: number; cx: number; cy: number; vx: number; vy: number; confidence: number } | null = null;
    const soccerBallTracking = options.soccerBallTracking === true;
    const verticalScale = Number.isFinite(options.verticalScale) ? Math.max(0.1, Math.min(2, options.verticalScale!)) : 1;
    const distance = (a: Pick<BallCandidate, "cx" | "cy">, b: Pick<BallCandidate, "cx" | "cy">) => Math.hypot(a.cx - b.cx, (a.cy - b.cy) * verticalScale);
    // When the current detection jumps away from the predicted path, require a short, coherent continuation
    // before treating it as the ball. This uses already collected detections and does not run another model.
    const hasContinuation = (candidate: BallCandidate, candidateIndex: number): boolean => {
      const candidateTime = basePath[candidateIndex].t;
      const confirmations: Array<{ index: number; t: number; candidate: BallCandidate }> = [];
      for (let futureIndex = candidateIndex + 1; futureIndex <= end; futureIndex += 1) {
        const elapsed = basePath[futureIndex].t - candidateTime;
        if (elapsed > 1.2) break;
        for (const future of observations[futureIndex] ?? []) {
          if (distance(candidate, future) <= Math.min(0.32, 0.06 + elapsed * 1.05)) {
            confirmations.push({ index: futureIndex, t: basePath[futureIndex].t, candidate: future });
            break;
          }
        }
      }
      if (confirmations.length < 2 || confirmations[confirmations.length - 1].t - confirmations[0].t < 0.15) return false;
      const first = confirmations[0];
      const lastConfirmation = confirmations[confirmations.length - 1];
      const continuedMovement = distance(first.candidate, lastConfirmation.candidate) >= 0.018;
      return continuedMovement;
    };
    for (let index = start; index <= end; index += 1) {
      const candidates = observations[index] ?? [];
      if (!candidates.length) continue;
      let chosen: BallCandidate | undefined;
      if (soccerBallTracking) {
        const elapsedSinceLast = last ? basePath[index].t - last.t : 0;
        const prediction: { cx: number; cy: number } | null = last && elapsedSinceLast <= 2.2
          ? {
              cx: Math.max(0, Math.min(1, last.cx + last.vx * elapsedSinceLast)),
              cy: Math.max(0, Math.min(1, last.cy + last.vy * elapsedSinceLast)),
            }
          : null;
        const gate = prediction ? Math.min(0.72, 0.12 + elapsedSinceLast * 0.85) : Number.POSITIVE_INFINITY;
        const initialContinuations = prediction ? [] : candidates.filter((candidate) => hasContinuation(candidate, index));
        const ranked: Array<{ candidate: BallCandidate; distance: number }> = candidates
          .filter((candidate) => Number.isFinite(candidate.cx) && Number.isFinite(candidate.cy) && Number.isFinite(candidate.confidence))
          .filter((candidate) => initialContinuations.length === 0 || initialContinuations.includes(candidate))
          .map((candidate) => ({ candidate, distance: prediction ? distance(candidate, prediction) : 0 }))
          .filter(({ candidate, distance: candidateDistance }) => {
            if (prediction && candidateDistance > gate) {
              return candidate.confidence >= 0.55 && hasContinuation(candidate, index);
            }
            return true;
          })
          .sort((a, b) => (b.candidate.confidence - b.distance * 0.72) - (a.candidate.confidence - a.distance * 0.72));
        chosen = ranked[0]?.candidate;
      } else {
        chosen = candidates[0];
        if (last && basePath[index].t - last.t <= 1.5) {
          const delta = Math.max(0.001, basePath[index].t - last.t);
          const predicted = Math.max(0, Math.min(1, last.cx + last.vx * delta));
          const maxJump = Math.min(0.72, 0.16 + delta * 0.95);
          const near = candidates.filter((candidate) => Math.abs(candidate.cx - predicted) <= maxJump);
          if (near.length) {
            near.sort((a, b) => (b.confidence - Math.abs(b.cx - predicted) * 0.35) - (a.confidence - Math.abs(a.cx - predicted) * 0.35));
            chosen = near[0];
          } else if (chosen.confidence < 0.32) {
            // Weak detections far from the predicted path are usually the field markings or audience.
            continue;
          }
        }
      }
      if (!chosen) continue;
      const time = basePath[index].t;
      const delta = last ? Math.max(0.001, time - last.t) : 0.001;
      const velocity = last ? Math.max(-1.5, Math.min(1.5, (chosen.cx - last.cx) / delta)) : 0;
      const verticalVelocity = last ? Math.max(-1.5, Math.min(1.5, (chosen.cy - last.cy) / delta)) : 0;
      const point: { index: number; t: number; cx: number; cy: number; vx: number; vy: number; confidence: number } = {
        index, t: time, cx: chosen.cx, cy: chosen.cy,
        vx: last ? last.vx * 0.35 + velocity * 0.65 : 0,
        vy: last ? last.vy * 0.35 + verticalVelocity * 0.65 : 0,
        confidence: chosen.confidence,
      };
      selected.push(point);
      last = point;
    }

    if (selected.length < 2 || selected[selected.length - 1].t - selected[0].t < 0.25) return;
    soccerSegments += 1;
    ballDetections += selected.length;
    const first = selected[0];
    const final = selected[selected.length - 1];
    for (let index = 1; index < selected.length; index += 1) {
      if (selected[index].t - selected[index - 1].t > 0.8) lostSpans.push({ start: selected[index - 1].t + 0.3, end: selected[index].t - 0.1 });
    }
    if (basePath[end].t - final.t > 0.8) lostSpans.push({ start: final.t + 0.4, end: basePath[end].t });
    let right = 0;
    for (let index = first.index; index <= end; index += 1) {
      if (index > final.index) {
        const gap = basePath[index].t - final.t;
        // The ball keeps its course for a moment and slows down (it rolls, it is controlled), then the generic
        // action track takes over: the camera keeps leading the play instead of freezing where the ball vanished.
        const decay = soccerBallTracking ? 0.72 : 0.55;
        const predicted = Math.max(0, Math.min(1, final.cx + final.vx * decay * (1 - Math.exp(-gap / decay))));
        const fallbackWeight = basePath[index].t <= (options.holdUntil ?? -1) ? 0 : Math.min(1, Math.max(0, (gap - (soccerBallTracking ? 1.25 : 0.9)) / (soccerBallTracking ? 1.8 : 1.6)));
        path[index].cx = predicted * (1 - fallbackWeight) + basePath[index].cx * fallbackWeight;
        continue;
      }
      while (right < selected.length - 1 && selected[right + 1].index < index) right += 1;
      const a = selected[right];
      const b = selected[Math.min(selected.length - 1, right + 1)];
      const ratio = b.index === a.index ? 0 : (basePath[index].t - a.t) / Math.max(0.001, b.t - a.t);
      const interpolated = a.cx + (b.cx - a.cx) * Math.max(0, Math.min(1, ratio));
      path[index].cx = Math.max(0, Math.min(1, interpolated * 0.88 + basePath[index].cx * 0.12));
    }
  };

  for (let index = 1; index < basePath.length; index += 1) {
    if (cuts[index] == null) continue;
    applySegment(segmentStart, index - 1);
    segmentStart = index;
  }
  applySegment(segmentStart, basePath.length - 1);
  return { path, ballDetections, soccerSegments, lostSpans };
}

type TimedPlayer = { index: number; t: number; person: SportsObject };
type PlayerTrack = { samples: TimedPlayer[] };

function sameShot(cuts: CutMarks, first: number, second: number) {
  const from = Math.min(first, second);
  const to = Math.max(first, second);
  return !cuts.slice(from + 1, to + 1).some((cut) => cut != null);
}

function playerDistance(a: SportsObject, b: SportsObject) {
  return Math.hypot(a.cx - b.cx, a.cy - b.cy);
}

function ballToPlayerDistance(ball: SportsObject, player: SportsObject) {
  const dx = Math.max(0, Math.abs(ball.cx - player.cx) - (ball.width + player.width) / 2);
  const dy = Math.max(0, Math.abs(ball.cy - player.cy) - (ball.height + player.height) / 2);
  return Math.hypot(dx, dy);
}

/**
 * Picks the player most plausibly involved in the goal from the ball's last approach, then follows that same
 * detection track through the first seconds of celebration. Sparse or ambiguous detections return null so the
 * caller can keep its normal action/group framing.
 */
export function trackGoalScorer(
  times: number[],
  cuts: CutMarks,
  playerFrames: Array<SportsObject[] | null>,
  ballFrames: SportsObject[][],
  goalAt: number,
) {
  const tracks: PlayerTrack[] = [];
  for (let index = 0; index < times.length; index += 1) {
    if (times[index] < goalAt - 2.8 || times[index] > goalAt + 4.8) continue;
    const detected = playerFrames[index];
    if (!detected?.length) continue;
    const people = detected.filter((person) => person.confidence >= 0.35 && person.height >= 0.045 && person.cy + person.height / 2 >= 0.3);
    const pairs: Array<{ track: PlayerTrack; personIndex: number; cost: number }> = [];
    for (const track of tracks) {
      const previous = track.samples[track.samples.length - 1];
      const elapsed = times[index] - previous.t;
      if (elapsed <= 0 || elapsed > 1.8 || !sameShot(cuts, previous.index, index)) continue;
      const before = track.samples[track.samples.length - 2];
      const priorElapsed = before ? previous.t - before.t : 0;
      const predict = (current: number, prior: number | undefined) => {
        if (prior === undefined || priorElapsed <= 0) return current;
        const speed = Math.max(-0.3, Math.min(0.3, (current - prior) / priorElapsed));
        return current + speed * Math.min(elapsed, 1) * 0.35;
      };
      const predicted = { cx: predict(previous.person.cx, before?.person.cx), cy: predict(previous.person.cy, before?.person.cy) };
      const maxDistance = Math.min(0.42, 0.09 + elapsed * 0.18);
      people.forEach((person, personIndex) => {
        const distance = Math.hypot(person.cx - predicted.cx, person.cy - predicted.cy);
        if (distance > maxDistance) return;
        const scaleChange = Math.abs(Math.log((person.height + 0.02) / (previous.person.height + 0.02)));
        pairs.push({ track, personIndex, cost: distance + Math.min(0.08, scaleChange * 0.025) });
      });
    }
    pairs.sort((a, b) => a.cost - b.cost);
    const usedTracks = new Set<PlayerTrack>();
    const usedPeople = new Set<number>();
    for (const pair of pairs) {
      if (usedTracks.has(pair.track) || usedPeople.has(pair.personIndex)) continue;
      pair.track.samples.push({ index, t: times[index], person: people[pair.personIndex] });
      usedTracks.add(pair.track);
      usedPeople.add(pair.personIndex);
    }
    people.forEach((person, personIndex) => {
      if (!usedPeople.has(personIndex)) tracks.push({ samples: [{ index, t: times[index], person }] });
    });
  }

  const contactScore = (sample: TimedPlayer) => {
    let best = Number.POSITIVE_INFINITY;
    // Ball inference is denser than the player pass. Search only nearby samples in this shot.
    for (let index = Math.max(0, sample.index - 4); index <= Math.min(ballFrames.length - 1, sample.index + 4); index += 1) {
      const timeGap = Math.abs(times[index] - sample.t);
      if (timeGap > 0.6 || !sameShot(cuts, sample.index, index)) continue;
      for (const ball of ballFrames[index] ?? []) {
        const distance = ballToPlayerDistance(ball, sample.person) + timeGap * 0.04 - ball.confidence * 0.01;
        best = Math.min(best, distance);
      }
    }
    return best;
  };

  let selected: PlayerTrack | null = null;
  let selectedScore = Number.POSITIVE_INFINITY;
  for (const track of tracks) {
    const approach = track.samples.filter((sample) => sample.t >= goalAt - 2.5 && sample.t <= goalAt + 0.1);
    const celebration = track.samples.filter((sample) => sample.t >= goalAt + 0.1 && sample.t <= goalAt + 4.5);
    if (!approach.length || !celebration.length) continue;
    const contact = Math.min(...approach.map(contactScore));
    if (!Number.isFinite(contact) || contact > 0.24) continue;
    const firstContact = contactScore(approach[0]);
    const finalContact = contactScore(approach[approach.length - 1]);
    const closingIn = Number.isFinite(firstContact) && Number.isFinite(finalContact) ? Math.max(0, firstContact - finalContact) : 0;
    const first = approach[approach.length - 1].person;
    const last = celebration[celebration.length - 1].person;
    const movement = playerDistance(first, last);
    const tallest = Math.max(...approach.map((sample) => sample.person.height));
    const score = contact + (celebration.length < 2 ? 0.025 : 0) + (movement < 0.025 ? 0.035 : 0)
      - Math.min(0.035, closingIn * 0.4) - Math.min(0.02, tallest * 0.04);
    if (score < selectedScore) {
      selected = track;
      selectedScore = score;
    }
  }

  if (!selected) return times.map(() => null);
  const samples = selected.samples;
  return times.map((t) => {
    if (t < goalAt - 0.4) return null;
    let left: TimedPlayer | undefined;
    let right: TimedPlayer | undefined;
    for (const sample of samples) {
      if (sample.t <= t) left = sample;
      else { right = sample; break; }
    }
    if (left && right && right.t - left.t <= 1.8) {
      const fraction = (t - left.t) / Math.max(0.001, right.t - left.t);
      return { t, cx: left.person.cx + (right.person.cx - left.person.cx) * fraction };
    }
    if (left && t - left.t <= 0.85) return { t, cx: left.person.cx };
    if (right && right.t - t <= 0.55) return { t, cx: right.person.cx };
    return null;
  });
}

export function contentRect(sourceWidth: number, sourceHeight: number, frameWidth: number, frameHeight: number): MotionRect {
  const scale = Math.min(frameWidth / sourceWidth, frameHeight / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  const left = (frameWidth - width) / 2;
  const top = (frameHeight - height) / 2;
  return { left, top, right: left + width, bottom: top + height, width, height };
}

export function motionContentRect(sourceWidth: number, sourceHeight: number): MotionRect {
  return contentRect(sourceWidth, sourceHeight, MOTION_WIDTH, MOTION_HEIGHT);
}

type MotionPatch = { width: number; height: number; channels: number; pixels: Uint8Array };

function copyMotionPatch(frame: Uint8Array, left: number, top: number, width: number, height: number, channels: number, scaleX = 1, scaleY = 1): MotionPatch {
  const pixels = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(Math.round(height * scaleY) - 1, Math.round(y * scaleY));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(Math.round(width * scaleX) - 1, Math.round(x * scaleX));
      const from = ((top + sourceY) * MOTION_WIDTH + left + sourceX) * channels;
      const to = (y * width + x) * channels;
      for (let channel = 0; channel < channels; channel += 1) pixels[to + channel] = frame[from + channel];
    }
  }
  return { width, height, channels, pixels };
}

/** Match color and spatial texture while allowing the selected object to change size. */
function motionPatchError(frame: Uint8Array, template: MotionPatch, left: number, top: number, scaleX = 1, scaleY = 1) {
  const sampleStep = Math.max(2, Math.floor(Math.min(template.width, template.height) / 8));
  const templateSums = Array.from({ length: template.channels }, () => 0);
  const currentSums = Array.from({ length: template.channels }, () => 0);
  let sampleCount = 0;
  for (let y = 0; y < template.height; y += sampleStep) {
    for (let x = 0; x < template.width; x += sampleStep) {
      const templateAt = (y * template.width + x) * template.channels;
      const sourceY = Math.min(Math.round(template.height * scaleY) - 1, Math.round(y * scaleY));
      const sourceX = Math.min(Math.round(template.width * scaleX) - 1, Math.round(x * scaleX));
      const currentAt = ((top + sourceY) * MOTION_WIDTH + left + sourceX) * template.channels;
      for (let channel = 0; channel < template.channels; channel += 1) {
        templateSums[channel] += template.pixels[templateAt + channel];
        currentSums[channel] += frame[currentAt + channel];
      }
      sampleCount += 1;
    }
  }
  const templateMeans = templateSums.map((sum) => sum / sampleCount);
  const currentMeans = currentSums.map((sum) => sum / sampleCount);
  let error = 0;
  let colorDifference = 0;
  for (let channel = 0; channel < template.channels; channel += 1) colorDifference += Math.abs(templateMeans[channel] - currentMeans[channel]);
  for (let y = 0; y < template.height; y += sampleStep) {
    for (let x = 0; x < template.width; x += sampleStep) {
      const templateAt = (y * template.width + x) * template.channels;
      const sourceY = Math.min(Math.round(template.height * scaleY) - 1, Math.round(y * scaleY));
      const sourceX = Math.min(Math.round(template.width * scaleX) - 1, Math.round(x * scaleX));
      const currentAt = ((top + sourceY) * MOTION_WIDTH + left + sourceX) * template.channels;
      for (let channel = 0; channel < template.channels; channel += 1) {
        const original = template.pixels[templateAt + channel] - templateMeans[channel];
        const current = frame[currentAt + channel] - currentMeans[channel];
        error += Math.abs(original - current);
      }
    }
  }
  return error / (sampleCount * template.channels) + (colorDifference / template.channels) * 0.75;
}

type MotionFeature = { x: number; y: number; vx: number; vy: number; patch: Uint8Array };

function motionGrayFrame(frame: Uint8Array, channels: number) {
  if (channels === 1) return frame;
  const gray = new Uint8Array(MOTION_WIDTH * MOTION_HEIGHT);
  for (let index = 0; index < gray.length; index += 1) gray[index] = (frame[index * 3] * 77 + frame[index * 3 + 1] * 150 + frame[index * 3 + 2] * 29) >> 8;
  return gray;
}

function motionFeaturePatch(frame: Uint8Array, x: number, y: number, radius: number) {
  const size = radius * 2 + 1;
  const patch = new Uint8Array(size * size);
  for (let py = -radius; py <= radius; py += 1) {
    for (let px = -radius; px <= radius; px += 1) patch[(py + radius) * size + px + radius] = frame[(y + py) * MOTION_WIDTH + x + px];
  }
  return patch;
}

function motionCornerScore(frame: Uint8Array, x: number, y: number) {
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let py = -2; py <= 2; py += 1) {
    for (let px = -2; px <= 2; px += 1) {
      const at = (y + py) * MOTION_WIDTH + x + px;
      const gx = frame[at + 1] - frame[at - 1];
      const gy = frame[at + MOTION_WIDTH] - frame[at - MOTION_WIDTH];
      xx += gx * gx;
      yy += gy * gy;
      xy += gx * gy;
    }
  }
  return (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2;
}

/** Seed feature points strictly inside the marked box so nearby walls and props cannot dominate tracking. */
function seedMotionFeatures(frame: Uint8Array, left: number, top: number, width: number, height: number): MotionFeature[] {
  const gray = motionGrayFrame(frame, frame.length / (MOTION_WIDTH * MOTION_HEIGHT));
  const radius = 2;
  const candidates: Array<{ x: number; y: number; score: number }> = [];
  const fromX = Math.max(radius + 1, left + 1);
  const toX = Math.min(MOTION_WIDTH - radius - 2, left + width - 2);
  const fromY = Math.max(radius + 1, top + 1);
  const toY = Math.min(MOTION_HEIGHT - radius - 2, top + height - 2);
  for (let y = fromY; y <= toY; y += 1) {
    for (let x = fromX; x <= toX; x += 1) {
      const score = motionCornerScore(gray, x, y);
      if (score > 0) candidates.push({ x, y, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const selected: MotionFeature[] = [];
  for (const candidate of candidates) {
    if (selected.some((feature) => Math.hypot(feature.x - candidate.x, feature.y - candidate.y) < 3.5)) continue;
    selected.push({ x: candidate.x, y: candidate.y, vx: 0, vy: 0, patch: motionFeaturePatch(gray, candidate.x, candidate.y, radius) });
    if (selected.length >= 24) break;
  }
  return selected;
}

function motionFeatureError(frame: Uint8Array, patch: Uint8Array, x: number, y: number) {
  let templateMean = 0;
  let currentMean = 0;
  for (let py = -2; py <= 2; py += 1) {
    for (let px = -2; px <= 2; px += 1) {
      templateMean += patch[(py + 2) * 5 + px + 2];
      currentMean += frame[(y + py) * MOTION_WIDTH + x + px];
    }
  }
  templateMean /= 25;
  currentMean /= 25;
  let difference = 0;
  for (let py = -2; py <= 2; py += 1) {
    for (let px = -2; px <= 2; px += 1) {
      difference += Math.abs((patch[(py + 2) * 5 + px + 2] - templateMean) - (frame[(y + py) * MOTION_WIDTH + x + px] - currentMean));
    }
  }
  return difference / 25 + Math.abs(templateMean - currentMean) * 0.2;
}

function matchMotionFeature(frame: Uint8Array, feature: MotionFeature, searchRadius: number) {
  const predictedX = feature.x + feature.vx;
  const predictedY = feature.y + feature.vy;
  let best = { x: feature.x, y: feature.y, error: Number.POSITIVE_INFINITY };
  for (let y = Math.max(3, Math.round(predictedY) - searchRadius); y <= Math.min(MOTION_HEIGHT - 4, Math.round(predictedY) + searchRadius); y += 1) {
    for (let x = Math.max(3, Math.round(predictedX) - searchRadius); x <= Math.min(MOTION_WIDTH - 4, Math.round(predictedX) + searchRadius); x += 1) {
      const error = motionFeatureError(frame, feature.patch, x, y);
      if (error < best.error) best = { x, y, error };
    }
  }
  return { ...best, dx: best.x - feature.x, dy: best.y - feature.y };
}

export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

function trackMotionFeatures(frames: Uint8Array[], anchor: number, targetCenterX: number, targetCenterY: number, targetLeft: number, targetTop: number, targetWidth: number, targetHeight: number, fps: number, cuts: CutMarks, points: Array<number | null>, pointsY: Array<number | null>, matchScores: Array<number | null>, content: MotionRect) {
  const grayFrames = frames.map((frame) => motionGrayFrame(frame, frame.length / (MOTION_WIDTH * MOTION_HEIGHT)));
  const features = seedMotionFeatures(frames[anchor], targetLeft, targetTop, targetWidth, targetHeight);
  if (features.length < 4) return 0;
  const radius = 2;
  const walk = (direction: -1 | 1) => {
    let centerX = targetCenterX;
    let centerY = targetCenterY;
    const active = features.map((feature) => ({ ...feature, patch: feature.patch.slice() }));
    for (let index = anchor + direction; index >= 0 && index < frames.length; index += direction) {
      if ((direction === 1 && cuts[index] != null) || (direction === -1 && cuts[index + 1] != null)) break;
      const searchRadius = Math.min(14, Math.max(5, Math.round(8 * 3 / Math.max(1, fps))));
      const matches = active.map((feature, featureIndex) => ({ feature, featureIndex, ...matchMotionFeature(grayFrames[index], feature, searchRadius) }))
        .filter((match) => match.error <= 44)
        .sort((a, b) => a.error - b.error);
      const uniqueMatches: typeof matches = [];
      for (const match of matches) {
        if (uniqueMatches.some((other) => Math.hypot(match.x - other.x, match.y - other.y) < 3)) continue;
        uniqueMatches.push(match);
      }
      const trusted = uniqueMatches.slice(0, Math.max(0, Math.ceil(uniqueMatches.length * 0.7)));
      if (trusted.length < 4) break;
      let dx = median(trusted.map((match) => match.dx));
      let dy = median(trusted.map((match) => match.dy));
      const inliers = trusted.filter((match) => Math.hypot(match.dx - dx, match.dy - dy) <= Math.max(4, searchRadius * 0.3));
      if (inliers.length < 4 || Math.hypot(dx, dy) > searchRadius * 1.5) break;
      dx = median(inliers.map((match) => match.dx));
      dy = median(inliers.map((match) => match.dy));
      const quality = median(inliers.map((match) => match.error));
      if (quality > 38) break;
      centerX += dx;
      centerY += dy;
      points[index] = Math.max(0, Math.min(1, (centerX - content.left) / content.width));
      pointsY[index] = Math.max(0, Math.min(1, (centerY - content.top) / content.height));
      matchScores[index] = quality;
      for (const match of inliers) {
        const feature = active[match.featureIndex];
        feature.vx = feature.vx * 0.3 + match.dx * 0.7;
        feature.vy = feature.vy * 0.3 + match.dy * 0.7;
        feature.x = match.x;
        feature.y = match.y;
        if (match.error < 22 && Math.hypot(match.dx - dx, match.dy - dy) <= 5) {
          const current = motionFeaturePatch(grayFrames[index], match.x, match.y, radius);
          for (let pixel = 0; pixel < current.length; pixel += 1) feature.patch[pixel] = Math.round(feature.patch[pixel] * 0.85 + current[pixel] * 0.15);
        }
      }
    }
  };
  walk(-1);
  walk(1);
  return points.filter((point) => point !== null).length;
}

/** Tracks the user-marked object in both directions within its current shot; other shots use automatic motion. */
export function trackManualMotionObject(frames: Uint8Array[], target: ManualMotionTarget, fps: number, sourceWidth: number, sourceHeight: number, cuts: CutMarks) {
  if (!frames.length) return { points: [] as Array<number | null>, pointsY: [] as Array<number | null>, matchScores: [] as Array<number | null>, samples: 0 };
  const content = motionContentRect(sourceWidth, sourceHeight);
  const scale = content.width / sourceWidth;
  const centerX = content.left + target.cx * sourceWidth * scale;
  const centerY = content.top + target.cy * sourceHeight * scale;
  const objectWidth = Math.max(4, target.width * sourceWidth * scale);
  const objectHeight = Math.max(4, target.height * sourceHeight * scale);
  const width = Math.min(MOTION_WIDTH - 2, Math.max(8, Math.round(objectWidth + Math.max(3, objectWidth * 0.2))));
  const height = Math.min(MOTION_HEIGHT - 2, Math.max(8, Math.round(objectHeight + Math.max(3, objectHeight * 0.2))));
  const left = Math.max(1, Math.min(MOTION_WIDTH - width - 1, Math.round(centerX - width / 2)));
  const top = Math.max(1, Math.min(MOTION_HEIGHT - height - 1, Math.round(centerY - height / 2)));
  const anchor = Math.max(0, Math.min(frames.length - 1, Math.round(target.t * fps)));
  const points = Array.from({ length: frames.length }, () => null as number | null);
  const pointsY = Array.from({ length: frames.length }, () => null as number | null);
  const matchScores = Array.from({ length: frames.length }, () => null as number | null);
  const channels = frames[0].length / (MOTION_WIDTH * MOTION_HEIGHT);
  if (!Number.isInteger(channels) || (channels !== 1 && channels !== 3)) return { points, pointsY, matchScores, samples: 0 };
  points[anchor] = target.cx;
  pointsY[anchor] = target.cy;
  matchScores[anchor] = 0;
  const original = copyMotionPatch(frames[anchor], left, top, width, height, channels);

  const trackedFeatures = trackMotionFeatures(
    frames,
    anchor,
    left + width / 2,
    top + height / 2,
    Math.max(1, Math.round(centerX - objectWidth / 2)),
    Math.max(1, Math.round(centerY - objectHeight / 2)),
    Math.max(4, Math.round(objectWidth)),
    Math.max(4, Math.round(objectHeight)),
    fps,
    cuts,
    points,
    pointsY,
    matchScores,
    content,
  );
  if (trackedFeatures >= 4) return { points, pointsY, matchScores, samples: trackedFeatures };

  const walk = (direction: -1 | 1) => {
    let trackedCenterX = left + width / 2;
    let trackedCenterY = top + height / 2;
    let currentScale = 1;
    let velocityX = 0;
    let velocityY = 0;
    let template = original;
    for (let index = anchor + direction; index >= 0 && index < frames.length; index += direction) {
      if ((direction === 1 && cuts[index] != null) || (direction === -1 && cuts[index + 1] != null)) break;
      const predictedX = trackedCenterX + velocityX;
      const predictedY = trackedCenterY + velocityY;
      const radiusX = Math.min(30, Math.max(8, Math.round(width * currentScale * 1.25)));
      const radiusY = Math.min(22, Math.max(8, Math.round(height * currentScale * 1.25)));
      let best = { left, top, width, height, scale: currentScale, scaleX: 1, scaleY: 1, error: Number.POSITIVE_INFINITY, appearanceError: Number.POSITIVE_INFINITY, distance: Number.POSITIVE_INFINITY, centerX: predictedX, centerY: predictedY };
      const consider = (dx: number, dy: number, candidateScale: number) => {
        const candidateWidth = Math.min(MOTION_WIDTH - 2, Math.max(6, Math.round(width * candidateScale)));
        const candidateHeight = Math.min(MOTION_HEIGHT - 2, Math.max(6, Math.round(height * candidateScale)));
        const scaleX = candidateWidth / width;
        const scaleY = candidateHeight / height;
        const candidateLeft = Math.max(1, Math.min(MOTION_WIDTH - candidateWidth - 1, Math.round(predictedX + dx - candidateWidth / 2)));
        const candidateTop = Math.max(1, Math.min(MOTION_HEIGHT - candidateHeight - 1, Math.round(predictedY + dy - candidateHeight / 2)));
        const centerX = candidateLeft + candidateWidth / 2;
        const centerY = candidateTop + candidateHeight / 2;
        const appearanceError = motionPatchError(frames[index], template, candidateLeft, candidateTop, scaleX, scaleY);
        const distance = Math.hypot(centerX - predictedX, centerY - predictedY);
        const scalePenalty = Math.abs(Math.log(candidateScale / currentScale)) * 8;
        const error = appearanceError + distance * 1.2 + scalePenalty;
        if (error < best.error) best = { left: candidateLeft, top: candidateTop, width: candidateWidth, height: candidateHeight, scale: candidateScale, scaleX, scaleY, error, appearanceError, distance, centerX, centerY };
      };
      const scaleFactors = [0.72, 0.86, 1, 1.16, 1.38];
      const candidateScales = [...new Set(scaleFactors.map((factor) => Math.max(0.45, Math.min(2, currentScale * factor))))];
      for (const candidateScale of candidateScales) {
        for (let dy = -radiusY; dy <= radiusY; dy += 4) {
          for (let dx = -radiusX; dx <= radiusX; dx += 4) consider(dx, dy, candidateScale);
        }
      }
      const refineScales = [...new Set([best.scale * 0.94, best.scale, best.scale * 1.06].map((value) => Math.max(0.45, Math.min(2, value))))];
      for (const candidateScale of refineScales) {
        for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) consider(dx, dy, candidateScale);
      }
      matchScores[index] = best.error;
      if (best.error > 48) break;
      const deltaX = best.centerX - trackedCenterX;
      const deltaY = best.centerY - trackedCenterY;
      trackedCenterX = best.centerX;
      trackedCenterY = best.centerY;
      currentScale = best.scale;
      velocityX = Math.max(-radiusX, Math.min(radiusX, velocityX * 0.35 + deltaX * 0.65));
      velocityY = Math.max(-radiusY, Math.min(radiusY, velocityY * 0.35 + deltaY * 0.65));
      points[index] = Math.max(0, Math.min(1, (trackedCenterX - content.left) / content.width));
      pointsY[index] = Math.max(0, Math.min(1, (trackedCenterY - content.top) / content.height));

      // Adapt slowly only after a strong match, to avoid teaching the tracker a background patch after an occlusion.
      if (best.appearanceError < 20 && best.distance < Math.min(radiusX, radiusY)) {
        const current = copyMotionPatch(frames[index], best.left, best.top, width, height, channels, best.scaleX, best.scaleY);
        const pixels = current.pixels.map((value, pixel) => Math.round(template.pixels[pixel] * 0.9 + value * 0.1));
        template = { width, height, channels, pixels };
      }
    }
  };

  walk(-1);
  walk(1);
  return { points, pointsY, matchScores, samples: points.filter((point) => point !== null).length };
}
