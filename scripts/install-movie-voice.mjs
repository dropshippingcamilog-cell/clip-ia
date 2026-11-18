import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const voice = "es_MX-claude-high";
const expectedSha256 = "3ef40a71ea63852cd8ab7e6fa7d2ecdcfa67a0b47c9c48e3f10e02ee02083ea0";
const modelDirectory = join(process.cwd(), "var", "models", "movie-narration");
const modelPath = join(modelDirectory, `${voice}.onnx`);
const configPath = `${modelPath}.json`;
await mkdir(modelDirectory, { recursive: true });
const stagingDirectory = await mkdtemp(join(modelDirectory, ".piper-voice-"));

function run(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const errors = [];
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(Buffer.concat(errors).toString("utf8") || `${program} exited with ${code}`)));
  });
}

try {
  let existingHash = "";
  let existingConfigIsValid = false;
  try {
    existingHash = createHash("sha256").update(await readFile(modelPath)).digest("hex");
  } catch {
    // Not installed yet.
  }
  if (existingHash === expectedSha256) {
    try {
      const config = JSON.parse(await readFile(configPath, "utf8"));
      existingConfigIsValid = Number.isFinite(config.audio?.sample_rate) && config.audio.sample_rate >= 8_000;
    } catch {
      // Redownload a missing or invalid config with the model.
    }
  }

  if (existingHash !== expectedSha256 || !existingConfigIsValid) {
    const python = process.env.PIPER_PYTHON?.trim() || (process.platform === "win32" ? "python" : "python3");
    try {
      await run(python, ["-m", "piper", "--help"]);
    } catch (error) {
      throw new Error(`No se encontró Piper en Python. Instálalo con "${python} -m pip install -r requirements-movie-voice.txt". ${error instanceof Error ? error.message : String(error)}`);
    }
    await run(python, ["-m", "piper.download_voices", voice, "--download-dir", stagingDirectory]);
    const stagedModelPath = join(stagingDirectory, `${voice}.onnx`);
    const stagedConfigPath = `${stagedModelPath}.json`;
    const bytes = await readFile(stagedModelPath);
    if (bytes.byteLength < 20_000_000 || bytes.byteLength > 100_000_000) throw new Error("El tamaño descargado de la voz no es válido.");
    if (createHash("sha256").update(bytes).digest("hex") !== expectedSha256) throw new Error("El SHA-256 de la voz no coincide; se canceló la instalación.");
    const config = JSON.parse(await readFile(stagedConfigPath, "utf8"));
    if (!Number.isFinite(config.audio?.sample_rate) || config.audio.sample_rate < 8_000) throw new Error("La configuración de la voz descargada no es válida.");

    await rm(modelPath, { force: true });
    await rename(stagedModelPath, modelPath);
    await rm(configPath, { force: true });
    await rename(stagedConfigPath, configPath);
  }

  console.info(`Voz local ${voice} instalada y verificada (${(await stat(modelPath)).size} bytes).`);
  console.info("La síntesis se ejecuta localmente y no genera cargos por audio.");
} finally {
  await rm(stagingDirectory, { recursive: true, force: true });
}

const alternateVoice = "es_MX-ald-medium";
const alternateSha256 = "019b3803293c93e34a206dd2e53a3889209a514e786fd7144f7b70196c579b63";
const alternateModelPath = join(modelDirectory, `${alternateVoice}.onnx`);
const alternateConfigPath = `${alternateModelPath}.json`;
let alternateInstalled = false;
try {
  const bytes = await readFile(alternateModelPath);
  const config = JSON.parse(await readFile(alternateConfigPath, "utf8"));
  alternateInstalled = createHash("sha256").update(bytes).digest("hex") === alternateSha256
    && Number.isFinite(config.audio?.sample_rate) && config.audio.sample_rate >= 8_000;
} catch {
  // Install or repair the optional Mexican Spanish voice below.
}

if (!alternateInstalled) {
  const python = process.env.PIPER_PYTHON?.trim() || (process.platform === "win32" ? "python" : "python3");
  const alternateStaging = await mkdtemp(join(modelDirectory, ".piper-voice-alternate-"));
  try {
    await run(python, ["-m", "piper.download_voices", alternateVoice, "--download-dir", alternateStaging]);
    const stagedModelPath = join(alternateStaging, `${alternateVoice}.onnx`);
    const stagedConfigPath = `${stagedModelPath}.json`;
    const bytes = await readFile(stagedModelPath);
    if (bytes.byteLength < 20_000_000 || bytes.byteLength > 100_000_000) throw new Error("El tamaño descargado de la voz alternativa no es válido.");
    if (createHash("sha256").update(bytes).digest("hex") !== alternateSha256) throw new Error("El SHA-256 de la voz alternativa no coincide; se canceló la instalación.");
    const config = JSON.parse(await readFile(stagedConfigPath, "utf8"));
    if (!Number.isFinite(config.audio?.sample_rate) || config.audio.sample_rate < 8_000) throw new Error("La configuración de la voz alternativa no es válida.");

    await rm(alternateModelPath, { force: true });
    await rename(stagedModelPath, alternateModelPath);
    await rm(alternateConfigPath, { force: true });
    await rename(stagedConfigPath, alternateConfigPath);
  } finally {
    await rm(alternateStaging, { recursive: true, force: true });
  }
}

console.info(`Voz alternativa local ${alternateVoice} instalada y verificada (${(await stat(alternateModelPath)).size} bytes).`);
