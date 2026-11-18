// When somebody is speaking, with Silero VAD (MIT; scripts/install-vision-models.mjs). The scan's voice envelope is
// loudness in the speech band, which music, laughter and crowd noise also fill. Silero gives the probability of speech
// every 32 ms; «Escena movida» uses it so the active speaker model does not chase mouths while nobody talks.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import { currentSignal } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";

const RATE = 16000;
const CHUNK = 512;
const CONTEXT = 64;

const vadModelPath = () => process.env.VAD_MODEL_PATH || join(process.cwd(), "var", "models", "silero_vad.onnx");

let sessionPromise: Promise<ort.InferenceSession | null> | undefined;
function getVadSession() {
  if (!existsSync(/* turbopackIgnore: true */ vadModelPath())) return Promise.resolve(null);
  sessionPromise ??= ort.InferenceSession.create(vadModelPath(), { logSeverityLevel: 3, intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: "sequential" })
    .then((session) => (session.inputNames.includes("input") && session.inputNames.includes("state") ? session : null))
    .catch((error: unknown) => {
      console.warn("Voice activity model unavailable:", error instanceof Error ? error.message : String(error));
      return null;
    });
  return sessionPromise;
}

function decodeVoice(sourcePath: string, start: number, duration: number): Promise<Float32Array | null> {
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", start.toFixed(3), "-t", duration.toFixed(3), "-i", sourcePath,
      "-vn", "-sn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", () => resolve(null));
    child.once("close", () => {
      signal?.removeEventListener("abort", stop);
      const data = Buffer.concat(chunks);
      const samples = new Float32Array(Math.floor(data.length / 2));
      for (let index = 0; index < samples.length; index += 1) samples[index] = data.readInt16LE(index * 2) / 32768;
      resolve(samples.length >= CHUNK ? samples : null);
    });
  });
}

/** Speech probability of every 32 ms chunk (Silero VAD v5: 64 samples of context before each 512-sample chunk). */
export async function speechProbabilities(session: ort.InferenceSession, samples: Float32Array): Promise<Float32Array> {
  const chunks = Math.floor(samples.length / CHUNK);
  const result = new Float32Array(chunks);
  let state: ort.TypedTensor<"float32"> = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  const rate = new ort.Tensor("int64", BigInt64Array.from([BigInt(RATE)]), []);
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const input = new Float32Array(CONTEXT + CHUNK);
    const from = chunk * CHUNK;
    if (from >= CONTEXT) input.set(samples.subarray(from - CONTEXT, from), 0);
    input.set(samples.subarray(from, from + CHUNK), CONTEXT);
    const output = await session.run({ input: new ort.Tensor("float32", input, [1, CONTEXT + CHUNK]), state, sr: rate });
    result[chunk] = (output.output.data as Float32Array)[0];
    state = output.stateN as ort.TypedTensor<"float32">;
  }
  return result;
}

/**
 * Speech probability at each scan sample (`fps` a second, from `start`), the highest of the chunks it covers; null
 * without the model or without audio.
 */
export async function speechAtSamples(sourcePath: string, start: number, duration: number, fps: number, samples: number): Promise<number[] | null> {
  if (process.env.CLIPS_VOICE_ACTIVITY === "false") return null;
  const session = await getVadSession();
  if (!session) return null;
  const audio = await decodeVoice(sourcePath, start, duration);
  if (!audio) return null;
  const chunks = await speechProbabilities(session, audio);
  const perChunk = CHUNK / RATE;
  return Array.from({ length: samples }, (_, index) => {
    const from = Math.floor((index / fps - 0.5 / fps) / perChunk);
    const to = Math.ceil((index / fps + 0.5 / fps) / perChunk);
    let best = 0;
    for (let chunk = Math.max(0, from); chunk < Math.min(chunks.length, to); chunk += 1) best = Math.max(best, chunks[chunk]);
    return Math.round(best * 100) / 100;
  });
}

/**
 * Stretches of speech (seconds from `start`): chunks above 0.5 joined across gaps under 0.25 s, at least 0.2 s long;
 * null without the model or without audio.
 */
export async function speechSpans(sourcePath: string, start: number, duration: number): Promise<Array<{ start: number; end: number }> | null> {
  if (process.env.CLIPS_VOICE_ACTIVITY === "false") return null;
  const session = await getVadSession();
  if (!session) return null;
  const audio = await decodeVoice(sourcePath, start, duration);
  if (!audio) return null;
  return spansFromProbabilities(await speechProbabilities(session, audio));
}

export function spansFromProbabilities(chunks: ArrayLike<number>, threshold = 0.5) {
  const perChunk = CHUNK / RATE;
  const spans: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < chunks.length; index += 1) {
    if (chunks[index] < threshold) continue;
    const from = index * perChunk;
    const last = spans.at(-1);
    if (last && from - last.end < 0.25) last.end = (index + 1) * perChunk;
    else spans.push({ start: from, end: (index + 1) * perChunk });
  }
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return spans.filter((span) => span.end - span.start >= 0.2).map((span) => ({ start: round(span.start), end: round(span.end) }));
}
