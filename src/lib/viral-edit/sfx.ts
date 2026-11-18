import "server-only";

// The sound effects are synthesised once with FFmpeg (no downloaded files, no rights to worry about) and cached.
import { mkdir, rename, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpegBinary, run } from "@/lib/video/ffmpeg";
import { SFX_KINDS, type SfxKind } from "./plan";

const VERSION = "v1";
const RECIPES: Record<SfxKind, string> = {
  whoosh: "anoisesrc=d=0.55:c=pink:a=0.8:r=48000,bandpass=f=1400:width_type=o:w=2,afade=t=in:d=0.3:curve=exp,afade=t=out:st=0.3:d=0.25,volume=1.8",
  impact: "aevalsrc='0.9*sin(2*PI*(70-40*t)*t)*exp(-7*t)+0.35*(random(0)*2-1)*exp(-30*t)':d=0.7:s=48000,lowpass=f=2500",
  boom: "aevalsrc='0.95*sin(2*PI*(55-25*t)*t)*exp(-3.5*t)+0.3*(random(0)*2-1)*exp(-12*t)':d=1.4:s=48000,lowpass=f=900",
  ding: "aevalsrc='0.5*sin(2*PI*1318*t)*exp(-4*t)+0.25*sin(2*PI*2637*t)*exp(-6*t)':d=0.9:s=48000",
  riser: "aevalsrc='0.35*sin(2*PI*(180*t+260*t*t))+0.15*(random(0)*2-1)':d=1.3:s=48000,highpass=f=150,afade=t=in:d=1.2:curve=exp,afade=t=out:st=1.22:d=0.08",
  pop: "aevalsrc='0.8*sin(2*PI*(900-1800*t)*t)*exp(-25*t)':d=0.18:s=48000",
  scratch: "aevalsrc='0.6*(random(0)*2-1)*(0.5+0.5*sin(2*PI*28*t))*exp(-2.5*t)':d=0.45:s=48000,bandpass=f=1800:w=1500",
};

let ready: Promise<Record<SfxKind, string>> | null = null;

async function exists(path: string) {
  return stat(path).then((info) => info.size > 0).catch(() => false);
}

/** Paths of the sound-effect files, created on first use. */
export function soundEffectFiles(): Promise<Record<SfxKind, string>> {
  ready ??= (async () => {
    const directory = join(tmpdir(), "clip-ia-sfx", VERSION);
    await mkdir(directory, { recursive: true });
    const files = {} as Record<SfxKind, string>;
    for (const kind of SFX_KINDS) {
      const path = join(directory, `${kind}.wav`);
      if (!(await exists(path))) {
        const partial = join(directory, `${kind}.${process.pid}.tmp.wav`);
        await run(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", RECIPES[kind], "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le", partial], { timeoutMs: 60_000 });
        await rename(partial, path);
      }
      files[kind] = path;
    }
    return files;
  })().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}
