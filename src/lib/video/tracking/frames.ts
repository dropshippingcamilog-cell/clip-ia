// Low-resolution frames, camera cuts and small image measures shared by the trackers.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import { ffmpegResourceArgs, run, VideoProcessingError } from "@/lib/video/ffmpeg";
import { currentSignal } from "@/lib/cancellation";
import { DETECT_HEIGHT, DETECT_WIDTH, type FaceBox } from "@/lib/video/reframe";

// Denser samples help distinguish short speaker turns from head turns and listener reactions.
export const SAMPLES_PER_SECOND = 8;
const FRAME_BYTES = DETECT_WIDTH * DETECT_HEIGHT * 3;

export async function videoSize(sourcePath: string) {
  const result = await run(process.env.FFPROBE_PATH || "ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height:stream_tags=rotate:stream_side_data=rotation",
    "-of", "json", sourcePath,
  ]);
  let stream: { width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }> } | undefined;
  try {
    const parsed = JSON.parse(result.stdout) as { streams?: Array<{ width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }> }> };
    stream = parsed.streams?.[0];
  } catch {
    throw new VideoProcessingError("No se pudo leer la orientación del video.", "video_size_unavailable");
  }
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  const sideRotation = stream?.side_data_list?.find((side) => side.rotation !== undefined)?.rotation;
  const rotation = Number(sideRotation ?? stream?.tags?.rotate ?? 0);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new VideoProcessingError("No se pudo leer la orientación del video.", "video_size_unavailable");
  }

  // FFmpeg autorotates before applying filters. Use display dimensions too, or the crop can be planned against
  // the encoded landscape size and run past the edges of the rotated portrait frame.
  const quarterTurns = Math.round(rotation / 90);
  const isQuarterTurn = Number.isFinite(rotation) && Math.abs(rotation - quarterTurns * 90) < 1 && Math.abs(quarterTurns) % 2 === 1;
  return isQuarterTurn ? { width: height, height: width } : { width, height };
}

export const MAX_ANALYSIS_SECONDS = 20 * 60;

/** Camera cut times from FFmpeg's printed scene scores ("pts_time:…" then "lavfi.scene_score=…" per frame). */
export function parseSceneCuts(printed: string, threshold = 0.32) {
  const cuts: number[] = [];
  let time: number | null = null;
  for (const line of printed.split(/\r?\n/)) {
    const at = /pts_time:([\d.]+)/.exec(line);
    if (at) { time = Number(at[1]); continue; }
    const score = /lavfi\.scene_score=([\d.]+)/.exec(line);
    if (score && time !== null && time > 0.05 && Number(score[1]) > threshold) cuts.push(time);
  }
  return cuts;
}

/**
 * Streams frames without collecting a clip in memory and returns exact camera-cut times from the same decode pass.
 * Motion mode can pair its inexpensive grayscale stream with a higher-resolution RGB stream for ball detection.
 */
