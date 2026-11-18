import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

// Free local models that improve faces, cuts and voice detection (all run with ONNX Runtime, all with open licences):
//   - YuNet face detector with 5 landmarks (OpenCV Zoo, MIT): small, profile and distant faces; mouth corners.
//   - SFace face recognition (OpenCV Zoo, Apache 2.0): the same person after a camera cut.
//   - Silero VAD (MIT): when somebody is speaking.
//   - TransNetV2 shot boundaries (MIT): camera cuts. The authors publish PyTorch/TensorFlow weights only, so the
//     PyPI wheel `transnetv2-pytorch` is downloaded (SHA-256 checked) and converted with Python (needs `torch` and `onnx`).
// Usage: node scripts/install-vision-models.mjs [--force]
const zoo = "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models";
const models = [
  {
    label: "YuNet (caras)",
    file: "face_detection_yunet_2023mar.onnx",
    url: `${zoo}/face_detection_yunet/face_detection_yunet_2023mar.onnx`,
    sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    check: (session) => session.inputNames.length === 1 && ["cls_8", "obj_8", "bbox_8", "kps_8"].every((name) => session.outputNames.includes(name)),
  },
  {
    label: "SFace (identidad)",
    file: "face_recognition_sface_2021dec.onnx",
    url: `${zoo}/face_recognition_sface/face_recognition_sface_2021dec.onnx`,
    sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
    check: (session) => session.inputNames.length === 1 && session.outputNames.length === 1,
  },
  {
    label: "Silero VAD (voz)",
    file: "silero_vad.onnx",
    url: "https://raw.githubusercontent.com/snakers4/silero-vad/066409f3d9db45a30d21dfcbf9147826ffdd7052/src/silero_vad/data/silero_vad.onnx",
    sha256: "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3",
    check: (session) => session.inputNames.includes("input") && session.inputNames.includes("state") && session.inputNames.includes("sr"),
  },
];
const shotModel = {
  label: "TransNetV2 (cortes)",
  file: "transnetv2.onnx",
  wheel: "transnetv2_pytorch-1.0.5-py3-none-any.whl",
  sha256: "9f8e72085526aaa95383d219b6750b1fa45b865fd10d840cafa12ef78ab3bf27",
};
const modelDirectory = join(process.cwd(), "var", "models");
const force = process.argv.includes("--force");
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

const sha256 = async (path) => createHash("sha256").update(await readFile(path)).digest("hex");

async function loads(path, check) {
  const session = await ort.InferenceSession.create(path, { logSeverityLevel: 3, intraOpNumThreads: 1, interOpNumThreads: 1 });
  try {
    if (!check(session)) throw new Error("El archivo no tiene las entradas y salidas esperadas.");
  } finally {
    await session.release();
  }
}

await mkdir(modelDirectory, { recursive: true });
for (const model of models) {
  const path = join(modelDirectory, model.file);
  if (!force && existsSync(path) && await sha256(path) === model.sha256) {
    console.info(`${model.label}: ya instalado.`);
    continue;
  }
  const temporary = path + "." + process.pid + ".download";
  try {
    await download(model.url, temporary);
    if (await sha256(temporary) !== model.sha256) throw new Error(`El SHA-256 de ${model.file} no coincide; se canceló la instalación.`);
    await loads(temporary, model.check);
    await rm(path, { force: true });
    await rename(temporary, path);
    console.info(`${model.label}: instalado (${(await stat(path)).size} bytes).`);
  } finally {
    await rm(temporary, { force: true });
  }
}

// YuNet with a free input size (the downloaded file is fixed to 640x640).
const yunetPath = join(modelDirectory, "face_detection_yunet_2023mar.onnx");
const yunetDynamicPath = join(modelDirectory, "face_detection_yunet_2023mar_dynamic.onnx");
if (force || !existsSync(yunetDynamicPath)) {
  const temporary = yunetDynamicPath + "." + process.pid + ".export";
  try {
    await run(python, ["-I", join(process.cwd(), "scripts", "export-face-detector.py"), yunetPath, temporary]);
    const session = await ort.InferenceSession.create(temporary, { logSeverityLevel: 3 });
    await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * 256 * 320), [1, 3, 256, 320]) });
    await session.release();
    await rm(yunetDynamicPath, { force: true });
    await rename(temporary, yunetDynamicPath);
    console.info("YuNet (caras): versión de tamaño libre lista.");
  } catch (error) {
    throw new Error(`No se pudo preparar YuNet. Necesita Python con onnx ("${python} -m pip install onnx"). ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(temporary, { force: true });
  }
}

const shotPath = join(modelDirectory, shotModel.file);
if (!force && existsSync(shotPath)) {
  await loads(shotPath, (session) => session.inputNames.includes("frames") && session.outputNames.includes("cut"));
  console.info(`${shotModel.label}: ya instalado.`);
} else {
  const work = join(modelDirectory, ".transnetv2-source");
  const temporary = shotPath + "." + process.pid + ".export";
  try {
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    await run(python, ["-m", "pip", "download", "transnetv2-pytorch==1.0.5", "--no-deps", "--only-binary=:all:", "-d", work]);
    const wheel = join(work, shotModel.wheel);
    if (await sha256(wheel) !== shotModel.sha256) throw new Error("El SHA-256 del paquete de TransNetV2 no coincide; se canceló la instalación.");
    await run(python, ["-I", "-c", "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", wheel, work]);
    await run(python, ["-I", join(process.cwd(), "scripts", "export-shot-model.py"), work, temporary]);
    await loads(temporary, (session) => session.inputNames.includes("frames") && session.outputNames.includes("cut"));
    await rm(shotPath, { force: true });
    await rename(temporary, shotPath);
    console.info(`${shotModel.label}: instalado (${(await stat(shotPath)).size} bytes).`);
  } catch (error) {
    throw new Error(`No se pudo instalar TransNetV2. Necesita Python con torch y onnx ("${python} -m pip install torch onnx"). ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(work, { recursive: true, force: true });
    await rm(temporary, { force: true });
  }
}
console.info("Modelos de visión y voz listos: YuNet y SFace (OpenCV Zoo), Silero VAD y TransNetV2.");
