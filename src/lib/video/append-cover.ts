import "server-only";

import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkCancelledError } from "@/lib/cancellation";
import { ffmpegBinary, ffprobeBinary, probeStreams, run, VideoProcessingError } from "@/lib/video/ffmpeg";

export const COVER_HOLD_SECONDS = 0.1;

type VideoSignature = {
  codec: string;
  codecTag: string;
  profile: string;
  pixelFormat: string;
  width: number;
  height: number;
  sampleAspectRatio: string;
  fieldOrder: string;
  frameRate: string;
  timeBase: string;
  extradataHash: string;
};

/**
 * Copying H.264 packets is safe only when both MP4 segments use the same decoder configuration and timestamps.
 * Read the signature only for this optional export; ordinary media probes do not pay this cost.
 */
async function videoSignature(path: string): Promise<VideoSignature | null> {
  const result = await run(ffprobeBinary(), [
    "-v", "error", "-select_streams", "v:0", "-show_data_hash", "sha256",
    "-show_entries", "stream=codec_name,codec_tag_string,profile,pix_fmt,width,height,sample_aspect_ratio,field_order,avg_frame_rate,time_base,extradata_hash",
    "-of", "json", path,
  ], { timeoutMs: 60_000, tool: "ffprobe" });
  try {
    const parsed = JSON.parse(result.stdout) as { streams?: Array<{
      codec_name?: string;
      codec_tag_string?: string;
      profile?: string;
      pix_fmt?: string;
      width?: number;
      height?: number;
      sample_aspect_ratio?: string;
      field_order?: string;
      avg_frame_rate?: string;
      time_base?: string;
      extradata_hash?: string;
    }> };
    const stream = parsed.streams?.[0];
    if (!stream?.codec_name || !stream.codec_tag_string || !stream.profile || !stream.pix_fmt || !stream.width || !stream.height
      || !stream.sample_aspect_ratio || !stream.field_order
      || !stream.avg_frame_rate || stream.avg_frame_rate === "0/0" || !stream.time_base || !stream.extradata_hash) return null;
    return {
      codec: stream.codec_name,
      codecTag: stream.codec_tag_string,
      profile: stream.profile,
      pixelFormat: stream.pix_fmt,
      width: stream.width,
      height: stream.height,
      sampleAspectRatio: stream.sample_aspect_ratio,
      fieldOrder: stream.field_order,
      frameRate: stream.avg_frame_rate,
      timeBase: stream.time_base,
      extradataHash: stream.extradata_hash,
    };
  } catch {
    return null;
  }
}

function sameVideoSignature(a: VideoSignature | null, b: VideoSignature | null) {
  return Boolean(a && b
    && a.codec === b.codec
    && a.codecTag === b.codecTag
    && a.profile === b.profile
    && a.pixelFormat === b.pixelFormat
    && a.width === b.width
    && a.height === b.height
    && a.sampleAspectRatio === b.sampleAspectRatio
    && a.fieldOrder === b.fieldOrder
    && a.frameRate === b.frameRate
    && a.timeBase === b.timeBase
    && a.extradataHash === b.extradataHash);
}

/** The bytes of ffprobe's `-show_data` hex dump ("00000000: 0164 002a ...  .d.*"). */
export function parseHexDump(dump: string) {
  const hex = dump.split(/\r?\n/).map((line) => /^[0-9a-f]{8}: (.{1,39})/i.exec(line)?.[1] ?? "").join("").replace(/\s+/g, "");
  return /^(?:[0-9a-f]{2})*$/i.test(hex) ? Buffer.from(hex, "hex") : null;
}

/**
 * pic_init_qp of the first PPS in an avcC record. libx264 writes it from the rate control (CRF 18 and CRF 16 give
 * different values), so the cover segment has to use the same one for its headers to match the rendered clip.
 */
export function avcPicInitQp(avcc: Buffer) {
  try {
    if (avcc[0] !== 1) return null;
    let at = 6;
    for (let count = avcc[5] & 0x1f; count > 0; count -= 1) at += 2 + avcc.readUInt16BE(at);
    if (!avcc[at]) return null;
    const length = avcc.readUInt16BE(at + 1);
    const nal = avcc.subarray(at + 3, at + 3 + length);
    // Remove emulation prevention bytes (00 00 03) to read the PPS fields.
    const bytes: number[] = [];
    for (let index = 1; index < nal.length; index += 1) {
      if (nal[index] === 3 && bytes.length >= 2 && bytes[bytes.length - 1] === 0 && bytes[bytes.length - 2] === 0) continue;
      bytes.push(nal[index]);
    }
    let bit = 0;
    const read = () => { const value = (bytes[bit >> 3] >> (7 - (bit & 7))) & 1; bit += 1; if (bit > bytes.length * 8) throw new Error("short PPS"); return value; };
    const bits = (count: number) => { let value = 0; for (let index = 0; index < count; index += 1) value = (value << 1) | read(); return value; };
    const ue = () => { let zeros = 0; while (!read()) zeros += 1; return (1 << zeros) - 1 + bits(zeros); };
    ue(); ue(); // pic_parameter_set_id, seq_parameter_set_id
    bits(2); // entropy_coding_mode_flag, bottom_field_pic_order_in_frame_present_flag
    if (ue() !== 0) return null; // slice groups: never written by libx264
    ue(); ue(); bits(3); // reference counts, weighted_pred_flag, weighted_bipred_idc
    const code = ue();
    const minus26 = code % 2 ? (code + 1) / 2 : -code / 2;
    const qp = 26 + minus26;
    return qp >= 0 && qp <= 51 ? qp : null;
  } catch {
    return null;
  }
}

