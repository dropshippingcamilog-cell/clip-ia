import { rm } from "node:fs/promises";
import { WorkCancelledError } from "@/lib/cancellation";
import { ffmpegBinary, probeStreams, run, VideoProcessingError } from "@/lib/video/ffmpeg";

// YouTube serves AV1 by default, and this FFmpeg can only decode AV1 in software (libaom), about 3.5× slower than
// H.264. Every clip search and every render decodes the source again, so an imported AV1 video is converted once.

/** Whether a source is slow enough to decode that converting it once pays off. */
export function needsH264Conversion(videoCodec: string | null) {
  return videoCodec === "av1";
}

// Audio that MP4 holds as is; copying it keeps it identical, so transcripts and clip times stay exact.
const MP4_AUDIO = new Set(["aac", "mp3", "opus", "ac3", "eac3", "alac", "flac"]);

/** H.264 needs about twice AV1's bit rate to look the same; kept between 2.5 and 8 Mb/s. */
export function h264BitRate(sourceBitRate: number | null) {
  const target = (sourceBitRate ?? 4_000_000) * 2;
  return Math.round(Math.min(8_000_000, Math.max(2_500_000, target)));
}

export function h264ConversionArgs(options: { input: string; output: string; gpu: boolean; bitRate: number; audioCodec: string | null }) {
  const kbps = (value: number) => `${Math.round(value / 1000)}k`;
  const audio = !options.audioCodec ? ["-an"] : MP4_AUDIO.has(options.audioCodec) ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"];
  return [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-nostats", "-y",
    // The Intel GPU decodes AV1 and encodes H.264 about 4× faster than real time and leaves the processor free.
    ...(options.gpu ? ["-hwaccel", "qsv", "-hwaccel_output_format", "qsv", "-c:v", "av1_qsv"] : []),
    "-i", options.input,
    "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "0",
    // Every frame keeps its original time, so transcripts and clip times still line up.
    "-fps_mode", "passthrough",
    ...(options.gpu ? ["-c:v", "h264_qsv", "-preset", "medium"] : ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"]),
    "-b:v", kbps(options.bitRate), "-maxrate", kbps(options.bitRate * 1.4), "-bufsize", kbps(options.bitRate * 2),
    ...audio,
    "-movflags", "+faststart",
    "-progress", "pipe:1",
    options.output,
  ];
}

/** Converts a video to H.264 MP4 at `output`: on the Intel GPU when it can, otherwise on the processor. */
export async function convertToH264(input: string, output: string, options: { onProgress?: (fraction: number) => void } = {}) {
  const source = await probeStreams(input);
  const bitRate = h264BitRate(source.videoBitRate);
  const onStdout = (chunk: string) => {
    const times = [...chunk.matchAll(/out_time_us=(\d+)/g)];
    const last = times.at(-1);
    if (last) options.onProgress?.(Math.min(1, Number(last[1]) / 1e6 / source.durationSeconds));
  };
  const attempt = (gpu: boolean) => run(ffmpegBinary(), h264ConversionArgs({ input, output, gpu, bitRate, audioCodec: source.audioCodec }), {
    // The processor needs about 1.2× the video's length when the PC is busy; the GPU about a quarter.
    timeoutMs: Math.max(20 * 60_000, source.durationSeconds * (gpu ? 2 : 5) * 1000),
    onStdout,
  });
  try {
    await attempt(true);
  } catch (error) {
    if (error instanceof WorkCancelledError) throw error;
    // No Intel GPU, or a 10-bit video its H.264 encoder cannot take.
    console.warn("GPU video conversion unavailable; converting on the processor", { detail: error instanceof VideoProcessingError ? error.detail?.slice(0, 300) : String(error) });
    await rm(output, { force: true });
    await attempt(false);
  }
  const converted = await probeStreams(output);
  if (converted.videoCodec !== "h264" || Math.abs(converted.durationSeconds - source.durationSeconds) > 1.5) {
    throw new VideoProcessingError("La conversión del video no salió completa.", "conversion_incomplete", true);
  }
  return converted;
}
