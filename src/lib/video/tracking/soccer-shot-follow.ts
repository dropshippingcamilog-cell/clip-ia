import { cropKeyPositionAt, type CropKey, type CutMarks } from "@/lib/video/reframe";
import type { MotionAction } from "./object-tracking";
import type { SportsObject } from "./sports-detector";

type BallSample = Pick<SportsObject, "cx" | "cy" | "width" | "height" | "confidence">;
type CameraPoint = { t: number; cx: number };
type ShotSpan = { start: number; end: number };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function smoothStep(value: number) {
  const amount = clamp(value, 0, 1);
  return amount * amount * (3 - 2 * amount);
}

function sameShot(cuts: CutMarks, first: number, second: number) {
  const from = Math.min(first, second);
  const to = Math.max(first, second);
  return !cuts.slice(from + 1, to + 1).some((cut) => cut != null);
}

function nearPlayer(ball: BallSample, frame: SportsObject[] | null | undefined, verticalScale: number) {
  if (!frame?.length) return false;
  return frame.some((person) => {
    const dx = Math.max(0, Math.abs(ball.cx - person.cx) - (ball.width + person.width) / 2 - 0.012);
    const dy = Math.max(0, Math.abs(ball.cy - person.cy) - (ball.height + person.height) / 2 - 0.02);
    return Math.hypot(dx, dy * verticalScale) <= 0.035;
  });
}

function nearbyAction(ball: BallSample, frame: MotionAction[] | null | undefined, verticalScale: number) {
  return Boolean(frame?.some((action) =>
    action.energy >= 350
      && Math.hypot(action.cx - ball.cx, ((action.cy ?? 0.5) - ball.cy) * verticalScale) <= 0.14,
  ));
}

function validBallSample(candidate: BallSample) {
  return [candidate.cx, candidate.cy, candidate.width, candidate.height, candidate.confidence].every(Number.isFinite)
    && candidate.confidence >= 0.1
    && candidate.cx >= 0 && candidate.cx <= 1
    && candidate.cy >= 0 && candidate.cy <= 1;
}

/**
 * Follows a confirmed soccer-ball release inside the existing portrait crop. A player/action path remains in charge
 * during possession; the ball takes priority only for a fast release, then returns smoothly after the ball settles,
 * is recovered, or stays out of sight long enough that its trajectory cannot be trusted.
 */
