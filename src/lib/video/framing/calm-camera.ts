// Cámara tranquila. La cámara clásica (planCrop con `responsive: true`) vuelve a apuntar en cada muestra cuando el
// objetivo sale de una zona muerta de solo el 6-12 % del recorte: con un balón, una jugada o varias personas hablando
// eso son unos 250-290 movimientos por minuto, con 40-55 idas y vueltas, y el encuadre se ve «temblar». Aquí está lo
// que lo calma, hecho a la medida de cada modo:
//   - dentro de cada toma (entre cortes de la transmisión) el objetivo se promedia, y una toma tan corta que no da
//     tiempo a seguir nada (menos de 1,2-1,8 s) se queda en una sola posición;
//   - tras un corte, la primera posición se toma de la mediana del primer instante, no de la primera muestra (que
//     suele llegar con el fundido de la toma anterior);
//   - la cámara de resorte (planCrop `responsive: "smooth"`) con una zona muerta grande: se queda quieta mientras el
//     objetivo está cómodo en el cuadro y solo se mueve cuando de verdad se va.

import type { CutMarks } from "./geometry";
import { medianSmooth } from "./crop-path";

export type CameraStyle = {
  /** Samples averaged on each side, inside a shot. */
  smoothRadius: number;
  /** Radius of the median filter that removes spikes. */
  medianRadius: number;
  /** A shot shorter than this holds one position (seconds). */
  holdShotSeconds: number;
  /** Zone where the subject can move without the camera moving, as a fraction of the crop width. */
  deadZone: number;
  /** Seconds the camera takes to get 95 % of the way to a new position. */
  panSeconds: number;
};

export const CAMERA_STYLES = {
  /** Several people talking: stay on the speaker, follow a real move or a change of speaker, nothing smaller. */
  group: { smoothRadius: 2, medianRadius: 2, holdShotSeconds: 1.2, deadZone: 0.13, panSeconds: 0.8 },
  /** Sports and action with no subject marked by hand: keep the play in the middle part of the frame. */
  // Measured on a real football broadcast: the strongest moving region jumps between 12 % and 82 % of the width every
  // half second, so the target needs a long median (about a second) and a wide dead zone: 7.4 -> 2.0 widths a minute.
  action: { smoothRadius: 6, medianRadius: 8, holdShotSeconds: 2.4, deadZone: 0.25, panSeconds: 1.2 },
  /** A football whose ball was chosen by hand: the wide view, held steady. */
  football: { smoothRadius: 4, medianRadius: 4, holdShotSeconds: 2.2, deadZone: 0.2, panSeconds: 1.0 },
} as const satisfies Record<string, CameraStyle>;

type Point = { t: number; cx: number };

