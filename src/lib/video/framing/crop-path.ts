// From a followed path to crop keyframes and the FFmpeg crop expression.

import type { CropKey, CutMarks, TrackSample } from "./geometry";

/** Fills frames without a face from the current shot. Returns null when no face was seen at all. */
export function fillGaps(samples: TrackSample[], cuts: CutMarks = [], options: { carryAcrossShots?: boolean } = {}): Array<{ t: number; cx: number }> | null {
  const firstKnown = samples.findIndex((sample) => sample.cx !== null);
  if (firstKnown < 0) return null;
  const shotStarts = [0, ...cuts.map((cut, index) => (cut != null && index > 0 ? index : -1)).filter((index) => index > 0)];
  if (shotStarts.length > 1) {
    const result: Array<{ t: number; cx: number }> = [];
    // `carryAcrossShots`: a shot with no face at all keeps the last valid framing instead of drifting to the middle (0.5).
    let carried = samples[firstKnown].cx as number;
    for (let shotIndex = 0; shotIndex < shotStarts.length; shotIndex += 1) {
      const from = shotStarts[shotIndex];
      const to = shotStarts[shotIndex + 1] ?? samples.length;
      let firstInShot = -1;
      for (let sample = from; sample < to; sample += 1) {
        if (samples[sample].cx !== null) { firstInShot = sample; break; }
      }
      let last = firstInShot >= 0 ? samples[firstInShot].cx as number : options.carryAcrossShots ? carried : 0.5;
      for (let sample = from; sample < to; sample += 1) {
        if (sample >= firstInShot && samples[sample].cx !== null) last = samples[sample].cx as number;
        result[sample] = { t: samples[sample].t, cx: last };
      }
      carried = last;
    }
    return result;
  }
  let last = samples[firstKnown].cx as number;
  return samples.map((sample) => {
    if (sample.cx !== null) last = sample.cx;
    return { t: sample.t, cx: last };
  });
}

/** Removes brief position spikes with a local median; never mixes samples across a camera cut. */
export function medianSmooth(points: Array<{ t: number; cx: number }>, cuts: CutMarks = [], radius = 1) {
  const windowRadius = Math.max(1, Math.floor(radius));
  return points.map((point, index) => {
    if (index === 0 || index === points.length - 1 || cuts[index] != null || cuts[index + 1] != null) return point;
    let from = Math.max(0, index - windowRadius);
    let to = Math.min(points.length - 1, index + windowRadius);
    for (let boundary = index; boundary > from; boundary -= 1) if (cuts[boundary] != null) { from = boundary; break; }
    for (let boundary = index + 1; boundary <= to; boundary += 1) if (cuts[boundary] != null) { to = boundary - 1; break; }
    const window = points.slice(from, to + 1).map((sample) => sample.cx).sort((a, b) => a - b);
    return { t: point.t, cx: window[Math.floor(window.length / 2)] };
  });
}

/**
 * A stretch where the camera answers faster than usual: a confirmed change of speaker (`fastPanSeconds`) or its own
 * `seconds` and `deadZone` (pixels), as while the source camera pans (it follows at once instead of trailing behind).
 */
export type CameraTransition = { start: number; end: number; seconds?: number; deadZone?: number };

/**
 * Turns the subject path into camera keyframes for the crop's left edge, like a camera operator:
 * hold still while the subject stays near the middle, pan smoothly when they move, cut when the shot changes.
 * `cuts` marks samples where the video itself cuts to another shot: the crop jumps there, in step with the cut,
 * instead of sliding over after it.
 */
