import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import pg from "pg";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const { loadEnvConfig } = nextEnv;
loadEnvConfig(projectRoot);

const { Client } = pg;
const checks = [];
const strictFailures = [];
const add = (label, status, detail, blocking = false) => {
  checks.push({ label, status, detail });
  if (blocking && status !== "OK") strictFailures.push(label);
};

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, timeout: 8_000 });
  return {
    ok: !result.error && result.status === 0,
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    error: result.error,
  };
}

function configuredBinary(name, fallback) {
  return process.env[name]?.trim() || fallback;
}

const [major, minor] = process.versions.node.split(".").map(Number);
add("Node.js", major > 22 || (major === 22 && minor >= 12) || major >= 24 ? "OK" : "FALTA", `${process.versions.node} · mínimo 22.12`, true);
const envPath = join(projectRoot, ".env");
add("Archivo .env", existsSync(envPath) ? "OK" : "FALTA", existsSync(envPath) ? "Configuración local encontrada" : "Copia .env.example a .env", true);

// Settings added to .env.example after .env was created. Only names are compared; values are never shown.
const examplePath = join(projectRoot, ".env.example");
if (existsSync(envPath) && existsSync(examplePath)) {
  const names = (path) => new Set([...readFileSync(path, "utf8").matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]));
  const present = names(envPath);
  const missing = [...names(examplePath)].filter((name) => !present.has(name));
  add("Variables de .env", missing.length ? "AVISO" : "OK", missing.length
    ? `Faltan ${missing.join(", ")}; se usan sus valores por defecto. Cópialas de .env.example si quieres cambiarlas`
    : "Tiene todas las variables de .env.example");
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || databaseUrl.includes("CHANGE_ME")) {
  add("PostgreSQL", "FALTA", "Configura DATABASE_URL en .env", true);
} else {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 3_000, query_timeout: 3_000 });
  try {
    await client.connect();
    await client.query("SELECT 1");
    add("PostgreSQL", "OK", "Conexión disponible", true);
    try {
      const owner = await client.query('SELECT 1 FROM "user" WHERE role = $1 LIMIT 1', ["owner"]);
      add("Cuenta local", owner.rowCount ? "OK" : "AVISO", owner.rowCount ? "Cuenta propietaria encontrada" : "Crea la cuenta propietaria antes de activar LOCAL_MODE");
    } catch {
      add("Cuenta local", "AVISO", "Aplica las migraciones para revisar la cuenta propietaria");
    }
    try {
      const providers = await client.query("SELECT provider FROM ai_providers");
      const envProviders = ["ANTHROPIC_API_KEY", "DEEPGRAM_API_KEY"].filter((name) => Boolean(process.env[name]?.trim()));
      const configured = [...new Set([...providers.rows.map((row) => row.provider), ...envProviders])];
      add("Proveedores de IA", configured.length ? "OK" : "AVISO", configured.length ? `${configured.length} proveedor(es) configurado(s); no se muestran claves` : "Configúralos en Administración si necesitas transcripción o selección de clips");
    } catch {
      add("Proveedores de IA", "AVISO", "No se pudo revisar ai_providers; aplica las migraciones o revisa Administración");
    }
  } catch {
    add("PostgreSQL", "FALTA", "No responde en DATABASE_URL; inicia la base y revisa sus credenciales", true);
  } finally {
    await client.end().catch(() => undefined);
  }
}

const ffmpegPath = configuredBinary("FFMPEG_PATH", "ffmpeg");
const ffmpeg = run(ffmpegPath, ["-version"]);
add("FFmpeg", ffmpeg.ok ? "OK" : "FALTA", ffmpeg.ok ? ffmpegPath : "Instálalo o configura FFMPEG_PATH", true);
if (ffmpeg.ok) {
  const encoders = run(ffmpegPath, ["-hide_banner", "-encoders"]);
  add("Codificador H.264", encoders.ok && /\blibx264\b/.test(encoders.output) ? "OK" : "FALTA", encoders.ok && /\blibx264\b/.test(encoders.output) ? "libx264 disponible" : "FFmpeg debe incluir libx264 para renderizar", true);
  const filters = run(ffmpegPath, ["-hide_banner", "-filters"]);
  add("Subtítulos", filters.ok && /\bsubtitles\b/.test(filters.output) ? "OK" : "AVISO", filters.ok && /\bsubtitles\b/.test(filters.output) ? "Filtro subtitles disponible" : "FFmpeg debe incluir libass para quemar subtítulos");
} else {
  add("Codificador H.264", "FALTA", "Depende de FFmpeg", true);
  add("Subtítulos", "FALTA", "Depende de FFmpeg");
}

