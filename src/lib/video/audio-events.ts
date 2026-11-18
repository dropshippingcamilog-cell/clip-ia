// Optional local YAMNet classifier: Audio Magic's Apache-2.0 ONNX export of Google's model.
// The selected AudioSet class indices correspond to labels published under CC BY 4.0.

import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import { currentSignal, WorkCancelledError } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import type { AudioEnergyCue, AudioEventCue } from "@/lib/clips/select";

const SAMPLE_RATE = 16_000;
const PATCH_MIN_SAMPLES = 15_360; // YAMNet's first 0.96-second frame.
const WINDOW_SECONDS = 1.44; // Two overlapping YAMNet frames around the measured peak.
const MAX_WINDOWS = 12;
const MIN_SPACING_SECONDS = 8;
const MIN_EVENT_CONFIDENCE = 0.3;
const MAX_CONCURRENT_WINDOWS = 2;

// Labels are grouped so nested AudioSet classes (for example, giggle and laughter) become one useful cue.
const EVENT_GROUPS: Array<{ label: string; classes: number[] }> = [
  { label: "laughter", classes: [13, 14, 15, 16, 17, 18] },
  { label: "applause", classes: [58, 62] },
  { label: "cheering or crowd", classes: [8, 61, 64] },
  { label: "crowd chatter", classes: [63, 65] },
  { label: "shout or gasp", classes: [6, 9, 11, 39] },
  { label: "impact or burst", classes: [420, 421, 426, 427, 428, 430, 454, 455, 460, 461, 462, 463] },
  { label: "speech", classes: [0, 2, 3] },
  { label: "music", classes: [132] },
];

let sessionPromise: Promise<ort.InferenceSession | null> | undefined;
let sessionPath: string | undefined;

function modelPath() {
  return process.env.AUDIO_EVENT_MODEL_PATH || join(process.cwd(), "var", "models", "yamnet.onnx");
}

async function getSession(): Promise<ort.InferenceSession | null> {
  const path = modelPath();
  if (!existsSync(path)) {
    sessionPromise = undefined;
    sessionPath = undefined;
    return null;
  }
  if (sessionPromise && sessionPath === path) return sessionPromise;

  sessionPath = path;
  sessionPromise = ort.InferenceSession.create(path, {
    logSeverityLevel: 3,
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    executionMode: "sequential",
  }).then(async (session) => {
    if (!session.inputNames.includes("waveform") || !session.outputNames.includes("output_0")) {
      await session.release();
      return null;
    }
    return session;
  }).catch((error: unknown) => {
    console.warn("Audio event classifier unavailable; keeping energy peaks only:", error instanceof Error ? error.message : String(error));
    if (sessionPath === path) {
      sessionPromise = undefined;
      sessionPath = undefined;
    }
    return null;
  });
  return sessionPromise;
}

function readWindow(sourcePath: string, start: number): Promise<Float32Array | null> {
  return new Promise((resolve, reject) => {
    const signal = currentSignal();
    if (signal?.aborted) return reject(new WorkCancelledError());
    const child = spawn(ffmpegBinary(), [
      "-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(),
      "-ss", start.toFixed(3), "-t", WINDOW_SECONDS.toFixed(3), "-i", sourcePath,
      "-vn", "-sn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "pipe:1",
    ], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", () => resolve(null));
    child.once("close", (code) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(new WorkCancelledError());
      if (code !== 0) return resolve(null);
      const data = Buffer.concat(chunks);
      const count = Math.floor(data.length / 4);
      if (count < Math.floor(PATCH_MIN_SAMPLES * 0.7)) return resolve(null);
      const samples = new Float32Array(Math.max(count, PATCH_MIN_SAMPLES));
      for (let index = 0; index < count; index += 1) samples[index] = data.readFloatLE(index * 4);
      resolve(samples);
    });
  });
}

function topEventGroups(output: ort.Tensor) {
  const data = output.data;
  if (!(data instanceof Float32Array) || data.length === 0 || data.length % 521 !== 0) return [];
  const frames = data.length / 521;
  return EVENT_GROUPS.map((group) => {
    let confidence = 0;
    for (let frame = 0; frame < frames; frame += 1) {
      const offset = frame * 521;
      for (const classId of group.classes) confidence = Math.max(confidence, data[offset + classId] ?? 0);
    }
    return { label: group.label, confidence };
  }).filter((event) => event.confidence >= MIN_EVENT_CONFIDENCE)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 2);
}

function selectedWindows(cues: AudioEnergyCue[]) {
  const chosen: AudioEnergyCue[] = [];
  for (const cue of [...cues].sort((a, b) => b.excessDb - a.excessDb)) {
    if (chosen.length >= MAX_WINDOWS) break;
    if (chosen.some((other) => Math.abs(other.peakSeconds - cue.peakSeconds) < MIN_SPACING_SECONDS)) continue;
    chosen.push(cue);
  }
  return chosen;
}

async function mapConcurrent<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

const cache = new Map<string, AudioEventCue[]>();

/** Classifies a bounded set of loud windows. Missing or failed models leave the existing energy cues untouched. */
export async function audioEventsFor(cacheKey: string, sourcePath: string, cues: AudioEnergyCue[]): Promise<AudioEventCue[]> {
  if (!cues.length) return [];
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const session = await getSession();
  if (!session) return [];

  const windows = selectedWindows(cues);
  const grouped = await mapConcurrent(windows, MAX_CONCURRENT_WINDOWS, async (cue) => {
    const start = Math.max(0, cue.peakSeconds - WINDOW_SECONDS / 3);
    const samples = await readWindow(sourcePath, start);
    if (!samples) return [] as AudioEventCue[];
    const outputs = await session.run({ waveform: new ort.Tensor("float32", samples, [samples.length]) });
    const predictions = topEventGroups(outputs.output_0 as ort.Tensor);
    return predictions.map((prediction) => ({
      startSeconds: cue.startSeconds,
      endSeconds: cue.endSeconds,
      peakSeconds: cue.peakSeconds,
      label: prediction.label,
      confidence: Math.round(prediction.confidence * 100) / 100,
    }));
  });
  const events = grouped.flat().sort((a, b) => a.peakSeconds - b.peakSeconds || b.confidence - a.confidence);
  cache.set(cacheKey, events);
  if (cache.size > 6) cache.delete(cache.keys().next().value!);
  return events;
}
