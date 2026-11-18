// Who is talking, from voice and lips together (free, on this PC, no model to download).
//
// Mouth movement alone is fooled by smiles, chewing, nods and listeners reacting. The person who is talking moves
// their lips in step with the sound: syllables make the voice rise and fall at the same moments the mouth opens and
// closes. So each face's lip movement is compared with the rhythm of the voice over a couple of seconds; the face
// whose lips follow the voice is the one talking. A face moving its mouth out of step with the voice (a listener
// laughing, someone chewing) is weighed down, and the camera follows the real speaker.

import { faceAppearanceSimilarity } from "./geometry";

/** A face box in source fractions (0..1). */
export type SyncBox = { x1: number; y1: number; x2: number; y2: number; appearance?: number[] };

/**
 * Movement of the lips between two grey frames of the same size, minus the movement of the upper face (a nod or a
 * head turn moves both; talking moves mostly the mouth). Boxes are source fractions; the previous box aligns the
 * comparison when the head moved. Resolution-independent: the mean absolute difference per pixel.
 */
export function lipMotion(previous: Uint8Array, current: Uint8Array, width: number, height: number, face: SyncBox, previousFace: SyncBox = face) {
  const left = face.x1 * width;
  const top = face.y1 * height;
  const boxWidth = (face.x2 - face.x1) * width;
  const boxHeight = (face.y2 - face.y1) * height;
  if (boxWidth < 4 || boxHeight < 4) return 0;
  const previousLeft = previousFace.x1 * width;
  const previousTop = previousFace.y1 * height;
  const previousWidth = (previousFace.x2 - previousFace.x1) * width;
  const previousHeight = (previousFace.y2 - previousFace.y1) * height;
  // Big faces are sampled sparsely: the average stays the same and the cost stays small.
  const step = Math.max(1, Math.floor(Math.min(boxWidth, boxHeight) / 48));
  const region = (x0: number, y0: number, x1: number, y1: number) => {
    const fromX = Math.max(0, Math.floor(x0));
    const toX = Math.min(width, Math.ceil(x1));
    const fromY = Math.max(0, Math.floor(y0));
    const toY = Math.min(height, Math.ceil(y1));
    let sum = 0;
    let count = 0;
    for (let y = fromY; y < toY; y += step) {
      for (let x = fromX; x < toX; x += step) {
        const relativeX = (x + 0.5 - left) / Math.max(1, boxWidth);
        const relativeY = (y + 0.5 - top) / Math.max(1, boxHeight);
        const px = Math.max(0, Math.min(width - 1, Math.floor(previousLeft + relativeX * previousWidth)));
        const py = Math.max(0, Math.min(height - 1, Math.floor(previousTop + relativeY * previousHeight)));
        sum += Math.abs(current[y * width + x] - previous[py * width + px]);
        count += 1;
      }
    }
    return count ? sum / count : 0;
  };
  const mouth = region(left + boxWidth * 0.28, top + boxHeight * 0.66, left + boxWidth * 0.72, top + boxHeight * 0.96);
  const upper = region(left + boxWidth * 0.18, top + boxHeight * 0.12, left + boxWidth * 0.82, top + boxHeight * 0.48);
  return Math.max(0, mouth - 0.8 * upper);
}

/**
 * Links faces frame to frame into short tracks (same person, same shot). Returns a track id for every face.
 * A camera cut (cuts[index] set) ends every track.
 */
