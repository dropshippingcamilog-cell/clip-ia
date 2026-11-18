import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

// Active speaker model for «Seguir al hablante · Escena movida» (src/lib/video/tracking/active-speaker.ts): LR-ASD
// (Liao et al., IJCV 2025, MIT licence), weights fine-tuned on TalkSet. The authors publish PyTorch weights only, so
// this downloads the model code and weights at a fixed commit, checks their SHA-256, and converts them to ONNX with
// Python (needs `torch` and `onnx`: python -m pip install torch onnx). The ONNX file is what the app runs.
const commit = "1b6dcd2d8fc2895683de6508ec6294ec47d388ca";
const base = `https://raw.githubusercontent.com/Junhua-Liao/LR-ASD/${commit}`;
const files = {
  "model/Model.py": "7c2225fd03b4de081d2b01463d626371b4c344d72d990daaa47f9e5a2abe6682",
  "model/Encoder.py": "4d3b03584c6329b5710488cd35192e41ea42e48eb3d5a91afe81a1bedecfe493",
  "model/Classifier.py": "76d6e0c24a30c216482acc66bc2447b9f3cc86649a842b0c2ae36a646912e0b9",
  "weight/finetuning_TalkSet.model": "6b4ef53694e874e96cf630198dc479c78aebb3993bbf166aee3d926dfe7d9342",
};
const modelDirectory = join(process.cwd(), "var", "models");
const modelPath = join(modelDirectory, "lr-asd-talkset-v1.onnx");
const sourceDirectory = join(modelDirectory, ".lr-asd-source");
const temporaryPath = modelPath + "." + process.pid + ".export";
const python = process.env.ACTIVE_SPEAKER_PYTHON?.trim() || (process.platform === "win32" ? "python" : "python3");

function run(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const errors = [];
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(Buffer.concat(errors).toString("utf8").slice(-2000) || program + " exited with " + code)));
  });
}

async function download(url, path) {
  if (process.platform === "win32") {
    await run("curl.exe", ["--ssl-no-revoke", "-L", "--fail", "--silent", "--show-error", "-o", path, url]);
    return;
  }
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error("No se pudo descargar " + url + " (" + response.status + ").");
  await writeFile(path, new Uint8Array(await response.arrayBuffer()));
}

async function verifyModel(path) {
  const session = await ort.InferenceSession.create(path, { logSeverityLevel: 3, intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: "sequential" });
  try {
    if (!session.inputNames.includes("audio") || !session.inputNames.includes("video") || !session.outputNames.includes("score")) {
      throw new Error("El archivo no tiene las entradas y salidas esperadas del modelo de hablante activo.");
    }
    const frames = 25;
    const result = await session.run({
      audio: new ort.Tensor("float32", new Float32Array(frames * 4 * 13), [1, frames * 4, 13]),
      video: new ort.Tensor("float32", new Float32Array(frames * 112 * 112).fill(110), [1, frames, 112, 112]),
    });
    const scores = result.score?.data;
    if (!scores || scores.length !== frames || !Array.from(scores).every(Number.isFinite)) throw new Error("El modelo no produjo una puntuación por fotograma.");
  } finally {
    await session.release();
  }
}

await mkdir(modelDirectory, { recursive: true });
try {
  if (existsSync(modelPath) && process.argv[2] !== "--force") {
    await verifyModel(modelPath);
    console.info("El modelo de hablante activo ya está instalado y verificado.");
  } else {
    await rm(sourceDirectory, { recursive: true, force: true });
    await mkdir(join(sourceDirectory, "model"), { recursive: true });
    await mkdir(join(sourceDirectory, "weight"), { recursive: true });
    for (const [file, sha256] of Object.entries(files)) {
      const path = join(sourceDirectory, file);
      await download(`${base}/${file}`, path);
      const actual = createHash("sha256").update(await readFile(path)).digest("hex");
      if (actual !== sha256) throw new Error(`El SHA-256 de ${file} no coincide; se canceló la instalación.`);
    }
    try {
      await run(python, ["-I", join(process.cwd(), "scripts", "export-active-speaker-model.py"), sourceDirectory, join(sourceDirectory, "weight", "finetuning_TalkSet.model"), temporaryPath]);
    } catch (error) {
      throw new Error(`No se pudo convertir el modelo con Python. Instala torch y onnx ("${python} -m pip install torch onnx") o define ACTIVE_SPEAKER_PYTHON. ${error instanceof Error ? error.message : String(error)}`);
    }
    await verifyModel(temporaryPath);
    await rm(modelPath, { force: true });
    await rename(temporaryPath, modelPath);
    await rm(sourceDirectory, { recursive: true, force: true });
    console.info("Modelo de hablante activo instalado y verificado (" + (await stat(modelPath)).size + " bytes).");
  }
  console.info("LR-ASD (MIT); inferencia local con ONNX Runtime.");
} catch (error) {
  await rm(temporaryPath, { force: true });
  throw error;
}
