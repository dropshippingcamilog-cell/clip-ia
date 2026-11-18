import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

const modelUrl = "https://huggingface.co/opencv/object_tracking_vittrack/resolve/main/object_tracking_vittrack_2023sep.onnx";
const expectedSha256 = "2990f0b7cd44d92afa48cd97db6de7be113fc1d9594fddb74e2725c10478e91d";
const segmentationUrl = "https://huggingface.co/opencv/human_segmentation_pphumanseg/resolve/main/human_segmentation_pphumanseg_2023mar.onnx";
const segmentationSha256 = "552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24";
const modelDirectory = join(process.cwd(), "var", "models");
const modelPath = join(modelDirectory, "object_tracking_vittrack_2023sep.onnx");
const temporaryPath = `${modelPath}.${process.pid}.download`;
const segmentationPath = join(modelDirectory, "human_segmentation_pphumanseg_2023mar.onnx");
const segmentationTemporaryPath = `${segmentationPath}.${process.pid}.download`;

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
  const response = await fetch(modelUrl, { redirect: "follow" });
  if (!response.ok) throw new Error(`No se pudo descargar el modelo (${response.status}).`);
  await writeFile(temporaryPath, new Uint8Array(await response.arrayBuffer()), { flag: "wx" });
}

async function downloadSegmentation() {
  if (process.platform === "win32") {
    await run("curl.exe", ["--ssl-no-revoke", "-L", "--fail", "--silent", "--show-error", "-o", segmentationTemporaryPath, segmentationUrl]);
    return;
  }
  const response = await fetch(segmentationUrl, { redirect: "follow" });
  if (!response.ok) throw new Error(`No se pudo descargar el modelo de personas (${response.status}).`);
  await writeFile(segmentationTemporaryPath, new Uint8Array(await response.arrayBuffer()), { flag: "wx" });
}

await mkdir(modelDirectory, { recursive: true });

try {
  let currentHash = "";
  try {
    currentHash = createHash("sha256").update(await readFile(modelPath)).digest("hex");
  } catch {
    // The tracker model is not installed yet.
  }

  if (currentHash === expectedSha256) {
    console.info("El modelo de seguimiento de objetos ya está instalado y verificado.");
  } else {
    await download();
    const bytes = await readFile(temporaryPath);
    if (bytes.byteLength < 600_000 || bytes.byteLength > 1_000_000) throw new Error("El tamaño descargado del modelo no es válido.");
    const actualHash = createHash("sha256").update(bytes).digest("hex");
    if (actualHash !== expectedSha256) throw new Error("El SHA-256 del modelo no coincide; se canceló la instalación.");

    const session = await ort.InferenceSession.create(temporaryPath, { logSeverityLevel: 3 });
    const compatible = session.inputNames.includes("template") && session.inputNames.includes("search") && session.outputNames.includes("output1") && session.outputNames.includes("output2") && session.outputNames.includes("output3");
    await session.release();
    if (!compatible) throw new Error("El archivo descargado no tiene la forma ONNX esperada.");
    await rm(modelPath, { force: true });
    await rename(temporaryPath, modelPath);
    console.info(`Modelo de seguimiento instalado y verificado (${(await stat(modelPath)).size} bytes).`);
  }
  let currentSegmentationHash = "";
  try {
    currentSegmentationHash = createHash("sha256").update(await readFile(segmentationPath)).digest("hex");
  } catch {
    // The person segmentation model is not installed yet.
  }
  if (currentSegmentationHash === segmentationSha256) {
    console.info("El modelo de segmentación de personas ya está instalado y verificado.");
  } else {
    await downloadSegmentation();
    const bytes = await readFile(segmentationTemporaryPath);
    if (bytes.byteLength < 5_000_000 || bytes.byteLength > 8_000_000) throw new Error("El tamaño descargado del modelo de segmentación no es válido.");
    const actualHash = createHash("sha256").update(bytes).digest("hex");
    if (actualHash !== segmentationSha256) throw new Error("El SHA-256 del modelo de segmentación no coincide; se canceló la instalación.");
    const session = await ort.InferenceSession.create(segmentationTemporaryPath, { logSeverityLevel: 3 });
    const compatible = session.inputNames.includes("x") && session.outputMetadata[0]?.shape.join(",") === "1,2,192,192";
    await session.release();
    if (!compatible) throw new Error("El archivo descargado de segmentación no tiene la forma ONNX esperada.");
    await rm(segmentationPath, { force: true });
    await rename(segmentationTemporaryPath, segmentationPath);
    console.info(`Modelo de segmentación instalado y verificado (${(await stat(segmentationPath)).size} bytes).`);
  }
  console.info("VitTrack y PPHumanSeg de OpenCV Zoo están bajo Apache-2.0 y se ejecutan localmente:");
  console.info("https://huggingface.co/opencv/object_tracking_vittrack");
  console.info("https://huggingface.co/opencv/human_segmentation_pphumanseg");
} catch (error) {
  await rm(temporaryPath, { force: true });
  await rm(segmentationTemporaryPath, { force: true });
  throw error;
}
