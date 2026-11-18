import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

const modelUrl = "https://huggingface.co/acatorcini/yolov9-soccer-ball/resolve/b30df5a/v9b_best.onnx";
const expectedSha256 = "9fd2031e5bced9dff47a48bae8c6809dd56493124ef8924ae28a3ce26a17a441";
const modelDirectory = join(process.cwd(), "var", "models");
const modelPath = join(modelDirectory, "soccer-ball-v1.onnx");
const temporaryPath = `${modelPath}.${process.pid}.download`;

await mkdir(modelDirectory, { recursive: true });

try {
  let currentHash = "";
  try {
    currentHash = createHash("sha256").update(await readFile(modelPath)).digest("hex");
  } catch {
    // The model is not installed yet.
  }

  if (currentHash === expectedSha256) {
    console.info("El detector de balón ya está instalado y verificado.");
  } else {
    const response = await fetch(modelUrl, { redirect: "follow" });
    if (!response.ok) throw new Error(`No se pudo descargar el modelo (${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength < 10_000_000 || bytes.byteLength > 100_000_000) throw new Error("El tamaño descargado del modelo no es válido.");
    const actualHash = createHash("sha256").update(bytes).digest("hex");
    if (actualHash !== expectedSha256) throw new Error("El SHA-256 del modelo no coincide; se canceló la instalación.");

    await writeFile(temporaryPath, bytes, { flag: "wx" });
    const session = await ort.InferenceSession.create(temporaryPath, { logSeverityLevel: 3 });
    const compatible = session.inputNames.includes("images") && session.outputNames.includes("output0");
    await session.release();
    if (!compatible) throw new Error("El archivo descargado no tiene la forma ONNX esperada.");
    await rm(modelPath, { force: true });
    await rename(temporaryPath, modelPath);
    console.info(`Detector de balón instalado y verificado (${(await stat(modelPath)).size} bytes).`);
  }
  console.info("Licencia de los pesos: AGPL-3.0. Revisa la ficha del modelo antes de redistribuirlos o desplegarlos para terceros.");
} catch (error) {
  await rm(temporaryPath, { force: true });
  throw error;
}