const SCALE_MATRIX: Record<string, string> = { bt709: "bt709", smpte170m: "smpte170m", bt470bg: "bt470", fcc: "fcc", smpte240m: "smpte240m", bt2020nc: "bt2020", bt2020c: "bt2020" };
const known = (value: unknown): value is string => typeof value === "string" && value !== "" && value !== "unknown";

/** How the cover segment must be encoded to share the clip's H.264 headers: its colour tags and its initial QP. */
async function coverEncodingHints(path: string) {
  const result = await run(ffprobeBinary(), [
    "-v", "error", "-select_streams", "v:0", "-show_data",
    "-show_entries", "stream=extradata,color_range,color_space,color_primaries,color_transfer", "-of", "json", path,
  ], { timeoutMs: 60_000, tool: "ffprobe" });
  const stream = (JSON.parse(result.stdout) as { streams?: Array<Record<string, unknown>> }).streams?.[0] ?? {};
  const extradata = typeof stream.extradata === "string" ? parseHexDump(stream.extradata) : null;
  const range = stream.color_range === "tv" || stream.color_range === "pc" ? stream.color_range : null;
  const space = known(stream.color_space) ? stream.color_space : null;
  return {
    qp: extradata ? avcPicInitQp(extradata) : null,
    // A JPEG cover decodes as full range with BT.601 colours; the clip is usually limited-range BT.709.
    scale: [range ? `out_range=${range}` : "", space && SCALE_MATRIX[space] ? `out_color_matrix=${SCALE_MATRIX[space]}` : ""].filter(Boolean).join(":"),
    tags: [
      ...(range ? ["-color_range", range] : []),
      ...(space ? ["-colorspace", space] : []),
      ...(known(stream.color_primaries) ? ["-color_primaries", stream.color_primaries] : []),
      ...(known(stream.color_transfer) ? ["-color_trc", stream.color_transfer] : []),
    ],
  };
}