export async function analyseFrames(
  sourcePath: string,
  start: number,
  duration: number,
  onFrame: (frame: Buffer) => Promise<void>,
  options: {
    width?: number;
    height?: number;
    fps?: number;
    pixelFormat?: "rgb24" | "gray";
    onProgress?: (fraction: number) => void;
    secondary?: { width: number; height: number; pixelFormat: "rgb24" | "gray"; onFrame: (frame: Buffer) => Promise<void> };
  } = {},
) {
  const width = options.width ?? DETECT_WIDTH;
  const height = options.height ?? DETECT_HEIGHT;
  const fps = options.fps ?? SAMPLES_PER_SECOND;
  const pixelFormat = options.pixelFormat ?? "rgb24";
  const frameBytes = width * height * (pixelFormat === "rgb24" ? 3 : 1);
  const secondary = options.secondary;
  const secondaryBytes = secondary ? secondary.width * secondary.height * (secondary.pixelFormat === "gray" ? 1 : 3) : 0;
  const directory = await mkdtemp(join(tmpdir(), "clipia-scenes-"));
  try {
    const graph = [
      `[0:v]split=${secondary ? 3 : 2}${secondary ? "[a][b][c]" : "[a][b]"}`,
      `[a]fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2${pixelFormat === "gray" ? ",format=gray" : ""}[frames]`,
      ...(secondary ? [`[b]fps=${fps},scale=${secondary.width}:${secondary.height},format=${secondary.pixelFormat}[detectorFrames]`] : []),
      // Every frame keeps flowing (a clip without cuts must still feed the null output); its scene-change score is
      // printed to a file named relative to cwd, which avoids filter-graph escaping of Windows paths.
      `[${secondary ? "c" : "b"}]scale=256:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=scenes.txt[scenes]`,
    ].join(";");
    const args = ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", start.toFixed(3), "-t", Math.min(duration, MAX_ANALYSIS_SECONDS).toFixed(3), "-i", sourcePath,
      "-filter_complex", graph, "-map", "[frames]", "-f", "rawvideo", "-pix_fmt", pixelFormat, "pipe:1"];
    if (secondary) args.push("-map", "[detectorFrames]", "-f", "rawvideo", "-pix_fmt", secondary.pixelFormat, "pipe:3");
    args.push("-map", "[scenes]", "-f", "null", "-");
    const child = spawn(/* turbopackIgnore: true */ process.env.FFMPEG_PATH || "ffmpeg", args, {
      shell: false,
      windowsHide: true,
      cwd: directory,
      stdio: secondary ? ["ignore", "pipe", "ignore", "pipe"] : ["ignore", "pipe", "ignore"],
    });
    // Paused or cancelled by the user: stop decoding right away.
    const stop = () => child.kill();
    currentSignal()?.addEventListener("abort", stop, { once: true });
    const exited = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    let processedFrames = 0;
    let lastReportedProgress = 0;
    const reportFrame = async (frame: Buffer) => {
      await onFrame(frame);
      processedFrames += 1;
      const fraction = Math.min(1, processedFrames / Math.max(1, Math.ceil(Math.min(duration, MAX_ANALYSIS_SECONDS) * fps)));
      if (fraction - lastReportedProgress >= 0.05 || fraction >= 1) {
        lastReportedProgress = fraction;
        options.onProgress?.(fraction);
      }
    };
    // A stream that ends early (a cut-off last frame, FFmpeg stopping near the end) must not throw away the analysis of the
    // frames already read: with most of the clip analysed the result is used (see enoughFramesRead).
    const expectedFrames = Math.max(1, Math.ceil(Math.min(duration, MAX_ANALYSIS_SECONDS) * fps));
    const incomplete = { bytes: 0 };
    let endedEarly: string | null = null;
    try {
      const primaryFrames = readRawFrames(child.stdout as AsyncIterable<Buffer>, frameBytes, incomplete);
      if (secondary) {
        const secondaryPipe = child.stdio[3] as AsyncIterable<Buffer> | null;
        if (!secondaryPipe) throw new Error("SOCCER_FRAME_PIPE_UNAVAILABLE");
        const detectorFrames = readRawFrames(secondaryPipe, secondaryBytes, incomplete);
        while (true) {
          const [primary, detector] = await Promise.all([primaryFrames.next(), detectorFrames.next()]);
          if (primary.done || detector.done) {
            if (primary.done !== detector.done) endedEarly = "FRAME_STREAMS_OUT_OF_SYNC";
            break;
          }
          await reportFrame(primary.value);
          await secondary.onFrame(detector.value);
        }
      } else {
        for await (const frame of primaryFrames) await reportFrame(frame);
      }
    } catch (error) {
      child.kill();
      throw error;
    } finally {
      currentSignal()?.removeEventListener("abort", stop);
    }
    const exitCode = await exited;
    if (incomplete.bytes) endedEarly ??= "INCOMPLETE_RAW_FRAME";
    if (exitCode !== 0) endedEarly ??= "FRAME_SAMPLING_FAILED";
    if (endedEarly) {
      // Paused or cancelled by the user: nothing to keep.
      if (currentSignal()?.aborted || !enoughFramesRead(processedFrames, expectedFrames)) throw new Error(endedEarly);
      console.warn("Frame sampling ended early; using the frames read so far", { reason: endedEarly, frames: processedFrames, expected: expectedFrames });
    }
    return parseSceneCuts(await readFile(join(directory, "scenes.txt"), "utf8").catch(() => ""));
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Whether enough of the sampled frames (85 %) were read for the analysis to stand when the stream ended early. */
export function enoughFramesRead(read: number, expected: number) {
  return read >= 1 && read >= Math.ceil(expected * 0.85);
}

/**
 * Reads one fixed-size raw frame at a time without collecting an entire clip in memory. A last frame that arrives
 * cut off is not returned: its size is added to `incomplete.bytes` and the caller decides what to do with it.
 */
export async function* readRawFrames(stream: AsyncIterable<Buffer>, frameBytes: number, incomplete: { bytes: number } = { bytes: 0 }) {
  let pending: Buffer = Buffer.alloc(0);
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= frameBytes) {
      yield Buffer.from(pending.subarray(0, frameBytes));
      pending = pending.subarray(frameBytes);
    }
  }
  incomplete.bytes += pending.length;
}

