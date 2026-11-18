// Checks on a camera plan before anything is rendered. Rendering is the slow part; a plan that would make the
// camera twitch back and forth is cheap to spot here and to plan again with the calmer camera.

import type { CropKey } from "./geometry";

export type CameraJitter = { reversalsPerMinute: number; jumpsPerMinute: number; jittery: boolean };

/**
 * Counts back-and-forth moves (a move that undoes the previous one within 1.2 s) and sudden jumps (more than a
 * third of the frame within 0.3 s) that do not happen on a camera cut. More than 8 reversals or 3 jumps a minute
 * reads as a nervous camera.
 */
export function cameraJitter(keys: CropKey[], cutTimes: number[], cropWidth: number, duration: number): CameraJitter {
  const minutes = Math.max(1 / 6, duration / 60);
  const onCut = (t: number) => cutTimes.some((cut) => Math.abs(cut - t) <= 0.08);
  const moves: Array<{ t: number; end: number; delta: number }> = [];
  for (let index = 1; index < keys.length; index += 1) {
    const delta = keys[index].x - keys[index - 1].x;
    if (Math.abs(delta) < cropWidth * 0.015 || onCut(keys[index].t)) continue;
    moves.push({ t: keys[index - 1].t, end: keys[index].t, delta });
  }
  // Consecutive small steps in the same direction are one move.
  const merged: typeof moves = [];
  for (const move of moves) {
    const last = merged[merged.length - 1];
    if (last && Math.sign(last.delta) === Math.sign(move.delta) && move.t - last.end <= 0.35) { last.delta += move.delta; last.end = move.end; }
    else merged.push({ ...move });
  }
  let reversals = 0;
  for (let index = 1; index < merged.length; index += 1) {
    const before = merged[index - 1];
    const after = merged[index];
    if (Math.sign(before.delta) !== Math.sign(after.delta) && after.t - before.end <= 1.2 && Math.min(Math.abs(before.delta), Math.abs(after.delta)) >= cropWidth * 0.04) reversals += 1;
  }
  const jumps = merged.filter((move) => Math.abs(move.delta) >= cropWidth / 3 && move.end - move.t <= 0.3).length;
  const reversalsPerMinute = reversals / minutes;
  const jumpsPerMinute = jumps / minutes;
  return { reversalsPerMinute, jumpsPerMinute, jittery: reversalsPerMinute > 8 || jumpsPerMinute > 3 };
}

export type PictureProblem = { start: number; end: number };

/** Parses FFmpeg's blackdetect and freezedetect messages into black and frozen spans of the output. */
export function parsePictureProblems(log: string) {
  const black: PictureProblem[] = [];
  const frozen: PictureProblem[] = [];
  for (const match of log.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)) black.push({ start: Number(match[1]), end: Number(match[2]) });
  let freezeStart: number | null = null;
  for (const line of log.split(/\r?\n/)) {
    const start = /freeze_start:\s*([\d.]+)/.exec(line);
    if (start) { freezeStart = Number(start[1]); continue; }
    const end = /freeze_end:\s*([\d.]+)/.exec(line);
    if (end && freezeStart !== null) { frozen.push({ start: freezeStart, end: Number(end[1]) }); freezeStart = null; }
  }
  return { black, frozen, openFreezeStart: freezeStart };
}

/**
 * Reads the black and frozen spans from the file the render's picture check printed (FFmpeg's `metadata=mode=print`):
 * lines such as `lavfi.black_start=0`, `lavfi.black_end=2`, `lavfi.freezedetect.freeze_start=5` and
 * `lavfi.freezedetect.freeze_end=9`. A span still open at the end of the clip lasts until `duration`.
 */
export function parsePictureMetadata(text: string, duration: number) {
  const spans = (startKey: string, endKey: string) => {
    const found: PictureProblem[] = [];
    let open: number | null = null;
    for (const line of text.split(/\r?\n/)) {
      const start = new RegExp(`${startKey}=([0-9.]+)`).exec(line);
      if (start) { open = Number(start[1]); continue; }
      const end = new RegExp(`${endKey}=([0-9.]+)`).exec(line);
      if (end && open !== null) { found.push({ start: open, end: Number(end[1]) }); open = null; }
    }
    if (open !== null && duration > open) found.push({ start: open, end: duration });
    return found;
  };
  return { black: spans("lavfi[.]black_start", "lavfi[.]black_end"), frozen: spans("lavfi[.]freezedetect[.]freeze_start", "lavfi[.]freezedetect[.]freeze_end") };
}