/** First sample of every shot (index 0 starts the first one). */
function shotStarts(length: number, cuts: CutMarks) {
  const starts = [0];
  for (let index = 1; index < length; index += 1) if (cuts[index] != null) starts.push(index);
  return starts;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Average of the neighbours inside each shot; never mixes samples across a cut. */
export function smoothInShots(points: Point[], cuts: CutMarks, radius: number): Point[] {
  if (radius < 1) return points;
  const starts = shotStarts(points.length, cuts);
  const result = points.map((point) => ({ ...point }));
  starts.forEach((from, shot) => {
    const to = (starts[shot + 1] ?? points.length) - 1;
    for (let index = from; index <= to; index += 1) {
      let sum = 0;
      let count = 0;
      for (let other = Math.max(from, index - radius); other <= Math.min(to, index + radius); other += 1) { sum += points[other].cx; count += 1; }
      result[index].cx = sum / count;
    }
  });
  return result;
}

/** A shot too short to follow anything keeps one position, the median of the shot. */
export function holdShortShots(points: Point[], cuts: CutMarks, seconds: number): Point[] {
  if (seconds <= 0 || points.length < 2) return points;
  const interval = (points[points.length - 1].t - points[0].t) / (points.length - 1);
  const starts = shotStarts(points.length, cuts);
  const result = points.map((point) => ({ ...point }));
  starts.forEach((from, shot) => {
    const to = (starts[shot + 1] ?? points.length) - 1;
    if ((to - from + 1) * interval >= seconds) return;
    const held = median(points.slice(from, to + 1).map((point) => point.cx));
    for (let index = from; index <= to; index += 1) result[index].cx = held;
  });
  return result;
}

/** After a cut the first positions are the median of the first instant of the shot, so the camera lands in the right place. */
export function steadyShotStarts(points: Point[], cuts: CutMarks, seconds = 0.7): Point[] {
  if (points.length < 2) return points;
  const interval = (points[points.length - 1].t - points[0].t) / (points.length - 1);
  const count = Math.max(2, Math.round(seconds / Math.max(0.02, interval)));
  const starts = shotStarts(points.length, cuts);
  const result = points.map((point) => ({ ...point }));
  starts.forEach((from, shot) => {
    const to = (starts[shot + 1] ?? points.length) - 1;
    if (to - from + 1 < count * 2) return;
    const steady = median(points.slice(from, from + count).map((point) => point.cx));
    for (let index = from; index < from + count; index += 1) result[index].cx = steady;
  });
  return result;
}

/** The target path with the calm treatment of a style (see the notes at the top). */
export function calmPath(points: Point[], cuts: CutMarks, style: CameraStyle): Point[] {
  const held = holdShortShots(points, cuts, style.holdShotSeconds);
  const smoothed = smoothInShots(held, cuts, style.smoothRadius);
  return steadyShotStarts(medianSmooth(smoothed, cuts, style.medianRadius), cuts);
}

/**
 * In a multi-person interview, hold the established crop through unconfirmed distant face changes.
 * Only a visually confirmed speaker handoff may move the anchor to another participant; camera cuts
 * always reset it. This prevents a tentative turn from panning through the empty space between people.
 */
export function holdUnconfirmedSpeakerChanges(
  points: Point[],
  cuts: CutMarks,
  confirmedHandoffs: Array<{ start: number; end: number }>,
  maxUnconfirmedDrift: number,
  /**
   * Optional safety net: whether the held crop (centred on `anchor`) still shows a face around sample `index`. A hold
   * that frames nobody (the anchor came from the previous shot, or its person left) is dropped for the target path,
   * because an empty frame is worse than an unconfirmed pan. Without it the hold behaves as before.
   */
  anchorShowsFace?: (index: number, anchor: number) => boolean,
): Point[] {
  if (points.length < 2 || !Number.isFinite(maxUnconfirmedDrift) || maxUnconfirmedDrift < 0) return points;
  const result = points.map((point) => ({ ...point }));
  let anchor = points[0].cx;
  let handoffIndex = 0;
  const sortedHandoffs = confirmedHandoffs.filter((turn) => Number.isFinite(turn.start) && Number.isFinite(turn.end) && turn.end >= turn.start)
    .slice().sort((a, b) => a.start - b.start);
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    while (handoffIndex < sortedHandoffs.length && sortedHandoffs[handoffIndex].end < point.t) handoffIndex += 1;
    const handoff = sortedHandoffs[handoffIndex];
    if (handoff && point.t >= handoff.start && point.t <= handoff.end) {
      anchor = point.cx;
      result[index] = { ...point };
      continue;
    }
    // A camera cut alone is not proof that the active speaker changed. A sustained, voice-active
    // solo face or a reliable voice-to-face handoff must confirm the new target first.
    const anchorFramesSomeone = !anchorShowsFace || anchorShowsFace(index, anchor);
    if (cuts[index] != null) {
      if (anchorFramesSomeone) result[index] = { ...point, cx: anchor };
      else { anchor = point.cx; result[index] = { ...point }; }
      continue;
    }
    if (Math.abs(point.cx - anchor) > maxUnconfirmedDrift) {
      if (anchorFramesSomeone) result[index] = { ...point, cx: anchor };
      else { anchor = point.cx; result[index] = { ...point }; }
    } else result[index] = { ...point };
  }
  return result;
}

