// Camera cuts with TransNetV2 (Soucek & Lokoc, MIT; converted to ONNX by scripts/install-vision-models.mjs), a network
// trained for shot boundaries. FFmpeg's scene score (the scan's fallback) misses soft cuts and dissolves, and fires on
// flashes and fast pans; «Escena movida» plans every framing and every view change around these cuts.
// The clip is read at 25 fps as 48x27 RGB, in windows of 100 frames that advance 50 (the authors' scheme: the middle
// 50 predictions of each window are kept). A run of frames above 0.5 is one cut, placed after its last frame.
// Opt-in (SHOT_DETECTOR=transnet). Measured on 11 clips (Nov 2026): it correctly finds no cut in hand-held clips whose
// FFmpeg "cuts" are whip pans, but those whip pans are where a framing jump hides best (motion blur), so the framing
// was steadier with FFmpeg's cuts (speaker held 89 % vs 84 %, 49 vs 71 reframes a minute) at about the same accuracy.

import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import { currentSignal } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";

const FPS = 25;
const WIDTH = 48;
const HEIGHT = 27;
const FRAME = WIDTH * HEIGHT * 3;
const WINDOW = 100;
const STEP = 50;
const THRESHOLD = 0.5;

const shotModelPath = () => process.env.SHOT_MODEL_PATH || join(process.cwd(), "var", "models", "transnetv2.onnx");
const preferred = new AsyncLocalStorage<"transnet" | "ffmpeg">();

/**
 * Runs `work` with TransNetV2 (or FFmpeg) as the cut detector for every scan it makes. Edited footage with real cuts
 * and dissolves (films, TV sports broadcasts) is where TransNetV2 earns its keep; hand-held clips keep FFmpeg's.
 */
export function withShotDetector<T>(detector: "transnet" | "ffmpeg", work: () => Promise<T>) {
  return preferred.run(detector, work);
}

/** Whether cuts come from TransNetV2 (installed, and chosen by withShotDetector or SHOT_DETECTOR=transnet). */
export const usesTransNet = () => (preferred.getStore() ?? (process.env.SHOT_DETECTOR === "transnet" ? "transnet" : "ffmpeg")) === "transnet" && existsSync(/* turbopackIgnore: true */ shotModelPath());

let sessionPromise: Promise<ort.InferenceSession | null> | undefined;
function getShotSession() {
  sessionPromise ??= ort.InferenceSession.create(shotModelPath(), { logSeverityLevel: 3, intraOpNumThreads: 2, interOpNumThreads: 1, executionMode: "sequential" })
    .then((session) => (session.inputNames.includes("frames") && session.outputNames.includes("cut") ? session : null))
    .catch((error: unknown) => {
      console.warn("Shot boundary model unavailable:", error instanceof Error ? error.message : String(error));
      return null;
    });
  return sessionPromise;
}

function decodeTinyFrames(sourcePath: string, start: number, duration: number): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", start.toFixed(3), "-t", duration.toFixed(3), "-i", sourcePath,
      "-an", "-sn", "-vf", `fps=${FPS},scale=${WIDTH}:${HEIGHT}`, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", () => resolve(null));
    child.once("close", () => {
      signal?.removeEventListener("abort", stop);
      const data = Buffer.concat(chunks);
      const frames = Math.floor(data.length / FRAME);
      resolve(frames >= 2 ? new Uint8Array(data.buffer, data.byteOffset, frames * FRAME) : null);
    });
  });
}

/** Per-frame cut probabilities in the authors' windowing (first and last frame repeated to pad). */
export async function cutProbabilities(session: ort.InferenceSession, frames: Uint8Array): Promise<Float32Array> {
  const count = frames.length / FRAME;
  const endPad = 25 + STEP - (count % STEP || STEP);
  const total = 25 + count + endPad;
  const frameAt = (index: number) => Math.min(count - 1, Math.max(0, index - 25));
  const result = new Float32Array(count);
  for (let from = 0; from + WINDOW <= total; from += STEP) {
    const input = new Uint8Array(WINDOW * FRAME);
    for (let offset = 0; offset < WINDOW; offset += 1) {
      const source = frameAt(from + offset) * FRAME;
      input.set(frames.subarray(source, source + FRAME), offset * FRAME);
    }
    const output = await session.run({ frames: new ort.Tensor("uint8", input, [1, WINDOW, HEIGHT, WIDTH, 3]) });
    const cut = output.cut.data as Float32Array;
    for (let offset = 25; offset < 75; offset += 1) {
      const index = from + offset - 25;
      if (index < count) result[index] = cut[offset];
    }
  }
  return result;
}

/** Cut times (seconds from `start`) from per-frame probabilities: one cut per run above the threshold, after its end. */
export function cutsFromProbabilities(probabilities: ArrayLike<number>, fps = FPS, threshold = THRESHOLD) {
  const cuts: number[] = [];
  for (let index = 0; index < probabilities.length; index += 1) {
    if (probabilities[index] <= threshold) continue;
    let end = index;
    while (end + 1 < probabilities.length && probabilities[end + 1] > threshold) end += 1;
    if (end + 1 < probabilities.length) cuts.push((end + 1) / fps);
    index = end;
  }
  return cuts;
}

/** The clip's camera cuts (seconds from `start`), or null without the model (the scan then keeps FFmpeg's). */
export async function detectShotCuts(sourcePath: string, start: number, duration: number): Promise<number[] | null> {
  if (!usesTransNet()) return null;
  const session = await getShotSession();
  if (!session) return null;
  const frames = await decodeTinyFrames(sourcePath, start, duration);
  if (!frames) return null;
  return cutsFromProbabilities(await cutProbabilities(session, frames));
}