const ffprobePath = configuredBinary("FFPROBE_PATH", "ffprobe");
const ffprobe = run(ffprobePath, ["-version"]);
add("FFprobe", ffprobe.ok ? "OK" : "FALTA", ffprobe.ok ? ffprobePath : "Instálalo o configura FFPROBE_PATH", true);

const ytdlpPath = configuredBinary("YTDLP_PATH", "yt-dlp");
const ytdlp = run(ytdlpPath, ["--version"]);
add("yt-dlp", ytdlp.ok ? "OK" : "AVISO", ytdlp.ok ? "Importación de enlaces disponible" : "Opcional; necesario para importar enlaces");

const models = [
  ["Detector facial", process.env.FACE_MODEL_PATH, "FACE_MODEL_PATH"],
  ["Seguimiento de objetos", process.env.OBJECT_TRACKER_MODEL_PATH || join(projectRoot, "var", "models", "object_tracking_vittrack_2023sep.onnx"), "models:install:object-tracker"],
  ["Segmentación humana", process.env.HUMAN_SEGMENTATION_MODEL_PATH || join(projectRoot, "var", "models", "human_segmentation_pphumanseg_2023mar.onnx"), "instalador del modelo de segmentación"],
  ["Reidentificación de personas", process.env.PERSON_REID_MODEL_PATH || join(projectRoot, "var", "models", "person-reidentification-retail-0286.onnx"), "models:install:person-reid"],
  ["Balón de fútbol", process.env.SOCCER_BALL_MODEL_PATH || join(projectRoot, "var", "models", "soccer-ball-v1.onnx"), "models:install:soccer-ball"],
  ["Clasificador de eventos de audio", process.env.AUDIO_EVENT_MODEL_PATH || join(projectRoot, "var", "models", "yamnet.onnx"), "models:install:audio-events"],
  ["Detector de caras YuNet", process.env.YUNET_MODEL_PATH || join(projectRoot, "var", "models", "face_detection_yunet_2023mar_dynamic.onnx"), "models:install:vision"],
  ["Cortes de cámara TransNetV2 (opcional, SHOT_DETECTOR=transnet)", process.env.SHOT_MODEL_PATH || join(projectRoot, "var", "models", "transnetv2.onnx"), "models:install:vision"],
  ["Detección de voz Silero", process.env.VAD_MODEL_PATH || join(projectRoot, "var", "models", "silero_vad.onnx"), "models:install:vision"],
  ["Hablante activo (Escena movida)", process.env.ACTIVE_SPEAKER_MODEL_PATH || join(projectRoot, "var", "models", "lr-asd-talkset-v1.onnx"), "models:install:active-speaker"],
  ["Audio local: pyannote y Demucs", process.env.AUDIO_TOOLS_PYTHON || join(process.env.LOCALAPPDATA ?? join(projectRoot, "var"), process.env.LOCALAPPDATA ? "clip-ia" : "", "audio-venv", ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"])), "models:install:audio-tools"],
];
for (const [label, modelPath, installHint] of models) {
  const available = Boolean(modelPath && existsSync(modelPath));
  add(label, available ? "OK" : "AVISO", available ? "Modelo local encontrado" : `Opcional; instala/configura con ${installHint}`);
}

async function diskFree(path) {
  let probe = resolve(path);
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) throw new Error("No hay una ruta disponible para revisar el espacio libre.");
    probe = parent;
  }
  const filesystem = await statfs(probe, { bigint: true });
  return filesystem.bavail * filesystem.bsize;
}

const lowDiskThreshold = 5n * 1024n ** 3n;
for (const [label, path] of [
  ["Medios y renders", resolve(projectRoot, process.env.LOCAL_STORAGE_DIRECTORY ?? "./var/private-media")],
  ["Archivos temporales", tmpdir()],
]) {
  try {
    const freeBytes = await diskFree(path);
    const gib = Number(freeBytes) / 1024 ** 3;
    const freeLabel = `${gib.toFixed(1)} GiB libres`;
    add(`Espacio en disco · ${label}`, freeBytes >= lowDiskThreshold ? "OK" : "AVISO",
      freeBytes >= lowDiskThreshold ? freeLabel : `${freeLabel}; libera espacio antes de procesar videos grandes`);
  } catch {
    add(`Espacio en disco · ${label}`, "AVISO", "No se pudo consultar el espacio libre de esta unidad");
  }
}

console.log("\nDiagnóstico de Clip IA · no imprime claves ni rutas privadas\n");
for (const check of checks) console.log(`${check.status.padEnd(6)} ${check.label}: ${check.detail}`);
console.log("\nLas tareas de IA requieren proveedores configurados en Administración o claves de respaldo en .env.");
if (process.argv.includes("--strict") && strictFailures.length) {
  console.error(`\nFaltan requisitos: ${strictFailures.join(", ")}.`);
  process.exitCode = 1;
}
