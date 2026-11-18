import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Free local audio tools, in their own Python environment so the system Python is not changed:
//   - pyannote.audio (MIT) with speaker-diarization-community-1 (CC-BY-4.0): who speaks when (scripts/diarize.py).
//     The model is gated: accept its terms on huggingface.co with your account and put a read token in .env as
//     HF_TOKEN; it is downloaded on first use.
//   - Demucs (MIT, htdemucs ~80 MB downloaded on first use): the voice without the music (scripts/separate-vocals.py).
// The venv reuses the installed PyTorch (--system-site-packages); it lives in %LOCALAPPDATA%\clip-ia\audio-venv
// (AUDIO_TOOLS_PYTHON points elsewhere).
// Usage: node scripts/install-audio-tools.mjs
const packages = ["pyannote.audio==4.0.7", "demucs==4.0.1", "truststore==0.10.4", "opentelemetry-api==1.45.2"];
const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "clip-ia", "audio-venv") : join(process.cwd(), "var", "audio-venv");
const python = process.platform === "win32" ? join(base, "Scripts", "python.exe") : join(base, "bin", "python");

function run(command, args) {
  return new Promise((resolve, reject) => {
    // PYTHONNOUSERSITE: packages in the user site are invisible to the scripts (they run with -I), so pip must not count them.
    const child = spawn(command, args, { stdio: "inherit", windowsHide: true, env: { ...process.env, PYTHONNOUSERSITE: "1" } });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} terminó con código ${code}`))));
  });
}

if (!existsSync(python)) {
  console.log(`Creando el entorno de audio en ${base}…`);
  await run(process.platform === "win32" ? "python" : "python3", ["-m", "venv", "--system-site-packages", base]);
}
await run(python, ["-m", "pip", "install", ...packages]);
await run(python, ["-c", "import torch, pyannote.audio, demucs; print('Listo: pyannote', pyannote.audio.__version__, '· torch', torch.__version__)"]);
if (!process.env.HF_TOKEN) console.log("Falta HF_TOKEN en .env para descargar el modelo de pyannote la primera vez.");
