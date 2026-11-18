// Helpers for a stream whose webcam overlay changes place during a clip (see planStreamerLayout's `segments`).

import type { Panel } from "./streamer-panels";

export type SpanLike = { start: number; end: number };

/** One place of the overlay with its stretch of the clip and the way the game panel moves in it (clip-relative seconds). */
export type StreamerShot = SpanLike & { camera: Panel; game: Panel; gameX?: string | null; gameFit?: boolean; gameZoom?: { factor: number; anchorY: number } | null };

/** The seconds (from the start of the clip) of the cuts of the picture, from the clip scan's sample times and cut marks. */
export const cutTimesOf = (times: number[], cuts: ReadonlyArray<number | null | undefined>): number[] => times.filter((_, index) => cuts[index] != null);

type Placed = SpanLike & { changeBetween?: { from: number; to: number } };

/**
 * A change of place happens at a cut of the picture (the stream switched scene), but the sampled frames only say it is
 * somewhere between two of them. Each change moves to the cut inside that window nearest to its middle; without one it
 * stays in the middle. Returns the same stretches, contiguous, from the first start to the last end.
 */
export function snapStreamerChanges<T extends Placed>(segments: T[], cutTimes: number[]): T[] {
  const result = segments.map((segment) => ({ ...segment }));
  for (let index = 1; index < result.length; index += 1) {
    const window = result[index].changeBetween;
    if (!window) continue;
    const middle = (window.from + window.to) / 2;
    const inside = cutTimes.filter((time) => time >= window.from - 1e-6 && time <= window.to + 1e-6).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
    const at = inside[0] ?? middle;
    result[index - 1].end = at;
    result[index].start = at;
  }
  return result;
}

/** The parts of `spans` that fall inside `window`, dropping what is shorter than `minimum` seconds. */
export function intersectSpans(spans: SpanLike[], window: SpanLike, minimum = 0.05): SpanLike[] {
  const parts: SpanLike[] = [];
  for (const span of spans) {
    const start = Math.max(span.start, window.start);
    const end = Math.min(span.end, window.end);
    if (end - start >= minimum) parts.push({ start, end });
  }
  return parts;
}
