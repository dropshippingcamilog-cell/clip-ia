import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

// Open Model Zoo person-reidentification-retail-0286 ONNX export.
const modelUrl = "https://storage.openvinotoolkit.org/repositories/open_model_zoo/2023.0/models_bin/1/person-reidentification-retail-0286/person-reidentification-retail-0270.onnx";
const expectedSha384 = "d6f60731c58b9d9493ac8bc2e8e27ad26b6666133cd8cd2ed8af35e574e16a83def51938927c0e721ef053285c06db12";
const expectedBytes = 6_147_141;
const modelDirectory = join(process.cwd(), "var", "models");
const modelPath = join(modelDirectory, "person-reidentification-retail-0286.onnx");
const temporaryPath = modelPath + "." + process.pid + ".download";

function run(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const errors = [];
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(Buffer.concat(errors).toString("utf8") || program + " exited with " + code)));
  });
}

async function download() {
  if (process.platform === "win32") {
    await run("curl.exe", ["--ssl-no-revoke", "-L", "--fail", "--silent", "--show-error", "-o", temporaryPath, modelUrl]);
    return;
  }
  const response = await fetch(modelUrl, { redirect: "follow" });
  if (!response.ok) throw new Error("No se pudo descargar el modelo (" + response.status + ").");
  await writeFile(temporaryPath, new Uint8Array(await response.arrayBuffer()), { flag: "wx" });
}

async function verifyModel(path) {
  const session = await ort.InferenceSession.create(path, {
    logSeverityLevel: 3,
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    executionMode: "sequential",
  });
  try {
    const inputName = session.inputNames.find((name) => name === "data");
    const inputShape = session.inputMetadata.find((input) => input.name === inputName)?.shape;
    if (!inputName || inputShape?.join(",") !== "1,3,256,128" || session.outputNames.length !== 1) {
      throw new Error("El archivo no coincide con la entrada esperada del modelo de reidentificación.");
    }
    const tensor = new ort.Tensor("float32", new Float32Array(3 * 256 * 128), [1, 3, 256, 128]);
    const result = await session.run({ [inputName]: tensor });
    const embedding = result[session.outputNames[0]]?.data;
    if (!embedding || embedding.length !== 256 || !Array.from(embedding).every(Number.isFinite)) {
      throw new Error("El modelo no produjo un embedding de identidad válido.");
    }
  } finally {
    await session.release();
  }
}

await mkdir(modelDirectory, { recursive: true });

try {
  let installedHash = "";
  try {
    installedHash = createHash("sha384").update(await readFile(modelPath)).digest("hex");
  } catch {
    // The local identity model is not installed yet.
  }

  if (installedHash !== expectedSha384) {
    await rm(temporaryPath, { force: true });
    await download();
    const bytes = await readFile(temporaryPath);
    if (bytes.byteLength !== expectedBytes) throw new Error("El tamaño descargado del modelo de reidentificación no es válido.");
    const actualHash = createHash("sha384").update(bytes).digest("hex");
    if (actualHash !== expectedSha384) throw new Error("El SHA-384 del modelo no coincide; se canceló la instalación.");
    await verifyModel(temporaryPath);
    await rm(modelPath, { force: true });
    await rename(temporaryPath, modelPath);
    console.info("Modelo de reidentificación instalado y verificado (" + (await stat(modelPath)).size + " bytes).");
  } else {
    await verifyModel(modelPath);
    console.info("El modelo local de reidentificación ya está instalado y verificado.");
  }
  console.info("Modelo Intel Open Model Zoo 0286; inferencia local con ONNX Runtime.");
} catch (error) {
  await rm(temporaryPath, { force: true });
  throw error;
}
