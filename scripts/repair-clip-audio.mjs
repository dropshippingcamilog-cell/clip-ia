// Repairs the audio timestamps of the clips already rendered with a flash-forward («Adelanto del mejor momento»).
//
// Those files have the audio of the first seconds stamped out of order (about 90 packets share a time and a 2.4 s hole
// follows). A browser plays the samples one after the other and does not notice; a desktop player or a phone stutters.
// The fix is lossless: the video and the audio are copied as they are, and only the audio timestamps are written again,
// one packet after the other (FFmpeg's `setts` filter). Nothing is re-encoded.
//
//   node --env-file=.env scripts/repair-clip-audio.mjs            only lists the clips that need it
//   node --env-file=.env scripts/repair-clip-audio.mjs --apply    repairs them (each original is kept next to it as *.before-audio-repair)
//
// Each file is repaired into a new file first and checked (same video packets, no audio holes, same length); only then does it
// take the place of the original. A clip that is being rendered right now (changed in the last 3 minutes) is skipped.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const apply = process.argv.includes("--apply");
const root = join(process.cwd(), "var", "private-media");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH || ffmpeg.replace(/ffmpeg(\.exe)?$/i, (match) => match.replace("ffmpeg", "ffprobe"));

const probe = (file, args) => execFileSync(ffprobe, ["-v", "error", ...args, file], { maxBuffer: 1 << 28 }).toString();

/** Looks at the audio timestamps: a hole of more than half a second, or many packets that share a time. */
function audioProblem(file) {
  const pts = probe(file, ["-select_streams", "a:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).trim().split("\n").map(Number).filter(Number.isFinite);
  let hole = 0;
  let shared = 0;
  for (let index = 1; index < pts.length; index += 1) {
    const gap = pts[index] - pts[index - 1];
    if (gap > hole) hole = gap;
    if (gap < 0.001) shared += 1;
  }
  return { hole, shared, packets: pts.length, broken: hole > 0.5 || shared >= 10 };
}

const videoPackets = (file) => Number(probe(file, ["-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0"]).trim());
const length = (file) => Number(probe(file, ["-show_entries", "format=duration", "-of", "csv=p=0"]).trim());

function clipFiles() {
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.mp4$/i.test(entry.name) && /[\\/]clips[\\/]/.test(path)) files.push(path);
    }
  };
  if (existsSync(root)) visit(root);
  return files;
}

async function updateSize(file, bytes) {
  if (!process.env.DATABASE_URL) return;
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const key = file.slice(root.length + 1).replaceAll("\\", "/");
    await client.query("update clips set render_size_bytes = $1 where render_object_key = $2", [bytes, key]);
  } finally {
    await client.end();
  }
}

let broken = 0;
let repaired = 0;
let skipped = 0;
for (const file of clipFiles()) {
  let problem;
  try { problem = audioProblem(file); } catch { console.log("no se pudo leer:", file); continue; }
  if (!problem.broken) continue;
  broken += 1;
  const name = file.split(/[\\/]/).at(-1);
  const info = `${name} (hueco de ${problem.hole.toFixed(2)} s, ${problem.shared} paquetes con la misma marca)`;
  if (!apply) { console.log("necesita reparación:", info); continue; }
  if (Date.now() - statSync(file).mtimeMs < 3 * 60 * 1000) { console.log("se omite (se está renderizando o es muy reciente):", info); skipped += 1; continue; }
  const fixed = `${file}.repaired.mp4`;
  const backup = `${file}.before-audio-repair`;
  try {
    rmSync(fixed, { force: true });
    execFileSync(ffmpeg, ["-v", "error", "-y", "-i", file, "-map", "0:v", "-c:v", "copy", "-map", "0:a", "-c:a", "copy", "-bsf:a", "setts=pts=(N-1)*1024:dts=(N-1)*1024:duration=1024", "-movflags", "+faststart", "-f", "mp4", fixed]);
    const after = audioProblem(fixed);
    const sameVideo = videoPackets(fixed) === videoPackets(file);
    const sameLength = Math.abs(length(fixed) - length(file)) < 0.1;
    if (after.broken || !sameVideo || !sameLength) throw new Error(`la comprobación falló (audio sano: ${!after.broken}, mismo video: ${sameVideo}, misma duración: ${sameLength})`);
    if (existsSync(backup)) throw new Error("ya existe una copia de respaldo; no se toca");
    renameSync(file, backup);
    renameSync(fixed, file);
    await updateSize(file, statSync(file).size).catch(() => undefined);
    repaired += 1;
    console.log("reparado:", info);
  } catch (error) {
    rmSync(fixed, { force: true });
    console.log("NO se reparó:", info, "-", error instanceof Error ? error.message : String(error));
  }
}
console.log(apply
  ? `Listo: ${repaired} reparado(s), ${skipped} omitido(s), ${broken - repaired - skipped} con problemas.`
  : `${broken} clip(s) necesitan reparación. Para repararlos: node --env-file=.env scripts/repair-clip-audio.mjs --apply`);