/** A confirmed speaker can be outside the held crop even when its face track itself did not move. */
export function speakerCropNeedsHandoff(previousCenter: number | null | undefined, targetCenter: number | null | undefined, faceLeft: number | null | undefined, faceRight: number | null | undefined, cropFraction: number) {
  if (previousCenter == null || targetCenter == null || !Number.isFinite(previousCenter) || !Number.isFinite(targetCenter)) return false;
  const distantChange = Math.abs(targetCenter - previousCenter) >= Math.max(0.18, cropFraction * 0.5);
  if (faceLeft == null || faceRight == null || !Number.isFinite(faceLeft) || !Number.isFinite(faceRight)) return distantChange;
  const margin = cropFraction * 0.04;
  const cropContainsFace = (center: number) => faceLeft >= center - cropFraction / 2 + margin && faceRight <= center + cropFraction / 2 - margin;
  return distantChange || (!cropContainsFace(previousCenter) && cropContainsFace(targetCenter));
}

export type SoloSpeakerEvidenceSample = { t: number; track: number | null; active: boolean };

/** Consecutive single-face shots with enough speech-active samples to safely establish a new speaker. */
export function sustainedSoloSpeakerWindows(
  samples: SoloSpeakerEvidenceSample[],
  cuts: CutMarks,
  minimumSeconds = 1.2,
  minimumActiveSamples = 6,
): Array<{ startIndex: number; endIndex: number; start: number; end: number; track: number }> {
  if (samples.length < 2 || minimumSeconds <= 0 || minimumActiveSamples < 1) return [];
  const windows: Array<{ startIndex: number; endIndex: number; start: number; end: number; track: number }> = [];
  let runStart = -1;
  let runTrack = -1;
  let activeSamples = 0;
  const finish = (endIndex: number) => {
    if (runStart < 0 || endIndex < runStart) return;
    const start = samples[runStart].t;
    const end = samples[endIndex].t;
    if (end - start >= minimumSeconds && activeSamples >= minimumActiveSamples) {
      windows.push({ startIndex: runStart, endIndex, start, end, track: runTrack });
    }
    runStart = -1;
    runTrack = -1;
    activeSamples = 0;
  };
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const valid = Number.isFinite(sample.t) && Number.isSafeInteger(sample.track) && (sample.track ?? -1) >= 0;
    const previous = samples[index - 1];
    const interrupted = runStart >= 0 && (cuts[index] != null || !valid || sample.track !== runTrack
      || Boolean(previous && sample.t - previous.t > 0.35));
    if (interrupted) finish(index - 1);
    if (!valid) continue;
    if (runStart < 0) {
      runStart = index;
      runTrack = sample.track!;
    }
    if (sample.active) activeSamples += 1;
  }
  finish(samples.length - 1);
  return windows;
}

/**
 * How much a camera moves, ignoring the jumps that land on a camera cut: moves, distance (in source widths) and
 * direction reversals per minute inside shots. What the measures of the owner's clips use (see the tests).
 */
export function cameraMotion(keys: Array<{ t: number; x: number }>, sourceWidth: number, duration: number) {
  let moves = 0;
  let distance = 0;
  let reversals = 0;
  let lastSign = 0;
  for (let index = 1; index < keys.length; index += 1) {
    const dt = keys[index].t - keys[index - 1].t;
    const delta = (keys[index].x - keys[index - 1].x) / sourceWidth;
    if (Math.abs(delta) < 0.004) continue;
    // A jump of less than 0.06 s is the camera following a cut of the video.
    if (dt <= 0.06) { lastSign = 0; continue; }
    moves += 1;
    distance += Math.abs(delta);
    const sign = Math.sign(delta);
    if (lastSign && sign !== lastSign) reversals += 1;
    lastSign = sign;
  }
  const minutes = Math.max(1 / 6, duration / 60);
  return { movesPerMinute: moves / minutes, travelPerMinute: distance / minutes, reversalsPerMinute: reversals / minutes };
}
