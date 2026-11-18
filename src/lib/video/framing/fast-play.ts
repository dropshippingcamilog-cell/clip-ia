// Fast plays and lost balls: a 9:16 strip that chases a fast counter-attack or a ball that vanished for a moment
// lets the action escape. During those moments the shot opens up (a wider picture over a blurred background, as in
// "follow the speaker") and closes again when the play calms down.

import type { CutMarks } from "./geometry";

export type WideSpan = { start: number; end: number };

/**
 * Spans where the followed action moves fast for at least half a second (source widths per second, median over half a second) or where the
 * ball is lost (`extra`). Short gaps are bridged, every span gets a little room before and after, and spans shorter
 * than `minimumSeconds` are dropped so the shot does not pump in and out.
 */
export function planWideSpans(points: Array<{ t: number; cx: number }>, cuts: CutMarks, duration: number, options: { speed?: number; minimumSeconds?: number; extra?: WideSpan[] } = {}): WideSpan[] {
  // 0.22 source widths a second is about 0.7 portrait frames a second: faster than a 9:16 strip can follow calmly.
  const threshold = options.speed ?? 0.22;
  const minimum = options.minimumSeconds ?? 1.5;
  const speeds = points.map((point, index) => {
    if (index === 0 || cuts[index] != null) return 0;
    const dt = point.t - points[index - 1].t;
    return dt > 0 ? Math.abs(point.cx - points[index - 1].cx) / dt : 0;
  });
  const interval = points.length > 1 ? (points[points.length - 1].t - points[0].t) / (points.length - 1) : 0.125;
  const half = Math.max(1, Math.round(0.25 / Math.max(0.02, interval)));
  // The median over half a second: a single jump of the path does not count, a sustained run does.
  const fast = speeds.map((_, index) => {
    const window = speeds.slice(Math.max(0, index - half), Math.min(speeds.length, index + half + 1)).sort((x, y) => x - y);
    return window.length ? window[Math.floor(window.length / 2)] >= threshold : false;
  });
  const raw: WideSpan[] = [];
  fast.forEach((isFast, index) => {
    if (!isFast) return;
    const t = points[index].t;
    const last = raw[raw.length - 1];
    if (last && t - last.end <= 1) last.end = t;
    else raw.push({ start: t, end: t });
  });
  // A single jump of the path (a re-aim) is not a fast play: the speed must hold for half a second.
  const sustained = raw.filter((span) => span.end - span.start >= 0.5);
  const padded = [...sustained.map((span) => ({ start: span.start - 0.35, end: span.end + 0.35 })), ...(options.extra ?? [])]
    .map((span) => ({ start: Math.max(0, span.start), end: Math.min(duration, span.end) }))
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start);
  const merged: WideSpan[] = [];
  for (const span of padded) {
    const last = merged[merged.length - 1];
    if (last && span.start - last.end <= 1) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged.filter((span) => span.end - span.start >= minimum).map((span) => ({ start: Number(span.start.toFixed(3)), end: Number(span.end.toFixed(3)) }));
}