/** One low-resolution RGB frame at time t (fast input seek), letterboxed like the detector input; null if none. */
export function grabFrame(sourcePath: string, t: number, size?: { width: number; height: number }) {
  // Without a size: letterboxed into the detector input. With a size: scaled to exactly that size (keep its shape).
  const frameBytes = size ? size.width * size.height * 3 : FRAME_BYTES;
  const scale = size ? `scale=${size.width}:${size.height}` : `scale=${DETECT_WIDTH}:${DETECT_HEIGHT}:force_original_aspect_ratio=decrease,pad=${DETECT_WIDTH}:${DETECT_HEIGHT}:(ow-iw)/2:(oh-ih)/2`;
  return new Promise<Buffer | null>((resolve, reject) => {
    const args = ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", t.toFixed(3), "-i", sourcePath, "-an", "-sn", "-frames:v", "1",
      "-vf", scale,
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"];
    const child = spawn(/* turbopackIgnore: true */ process.env.FFMPEG_PATH || "ffmpeg", args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    // Paused or cancelled by the user: stop decoding right away.
    currentSignal()?.addEventListener("abort", () => child.kill(), { once: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", reject);
    child.once("close", () => {
      const all = Buffer.concat(chunks);
      resolve(all.length >= frameBytes ? all.subarray(0, frameBytes) : null);
    });
  });
}

export function toGray(frame: Buffer) {
  const gray = new Uint8Array(DETECT_WIDTH * DETECT_HEIGHT);
  for (let index = 0; index < gray.length; index += 1) gray[index] = (frame[index * 3] * 77 + frame[index * 3 + 1] * 150 + frame[index * 3 + 2] * 29) >> 8;
  return gray;
}

/** Coarse colour signature around a face and upper body for keeping manually marked speakers through cuts. */
export function faceAppearance(frame: Buffer, face: FaceBox) {
  const faceWidth = (face.x2 - face.x1) * DETECT_WIDTH;
  const faceHeight = (face.y2 - face.y1) * DETECT_HEIGHT;
  const centerX = (face.x1 + face.x2) * DETECT_WIDTH / 2;
  const left = Math.max(0, Math.floor(centerX - faceWidth * 1.15));
  const right = Math.min(DETECT_WIDTH, Math.ceil(centerX + faceWidth * 1.15));
  const top = Math.max(0, Math.floor(face.y1 * DETECT_HEIGHT - faceHeight * 0.15));
  const bottom = Math.min(DETECT_HEIGHT, Math.ceil(face.y2 * DETECT_HEIGHT + faceHeight * 1.15));
  const histogram = Array.from({ length: 24 }, () => 0);
  const counts = [0, 0, 0];
  for (let y = top; y < bottom; y += 2) for (let x = left; x < right; x += 2) {
    const offset = (y * DETECT_WIDTH + x) * 3;
    for (let channel = 0; channel < 3; channel += 1) {
      histogram[channel * 8 + (frame[offset + channel] >> 5)] += 1;
      counts[channel] += 1;
    }
  }
  for (let channel = 0; channel < 3; channel += 1) {
    const count = counts[channel] || 1;
    for (let bin = 0; bin < 8; bin += 1) histogram[channel * 8 + bin] /= count;
  }
  return histogram;
}

export function meanDifference(a: Uint8Array, b: Uint8Array) {
  let sum = 0;
  for (let index = 0; index < a.length; index += 4) sum += Math.abs(a[index] - b[index]);
  return sum / (a.length / 4);
}

/** RGB bytes to the model's normalised CHW float input. */
export function toTensor(frame: Buffer) {
  const plane = DETECT_WIDTH * DETECT_HEIGHT;
  const data = new Float32Array(plane * 3);
  for (let index = 0; index < plane; index += 1) {
    data[index] = (frame[index * 3] - 127) / 128;
    data[plane + index] = (frame[index * 3 + 1] - 127) / 128;
    data[plane * 2 + index] = (frame[index * 3 + 2] - 127) / 128;
  }
  return new ort.Tensor("float32", data, [1, 3, DETECT_HEIGHT, DETECT_WIDTH]);
}

/** Sharpness of a region: mean absolute Laplacian. Blurry frames (motion, focus pulls) score low. */
export function sharpness(gray: Uint8Array, x1: number, y1: number, x2: number, y2: number) {
  const left = Math.max(1, Math.floor(x1));
  const right = Math.min(DETECT_WIDTH - 2, Math.ceil(x2));
  const top = Math.max(1, Math.floor(y1));
  const bottom = Math.min(DETECT_HEIGHT - 2, Math.ceil(y2));
  let sum = 0;
  let count = 0;
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const at = y * DETECT_WIDTH + x;
      sum += Math.abs(4 * gray[at] - gray[at - 1] - gray[at + 1] - gray[at - DETECT_WIDTH] - gray[at + DETECT_WIDTH]);
      count += 1;
    }
  }
  return count ? sum / count : 0;
}
