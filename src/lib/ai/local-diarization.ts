// Who speaks when, on this computer, with pyannote (scripts/diarize.py, in the venv made by
// scripts/install-audio-tools.mjs). Optional: without the venv or the model it returns null and the transcription
// provider's speakers (Deepgram, OpenAI's diarizing model) are used as before.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentSignal } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";

export type SpeakerTurn = { start: number; end: number; speaker: string };

/** The Python of the audio tools venv (AUDIO_TOOLS_PYTHON overrides it). */
export function audioToolsPython() {
  if (process.env.AUDIO_TOOLS_PYTHON) return process.env.AUDIO_TOOLS_PYTHON;
  const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "clip-ia", "audio-venv") : join(process.cwd(), "var", "audio-venv");
  return process.platform === "win32" ? join(base, "Scripts", "python.exe") : join(base, "bin", "python");
}

export const localDiarizationAvailable = () => process.env.LOCAL_DIARIZATION !== "false" && existsSync(/* turbopackIgnore: true */ audioToolsPython());

function run(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: env ?? process.env });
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

/** Speaker turns of `duration` seconds of the source from `start` (times from the start of the source), or null. */
export async function diarizeLocally(sourcePath: string, start = 0, duration?: number): Promise<SpeakerTurn[] | null> {
  if (!localDiarizationAvailable()) return null;
  const directory = await mkdtemp(join(tmpdir(), "clipia-diarize-"));
  try {
    const audio = join(directory, "audio.f32");
    const out = join(directory, "turns.json");
    const decoded = await run(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", start.toFixed(3),
      ...(duration ? ["-t", duration.toFixed(3)] : []), "-i", sourcePath, "-vn", "-sn", "-ac", "1", "-ar", "16000", "-f", "f32le", audio]);
    if (decoded.code !== 0) return null;
    const script = join(process.cwd(), "scripts", "diarize.py");
    const result = await run(audioToolsPython(), ["-I", script, audio, out], { ...process.env, PYTHONIOENCODING: "utf-8" });
    if (result.code !== 0) {
      console.warn("Local diarization failed", result.stderr.split("\n").filter(Boolean).slice(-3).join(" | "));
      return null;
    }
    const turns = JSON.parse(await readFile(out, "utf8")) as SpeakerTurn[];
    return turns.map((turn) => ({ start: turn.start + start, end: turn.end + start, speaker: turn.speaker }));
  } catch (error) {
    console.warn("Local diarization failed", error instanceof Error ? error.message : String(error));
    return null;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Each item labelled with the speaker whose turns cover most of it (`speaker_N` like Deepgram's, numbered by first
 * appearance); an item no turn touches keeps no speaker.
 */
export function labelWithSpeakers<T extends { start: number; end: number; speaker?: string }>(items: T[], turns: SpeakerTurn[]): Array<T & { speaker?: string }> {
  const names = new Map<string, string>();
  const sorted = [...turns].sort((a, b) => a.start - b.start);
  return items.map((item) => {
    const overlap = new Map<string, number>();
    for (const turn of sorted) {
      if (turn.start >= item.end) break;
      const shared = Math.min(item.end, turn.end) - Math.max(item.start, turn.start);
      if (shared > 0) overlap.set(turn.speaker, (overlap.get(turn.speaker) ?? 0) + shared);
    }
    // A zero-length word takes the turn it falls in.
    if (!overlap.size && item.end <= item.start) {
      const within = sorted.find((turn) => turn.start <= item.start && turn.end >= item.start);
      if (within) overlap.set(within.speaker, 1);
    }
    const labelled: T & { speaker?: string } = { ...item };
    delete labelled.speaker;
    const best = [...overlap].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!best) return labelled;
    if (!names.has(best)) names.set(best, `speaker_${names.size}`);
    labelled.speaker = names.get(best);
    return labelled;
  });
}