export function linkFaceTracks(frames: SyncBox[][], cuts: Array<number | null | undefined> = [], cameraMotion?: Array<{ dx: number; dy: number } | null>): number[][] {
  let next = 0;
  const maxGap = 16; // Keep a short identity memory (2 s at 8 fps) for faces that become too small to detect.
  const shortGap = 2; // Without a usable appearance signature, bridge only one missed sample as before.
  type Track = { id: number; cx: number; cy: number; width: number; vx: number; vy: number; lastFrame: number; appearance: number[] | null };
  let active: Track[] = [];
  const cameraShiftBetween = (from: number, to: number) => {
    if (!cameraMotion || to <= from) return { dx: 0, dy: 0 };
    let dx = 0;
    let dy = 0;
    let valid = 0;
    let total = 0;
    for (let frame = from + 1; frame <= to; frame += 1) {
      if (cuts[frame] != null) continue;
      total += 1;
      const shift = cameraMotion[frame];
      if (!shift || !Number.isFinite(shift.dx) || !Number.isFinite(shift.dy)) continue;
      dx += shift.dx;
      dy += shift.dy;
      valid += 1;
    }
    return total > 0 && valid / total < 0.6 ? { dx: 0, dy: 0 } : { dx, dy };
  };
  return frames.map((faces, index) => {
    if (cuts[index] != null) active = [];
    active = active.filter((track) => index - track.lastFrame <= maxGap);

    // Match the whole frame together. A face processed first must not claim the other person's track just
    // because detections happened to arrive in a different order this frame.
    const candidates = faces.flatMap((face, faceIndex) => {
      const width = Math.max(0, face.x2 - face.x1);
      const cx = (face.x1 + face.x2) / 2;
      const cy = (face.y1 + face.y2) / 2;
      return active.flatMap((track) => {
        const gap = index - track.lastFrame;
        const appearance = faceAppearanceSimilarity(track.appearance, face.appearance);
        const sizeRatio = Math.min(width, track.width) / Math.max(width, track.width, 1e-6);
        const cameraShift = cameraShiftBetween(track.lastFrame, index);
        const predictedX = track.cx + cameraShift.dx + Math.max(-0.18, Math.min(0.18, track.vx * gap));
        const predictedY = track.cy + cameraShift.dy + Math.max(-0.18, Math.min(0.18, track.vy * gap));
        const predictedDistance = Math.hypot(cx - predictedX, (cy - predictedY) * 0.75);
        const lastDistance = Math.hypot(cx - track.cx - cameraShift.dx, (cy - track.cy - cameraShift.dy) * 0.75);
        const distanceLimit = Math.max(0.08, width * 1.2) + Math.max(0, gap - 1) * 0.035;
        const shortMatch = gap <= shortGap && sizeRatio >= 0.45 && predictedDistance <= distanceLimit && lastDistance <= distanceLimit * (gap === 1 ? 1 : 1.8);
        // A far or briefly occluded face can reappear at a different scale or position. Reconnect it only when its
        // coarse face/upper-body signature is strong and the motion is still plausible; cuts always reset memory.
        const appearanceReacquired = gap > shortGap && appearance !== null && appearance >= 0.82
          && sizeRatio >= 0.32 && predictedDistance <= 0.6 && lastDistance <= 0.72;
        if (!shortMatch && !appearanceReacquired) return [];
        const appearancePenalty = appearance === null ? 0 : (1 - appearance) * (gap > shortGap ? 0.08 : 0.012);
        return [{ faceIndex, track, gap, cx, cy, width, score: predictedDistance * 0.8 + lastDistance * 0.2 + (1 - sizeRatio) * 0.035 + (gap - 1) * 0.008 + appearancePenalty }];
      });
    }).sort((a, b) => a.score - b.score);

    const matchedFaces = new Set<number>();
    const matchedTracks = new Set<Track>();
    const assignments = new Map<number, (typeof candidates)[number]>();
    for (const candidate of candidates) {
      if (matchedFaces.has(candidate.faceIndex) || matchedTracks.has(candidate.track)) continue;
      matchedFaces.add(candidate.faceIndex);
      matchedTracks.add(candidate.track);
      assignments.set(candidate.faceIndex, candidate);
    }

    const ids = faces.map((face, faceIndex) => {
      const match = assignments.get(faceIndex);
      const width = Math.max(0, face.x2 - face.x1);
      const cx = (face.x1 + face.x2) / 2;
      const cy = (face.y1 + face.y2) / 2;
      if (!match) {
        const track = { id: next++, cx, cy, width, vx: 0, vy: 0, lastFrame: index, appearance: face.appearance?.length ? [...face.appearance] : null };
        active.push(track);
        return track.id;
      }
      const track = match.track;
      const cameraShift = cameraShiftBetween(track.lastFrame, index);
      track.vx = Math.max(-0.12, Math.min(0.12, track.vx * 0.35 + ((cx - track.cx - cameraShift.dx) / match.gap) * 0.65));
      track.vy = Math.max(-0.12, Math.min(0.12, track.vy * 0.35 + ((cy - track.cy - cameraShift.dy) / match.gap) * 0.65));
      track.cx = cx;
      track.cy = cy;
      track.width = width;
      track.lastFrame = index;
      if (face.appearance?.length) {
        track.appearance = track.appearance?.length === face.appearance.length
          ? track.appearance.map((value, appearanceIndex) => value * 0.82 + face.appearance![appearanceIndex] * 0.18)
          : [...face.appearance];
      }
      return track.id;
    });
    return ids;
  });
}

/** Rhythm of the voice per sample: how much the loudness changes (syllables), scaled to the clip's own range. */
export function voiceRhythm(envelope: number[]) {
  const positive = envelope.filter((value) => value > 0).sort((a, b) => a - b);
  if (positive.length < 8) return { rhythm: envelope.map(() => 0), voiced: envelope.map(() => false) };
  const floor = positive[Math.floor(positive.length * 0.15)];
  const typical = positive[Math.floor(positive.length * 0.6)];
  // Voiced: clearly above the background noise of this clip.
  const threshold = floor + (typical - floor) * 0.35;
  const voiced = envelope.map((value) => value > threshold);
  const log = envelope.map((value) => Math.log(Math.max(value, floor * 0.5, 1e-6)));
  const rhythm = log.map((value, index) => (index ? Math.abs(value - log[index - 1]) : 0) + Math.max(0, value - Math.log(Math.max(threshold, 1e-6))) * 0.35);
  return { rhythm, voiced };
}

