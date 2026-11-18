import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Node's TSX loader exposes this CommonJS package's TypeScript modules through their default namespace.
// @ts-expect-error Runtime CommonJS interop supplied by tsx for this standalone script.
import ffmpeg from "@/lib/video/ffmpeg";
// @ts-expect-error Runtime CommonJS interop supplied by tsx for this standalone script.
import renderer from "@/lib/video/render";
// @ts-expect-error Runtime CommonJS interop supplied by tsx for this standalone script.
import manualEdit from "@/lib/clips/manual-edit";
// @ts-expect-error Runtime CommonJS interop supplied by tsx for this standalone script.
import captions from "@/lib/clips/captions";
// @ts-expect-error Runtime CommonJS interop supplied by tsx for this standalone script.
import captionStyles from "@/lib/clips/caption-style";

const { ffmpegBinary, probeStreams, run } = ffmpeg;
const { renderVerticalClip } = renderer;
const { DEFAULT_MANUAL_EDIT } = manualEdit;
const { buildAssSubtitles } = captions;
const { CAPTION_STYLES } = captionStyles;

const workDirectory = await mkdtemp(join(tmpdir(), "clipia-render-e2e-"));
const sourcePath = join(workDirectory, "synthetic-source.mp4");
try {
  await run(ffmpegBinary(), [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=3",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3",
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", sourcePath,
  ], { timeoutMs: 60_000 });

  const outputPath = await renderVerticalClip({
    workDirectory,
    sourcePath,
    start: 0,
    end: 3,
    layout: "follow",
    hasVideo: true,
    hasAudio: true,
    subtitles: null,
    performanceProfile: "fast",
    manualEdit: {
      ...DEFAULT_MANUAL_EDIT,
      keyframes: [{ t: 0, cx: 0.35, cy: 0.5 }, { t: 3, cx: 0.65, cy: 0.5 }],
      splitShots: [{ start: 0.75, end: 2.25, top: { cx: 0.3, cy: 0.5 }, bottom: { cx: 0.7, cy: 0.5 } }],
    },
  });
  const probe = await probeStreams(outputPath);
  if (!probe.hasVideo || probe.width !== 1080 || probe.height !== 1920 || Math.abs(probe.durationSeconds - 3) > 0.3) {
    throw new Error(`Salida inesperada: ${JSON.stringify(probe)}`);
  }
  console.log(`Render manual E2E correcto: ${probe.width}x${probe.height}, ${probe.durationSeconds.toFixed(2)} s, audio=${probe.hasAudio}.`);

  const streamerOutputPath = await renderVerticalClip({
    workDirectory,
    sourcePath,
    start: 0,
    end: 3,
    layout: "kick_streamer",
    hasVideo: true,
    hasAudio: true,
    subtitles: null,
    performanceProfile: "fast",
    tracking: {
      expression: "0",
      cropWidth: 0,
      height: 0,
      streamer: {
        camera: { x: 0, y: 0, width: 508, height: 360 },
        game: { x: 151, y: 0, width: 338, height: 360 },
        gameX: "151+(30*min(max(t,0),1))",
      },
    },
  });
  const streamerProbe = await probeStreams(streamerOutputPath);
  if (!streamerProbe.hasVideo || !streamerProbe.hasAudio || streamerProbe.width !== 1080 || streamerProbe.height !== 1920 || Math.abs(streamerProbe.durationSeconds - 3) > 0.3) {
    throw new Error(`Salida Kick streamer inesperada: ${JSON.stringify(streamerProbe)}`);
  }
  console.log(`Render Kick streamer E2E correcto: ${streamerProbe.width}x${streamerProbe.height}, ${streamerProbe.durationSeconds.toFixed(2)} s, cámara superior/juego centrado con paneo dinámico.`);

  for (const style of CAPTION_STYLES) {
    const subtitlePath = join(workDirectory, `${style}.ass`);
    await writeFile(subtitlePath, buildAssSubtitles([
      { start: 0, end: 0.45, text: "Prueba" },
      { start: 0.45, end: 0.95, text: "subtítulos." },
    ], style, 1080, 1920, [], 960, new Set(), [], style === "minimal" ? { scale: 110, highlightColor: "#33AAFF", position: "top" } : {}), "utf8");
    await run(ffmpegBinary(), [
      "-hide_banner", "-loglevel", "error", "-y", "-i", sourcePath,
      "-vf", `subtitles=filename=${style}.ass`, "-frames:v", "1", "-f", "null", "-",
    ], { cwd: workDirectory, timeoutMs: 60_000 });
  }
  console.log(`Subtítulos E2E correctos: ${CAPTION_STYLES.length} estilos, incluido tamaño/color/posición personalizados.`);

  for (const quality of [{ name: "máxima calidad", crf: 16, performanceProfile: "medium" as const }, { name: "rápido", crf: 20, performanceProfile: "super_fast" as const }]) {
    const qualityWorkDirectory = join(workDirectory, `quality-${quality.crf}`);
    await mkdir(qualityWorkDirectory, { recursive: true });
    const qualityOutputPath = await renderVerticalClip({
      workDirectory: qualityWorkDirectory,
      sourcePath,
      start: 0,
      end: 3,
      layout: "follow",
      hasVideo: true,
      hasAudio: true,
      subtitles: null,
      performanceProfile: quality.performanceProfile,
      crf: quality.crf,
    });
    const qualityProbe = await probeStreams(qualityOutputPath);
    if (!qualityProbe.hasVideo || qualityProbe.width !== 1080 || qualityProbe.height !== 1920 || Math.abs(qualityProbe.durationSeconds - 3) > 0.3) {
      throw new Error(`Salida ${quality.name} inesperada: ${JSON.stringify(qualityProbe)}`);
    }
    console.log(`Perfil ${quality.name} E2E correcto: CRF ${quality.crf}, ${qualityProbe.width}x${qualityProbe.height}.`);
  }

  const colorWorkDirectory = join(workDirectory, "color-adjustment");
  await mkdir(colorWorkDirectory, { recursive: true });
  const colorOutputPath = await renderVerticalClip({
    workDirectory: colorWorkDirectory,
    sourcePath,
    start: 0,
    end: 3,
    layout: "follow",
    hasVideo: true,
    hasAudio: true,
    subtitles: null,
    performanceProfile: "fast",
    softColorCorrection: true,
    audioNoiseReduction: true,
  });
  const colorProbe = await probeStreams(colorOutputPath);
  if (!colorProbe.hasVideo || colorProbe.width !== 1080 || colorProbe.height !== 1920 || Math.abs(colorProbe.durationSeconds - 3) > 0.3) {
    throw new Error(`Salida con ajuste de color inesperada: ${JSON.stringify(colorProbe)}`);
  }
  console.log(`Ajuste de color E2E correcto: ${colorProbe.width}x${colorProbe.height}, ${colorProbe.durationSeconds.toFixed(2)} s.`);

  const musicWorkDirectory = join(workDirectory, "music-audio");
  await mkdir(musicWorkDirectory, { recursive: true });
  const musicOutputPath = await renderVerticalClip({
    workDirectory: musicWorkDirectory,
    sourcePath,
    start: 0,
    end: 3,
    layout: "follow",
    hasVideo: true,
    hasAudio: true,
    subtitles: null,
    performanceProfile: "fast",
    preserveAudioMix: true,
    audioNoiseReduction: true,
  });
  const musicProbe = await probeStreams(musicOutputPath);
  if (!musicProbe.hasVideo || !musicProbe.hasAudio || musicProbe.width !== 1080 || musicProbe.height !== 1920 || Math.abs(musicProbe.durationSeconds - 3) > 0.3) {
    throw new Error(`Salida de música inesperada: ${JSON.stringify(musicProbe)}`);
  }
  console.log(`Mezcla original E2E correcta: ${musicProbe.width}x${musicProbe.height}, ${musicProbe.durationSeconds.toFixed(2)} s, audio conservado.`);

  const splitSourcePath = join(workDirectory, "split-timeline-source.mp4");
  await run(ffmpegBinary(), [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=red:s=640x360:r=24:d=3",
    "-f", "lavfi", "-i", "color=c=green:s=640x360:r=24:d=3",
    "-f", "lavfi", "-i", "color=c=blue:s=640x360:r=24:d=3",
    "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0,setpts=PTS-STARTPTS[v]",
    "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", splitSourcePath,
  ], { timeoutMs: 60_000 });

  const splitOutputPath = await renderVerticalClip({
    workDirectory,
    sourcePath: splitSourcePath,
    start: 0,
    end: 9,
    layout: "follow",
    hasVideo: true,
    hasAudio: false,
    subtitles: null,
    performanceProfile: "fast",
    manualEdit: {
      ...DEFAULT_MANUAL_EDIT,
      keyframes: [{ t: 0, cx: 0.5, cy: 0.5 }],
      splitShots: [{ start: 6.2, end: 8.2, top: { cx: 0.3, cy: 0.5 }, bottom: { cx: 0.7, cy: 0.5 } }],
    },
  });
  const splitProbe = await probeStreams(splitOutputPath);
  if (!splitProbe.hasVideo || splitProbe.width !== 1080 || splitProbe.height !== 1920 || Math.abs(splitProbe.durationSeconds - 9) > 0.3) {
    throw new Error(`Salida de división inesperada: ${JSON.stringify(splitProbe)}`);
  }
  const pixelPath = join(workDirectory, "split-timeline-probe.rgb");
  await run(ffmpegBinary(), [
    "-hide_banner", "-loglevel", "error", "-y", "-ss", "6.8", "-i", splitOutputPath,
    "-vf", "crop=4:4:540:480,format=rgb24", "-frames:v", "1", "-f", "rawvideo", pixelPath,
  ], { timeoutMs: 60_000 });
  const pixels = await readFile(pixelPath);
  const pixelCount = pixels.length / 3;
  const average = Array.from({ length: 3 }, (_, channel) => {
    let total = 0;
    for (let pixel = 0; pixel < pixelCount; pixel += 1) total += pixels[pixel * 3 + channel];
    return pixelCount ? total / pixelCount : 0;
  });
  if (pixels.length < 48 || average[2] < 150 || average[0] > 80 || average[1] > 100) {
    throw new Error(`La división no usó los fotogramas del instante marcado (RGB=${average.map(Math.round).join(",")}).`);
  }
  console.log(`Sincronización de división E2E correcta: a 6.8 s muestra la escena azul seleccionada (RGB=${average.map(Math.round).join(",")}).`);
} finally {
  await rm(workDirectory, { recursive: true, force: true });
}
