// Who is talking, from the voice and the face together: an audio-visual active speaker model (LR-ASD, Liao et al.,
// IJCV 2025, MIT licence; weights fine-tuned on TalkSet, converted to ONNX by scripts/install-active-speaker-model.mjs).
//
// The scan's mouth movement (a frame difference around the mouth) cannot tell a talker from a listener who laughs, a
// face in profile or a child moving: measured on a four-person table conversation it picked the person talking 32 % of
// the time. This model looks at 25 frames a second of each face's mouth together with the sound and picked them 68 %.
//
// For each face track of the scan (cut at camera cuts and long gaps) the face is cropped from the source at 25 fps the
// way the model was trained (a grey 112x112 crop around the mouth), the clip's audio becomes MFCC rows, and the model
// scores every frame (above 0: talking). Scores are averaged over 1 s and 2 s windows, as in the authors' evaluation.
// The result, a score per face of each scan sample, is cached on disk next to the scan. Without the model file nothing
// changes: the caller keeps the mouth-movement signal.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import { currentSignal } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import { linkFaceTracks, type SyncBox } from "@/lib/video/framing/av-sync";
import { mfcc } from "@/lib/video/framing/mfcc";
import { toSourceX, toSourceY } from "@/lib/video/reframe";
import { scanCutMarks, type ClipScan } from "./clip-scan";
import { MAX_ANALYSIS_SECONDS } from "./frames";
import { createAcceleratedSession, runSession } from "./models";

/** Frames per second the model works at (video), and MFCC rows per video frame. */
export const ASD_FPS = 25;
const AUDIO_PER_FRAME = 4;
const CROP = 112;
/** Scoring windows (seconds); each frame's score is the mean over them. */
const WINDOWS = [1, 2];
/** A face missing for longer than this (seconds) starts a new segment; shorter segments are not scored. */
const MAX_GAP_SECONDS = 0.6;
const MIN_SEGMENT_SECONDS = 0.5;
/** The picture is decoded at most this tall: faces stay sharp enough and 4K sources do not cost four times more. */
const MAX_DECODE_HEIGHT = 1080;
const CACHE_VERSION = 1;

export const ACTIVE_SPEAKER_MODEL_FILE = "lr-asd-talkset-v1.onnx";
export const activeSpeakerModelPath = () => process.env.ACTIVE_SPEAKER_MODEL_PATH || join(process.cwd(), "var", "models", ACTIVE_SPEAKER_MODEL_FILE);

let sessionPromise: Promise<ort.InferenceSession | null> | undefined;
let sessionPath: string | undefined;

function threadLimit() {
  const value = Number(process.env.VIDEO_ASD_THREADS);
  if (Number.isInteger(value) && value >= 1 && value <= 16) return value;
  return Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));
}

/** The model, or null when its file is missing or does not load. */
export function getActiveSpeakerSession(): Promise<ort.InferenceSession | null> {
  const path = activeSpeakerModelPath();
  if (!existsSync(/* turbopackIgnore: true */ path)) return Promise.resolve(null);
  if (sessionPromise && sessionPath === path) return sessionPromise;
  sessionPath = path;
  sessionPromise = createAcceleratedSession(path, { logSeverityLevel: 3, intraOpNumThreads: threadLimit(), interOpNumThreads: 1, executionMode: "sequential" })
    .then(({ session }) => (session.inputNames.includes("audio") && session.inputNames.includes("video") && session.outputNames.includes("score") ? session : null))
    .catch((error: unknown) => {
      console.warn("Active speaker model unavailable:", error instanceof Error ? error.message : String(error));
      return null;
    });
  return sessionPromise;
}

/** One face followed without a cut or a long gap: its smoothed box (source pixels) on each 25 fps frame from `first`. */
export type FaceSegment = {
  first: number;
  size: number[];
  cx: number[];
  cy: number[];
  /** The scan faces it covers: sample index, face index in that sample, and 25 fps frame. */
  members: Array<{ sample: number; face: number; frame: number }>;
};

function medianFilter(values: number[], window = 13) {
  const half = Math.floor(window / 2);
  return values.map((_, index) => {
    const part = values.slice(Math.max(0, index - half), Math.min(values.length, index + half + 1)).sort((a, b) => a - b);
    return part[Math.floor(part.length / 2)];
  });
}