function concatFilePath(path: string) {
  // FFconcat parses single-quoted paths with backslash escaping; forward slashes are valid on Windows too.
  return path.replace(/\\/g, "/").replace(/'/g, "'\\''");
}

/**
 * Encodes only the still image, then joins H.264 packets without touching the rendered clip or its audio.
 * Returns false when the source/segment headers are not identical, so the caller can use the safe re-encode path.
 */
async function appendByStreamCopy(videoPath: string, coverPath: string, outputPath: string, workDirectory: string) {
  const source = await videoSignature(videoPath).catch(() => null);
  if (!source || source.codec !== "h264" || source.profile !== "High" || source.pixelFormat !== "yuv420p"
    || !Number.isSafeInteger(source.width) || !Number.isSafeInteger(source.height) || source.width % 2 || source.height % 2) return false;

  const timeScale = /^1\/(\d+)$/.exec(source.timeBase)?.[1];
  if (!timeScale) return false;
  const videoOnlyPath = join(workDirectory, "original-video-only.mp4");
  const coverSegmentPath = join(workDirectory, "cover-segment.mp4");
  const concatListPath = join(workDirectory, "segments.ffconcat");
  const concatVideoPath = join(workDirectory, "joined-video.mp4");

  await run(ffmpegBinary(), [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", videoPath,
    "-map", "0:v:0", "-c:v", "copy", "-an", "-sn", "-dn", "-video_track_timescale", timeScale,
    videoOnlyPath,
  ], { timeoutMs: 60 * 60 * 1000 });
  if (!sameVideoSignature(source, await videoSignature(videoOnlyPath).catch(() => null))) return false;

  const coverSeconds = COVER_HOLD_SECONDS.toFixed(3);
  const availableThreads = availableParallelism();
  const hints = await coverEncodingHints(videoPath).catch(() => ({ qp: null, scale: "", tags: [] as string[] }));
  const candidateEncoders = [
    // Clips are rendered with "veryfast" unless the Super Fast profile is chosen (worker/tasks/render).
    { preset: "veryfast", threads: Math.min(2, availableThreads) },
    { preset: "medium", threads: Math.min(2, availableThreads) },
    { preset: "fast", threads: Math.min(4, availableThreads) },
    { preset: "superfast", threads: Math.min(8, availableThreads) },
    { preset: "medium", threads: 1 },
    { preset: "fast", threads: Math.min(2, availableThreads) },
    { preset: "superfast", threads: Math.min(4, availableThreads) },
  ].filter((encoder, index, all) => all.findIndex((other) => other.preset === encoder.preset && other.threads === encoder.threads) === index);
  let matchedCover = false;
  for (const encoder of candidateEncoders) {
    await run(ffmpegBinary(), [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      "-loop", "1", "-framerate", source.frameRate, "-t", coverSeconds, "-i", coverPath,
      "-map", "0:v:0", "-vf", `scale=${source.width}:${source.height}:force_original_aspect_ratio=decrease${hints.scale ? `:${hints.scale}` : ""},pad=${source.width}:${source.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p`,
      // A constant QP equal to the clip's initial QP writes the same PPS whatever CRF the clip was rendered with.
      "-an", "-c:v", "libx264", "-threads", String(encoder.threads), "-preset", encoder.preset, ...(hints.qp !== null ? ["-qp", String(hints.qp)] : ["-crf", "18"]),
      "-profile:v", "high", "-pix_fmt", "yuv420p", ...hints.tags, "-r", source.frameRate, "-fps_mode", "cfr", "-video_track_timescale", timeScale,
      coverSegmentPath,
    ], { timeoutMs: 5 * 60 * 1000 });
    if (sameVideoSignature(source, await videoSignature(coverSegmentPath).catch(() => null))) {
      matchedCover = true;
      break;
    }
  }
  if (!matchedCover) return false;

  await writeFile(concatListPath,
    `ffconcat version 1.0\nfile '${concatFilePath(videoOnlyPath)}'\nfile '${concatFilePath(coverSegmentPath)}'\n`,
    "utf8",
  );
  await run(ffmpegBinary(), [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-f", "concat", "-safe", "0", "-i", concatListPath,
    "-i", videoPath,
    "-map", "0:v:0", "-map", "1:a?", "-map_metadata", "1", "-map_chapters", "1",
    "-c", "copy", "-movflags", "+faststart", concatVideoPath,
  ], { timeoutMs: 60 * 60 * 1000 });

  // The video packets are already joined; this rename just places the final file at the caller's expected path.
  await rename(concatVideoPath, outputPath);
  return true;
}

async function appendByReencoding(videoPath: string, coverPath: string, outputPath: string, fps: number, media: Awaited<ReturnType<typeof probeStreams>>) {
  const coverSeconds = COVER_HOLD_SECONDS.toFixed(3);
  const filter = [
    `[0:v]fps=${fps},setpts=PTS-STARTPTS,format=yuv420p[clip]`,
    `[1:v]scale=${media.width}:${media.height}:force_original_aspect_ratio=decrease,pad=${media.width}:${media.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fps},format=yuv420p,setpts=PTS-STARTPTS[cover]`,
    `[clip][cover]concat=n=2:v=1:a=0[v]`,
  ].join(";");
  await run(ffmpegBinary(), [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-i", videoPath,
    "-loop", "1", "-framerate", String(fps), "-t", coverSeconds, "-i", coverPath,
    "-filter_complex", filter,
    "-map", "[v]", "-map", "0:a?", "-map_metadata", "0",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-c:a", "copy", "-movflags", "+faststart", outputPath,
  ], { timeoutMs: 60 * 60 * 1000 });
}

/** Makes a temporary MP4 with the selected cover held after the clip; the stored render is never modified. */
export async function makeCoverAppendedExport(videoPath: string, coverPath: string) {
  const workDirectory = await mkdtemp(join(tmpdir(), "clip-ia-cover-export-"));
  const outputPath = join(workDirectory, "clip-con-portada.mp4");
  try {
    const media = await probeStreams(videoPath);
    if (!media.hasVideo || !media.width || !media.height) {
      throw new VideoProcessingError("No se pudo preparar el video para añadir la portada.", "cover_export_video_unavailable");
    }
    const fps = media.frameRate ?? 30;
    try {
      if (await appendByStreamCopy(videoPath, coverPath, outputPath, workDirectory)) {
        console.info("Cover appended without re-encoding the rendered clip");
        return { path: outputPath, cleanup: () => rm(workDirectory, { recursive: true, force: true }) };
      }
    } catch (error) {
      if (error instanceof WorkCancelledError) throw error;
      console.warn("Cover stream-copy join was unavailable; using the compatible full-render fallback", {
        code: error instanceof VideoProcessingError ? error.code : undefined,
      });
    }
    await appendByReencoding(videoPath, coverPath, outputPath, fps, media);
    return { path: outputPath, cleanup: () => rm(workDirectory, { recursive: true, force: true }) };
  } catch (error) {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