export function planCrop(
  points: Array<{ t: number; cx: number }>,
  sourceWidth: number,
  cropWidth: number,
  duration: number,
  cuts: CutMarks = [],
  options: { deadZoneFraction?: number; panSeconds?: number; fastPanSeconds?: number; fastTransitions?: CameraTransition[]; responsive?: boolean | "smooth" } = {},
): CropKey[] {
  const maxX = Math.max(0, sourceWidth - cropWidth);
  const leftFor = (cx: number) => Math.round(Math.min(maxX, Math.max(0, cx * sourceWidth - cropWidth / 2)));
  if (!points.length) return [{ t: 0, x: Math.round(maxX / 2) }];
  const deadZone = cropWidth * (options.deadZoneFraction ?? 0.22);
  const panSeconds = options.panSeconds ?? 0.9;
  let current = leftFor(points[0].cx);
  const keys: CropKey[] = [{ t: 0, x: current }];
  // "smooth": the spring camera (being tested, see followCamera). true: the classic camera, which re-aims a little at
  // every sample so a reversal is followed at once.
  if (options.responsive === "smooth") return followCamera(points, leftFor, duration, cuts, deadZone, panSeconds, options.fastPanSeconds, options.fastTransitions);
  if (options.responsive) {
    const transitions = options.fastTransitions ?? [];
    let transitionIndex = 0;
    for (let index = 1; index < points.length; index += 1) {
      const { t } = points[index];
      const target = leftFor(points[index].cx);
      const cutAt = cuts[index];
      if (cutAt != null) {
        const at = Math.min(t, Math.max(keys[keys.length - 1].t + 0.02, cutAt));
        keys.push({ t: at - 0.01, x: current }, { t: at, x: target });
        current = target;
        continue;
      }
      const elapsed = Math.max(0, t - points[index - 1].t);
      const delta = target - current;
      if (Math.abs(delta) <= deadZone || elapsed <= 0) continue;
      // Re-evaluate the pan every sample so a handheld camera reversal can retarget immediately.
      // Fixed-duration pans ignored new positions until completion, which left a moving speaker at the frame edge.
      while (transitionIndex < transitions.length && transitions[transitionIndex].end < t) transitionIndex += 1;
      const transition = transitions[transitionIndex];
      const confirmedSpeakerHandoff = options.fastPanSeconds != null
        && transition != null
        && t >= transition.start
        && t <= transition.end;
      const response = Math.min(1, elapsed / Math.max(0.05, confirmedSpeakerHandoff ? options.fastPanSeconds! : panSeconds));
      current = Math.round(current + delta * response);
      if (keys[keys.length - 1].t < t) keys.push({ t, x: current });
      else keys[keys.length - 1] = { t, x: current };
    }
    return keys.filter((key) => key.t <= duration + 1);
  }
  let busyUntil = 0;
  for (let index = 1; index < points.length; index += 1) {
    const { t } = points[index];
    const cutAt = cuts[index];
    if (cutAt != null) {
      // On a camera cut a small correction is invisible, so frame the new shot precisely, at the cut itself.
      const target = leftFor(points[index].cx);
      if (Math.abs(target - current) > cropWidth * 0.06) {
        const at = Math.min(t, Math.max(keys[keys.length - 1].t + 0.02, cutAt));
        keys.push({ t: at - 0.01, x: current }, { t: at, x: target });
        current = target;
      }
      busyUntil = t;
      continue;
    }
    if (t < busyUntil) continue;
    const target = leftFor(points[index].cx);
    if (Math.abs(target - current) <= deadZone) continue;
    // A speaker change inside the same shot should be a pan even when the new person is far away.
    // Hard jumps are reserved for real camera cuts above.
    const panStart = Math.max(keys[keys.length - 1].t + 0.01, t - 0.25);
    keys.push({ t: panStart, x: current }, { t: panStart + panSeconds, x: target });
    busyUntil = panStart + panSeconds;
    current = target;
  }
  return keys.filter((key) => key.t <= duration + 1);
}

/**
 * Camera that follows a moving subject like a camera operator: it stays still while the subject is comfortably in
 * frame, and only when they leave that zone does it move, with a critically damped spring (smooth start, no
 * overshoot, retargets at once if the subject turns back) until it is centred again. Keys come every sample while
 * moving and are joined at constant speed, so the speed never dips between samples.
 */
