// Revisión gratis del primer cuadro de un clip, sin IA. Lo primero que ve quien abre el clip es su primer cuadro; si está en
// negro o en blanco liso (una transición, un fundido, una pantalla vacía) mientras el resto del clip sí tiene imagen, esa
// apertura es floja y el clip baja unos puntos. Se mide con una miniatura de 32x18 en grises: no se llama a ningún servicio.
// Si el video entero es así (audio con pantalla negra, un fondo fijo) no se castiga nada: no es culpa del clip.
// Se apaga con CLIPS_FRAME_CHECK=false.

import { spawn } from "node:child_process";
import { currentSignal } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";

const WIDTH = 32;
const HEIGHT = 18;
const TIMEOUT_MS = 20_000;
/** Seconds into the clip that count as its opening frame. */
export const OPENING_FRAME_SECONDS = 0.3;
export const FRAME_PENALTY = 5;

export type FrameKind = "ok" | "black" | "blank";

/** Black, flat (a solid colour or white) or an ordinary picture, from the grey values of a small frame. */
export function classifyFrame(pixels: ArrayLike<number>): FrameKind {
  if (!pixels.length) return "ok";
  let sum = 0;
  for (let index = 0; index < pixels.length; index += 1) sum += pixels[index];
  const mean = sum / pixels.length;
  let variance = 0;
  for (let index = 0; index < pixels.length; index += 1) variance += (pixels[index] - mean) ** 2;
  const deviation = Math.sqrt(variance / pixels.length);
  if (mean < 16 && deviation < 14) return "black";
  if (deviation < 6) return "blank";
  return "ok";
}

function grabGrayFrame(sourcePath: string, time: number) {
  return new Promise<Buffer | null>((resolve, reject) => {
    const args = ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", Math.max(0, time).toFixed(3), "-i", sourcePath,
      "-an", "-sn", "-frames:v", "1", "-vf", `scale=${WIDTH}:${HEIGHT},format=gray`, "-f", "rawvideo", "pipe:1"];
    const child = spawn(ffmpegBinary(), args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, TIMEOUT_MS);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", (error) => { clearTimeout(timer); signal?.removeEventListener("abort", stop); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) { reject(new Error("Frame check cancelled.")); return; }
      const image = Buffer.concat(chunks);
      resolve(code === 0 && image.length === WIDTH * HEIGHT ? image : null);
    });
  });
}

/**
 * What the opening frame and a frame from the middle of the range look like; null when either cannot be read (a missing
 * file, a short video), so a failure never costs a clip anything.
 */
export async function frameKinds(sourcePath: string, range: { start: number; end: number }): Promise<{ opening: FrameKind; middle: FrameKind } | null> {
  const opening = await grabGrayFrame(sourcePath, range.start + OPENING_FRAME_SECONDS);
  const middle = await grabGrayFrame(sourcePath, (range.start + range.end) / 2);
  if (!opening || !middle) return null;
  return { opening: classifyFrame(opening), middle: classifyFrame(middle) };
}

export const FRAME_NOTES: Record<Exclude<FrameKind, "ok">, string> = {
  black: "el primer cuadro está en negro",
  blank: "el primer cuadro está vacío",
};

/** Points to take off and the note, only when the opening is black or blank and the rest of the clip has a picture. */
export function framePenalty(kinds: { opening: FrameKind; middle: FrameKind } | null): { penalty: number; note: string | null } {
  if (!kinds || kinds.opening === "ok" || kinds.middle !== "ok") return { penalty: 0, note: null };
  return { penalty: FRAME_PENALTY, note: FRAME_NOTES[kinds.opening] };
}