export const pearson = (a: number[], b: number[]) => {
  const n = a.length;
  if (n < 4) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let index = 0; index < n; index += 1) { meanA += a[index]; meanB += b[index]; }
  meanA /= n;
  meanB /= n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let index = 0; index < n; index += 1) {
    const da = a[index] - meanA;
    const db = b[index] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  return varA > 1e-9 && varB > 1e-9 ? cov / Math.sqrt(varA * varB) : 0;
};

/**
 * How well one face's lip series follows the voice rhythm around `frame` (window of ±`half` samples, picture allowed
 * to lead or lag the sound by one sample). -1 when the face is seen too little in the window to judge.
 */
export function lipVoiceCorrelation(values: Array<number | null>, rhythm: number[], frame: number, half: number) {
  let best = -1;
  for (const lag of [-1, 0, 1]) {
    const a: number[] = [];
    const b: number[] = [];
    for (let index = Math.max(0, frame - half); index <= Math.min(values.length - 1, frame + half); index += 1) {
      const value = values[index];
      const audioIndex = index + lag;
      if (value == null || audioIndex < 0 || audioIndex >= rhythm.length) continue;
      a.push(value);
      b.push(rhythm[audioIndex]);
    }
    // Too little of this face in the window to judge.
    if (a.length < half) continue;
    best = Math.max(best, pearson(a, b));
  }
  return best;
}

export type SpeakingSync = {
  /** Per frame and face: how much to trust that face's mouth movement as speech (1 = unchanged). */
  factors: number[][];
  /** The voice clearly matches one face most of the time two or more faces are seen talking. */
  confident: boolean;
  /** Frames where two or more faces and a voice were present, and how many of them had a clear match. */
  contested: number;
  clear: number;
};

/**
 * Compares each face track's lip movement with the voice rhythm over a sliding window (about 2.5 s, allowing the
 * picture to lead or lag the sound by one sample) and turns the agreement into a weight for that face's mouth
 * movement. Only matters when two or more faces compete: a lone face keeps its weight, so a single speaker or a
 * voice-over never loses the camera.
 */
export function speakingSync(lips: Array<Array<number | null>>, trackIds: number[][], envelope: number[] | null, fps: number, options: { allowSingleFace?: boolean } = {}): SpeakingSync {
  const neutral = lips.map((faces) => faces.map(() => 1));
  if (!envelope || envelope.length < fps * 2) return { factors: neutral, confident: false, contested: 0, clear: 0 };
  const { rhythm, voiced } = voiceRhythm(envelope);
  const frames = lips.length;
  const half = Math.max(4, Math.round(fps * 1.25));
  // Every track's lip series, aligned to the clip timeline (null where the face is not seen).
  const series = new Map<number, Array<number | null>>();
  trackIds.forEach((ids, frame) => ids.forEach((id, faceIndex) => {
    let values = series.get(id);
    if (!values) { values = Array.from({ length: frames }, () => null); series.set(id, values); }
    values[frame] = lips[frame][faceIndex];
  }));
  const correlationAt = (values: Array<number | null>, frame: number) => lipVoiceCorrelation(values, rhythm, frame, half);
  const factors = neutral.map((row) => [...row]);
  let contested = 0;
  let clear = 0;
  for (let frame = 0; frame < frames; frame += 1) {
    const ids = trackIds[frame];
    if (ids.length === 0 || (ids.length < 2 && !options.allowSingleFace)) continue;
    let voice = 0;
    let count = 0;
    for (let index = Math.max(0, frame - 3); index <= Math.min(voiced.length - 1, frame + 3); index += 1) { count += 1; if (voiced[index]) voice += 1; }
    if (!count || voice / count < 0.4) continue;
    const correlations = ids.map((id) => correlationAt(series.get(id)!, frame));
    if (ids.length === 1) {
      // Music can show only one performer at a time. A strong, sustained lip-to-vocal rhythm match
      // can identify that singer without making this assumption in ordinary speaker-follow mode.
      if (correlations[0] >= 0.4) factors[frame][0] = Math.min(1.7, 1 + correlations[0] * 0.7);
      continue;
    }
    const ranked = [...correlations].sort((a, b) => b - a);
    contested += 1;
    if (ranked[0] >= 0.2 && ranked[0] - ranked[1] >= 0.15) clear += 1;
    correlations.forEach((correlation, faceIndex) => {
      // Lips in step with the voice: up to 1.7×; out of step: down to 0.35×. Unknown (-1): unchanged.
      factors[frame][faceIndex] = correlation <= -1 ? 1 : Math.max(0.35, Math.min(1.7, 0.75 + correlation * 1.4));
    });
  }
  return { factors, confident: contested >= fps * 3 && clear / contested >= 0.5, contested, clear };
}