/**
 * The face tracks of a scan as segments to score: split at the camera cuts and wherever the face is missing for more
 * than 0.6 s, the box linearly filled in on every 25 fps frame and median-smoothed (the model's own preprocessing).
 * `width` and `height` are the decoded picture's size.
 */
export function planFaceSegments(faces: SyncBox[][], times: number[], trackIds: number[][], cuts: Array<number | null | undefined>, sourceWidth: number, sourceHeight: number, width: number, height: number, frames: number): FaceSegment[] {
  type Point = { t: number; sample: number; face: number; x1: number; y1: number; x2: number; y2: number };
  const open = new Map<number, Point[]>();
  const finished: Point[][] = [];
  faces.forEach((list, sample) => {
    if (cuts[sample] != null) {
      finished.push(...open.values());
      open.clear();
    }
    list.forEach((face, index) => {
      const id = trackIds[sample]?.[index];
      if (id === undefined || id < 0) return;
      const point = {
        t: times[sample], sample, face: index,
        x1: toSourceX(face.x1, sourceWidth, sourceHeight) * width, x2: toSourceX(face.x2, sourceWidth, sourceHeight) * width,
        y1: toSourceY(face.y1, sourceWidth, sourceHeight) * height, y2: toSourceY(face.y2, sourceWidth, sourceHeight) * height,
      };
      const points = open.get(id);
      if (points && point.t - points[points.length - 1].t <= MAX_GAP_SECONDS) points.push(point);
      else {
        if (points) finished.push(points);
        open.set(id, [point]);
      }
    });
  });
  finished.push(...open.values());
  const segments: FaceSegment[] = [];
  for (const points of finished) {
    if (points[points.length - 1].t - points[0].t < MIN_SEGMENT_SECONDS) continue;
    const first = Math.max(0, Math.ceil(points[0].t * ASD_FPS - 1e-6));
    const last = Math.min(frames - 1, Math.floor(points[points.length - 1].t * ASD_FPS + 1e-6));
    if (last - first < 2) continue;
    const size: number[] = [];
    const cx: number[] = [];
    const cy: number[] = [];
    let at = 0;
    for (let frame = first; frame <= last; frame += 1) {
      const t = frame / ASD_FPS;
      while (at < points.length - 2 && points[at + 1].t < t) at += 1;
      const a = points[at];
      const b = points[Math.min(points.length - 1, at + 1)];
      const r = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
      const mix = (key: "x1" | "x2" | "y1" | "y2") => a[key] + (b[key] - a[key]) * r;
      const x1 = mix("x1");
      const x2 = mix("x2");
      const y1 = mix("y1");
      const y2 = mix("y2");
      size.push(Math.max(y2 - y1, x2 - x1) / 2);
      cx.push((x1 + x2) / 2);
      cy.push((y1 + y2) / 2);
    }
    segments.push({
      first, size: medianFilter(size), cx: medianFilter(cx), cy: medianFilter(cy),
      members: points.map((point) => ({ sample: point.sample, face: point.face, frame: Math.min(last, Math.max(first, Math.round(point.t * ASD_FPS))) })),
    });
  }
  return segments;
}

/**
 * The model's face crop: a square of 2.8 face half-sizes reaching below the chin (pad grey 110 outside the picture),
 * scaled to 224x224 (bilinear) and its centre 112x112 kept, which is the mouth and nose. Written into `out` at `offset`.
 */
