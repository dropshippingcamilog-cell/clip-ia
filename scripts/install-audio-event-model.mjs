import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

const modelUrl = "https://huggingface.co/audiomagic/yamnet-onnx/resolve/f25b741c2f0bdc6d7e6db24b5fddda23347dbafd/yamnet.onnx";
const expectedSha256 = "d3835ffbbd4a1bb3e777f0ca217b5007907f5171dd5d17c4236b95b2af8f908e";
const modelDirectory = join(process.cwd(), "var", "models");
const modelPath = join(modelDirectory, "yamnet.onnx");
const temporaryPath = `${modelPath}.${process.pid}.download`;

function run(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const errors = [];
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(Buffer.concat(errors).toString("utf8") || `${program} exited with ${code}`)));
  });
}

async function download() {
  if (process.platform === "win32") {
    await run("curl.exe", ["--ssl-no-revoke", "-L", "--fail", "--silent", "--show-error", "-o", temporaryPath, modelUrl]);
    return;
  }
  const response = await fetch(modelUrl, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`No se pudo descargar YAMNet (${response.status}).`);
  await writeFile(temporaryPath, new Uint8Array(await response.arrayBuffer()), { flag: "wx" });
}

await mkdir(modelDirectory, { recursive: true });

try {
  let currentHash = "";
  try {
    currentHash = createHash("sha256").update(await readFile(modelPath)).digest("hex");
  } catch {
    // The model is not installed yet.
  }

  if (currentHash === expectedSha256) {
    console.info("El clasificador de sonidos YAMNet ya está instalado y verificado.");
  } else {
    await rm(temporaryPath, { force: true });
    await download();
    const bytes = await readFile(temporaryPath);
    if (bytes.byteLength < 10_000_000 || bytes.byteLength > 20_000_000) throw new Error("El tamaño descargado del modelo no es válido.");
    if (createHash("sha256").update(bytes).digest("hex") !== expectedSha256) throw new Error("El SHA-256 de YAMNet no coincide; se canceló la instalación.");

    const session = await ort.InferenceSession.create(temporaryPath, { logSeverityLevel: 3, intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: "sequential" });
    const compatible = session.inputNames.includes("waveform") && session.outputNames.includes("output_0");
    await session.release();
    if (!compatible) throw new Error("El archivo descargado no tiene la forma ONNX esperada.");
    await rename(temporaryPath, modelPath);
    console.info(`YAMNet instalado y verificado (${(await stat(modelPath)).size} bytes).`);
  }
  console.info("Pesos: YAMNet de Google exportado a ONNX por Audio Magic (Apache-2.0); etiquetas AudioSet (CC BY 4.0).");
} catch (error) {
  await rm(temporaryPath, { force: true });
  throw error;
}
