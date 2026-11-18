import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { ALLOWED_MEDIA_TYPES } from "@/lib/storage";
import { currentSignal, WorkCancelledError } from "@/lib/cancellation";
import { fileTypeFromFile } from "file-type";

export class VideoProcessingError extends Error {
  /** detail holds tool diagnostics (stderr tail) for operator logs; it is never shown to end users. */
  constructor(message: string, readonly code: string, readonly retryable = false, readonly detail?: string) {
    super(message);
    this.name = "VideoProcessingError";
  }
}

const binary = () => process.env.FFMPEG_PATH || "ffmpeg";
const probe = () => process.env.FFPROBE_PATH || "ffprobe";

function configuredThreadLimit(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : fallback;
}

export const ffmpegThreads = () => configuredThreadLimit("VIDEO_FFMPEG_THREADS", 2);
export const detectorThreads = () => configuredThreadLimit("VIDEO_DETECTOR_THREADS", 1);
/**
 * Threads for FFmpeg's filter graphs (cropping, scaling, captions of the 1080x1920 picture). One thread made that the
 * slowest part of a render. The picture is identical with more threads; the worker runs at low priority, so they only
 * use processor time the owner is not using.
 */
export const filterThreads = () => configuredThreadLimit("VIDEO_FILTER_THREADS", 6);

/** Bound decoding and FFmpeg filter graphs without changing render dimensions or encoder quality. */
export function ffmpegResourceArgs() {
  return ["-threads", String(ffmpegThreads()), "-filter_threads", String(filterThreads()), "-filter_complex_threads", String(filterThreads())];
}

// tool names the program in user messages and error codes (e.g. "yt-dlp_process_failed").
type RunOptions = { timeoutMs?: number; cwd?: string; onStdout?: (chunk: string) => void; tool?: "ffmpeg" | "ffprobe" | "yt-dlp" };

function usefulDiagnostics(stderr: string) {
  const lines = stderr.trim().split(/\r?\n/).filter(Boolean);
  const actionable = lines.filter((line) => /error|failed|invalid|could not|cannot|unable|no such|unknown/i.test(line));
  return (actionable.length ? actionable.slice(-10) : lines.slice(-10)).join("\n").slice(-3_000);
}

export function run(command: string, args: string[], { timeoutMs = 30 * 60 * 1000, cwd, onStdout, tool = "ffmpeg" }: RunOptions = {}) {
    const name = tool === "ffmpeg" ? "FFmpeg" : tool === "ffprobe" ? "FFprobe" : "yt-dlp";
  const signal = currentSignal();
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    if (signal?.aborted) return reject(new WorkCancelledError());
    const isFfmpeg = /(^|[\\/])ffmpeg(?:\.exe)?$/i.test(command);
    const child = spawn(command, isFfmpeg ? [...ffmpegResourceArgs(), ...args] : args, { shell: false, windowsHide: true, cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let finished = false;
    const timeout = setTimeout(() => {
      finished = true;
      child.kill("SIGKILL");
      reject(new VideoProcessingError(`${name} superó el tiempo máximo de trabajo.`, `${tool}_timeout`, true));
    }, timeoutMs);
    // Paused or cancelled by the user: stop the program now instead of letting it finish.
    const onAbort = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      child.kill("SIGKILL");
      reject(new WorkCancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("exit", () => signal?.removeEventListener("abort", onAbort));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length < 32_000) stdout += chunk;
      onStdout?.(chunk);
    });
    // Keep the tail: the actual error is usually printed last, after warnings.
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-8_000); });
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timeout);
      if (finished) return;
      finished = true;
      if (error.code === "ENOENT") reject(new VideoProcessingError(`${name} no está instalado o su ruta configurada no es válida.`, `${tool}_not_installed`));
      else reject(new VideoProcessingError(`No se pudo iniciar ${name}.`, `${tool}_start_failed`, true));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (finished) return;
      finished = true;
      if (code === 0) resolve({ stdout, stderr });
      else reject(new VideoProcessingError(tool === "ffmpeg" ? "FFmpeg no pudo procesar el contenido de audio/video." : `${name} terminó con un error.`, `${tool}_process_failed`, false, usefulDiagnostics(stderr)));
    });
  });
}

export async function inspectMedia(path: string) {
  const type = await fileTypeFromFile(path);
  if (!type || !ALLOWED_MEDIA_TYPES.has(type.mime)) throw new VideoProcessingError("El contenido del archivo no coincide con un formato admitido.", "unsupported_media");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return { mime: type.mime, sha256: hash.digest("hex") };
}

export const ffmpegBinary = binary;
export const ffprobeBinary = probe;

/** FFprobe rates look like "60000/1001"; null when unknown ("0/0"). */
export function parseFrameRate(rate: string | undefined) {
  const [numerator, denominator = "1"] = (rate ?? "").split("/");
  const value = Number(numerator) / Number(denominator);
  return Number.isFinite(value) && value > 0 && value <= 240 ? value : null;
}