export function cropMouth(gray: Uint8Array, width: number, height: number, size: number, cx: number, cy: number, out: Uint8Array, offset: number) {
  const scale = 0.4;
  const pad = Math.trunc(size * (1 + 2 * scale));
  const top = Math.trunc(cy + pad - size) - pad;
  const bottom = Math.trunc(cy + pad + size * (1 + 2 * scale)) - pad;
  const left = Math.trunc(cx + pad - size * (1 + scale)) - pad;
  const right = Math.trunc(cx + pad + size * (1 + scale)) - pad;
  const rows = Math.max(1, bottom - top);
  const columns = Math.max(1, right - left);
  // Bilinear sampling (pixel centres, as torch/OpenCV resize) of rows/columns 56..167 of the 224 grid.
  const sample = (length: number, start: number, limit: number) => {
    const low = new Int32Array(CROP);
    const high = new Int32Array(CROP);
    const weight = new Float64Array(CROP);
    for (let index = 0; index < CROP; index += 1) {
      const value = Math.max(0, ((index + 56 + 0.5) * length) / 224 - 0.5);
      const first = Math.min(length - 1, Math.floor(value));
      weight[index] = value - first;
      // Absolute picture coordinates; -1 means outside the picture (padding).
      const a = start + first;
      const b = start + Math.min(length - 1, first + 1);
      low[index] = a >= 0 && a < limit ? a : -1;
      high[index] = b >= 0 && b < limit ? b : -1;
    }
    return { low, high, weight };
  };
  const ys = sample(rows, top, height);
  const xs = sample(columns, left, width);
  const at = (y: number, x: number) => (y < 0 || x < 0 ? 110 : gray[y * width + x]);
  for (let row = 0; row < CROP; row += 1) {
    const y0 = ys.low[row];
    const y1 = ys.high[row];
    const wy = ys.weight[row];
    for (let column = 0; column < CROP; column += 1) {
      const x0 = xs.low[column];
      const x1 = xs.high[column];
      const wx = xs.weight[column];
      const topValue = at(y0, x0) * (1 - wx) + at(y0, x1) * wx;
      const bottomValue = at(y1, x0) * (1 - wx) + at(y1, x1) * wx;
      out[offset + row * CROP + column] = Math.min(255, Math.max(0, Math.round(topValue * (1 - wy) + bottomValue * wy)));
    }
  }
}

function decodeAudio(sourcePath: string, start: number, duration: number): Promise<Int16Array | null> {
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", start.toFixed(3), "-t", duration.toFixed(3), "-i", sourcePath,
      "-vn", "-sn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", () => resolve(null));
    child.once("close", () => {
      signal?.removeEventListener("abort", stop);
      const data = Buffer.concat(chunks);
      const samples = new Int16Array(Math.floor(data.length / 2));
      for (let index = 0; index < samples.length; index += 1) samples[index] = data.readInt16LE(index * 2);
      resolve(samples.length >= 16000 * 0.5 ? samples : null);
    });
  });
}

async function cropSegments(sourcePath: string, start: number, duration: number, width: number, height: number, segments: FaceSegment[]) {
  const crops = segments.map((segment) => new Uint8Array(segment.size.length * CROP * CROP));
  const byFrame = new Map<number, Array<[number, number]>>();
  segments.forEach((segment, index) => segment.size.forEach((_, offset) => {
    const frame = segment.first + offset;
    const list = byFrame.get(frame);
    if (list) list.push([index, offset]);
    else byFrame.set(frame, [[index, offset]]);
  }));
  const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", start.toFixed(3), "-t", duration.toFixed(3), "-i", sourcePath,
    "-an", "-sn", "-vf", `fps=${ASD_FPS},scale=${width}:${height}`, "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const signal = currentSignal();
  const stop = () => child.kill();
  signal?.addEventListener("abort", stop, { once: true });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let frame = 0;
  // One reused picture buffer filled chunk by chunk: a full-size grey frame is 2 MB, too big to re-concatenate.
  const picture = new Uint8Array(width * height);
  let filled = 0;
  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      let read = 0;
      while (read < chunk.length) {
        const take = Math.min(chunk.length - read, picture.length - filled);
        picture.set(chunk.subarray(read, read + take), filled);
        filled += take;
        read += take;
        if (filled < picture.length) continue;
        for (const [index, offset] of byFrame.get(frame) ?? []) {
          const segment = segments[index];
          cropMouth(picture, width, height, segment.size[offset], segment.cx[offset], segment.cy[offset], crops[index], offset * CROP * CROP);
        }
        frame += 1;
        filled = 0;
      }
    }
  } finally {
    signal?.removeEventListener("abort", stop);
    await closed;
  }
  return { crops, frames: frame };
}

async function scoreSegment(session: ort.InferenceSession, crop: Uint8Array, audio: Float32Array, audioRows: number, first: number, length: number) {
  const usable = Math.max(0, Math.min(length, Math.floor(audioRows / AUDIO_PER_FRAME) - first));
  const totals = new Float64Array(usable);
  // The two window lengths run side by side on the CPU (DirectML runs them one after the other: runSession).
  await Promise.all(WINDOWS.map(async (seconds) => {
    const window = seconds * ASD_FPS;
    for (let from = 0; from < usable; from += window) {
      const count = Math.min(window, usable - from);
      const video = new Float32Array(count * CROP * CROP);
      for (let index = 0; index < video.length; index += 1) video[index] = crop[from * CROP * CROP + index];
      const audioFrom = (first + from) * AUDIO_PER_FRAME * 13;
      const sound = audio.slice(audioFrom, audioFrom + count * AUDIO_PER_FRAME * 13);
      const result = await runSession(session, {
        audio: new ort.Tensor("float32", sound, [1, count * AUDIO_PER_FRAME, 13]),
        video: new ort.Tensor("float32", video, [1, count, CROP, CROP]),
      });
      const scores = result.score.data as Float32Array;
      for (let index = 0; index < count; index += 1) totals[from + index] += scores[index] ?? 0;
    }
  }));
  return Array.from(totals, (total) => total / WINDOWS.length);
}

