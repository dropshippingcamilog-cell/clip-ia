// Key moments of a whole sports broadcast, for choosing clips: when the score changes (goals, points) and when the
// broadcast shows replays. Only the keyframes are decoded (one every few seconds), so a full match takes little time.

import { spawn } from "node:child_process";
import { currentSignal, WorkCancelledError } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import { createScoreboardTiles, findScoreboard, replaySpans, scoreboardPresence, scoreboardSignature, scoreChanges, typicalSignature, type ScoreboardRect, type Span } from "@/lib/video/framing/scoreboard";

const WIDTH = 480;
const HEIGHT = 270;

export type SportsMoments = { scoreChanges: number[]; replays: Span[]; scoreboardFound: boolean };

/** Calls `onFrame` for every keyframe (grey 480x270, letterboxed) with its time in seconds, up to `limitSeconds`. */
function readKeyframes(sourcePath: string, limitSeconds: number, onFrame: (gray: Uint8Array, index: number) => void): Promise<number[]> {
  const frameBytes = WIDTH * HEIGHT;
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "info", ...ffmpegResourceArgs(), "-skip_frame", "nokey", "-t", limitSeconds.toFixed(1), "-i", sourcePath,
      "-an", "-sn", "-vf", `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,format=gray,showinfo`,
      "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const times: number[] = [];
    let log = "";
    child.stderr.on("data", (chunk: Buffer) => {
      log += chunk.toString("utf8");
      const lines = log.split(/\r?\n/);
      log = lines.pop() ?? "";
      for (const line of lines) {
        const match = /showinfo.*pts_time:\s*([\d.]+)/.exec(line);
        if (match) times.push(Number(match[1]));
      }
    });
    let pending: Buffer = Buffer.alloc(0);
    let index = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= frameBytes) {
        onFrame(new Uint8Array(pending.subarray(0, frameBytes)), index++);
        pending = pending.subarray(frameBytes);
      }
    });
    child.once("error", reject);
    child.once("close", () => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(new WorkCancelledError());
      resolve(times);
    });
  });
}

/** Score changes and replays of a sports video (null when no scoreboard could be found). */
export async function scanSportsMoments(sourcePath: string, durationSeconds: number): Promise<SportsMoments> {
  // First look (up to half an hour): where the scoreboard is.
  const tiles = createScoreboardTiles(WIDTH, HEIGHT, 6);
  await readKeyframes(sourcePath, Math.min(durationSeconds, 1800), (gray) => tiles.add(gray));
  const rect: ScoreboardRect | null = findScoreboard(tiles);
  if (!rect) return { scoreChanges: [], replays: [], scoreboardFound: false };
  // Second look (the whole video): how the scoreboard looks at every keyframe.
  const signatures: Float32Array[] = [];
  const times = await readKeyframes(sourcePath, durationSeconds + 1, (gray) => { signatures.push(scoreboardSignature(gray, WIDTH, HEIGHT, rect)); });
  const count = Math.min(signatures.length, times.length);
  if (count < 10) return { scoreChanges: [], replays: [], scoreboardFound: true };
  const usedSignatures = signatures.slice(0, count);
  const usedTimes = times.slice(0, count);
  const typical = typicalSignature(usedSignatures)!;
  const present = scoreboardPresence(usedSignatures, typical);
  return { scoreChanges: scoreChanges(usedSignatures, present, usedTimes), replays: replaySpans(present, usedTimes), scoreboardFound: true };
}

// The worker keeps the last few results: "find more clips" on the same match does not scan it again.
const cache = new Map<string, SportsMoments>();

export async function sportsMomentsFor(cacheKey: string, sourcePath: string, durationSeconds: number) {
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const moments = await scanSportsMoments(sourcePath, durationSeconds);
  cache.set(cacheKey, moments);
  if (cache.size > 6) cache.delete(cache.keys().next().value!);
  return moments;
}