/** Duration and whether the file carries a real video stream (cover art in audio files is ignored). */
export async function probeStreams(path: string) {
  const result = await run(probe(), ["-v", "error", "-show_entries", "format=duration,bit_rate:stream=codec_type,codec_name,bit_rate,width,height,avg_frame_rate:stream_disposition=attached_pic", "-of", "json", path]);
  let parsed: { format?: { duration?: string; bit_rate?: string }; streams?: Array<{ codec_type?: string; codec_name?: string; bit_rate?: string; width?: number; height?: number; avg_frame_rate?: string; disposition?: { attached_pic?: number } }> };
  try { parsed = JSON.parse(result.stdout); }
  catch { throw new VideoProcessingError("No se pudo leer la información del medio.", "media_probe_failed"); }
  const durationSeconds = Number(parsed.format?.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new VideoProcessingError("No se pudo leer la duración del medio.", "media_duration_unavailable");
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  const audio = streams.find((stream) => stream.codec_type === "audio");
  // WebM/MKV streams often carry no bit rate of their own; the whole file's rate is close enough for video.
  const bitRate = (value: string | undefined) => { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : null; };
  return {
    durationSeconds,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    width: video?.width ?? null,
    height: video?.height ?? null,
    frameRate: parseFrameRate(video?.avg_frame_rate),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    videoBitRate: video ? bitRate(video.bit_rate) ?? bitRate(parsed.format?.bit_rate) : null,
  };
}

/** Whether an input carries a selectable subtitle stream; Hook does not render that stream into its video panel. */
export async function probeSubtitleTracks(path: string) {
  const result = await run(probe(), ["-v", "error", "-select_streams", "s", "-show_entries", "stream=index", "-of", "json", path]);
  try {
    const parsed = JSON.parse(result.stdout) as { streams?: Array<{ index?: number }> };
    return Boolean(parsed.streams?.length);
  } catch {
    return false;
  }
}

/** Dimensions of the first actual image stream; unlike probeStreams this also accepts still images without duration. */
export async function probeImageDimensions(path: string) {
  const result = await run(probe(), ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", path]);
  try {
    const parsed = JSON.parse(result.stdout) as { streams?: Array<{ width?: number; height?: number }> };
    const width = Number(parsed.streams?.[0]?.width);
    const height = Number(parsed.streams?.[0]?.height);
    if (Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width <= 20_000 && height <= 20_000) return { width, height };
  } catch { /* handled below */ }
  throw new VideoProcessingError("No se pudo leer la imagen para el modo Hook.", "hook_image_dimensions_unavailable");
}

export async function extractAudioChunks(inputPath: string, workDirectory: string, chunkSeconds: number) {
  if (!Number.isFinite(chunkSeconds) || chunkSeconds < 60 || chunkSeconds > 540) {
    throw new VideoProcessingError("TRANSCRIPTION_CHUNK_SECONDS debe estar entre 60 y 540.", "invalid_chunk_configuration");
  }
  const durationResult = await run(probe(), ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", inputPath]);
  const sourceDuration = Number(durationResult.stdout.trim());
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new VideoProcessingError("No se pudo leer la duración del medio.", "media_duration_unavailable");

  await run(binary(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", inputPath, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-f", "segment", "-segment_time", String(chunkSeconds), "-reset_timestamps", "1", "-segment_format", "ogg", join(workDirectory, "chunk-%05d.ogg")]);
  // Opus at 32 kb/s is ~8x smaller than 16 kHz WAV with the same speech recognition quality, so uploads are much faster.
  const names = (await readdir(workDirectory)).filter((name) => /^chunk-\d{5}\.ogg$/.test(name)).sort();
  if (!names.length) throw new VideoProcessingError("El archivo no contiene una pista de audio procesable.", "audio_track_missing");

  const chunks: Array<{ path: string; offsetSeconds: number; durationSeconds: number }> = [];
  let offsetSeconds = 0;
  for (const name of names) {
    const path = join(workDirectory, name);
    const durationResult = await run(probe(), ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path]);
    const durationSeconds = Number(durationResult.stdout.trim());
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new VideoProcessingError("No se pudo leer la duración de un segmento de audio.", "chunk_duration_unavailable");
    chunks.push({ path, offsetSeconds, durationSeconds });
    offsetSeconds += durationSeconds;
  }
  return { chunks, sourceDuration };
}

/** Re-extracts one chunk as normalized PCM only when the first transcription has no timed speech. */
export async function extractAudioChunkForRetry(inputPath: string, outputPath: string, offsetSeconds: number, durationSeconds: number) {
  if (![offsetSeconds, durationSeconds].every(Number.isFinite) || offsetSeconds < 0 || durationSeconds <= 0) {
    throw new VideoProcessingError("No se pudo preparar el segmento de audio para reintentar la transcripción.", "invalid_audio_retry_range");
  }
  await run(binary(), [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-ss", offsetSeconds.toFixed(3), "-i", inputPath, "-t", durationSeconds.toFixed(3),
    "-map", "0:a:0", "-vn", "-af", "loudnorm=I=-20:TP=-2:LRA=7",
    "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", outputPath,
  ]);
}