function followCamera(points: Array<{ t: number; cx: number }>, leftFor: (cx: number) => number, duration: number, cuts: CutMarks, deadZone: number, panSeconds: number, fastPanSeconds?: number, fastTransitions: CameraTransition[] = []): CropKey[] {
  // Critically damped: about 95 % of a move is done after panSeconds.
  const transitions = fastTransitions.filter((transition) => Number.isFinite(transition.start) && Number.isFinite(transition.end) && transition.end >= transition.start)
    .slice().sort((a, b) => a.start - b.start);
  let transitionIndex = 0;
  let position = leftFor(points[0].cx);
  let velocity = 0;
  let moving = false;
  const keys: CropKey[] = [{ t: 0, x: position }];
  const push = (key: CropKey) => {
    const last = keys[keys.length - 1];
    if (key.t > last.t) keys.push(key);
    else keys[keys.length - 1] = { ...key, t: last.t };
  };
  for (let index = 1; index < points.length; index += 1) {
    const { t } = points[index];
    const target = leftFor(points[index].cx);
    const cutAt = cuts[index];
    if (cutAt != null) {
      const at = Math.min(t, Math.max(keys[keys.length - 1].t + 0.02, cutAt));
      keys.push({ t: at - 0.01, x: Math.round(position) }, { t: at, x: target });
      position = target;
      velocity = 0;
      moving = false;
      continue;
    }
    const previousT = points[index - 1].t;
    const elapsed = Math.max(0, t - previousT);
    if (elapsed <= 0) continue;
    while (transitionIndex < transitions.length && transitions[transitionIndex].end < t) transitionIndex += 1;
    const transition = transitions[transitionIndex];
    const inside = transition != null && t >= transition.start && t <= transition.end;
    const fastSeconds = inside ? transition.seconds ?? fastPanSeconds : undefined;
    const omega = 4.75 / Math.max(0.1, fastSeconds ?? panSeconds);
    if (!moving) {
      if (Math.abs(target - position) <= (inside && transition.deadZone != null ? transition.deadZone : deadZone)) continue;
      // Start from rest: anchor the held position so the move begins here, not at the previous key.
      moving = true;
      push({ t: previousT, x: Math.round(position), linear: true });
    }
    // Integrate in small steps for a stable spring at any sample rate.
    const steps = Math.max(1, Math.ceil(elapsed / 0.02));
    const dt = elapsed / steps;
    for (let step = 0; step < steps; step += 1) {
      velocity += (omega * omega * (target - position) - 2 * omega * velocity) * dt;
      // No bounce: a spring that built up speed chasing a moving subject (the source camera panning or whipping) would
      // fly past the spot where the subject stops and then swing back. Towards the target it never goes faster than
      // omega × the distance left, so it eases in and stops on it. A move from rest never reaches this limit
      // (critically damped: speed / distance left = ω²t / (1 + ωt) < ω), so ordinary pans are unchanged.
      const remaining = target - position;
      if (velocity * remaining > 0 && Math.abs(velocity) > omega * Math.abs(remaining)) velocity = omega * remaining;
      position += velocity * dt;
    }
    push({ t, x: Math.round(position), linear: true });
    // Back at rest near the subject: hold still again.
    if (Math.abs(target - position) < 3 && Math.abs(velocity) < 25) {
      moving = false;
      velocity = 0;
    }
  }
  return keys.filter((key) => key.t <= duration + 1);
}

export function cropKeyPositionAt(keys: CropKey[], time: number) {
  if (!keys.length || time <= keys[0].t) return keys[0]?.x ?? 0;
  for (let index = 1; index < keys.length; index += 1) {
    const from = keys[index - 1];
    const to = keys[index];
    if (time > to.t) continue;
    const progress = Math.max(0, Math.min(1, (time - from.t) / Math.max(0.001, to.t - from.t)));
    const eased = to.linear ? progress : progress * progress * (3 - 2 * progress);
    return from.x + (to.x - from.x) * eased;
  }
  return keys.at(-1)!.x;
}

/** Smooth piecewise x(t) for FFmpeg's crop filter, evaluated per frame. */
export function cropExpression(keys: CropKey[]) {
  const fixed = (value: number) => Number(value.toFixed(3)).toString();
  if (keys.length === 1) return fixed(keys[0].x);
  const terms = [fixed(keys[0].x)];
  for (let index = 0; index < keys.length - 1; index += 1) {
    const a = keys[index];
    const b = keys[index + 1];
    const span = b.t - a.t;
    const delta = b.x - a.x;
    if (delta === 0 || span <= 0) continue;
    const progress = `min(max((t-${fixed(a.t)})/${fixed(span)},0),1)`;
    const eased = b.linear ? progress : `(${progress})*(${progress})*(3-2*(${progress}))`;
    terms.push(`(${fixed(delta)})*${eased}`);
  }
  // A nested if for every keyframe exceeds FFmpeg's expression recursion limit on long clips.
  // Sum eased, clamped deltas in a balanced tree to keep evaluation shallow regardless of path length.
  const sum = (from: number, to: number): string => {
    if (to - from === 1) return terms[from];
    const middle = from + Math.floor((to - from) / 2);
    return `(${sum(from, middle)}+${sum(middle, to)})`;
  };
  return sum(0, terms.length);
}

/** Crop width for a 9:16 window over the source, or null when the source is already as narrow as 9:16. */
export function verticalCropWidth(sourceWidth: number, sourceHeight: number) {
  const width = Math.floor((sourceHeight * 9) / 16 / 2) * 2;
  return width < sourceWidth ? width : null;
}

/** Adjusts a portrait crop so the detected face box has an inner margin instead of touching a frame edge. */
export function fitCropCenterToFace(cx: number, faceLeft: number, faceRight: number, cropFraction: number, marginFraction = 0.2) {
  const crop = Math.max(0, Math.min(1, cropFraction));
  const margin = crop * Math.max(0, marginFraction);
  const frameMin = crop / 2;
  const frameMax = 1 - crop / 2;
  const lower = Math.max(frameMin, faceRight - crop / 2 + margin);
  const upper = Math.min(frameMax, faceLeft + crop / 2 - margin);
  const target = lower <= upper ? Math.min(upper, Math.max(lower, cx)) : (faceLeft + faceRight) / 2;
  return Math.min(frameMax, Math.max(frameMin, target));
}

