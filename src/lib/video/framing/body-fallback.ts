import type { CutMarks } from "./geometry";

// Simple «Seguir hablante»: when no face is found for a few seconds (the head is out of the picture, someone is turned
// away or on the phone), the camera used to hold its last position, often on the gap between two people. The body of
// whoever talks and gestures still moves, so the strongest sustained movement of the shot stands in for the missing
// face. Only faceless stretches are touched; every sample with a face keeps its position.

export type BodyMotionSample = { actions: Array<{ cx: number; energy: number }> };
export type BodyFallbackSample = { t: number; cx: number | null };
export type BodyFallbackOptions = {
  /** Shortest faceless stretch worth replacing (seconds); shorter ones keep the existing hold. */
  minGapSeconds?: number;
  /** Share of the stretch's samples that must show movement, otherwise it is left alone. */
  minMotionShare?: number;
  /** Half-width of the median window that steadies the followed movement (seconds). */
  windowSeconds?: number;
};

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** The position of the strongest movement in each sample, or null when nothing moved. */
const strongestMotion = (sample: BodyMotionSample | undefined) =>
  (sample?.actions ?? []).reduce<{ cx: number; energy: number } | null>((best, action) =>
    Number.isFinite(action.cx) && action.cx >= 0 && action.cx <= 1 && (!best || action.energy > best.energy) ? action : best, null);

/**
 * Fills faceless stretches (`cx` null for at least `minGapSeconds` inside one camera shot) with the median position of
 * the strongest movement around each sample. Returns the samples and how many were filled.
 */
export function bodyFallbackPath(samples: BodyFallbackSample[], motion: BodyMotionSample[], cuts: CutMarks, options: BodyFallbackOptions = {}): { samples: BodyFallbackSample[]; filled: number } {
  const minGap = options.minGapSeconds ?? 2;
  const minShare = options.minMotionShare ?? 0.4;
  const window = options.windowSeconds ?? 1.5;
  const result = samples.map((sample) => ({ ...sample }));
  if (samples.length < 2) return { samples: result, filled: 0 };
  const interval = samples[1].t - samples[0].t;
  if (!(interval > 0)) return { samples: result, filled: 0 };

  let filled = 0;
  let index = 0;
  while (index < samples.length) {
    if (samples[index].cx !== null) { index += 1; continue; }
    // A faceless run, cut at every camera cut so a new shot is judged on its own.
    const start = index;
    let end = index;
    while (end + 1 < samples.length && samples[end + 1].cx === null && cuts[end + 1] == null) end += 1;
    index = end + 1;
    if ((end - start + 1) * interval < minGap) continue;

    const found = Array.from({ length: end - start + 1 }, (_, offset) => strongestMotion(motion[start + offset]));
    if (found.filter(Boolean).length < (end - start + 1) * minShare) continue;
    for (let offset = 0; offset <= end - start; offset += 1) {
      const near: number[] = [];
      for (let other = 0; other <= end - start; other += 1) {
        const action = found[other];
        if (action && Math.abs(samples[start + other].t - samples[start + offset].t) <= window) near.push(action.cx);
      }
      if (!near.length) continue;
      result[start + offset].cx = median(near);
      filled += 1;
    }
  }
  return { samples: result, filled };
}