export function planSoccerShotFollow(
  basePath: CameraPoint[],
  observations: BallSample[][],
  playerFrames: Array<SportsObject[] | null>,
  actions: MotionAction[][],
  cuts: CutMarks,
  options: { fps: number; verticalScale: number; maximumLockSeconds?: number },
) {
  const count = basePath.length;
  const selected: Array<BallSample | null> = Array.from({ length: count }, () => null);
  const previousObserved: number[] = Array.from({ length: count }, () => -1);
  const velocities: Array<{ x: number; y: number }> = Array.from({ length: count }, () => ({ x: 0, y: 0 }));
  const speeds = Array.from({ length: count }, () => 0);
  const verticalScale = clamp(options.verticalScale, 0.2, 1);
  const fps = Math.max(1, options.fps);
  const observedGaps: number[] = [];
  let previousIndex = -1;
  let previous: BallSample | null = null;
  let velocity = { x: 0, y: 0 };
  const hasTrackContinuation = (at: number, candidate: BallSample) => {
    for (let next = at + 1; next < count; next += 1) {
      const elapsed = basePath[next].t - basePath[at].t;
      if (elapsed > 1.6 || !sameShot(cuts, at, next)) break;
      const future = (observations[next] ?? []).filter(validBallSample);
      if (!future.length) continue;
      const jumpLimit = Math.min(0.72, 0.14 + elapsed * 1.15);
      return future.some((sample) => Math.hypot(sample.cx - candidate.cx, (sample.cy - candidate.cy) * verticalScale) <= jumpLimit);
    }
    return false;
  };

  for (let index = 0; index < count; index += 1) {
    if (index > 0 && cuts[index] != null) {
      previousIndex = -1;
      previous = null;
      velocity = { x: 0, y: 0 };
    }
    const candidates = (observations[index] ?? []).filter(validBallSample);
    if (!candidates.length) continue;

    let chosen = candidates.reduce((best, candidate) => candidate.confidence > best.confidence ? candidate : best);
    if (previous && previousIndex >= 0) {
      const elapsed = basePath[index].t - basePath[previousIndex].t;
      if (elapsed > 0 && elapsed <= 1.2) {
        const predictedX = clamp(previous.cx + velocity.x * elapsed, 0, 1);
        const predictedY = clamp(previous.cy + velocity.y * elapsed, 0, 1);
        const jumpLimit = Math.min(0.62, 0.13 + elapsed * 1.25);
        const nearby = candidates
          .map((candidate) => ({ candidate, distance: Math.hypot(candidate.cx - predictedX, (candidate.cy - predictedY) * verticalScale) }))
          .filter((item) => item.distance <= jumpLimit)
          .sort((a, b) => (b.candidate.confidence - b.distance * 0.4) - (a.candidate.confidence - a.distance * 0.4));
        if (nearby.length) chosen = nearby[0].candidate;
        else if (elapsed < 0.65 || chosen.confidence < 0.48 || !hasTrackContinuation(index, chosen)) continue;
      } else if (elapsed <= 0 || elapsed < 0.65 || chosen.confidence < 0.48 || !hasTrackContinuation(index, chosen)) continue;
    }

    const trackedFrom = previousIndex;
    if (previous && previousIndex >= 0) {
      const elapsed = Math.max(0.001, basePath[index].t - basePath[previousIndex].t);
      observedGaps.push(elapsed);
      const raw = { x: (chosen.cx - previous.cx) / elapsed, y: (chosen.cy - previous.cy) / elapsed };
      velocity = { x: clamp(velocity.x * 0.3 + raw.x * 0.7, -2, 2), y: clamp(velocity.y * 0.3 + raw.y * 0.7, -2, 2) };
      speeds[index] = Math.hypot(raw.x, raw.y * verticalScale);
      velocities[index] = velocity;
      previousObserved[index] = trackedFrom;
    } else {
      velocity = { x: 0, y: 0 };
    }
    selected[index] = chosen;
    previousIndex = index;
    previous = chosen;
  }

  const weights = Array.from({ length: count }, () => 0);
  const path = basePath.map((point) => ({ ...point }));
  const shots: ShotSpan[] = [];
  let shotCount = 0;
  let index = 0;
  const medianObservedGap = observedGaps.length
    ? [...observedGaps].sort((a, b) => a - b)[Math.floor(observedGaps.length / 2)]
    : 0;
  // Detector samples are adaptive; allow enough time for a normal missed sample without holding a stale shot forever.
  const lostGraceSeconds = clamp(medianObservedGap * 2.4, 1.05, 1.6);
  const recoveryWindowSeconds = clamp(medianObservedGap * 2.5, 0.9, 1.5);
  const lostFrames = Math.max(1, Math.ceil(fps * lostGraceSeconds));
  const minimumLockSeconds = 0.85;
  const maximumLockSeconds = clamp(options.maximumLockSeconds ?? 3.6, 3.6, 6.5);
  const entrySeconds = 0.28;
  const exitSeconds = 0.42;
  const nearPlayerAt = (at: number, ball: BallSample) => {
    const radius = Math.max(1, Math.ceil(fps * 0.4));
    for (let offset = 0; offset <= radius; offset += 1) {
      for (const candidateIndex of [at - offset, at + offset]) {
        if (candidateIndex < 0 || candidateIndex >= count || !sameShot(cuts, at, candidateIndex)) continue;
        if (nearPlayer(ball, playerFrames[candidateIndex], verticalScale)) return true;
      }
    }
    return false;
  };
  const confirmsShotFlight = (releaseIndex: number, releaseBall: BallSample, previousBall: BallSample) => {
    const launchProgress = Math.hypot(releaseBall.cx - previousBall.cx, (releaseBall.cy - previousBall.cy) * verticalScale);
    let maximumProgress = 0;
    for (let cursor = releaseIndex + 1; cursor < count; cursor += 1) {
      const elapsed = basePath[cursor].t - basePath[releaseIndex].t;
      if (elapsed > 1.6 || !sameShot(cuts, releaseIndex, cursor)) break;
      const sample = selected[cursor];
      if (!sample) continue;
      const progress = Math.hypot(sample.cx - releaseBall.cx, (sample.cy - releaseBall.cy) * verticalScale);
      maximumProgress = Math.max(maximumProgress, progress);
      const controlled = nearPlayerAt(cursor, sample) && speeds[cursor] <= 0.3;
      // A short kick that is immediately controlled is more likely a pass than a shot worth reframing around.
      if (controlled) return elapsed >= 0.5 || maximumProgress >= 0.18;
      if (elapsed >= 0.25 && maximumProgress >= 0.12) return true;
    }
    return Math.max(maximumProgress, launchProgress) >= 0.2;
  };

  while (index < count) {
    const ball = selected[index];
    const previousIndex = previousObserved[index];
    if (!ball || previousIndex < 0 || !sameShot(cuts, previousIndex, index)) { index += 1; continue; }
    const previousBall = selected[previousIndex];
    if (!previousBall) { index += 1; continue; }

    const speed = speeds[index];
    const priorSpeed = speeds[previousIndex] ?? 0;
    const releaseNearPlayer = nearPlayerAt(previousIndex, previousBall)
      || nearbyAction(previousBall, actions[previousIndex], verticalScale);
    const acceleratedRelease = speed >= 0.72 && speed >= Math.max(0.32, priorSpeed * 1.45 + 0.12);
    if (!releaseNearPlayer || !acceleratedRelease || !confirmsShotFlight(index, ball, previousBall)) { index += 1; continue; }

    const startIndex = Math.max(0, index - 1);
    const shotStart = basePath[index].t;
    const maxEnd = Math.min(count - 1, index + Math.ceil(maximumLockSeconds * fps));
    let endIndex = maxEnd;
    let lastSeen = index;
    let recoveryStartedAt: number | null = null;
    let recoveryLastAt: number | null = null;
    let recoverySamples = 0;
    let stationaryStartedAt: number | null = null;

    for (let cursor = index + 1; cursor <= maxEnd; cursor += 1) {
      if (cuts[cursor] != null) { endIndex = cursor - 1; break; }
      const sample = selected[cursor];
      if (!sample) {
        if (cursor - lastSeen > lostFrames) { endIndex = Math.min(maxEnd, lastSeen + lostFrames); break; }
        continue;
      }
      lastSeen = cursor;
      const elapsed = basePath[cursor].t - shotStart;
      if (elapsed < minimumLockSeconds) continue;
      const sampleTime = basePath[cursor].t;
      // A ball passing close to a defender is not possession. Require a slow ball near a player for
      // multiple detector samples over time before handing the camera back to the player/action path.
      if (nearPlayerAt(cursor, sample) && speeds[cursor] <= 0.3) {
        if (recoveryLastAt == null || sampleTime - recoveryLastAt > recoveryWindowSeconds) {
          recoveryStartedAt = sampleTime;
          recoverySamples = 1;
        } else {
          recoverySamples += 1;
        }
        recoveryLastAt = sampleTime;
      } else {
        recoveryStartedAt = null;
        recoveryLastAt = null;
        recoverySamples = 0;
      }
      const recovered = recoverySamples >= 2 && recoveryStartedAt != null && sampleTime - recoveryStartedAt >= 0.35;

      // Avoid treating a slowly rolling ball or one noisy stationary sample as the end of the play.
      if (speeds[cursor] <= 0.12) stationaryStartedAt ??= sampleTime;
      else stationaryStartedAt = null;
      const stopped = stationaryStartedAt != null && sampleTime - stationaryStartedAt >= 0.6;
      if (recovered || stopped) {
        endIndex = cursor;
        break;
      }
    }

    if (endIndex <= startIndex) { index += 1; continue; }
    shotCount += 1;
    shots.push({ start: basePath[startIndex].t, end: basePath[endIndex].t });

    const targetAt = (at: number) => {
      let left = at;
      while (left >= startIndex && (!selected[left] || !sameShot(cuts, left, at))) left -= 1;
      let right = at;
      while (right <= endIndex && (!selected[right] || !sameShot(cuts, right, at))) right += 1;
      const leftPoint = left >= startIndex ? selected[left] : null;
      const rightPoint = right <= endIndex ? selected[right] : null;
      if (leftPoint && rightPoint && right > left) {
        const gap = basePath[right].t - basePath[left].t;
        if (gap <= 1.25) {
          const ratio = (basePath[at].t - basePath[left].t) / Math.max(0.001, gap);
          return leftPoint.cx + (rightPoint.cx - leftPoint.cx) * clamp(ratio, 0, 1);
        }
      }
      if (leftPoint) {
        const elapsed = Math.max(0, basePath[at].t - basePath[left].t);
        const lead = velocities[left].x * Math.min(elapsed, 1.15);
        return clamp(leftPoint.cx + lead, 0, 1);
      }
      return rightPoint?.cx ?? basePath[at].cx;
    };

    for (let at = startIndex; at <= endIndex; at += 1) {
      const elapsedFromStart = basePath[at].t - basePath[startIndex].t;
      const elapsedToEnd = basePath[endIndex].t - basePath[at].t;
      const enter = smoothStep(elapsedFromStart / entrySeconds);
      const leave = smoothStep(elapsedToEnd / exitSeconds);
      const weight = 0.96 * Math.min(enter, leave);
      weights[at] = Math.max(weights[at], weight);
      const ballX = targetAt(at);
      path[at].cx = clamp(basePath[at].cx * (1 - weight) + ballX * weight, 0, 1);
    }
    index = Math.max(index + 1, endIndex + 1);
  }

  return {
    path,
    weights,
    shots,
    shotCount,
    ballDetections: selected.filter(Boolean).length,
  };
}