/**
 * Last-line guard against a head sliced by the frame edge. A face that is only partly inside the crop
 * (or touches its edge) is nudged just far enough to sit inside with `minMarginFraction` of the crop to spare.
 * A face fully outside the crop is left alone on purpose: the camera may be holding another person, and
 * dragging it over would be exactly the unconfirmed pan the calm camera avoids.
 */
export function guardFaceEdgeMargin(cx: number, faceLeft: number, faceRight: number, cropFraction: number, minMarginFraction = 0.08) {
  if (![cx, faceLeft, faceRight, cropFraction].every(Number.isFinite) || faceRight <= faceLeft) return cx;
  const crop = Math.max(0, Math.min(1, cropFraction));
  const margin = crop * Math.max(0, minMarginFraction);
  // A face wider than the crop (minus margins) cannot be centred; leave the path as planned.
  if (faceRight - faceLeft + 2 * margin > crop) return cx;
  const cropLeft = cx - crop / 2;
  const cropRight = cx + crop / 2;
  const overlaps = faceRight > cropLeft && faceLeft < cropRight;
  if (!overlaps) return cx;
  const inside = faceLeft >= cropLeft + margin && faceRight <= cropRight - margin;
  if (inside) return cx;
  const frameMin = crop / 2;
  const frameMax = 1 - crop / 2;
  const lower = faceRight - crop / 2 + margin;
  const upper = faceLeft + crop / 2 - margin;
  const target = Math.min(upper, Math.max(lower, cx));
  return Math.min(frameMax, Math.max(frameMin, target));
}

/**
 * The same guard applied to the finished crop keys. The camera's dead zone and spring can park the crop with the face
 * almost touching an edge even when the target path kept a margin, so every key is checked against the face seen
 * nearest in time (within `maxGapSeconds`) and nudged just far enough. Faces are in source fractions.
 */
export function guardKeysFaceMargin(keys: CropKey[], faces: Array<{ t: number; left: number; right: number }>, sourceWidth: number, cropWidth: number, minMarginFraction = 0.08, maxGapSeconds = 0.3): CropKey[] {
  if (!keys.length || !faces.length || !(sourceWidth > 0) || !(cropWidth > 0)) return keys;
  const sorted = faces.filter((face) => Number.isFinite(face.t) && Number.isFinite(face.left) && Number.isFinite(face.right)).sort((a, b) => a.t - b.t);
  if (!sorted.length) return keys;
  const cropFraction = cropWidth / sourceWidth;
  const maxX = Math.max(0, sourceWidth - cropWidth);
  return keys.map((key) => {
    let nearest = sorted[0];
    for (const face of sorted) if (Math.abs(face.t - key.t) < Math.abs(nearest.t - key.t)) nearest = face;
    if (Math.abs(nearest.t - key.t) > maxGapSeconds) return key;
    const centre = (key.x + cropWidth / 2) / sourceWidth;
    const guarded = guardFaceEdgeMargin(centre, nearest.left, nearest.right, cropFraction, minMarginFraction);
    if (guarded === centre) return key;
    return { ...key, x: Math.round(Math.max(0, Math.min(maxX, guarded * sourceWidth - cropWidth / 2))) };
  });
}

/** Chooses one steady portrait crop that keeps the most persistent, prominent faces visible. */
export function chooseStaticCropCenter(faces: Array<{ left: number; right: number; weight: number }>, cropFraction: number) {
  const crop = Math.max(0.01, Math.min(1, cropFraction));
  const frameMin = crop / 2;
  const frameMax = 1 - crop / 2;
  const valid = faces.filter((face) => Number.isFinite(face.left) && Number.isFinite(face.right) && Number.isFinite(face.weight) && face.right > face.left && face.weight > 0);
  if (!valid.length) return 0.5;
  const candidates = [...new Set([0.5, ...valid.map((face) => Math.min(frameMax, Math.max(frameMin, (face.left + face.right) / 2)))])];
  let chosen = 0.5;
  let chosenScore = Number.NEGATIVE_INFINITY;
  for (const center of candidates) {
    const left = center - crop / 2;
    const right = center + crop / 2;
    let score = 0;
    for (const face of valid) {
      const width = face.right - face.left;
      const overlap = Math.max(0, Math.min(right, face.right) - Math.max(left, face.left));
      const visible = overlap / width;
      const centered = Math.max(0, 1 - Math.abs((face.left + face.right) / 2 - center) / (crop / 2));
      score += face.weight * visible * (visible < 0.72 ? 0.45 : 0.8 + 0.2 * centered);
    }
    // Prefer the middle when multiple choices preserve the same faces.
    score -= Math.abs(center - 0.5) * 1e-4;
    if (score > chosenScore) { chosen = center; chosenScore = score; }
  }
  return chosen;
}
