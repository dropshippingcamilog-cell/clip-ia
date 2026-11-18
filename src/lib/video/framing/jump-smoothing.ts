// Softens sudden camera jumps that are not a real camera cut. A speaker-tracking move of more than a third of the
// frame within 0.3 s that does not land on a cut of the source reads as a glitch; stretching the move over ~0.7 s
// keeps the same destination but lets the eye follow it. Opt-in (`smoothJumps`); the default path never calls this.

import { cropExpression } from "./crop-path";
import type { CropKey } from "./geometry";

const CUT_TOLERANCE = 0.08;
const MIN_STEP_FRACTION = 0.015;
const MIN_GAIN = 0.05;

export type SmoothJumpsOptions = { duration?: number; minDuration?: number };

type Move = { t: number; end: number; delta: number; startIdx: number; endIdx: number };

/**
 * Returns keys where every abrupt jump (same detection as `cameraJitter`) takes at least `minDuration` seconds.
 * The arrival key moves later, never past the midpoint to the next key. Jumps on a cut are untouched. When nothing
 * changes the very same array is returned.
 */
export function smoothAbruptJumps(keys: CropKey[], cutTimes: number[], cropWidth: number, options: SmoothJumpsOptions = {}): CropKey[] {
  const minDuration = options.minDuration ?? 0.7;
  if (keys.length < 2 || !(cropWidth > 0)) return keys;
  const onCut = (t: number) => cutTimes.some((cut) => Math.abs(cut - t) <= CUT_TOLERANCE);
  const moves: Move[] = [];
  for (let index = 1; index < keys.length; index += 1) {
    const delta = keys[index].x - keys[index - 1].x;
    if (Math.abs(delta) < cropWidth * MIN_STEP_FRACTION || onCut(keys[index].t)) continue;
    moves.push({ t: keys[index - 1].t, end: keys[index].t, delta, startIdx: index - 1, endIdx: index });
  }
  const merged: Move[] = [];
  for (const move of moves) {
    const last = merged[merged.length - 1];
    if (last && Math.sign(last.delta) === Math.sign(move.delta) && move.t - last.end <= 0.35) { last.delta += move.delta; last.end = move.end; last.endIdx = move.endIdx; }
    else merged.push({ ...move });
  }
  let result: CropKey[] | null = null;
  for (const move of merged) {
    const span = move.end - move.t;
    if (Math.abs(move.delta) < cropWidth / 3 || span > 0.3 || span <= 0) continue;
    let touchesCut = false;
    for (let index = move.startIdx + 1; index <= move.endIdx; index += 1) if (onCut(keys[index].t)) touchesCut = true;
    if (touchesCut) continue;
    const next = keys[move.endIdx + 1];
    let newEnd = Math.max(move.end, move.t + minDuration);
    if (next) newEnd = Math.min(newEnd, move.end + (next.t - move.end) * 0.5);
    else if (options.duration !== undefined) newEnd = Math.min(newEnd, options.duration);
    if (newEnd - move.end < MIN_GAIN) continue;
    const scale = (newEnd - move.t) / span;
    result ??= keys.map((key) => ({ ...key }));
    for (let index = move.startIdx + 1; index <= move.endIdx; index += 1) result[index].t = move.t + (keys[index].t - move.t) * scale;
  }
  return result ?? keys;
}

type PlanWithKeys = { keys: CropKey[]; expression: string; keyframes?: number; cropWidth: number; wide?: { keys: CropKey[]; expression: string } | null };

/** Applies `smoothAbruptJumps` to a follow plan (and its wide variant). Returns the same plan when nothing changes. */
export function smoothPlanJumps<T extends PlanWithKeys>(plan: T, cutTimes: number[], options: SmoothJumpsOptions = {}): T {
  let next = plan;
  const keys = smoothAbruptJumps(plan.keys, cutTimes, plan.cropWidth, options);
  if (keys !== plan.keys) next = { ...next, keys, keyframes: keys.length, expression: cropExpression(keys) };
  if (plan.wide) {
    const wideKeys = smoothAbruptJumps(plan.wide.keys, cutTimes, plan.cropWidth, options);
    if (wideKeys !== plan.wide.keys) next = { ...next, wide: { ...plan.wide, keys: wideKeys, expression: cropExpression(wideKeys) } };
  }
  return next;
}
