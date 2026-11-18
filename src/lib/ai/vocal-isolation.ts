// The voice alone, without music or effects, with Demucs (scripts/separate-vocals.py, in the venv made by
// scripts/install-audio-tools.mjs). Used to retry the transcription of a stretch that came back without speech
// because music covered the voice. Optional: without the venv it returns false and nothing changes.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentSignal } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import { audioToolsPython } from "./local-diarization";

export const vocalIsolationAvailable = () => process.env.VOCAL_ISOLATION !== "false" && existsSync(/* turbopackIgnore: true */ audioToolsPython());

function run(command: string, args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once("error", (error) => resolve({ code: -1, stderr: error.message }));
    child.once("close", (code) => {
      signal?.removeEventListener("abort", stop);
      resolve({ code, stderr });
    });
  });
}

/** Writes the vocals of `duration` seconds of the source from `offset` to `outputPath` (16 kHz mono WAV); false if it could not. */
export async function isolateVocals(sourcePath: string, outputPath: string, offset: number, duration: number): Promise<boolean> {
  if (!vocalIsolationAvailable()) return false;
  const directory = await mkdtemp(join(tmpdir(), "clipia-vocals-"));
  try {
    const mix = join(directory, "mix.f32");
    const vocals = join(directory, "vocals.f32");
    const decoded = await run(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...ffmpegResourceArgs(), "-ss", offset.toFixed(3), "-t", duration.toFixed(3),
      "-i", sourcePath, "-map", "0:a:0", "-vn", "-ac", "2", "-ar", "44100", "-f", "f32le", mix]);
    if (decoded.code !== 0) return false;
    const separated = await run(audioToolsPython(), ["-I", join(process.cwd(), "scripts", "separate-vocals.py"), mix, vocals]);
    if (separated.code !== 0) {
      console.warn("Vocal isolation failed", separated.stderr.split("\n").filter(Boolean).slice(-3).join(" | "));
      return false;
    }
    const encoded = await run(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", "44100", "-ac", "2", "-i", vocals,
      "-af", "loudnorm=I=-20:TP=-2:LRA=7", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", outputPath]);
    return encoded.code === 0;
  } catch (error) {
    console.warn("Vocal isolation failed", error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