/** Per scan sample and face, the model's talking score (logit, above 0: talking); null for faces it could not score. */
export type ActiveSpeakerScores = Array<Array<number | null>>;

function cacheFile(sourcePath: string, start: number, end: number, scan: ClipScan) {
  const faces = scan.faces.reduce((sum, list) => sum + list.length, 0);
  const key = createHash("sha1").update(`${sourcePath}|${start.toFixed(3)}|${end.toFixed(3)}|${scan.fps}|${scan.times.length}|${faces}|${scan.wideShotFaces}|v${CACHE_VERSION}`).digest("hex");
  return join(process.cwd(), "var", "cache", "active-speaker", `${key}.json`);
}

/**
 * Talking scores for every face of the scan, or null without the model (or without audio). Cached on disk, so a
 * second render of the same clip does not run the model again.
 */
export async function scoreActiveSpeakers(sourcePath: string, start: number, end: number, scan: ClipScan): Promise<ActiveSpeakerScores | null> {
  if (process.env.CLIPS_ACTIVE_SPEAKER === "false" || !scan.withFaces) return null;
  const session = await getActiveSpeakerSession();
  if (!session) return null;
  const file = cacheFile(sourcePath, start, end, scan);
  const stored = await readFile(file, "utf8").then((text) => JSON.parse(text) as { scores?: ActiveSpeakerScores }).catch(() => null);
  if (stored?.scores && stored.scores.length === scan.faces.length) return stored.scores;

  const began = Date.now();
  const duration = Math.min(end - start, MAX_ANALYSIS_SECONDS);
  const decodeHeight = Math.min(MAX_DECODE_HEIGHT, scan.sourceHeight - (scan.sourceHeight % 2));
  const decodeWidth = Math.max(2, Math.round((scan.sourceWidth * decodeHeight) / scan.sourceHeight / 2) * 2);
  const frames = Math.floor(duration * ASD_FPS);
  const trackIds = linkFaceTracks(scan.faces, scanCutMarks(scan));
  const segments = planFaceSegments(scan.faces, scan.times, trackIds, scanCutMarks(scan), scan.sourceWidth, scan.sourceHeight, decodeWidth, decodeHeight, frames);
  const scores: ActiveSpeakerScores = scan.faces.map((list) => list.map(() => null));
  if (segments.length === 0) return scores;
  const [samples, cropped] = await Promise.all([decodeAudio(sourcePath, start, duration), cropSegments(sourcePath, start, duration, decodeWidth, decodeHeight, segments)]);
  if (!samples) return null;
  const audio = mfcc(samples);
  const cropSeconds = (Date.now() - began) / 1000;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const length = Math.min(segment.size.length, Math.max(0, cropped.frames - segment.first));
    const frameScores = await scoreSegment(session, cropped.crops[index], audio.values, audio.frames, segment.first, length);
    for (const member of segment.members) {
      const value = frameScores[member.frame - segment.first];
      if (value !== undefined && Number.isFinite(value)) scores[member.sample][member.face] = Math.round(value * 100) / 100;
    }
  }
  console.info("Active speaker scores", { segments: segments.length, seconds: Math.round(duration), crops: Math.round(cropSeconds * 10) / 10, took: Math.round((Date.now() - began) / 100) / 10 });
  await mkdir(join(process.cwd(), "var", "cache", "active-speaker"), { recursive: true })
    .then(() => writeFile(file, JSON.stringify({ version: CACHE_VERSION, scores }), "utf8"))
    .catch(() => undefined);
  return scores;
}

/**
 * The model's score as the mouth activity the speaker path works with (lib/video/framing/speaker-path: 4.2 is
 * "talking"): 0 below a score of -0.5, about 4.2 at 0.55 and 10 at 2.
 */
export function activityFromScore(score: number) {
  return Math.max(0, 4 * (score + 0.5));
}