/** Splices a quicker fixed-width pan into an otherwise calm camera path only while a shot is being followed. */
export function blendShotCropKeys(baseKeys: CropKey[], shotKeys: CropKey[], points: CameraPoint[], weights: number[]) {
  if (!weights.some((weight) => weight > 0.02) || !baseKeys.length || !shotKeys.length) return baseKeys;
  const times = new Set(baseKeys.map((key) => key.t));
  for (let index = 0; index < points.length; index += 1) {
    if (weights[index] <= 0.02) continue;
    times.add(points[index].t);
    if (index > 0) times.add(points[index - 1].t);
    if (index + 1 < points.length) times.add(points[index + 1].t);
  }
  const ordered = [...times].sort((a, b) => a - b);
  return ordered.map((time) => {
    let right = points.findIndex((point) => point.t >= time);
    if (right < 0) right = points.length - 1;
    const left = Math.max(0, right - (points[right]?.t === time ? 0 : 1));
    const elapsed = (points[right]?.t ?? time) - (points[left]?.t ?? time);
    const fraction = elapsed > 0 ? clamp((time - points[left].t) / elapsed, 0, 1) : 0;
    const weight = (weights[left] ?? 0) * (1 - fraction) + (weights[right] ?? 0) * fraction;
    const originalKey = baseKeys.find((key) => Math.abs(key.t - time) < 0.0005);
    if (weight <= 0.02) return originalKey ?? { t: time, x: cropKeyPositionAt(baseKeys, time) };
    const baseX = cropKeyPositionAt(baseKeys, time);
    const shotX = cropKeyPositionAt(shotKeys, time);
    return { t: time, x: Math.round(baseX * (1 - weight) + shotX * weight), linear: true };
  });
}
