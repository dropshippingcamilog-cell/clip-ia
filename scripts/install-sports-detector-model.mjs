// Installs the free YOLOX-S detector (OpenCV Zoo, Apache 2.0) that finds balls and players in any sport.
// The file is checked against its published SHA-256 before it is kept in var/models.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

const modelUrl = "https://huggingface.co/opencv/object_detection_yolox/resolve/main/object_detection_yolox_2022nov.onnx";
const expectedSha256 = "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063";
const modelDirectory = join(process.cwd(), "var", "models");
const modelPath = join(modelDirectory, "object_detection_yolox_2022nov.onnx");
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
  const response = await fetch(modelUrl, { redirect: "follow" });
  if (!response.ok) throw new Error(`No se pudo descargar el modelo (${response.status}).`);
  await writeFile(temporaryPath, new Uint8Array(await response.arrayBuffer()), { flag: "wx" });
}

await mkdir(modelDirectory, { recursive: true });
try {
  let currentHash = "";
  try { currentHash = createHash("sha256").update(await readFile(modelPath)).digest("hex"); } catch { /* not installed yet */ }
  if (currentHash === expectedSha256) {
    console.info("El detector de deportes ya está instalado y verificado.");
  } else {
    await download();
    const hash = createHash("sha256").update(await readFile(temporaryPath)).digest("hex");
    if (hash !== expectedSha256) throw new Error(`La huella del archivo no coincide (${hash}).`);
    // Opens it once: a damaged file fails here instead of in the middle of a render.
    const session = await ort.InferenceSession.create(temporaryPath);
    const input = session.inputMetadata.find((metadata) => metadata.name === session.inputNames[0]);
    console.info("Entrada del modelo:", session.inputNames[0], input?.isTensor ? input.shape.join("x") : "?", "Salida:", session.outputNames.join(", "));
    await session.release();
    await rename(temporaryPath, modelPath);
    console.info("Detector de deportes instalado y verificado:", modelPath);
  }
} finally {
  await rm(temporaryPath, { force: true });
}
