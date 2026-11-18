// Pure parts of the edit signals (testable without FFmpeg).

export type EditMomentKind = "loud" | "laugh" | "shout" | "impact" | "drop" | "keyword";
export type EditMoment = { t: number; kind: EditMomentKind; strength: number };
export type EditSignals = {
  duration: number;
  moments: EditMoment[];
  beats: number[];
  drop: number | null;
  /** The clip has steady music (regular beats). */
  musical: boolean;
  faces: Array<{ t: number; cx: number; cy: number }>;
};

/** Beats (onset peaks), the drop (the biggest rise of loudness) and whether the beats are regular enough to be music. */
export function analyseBeats(onset: ArrayLike<number>, rmsDb: ArrayLike<number>, step: number, duration: number) {
  const values = Array.from(onset);
  if (values.length < 20) return { beats: [] as number[], drop: null as number | null, musical: false };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const deviation = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
  const threshold = mean + 1.1 * deviation;
  const radius = Math.max(1, Math.round(0.12 / step));
  const beats: number[] = [];
  for (let index = radius; index < values.length - radius; index += 1) {
    const value = values[index];
    if (value < threshold) continue;
    let peak = true;
    for (let other = index - radius; other <= index + radius; other += 1) if (values[other] > value) { peak = false; break; }
    const t = index * step;
    if (peak && t > 0.15 && t < duration - 0.15 && (!beats.length || t - beats[beats.length - 1] >= 0.25)) beats.push(Number(t.toFixed(3)));
  }
  const gaps = beats.slice(1).map((t, index) => t - beats[index]).filter((gap) => gap <= 1.5);
  const gapMean = gaps.length ? gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length : 0;
  const gapDeviation = gaps.length ? Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - gapMean) ** 2, 0) / gaps.length) : 1;
  const musical = gaps.length >= 8 && gapDeviation / Math.max(0.01, gapMean) < 0.35 && beats.length / Math.max(1, duration) >= 0.8;

  const rms = Array.from(rmsDb);
  const window = Math.max(1, Math.round(1 / step));
  let drop: number | null = null;
  let bestRise = 6;
  for (let index = window; index < rms.length - window; index += Math.max(1, Math.round(window / 4))) {
    const before = rms.slice(index - window, index).reduce((sum, value) => sum + value, 0) / window;
    const after = rms.slice(index, index + window).reduce((sum, value) => sum + value, 0) / window;
    const t = index * step;
    if (after - before > bestRise && t > 1 && t < duration - 1) { bestRise = after - before; drop = Number(t.toFixed(3)); }
  }
  return { beats, drop: musical ? drop : drop !== null && bestRise > 9 ? drop : null, musical };
}
