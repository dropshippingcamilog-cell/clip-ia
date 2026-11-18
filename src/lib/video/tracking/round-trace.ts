import { analyseFrames } from "./frames";

// How much the picture moves, frame after frame, around a movement peak of an action video. A compilation of rounds
// (RUNIT) shows a frozen title card between them: motion drops to exactly zero for a moment, while a round keeps moving.
// The trace finds those frozen stretches, so a clip is cut before the card, and the instant of strongest movement,
// which is where the impact is (the sampled peaks only say which 8-second stretch it is in).

export type RoundTrace = {
  /** Frozen or near-frozen stretches (seconds of the whole video): a title card, a freeze frame. */
  breaks: Array<{ from: number; to: number }>;
  /** Where the movement is strongest, or null when there is not enough picture. */
  impact: number | null;
};

const FPS = 8;
/** Mean grey-level change under this between two frames is a still picture. */
const STILL = 1.2;
/** A still picture this many frames in a row (≈ 0.4 s) is a break, not a quiet moment of play. */
const MIN_STILL_FRAMES = 3;
/** Changes above this are camera cuts: they say nothing about how much the action moves. */
const CUT_SPIKE = 35;

/** The pure part: `diffs[i]` is the change between frame i and i + 1, `times[i]` the second of frame i + 1. */
export function analyseTrace(times: number[], diffs: number[]): RoundTrace {
  const breaks: RoundTrace["breaks"] = [];
  let runStart = -1;
  for (let index = 0; index <= diffs.length; index += 1) {
    const still = index < diffs.length && diffs[index] < STILL;
    if (still && runStart < 0) runStart = index;
    if (!still && runStart >= 0) {
      if (index - runStart >= MIN_STILL_FRAMES) breaks.push({ from: times[runStart] - 1 / FPS, to: times[index - 1] });
      runStart = -1;
    }
  }
  // The strongest second of movement (cut spikes left out), centred.
  const window = FPS;
  let impact: number | null = null;
  let best = 0;
  for (let index = 0; index + window <= diffs.length; index += 1) {
    let sum = 0;
    for (let offset = 0; offset < window; offset += 1) sum += diffs[index + offset] < CUT_SPIKE ? diffs[index + offset] : 0;
    if (sum > best) { best = sum; impact = times[index + Math.floor(window / 2)]; }
  }
  return { breaks, impact };
}

/** The trace of [from, to] of a video file (a small grey stream at 8 frames per second: cheap for a few seconds). */
export async function traceRound(sourcePath: string, from: number, to: number): Promise<RoundTrace> {
  const start = Math.max(0, from);
  const times: number[] = [];
  const diffs: number[] = [];
  let previous: Buffer | null = null;
  let count = 0;
  await analyseFrames(sourcePath, start, Math.max(1, to - start), async (frame) => {
    if (previous) {
      let sum = 0;
      for (let index = 0; index < frame.length; index += 1) sum += Math.abs(frame[index] - previous[index]);
      diffs.push(sum / frame.length);
      times.push(start + count / FPS);
    }
    previous = Buffer.from(frame);
    count += 1;
  }, { width: 64, height: 48, fps: FPS, pixelFormat: "gray" });
  return analyseTrace(times, diffs);
}
