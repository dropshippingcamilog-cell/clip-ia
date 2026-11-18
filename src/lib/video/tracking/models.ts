// Optional local ONNX models. Each loader returns null when its model file is missing, so tracking degrades instead of failing.

import { existsSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import { VideoProcessingError } from "@/lib/video/ffmpeg";

function detectorThreadLimit() {
  const value = Number(process.env.VIDEO_DETECTOR_THREADS);
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : 1;
}

let sessionPromise: Promise<ort.InferenceSession> | undefined;
let sessionPath: string | undefined;
let soccerBallSessionPromise: Promise<ort.InferenceSession | null> | undefined;
let vitTrackSessionPromise: Promise<ort.InferenceSession | null> | undefined;
let vitTrackSessionPath: string | undefined;
let humanSegmentationSessionPromise: Promise<ort.InferenceSession | null> | undefined;
let humanSegmentationSessionPath: string | undefined;
let personReidSessionPromise: Promise<ort.InferenceSession | null> | undefined;
let personReidSessionPath: string | undefined;

const gpuSessions = new WeakSet<ort.InferenceSession>();
const gpuQueues = new WeakMap<ort.InferenceSession, Promise<unknown>>();

/** `session.run`, one at a time on a DirectML session (it does not take concurrent runs), straight through otherwise. */
export function runSession(session: ort.InferenceSession, feeds: ort.InferenceSession.FeedsType): Promise<ort.InferenceSession.ReturnType> {
  if (!gpuSessions.has(session)) return session.run(feeds);
  const previous = gpuQueues.get(session) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => session.run(feeds));
  gpuQueues.set(session, next);
  return next;
}

/**
 * A session on the graphics card through DirectML (Windows; any DirectX 12 GPU, including integrated ones) when it
 * loads, else on the CPU. Measured on an Intel Arc iGPU: the active speaker model 3.2× and YuNet 2× faster.
 * VIDEO_GPU=false keeps everything on the CPU. DirectML sessions must not run concurrently (`gpu` says which it is).
 */
export async function createAcceleratedSession(path: string, options: ort.InferenceSession.SessionOptions): Promise<{ session: ort.InferenceSession; gpu: boolean }> {
  if (process.platform === "win32" && process.env.VIDEO_GPU !== "false") {
    try {
      const session = await ort.InferenceSession.create(path, { ...options, executionProviders: ["dml", "cpu"], executionMode: "sequential" });
      gpuSessions.add(session);
      return { session, gpu: true };
    } catch (error) {
      console.warn("DirectML unavailable; using the CPU", error instanceof Error ? error.message : String(error));
    }
  }
  return { session: await ort.InferenceSession.create(path, options), gpu: false };
}

const yunetModelPath = () => process.env.YUNET_MODEL_PATH || join(process.cwd(), "var", "models", "face_detection_yunet_2023mar_dynamic.onnx");
/** Whether faces are found with YuNet (installed and not turned off) rather than RFB-320. */
export const usesYuNet = () => process.env.FACE_DETECTOR !== "rfb" && existsSync(/* turbopackIgnore: true */ yunetModelPath());

/**
 * The face detector is optional: without the model file, reframing falls back to a centre crop. YuNet
 * (scripts/install-vision-models.mjs) is used when installed: on the clips checked it found 11 real faces RFB-320
 * missed (mostly in profile) against 1 the other way. FACE_DETECTOR=rfb keeps RFB-320 (FACE_MODEL_PATH).
 */
export function getDetector(): Promise<ort.InferenceSession | null> {
  const path = usesYuNet() ? yunetModelPath() : process.env.FACE_MODEL_PATH;
  if (!path || !existsSync(/* turbopackIgnore: true */ path)) {
    sessionPromise = undefined;
    sessionPath = undefined;
    return Promise.resolve(null);
  }
  if (sessionPromise && sessionPath === path) return sessionPromise;

  sessionPath = path;
  const options = { logSeverityLevel: 3 as const, intraOpNumThreads: detectorThreadLimit(), interOpNumThreads: 1, executionMode: "sequential" as const };
  const loading = (path === yunetModelPath() ? createAcceleratedSession(path, options).then((loaded) => loaded.session) : ort.InferenceSession.create(path, options)).catch((error: unknown) => {
    if (sessionPath === path) {
      sessionPromise = undefined;
      sessionPath = undefined;
    }
    const detail = error instanceof Error ? error.message.replaceAll(path, "<FACE_MODEL_PATH>") : "Error desconocido al cargar ONNX Runtime.";
    console.warn("Face detector model failed to load:", detail);
    throw new VideoProcessingError("El modelo de detección facial está configurado, pero no se pudo cargar.", "face_model_load_failed", false, detail);
  });
  sessionPromise = loading;
  return sessionPromise;
}

/** Optional soccer detector. The downloaded ONNX file is kept outside source control in var/models. */
export function getSoccerBallDetector() {
  soccerBallSessionPromise ??= (async () => {
    const path = process.env.SOCCER_BALL_MODEL_PATH || join(process.cwd(), "var", "models", "soccer-ball-v1.onnx");
    if (!existsSync(/* turbopackIgnore: true */ path)) return null;
    return ort.InferenceSession.create(path, { logSeverityLevel: 3, intraOpNumThreads: detectorThreadLimit(), interOpNumThreads: 1, executionMode: "sequential" });
  })().catch((error: unknown) => {
    console.warn("Soccer ball detector unavailable; using generic motion tracking", error instanceof Error ? error.message : String(error));
    return null;
  });
  return soccerBallSessionPromise;
}

/** Optional general object tracker. Its small ONNX model stays local in var/models. */
export function getVitTrackSession(): Promise<ort.InferenceSession | null> {
  const path = process.env.OBJECT_TRACKER_MODEL_PATH || join(process.cwd(), "var", "models", "object_tracking_vittrack_2023sep.onnx");
  if (!existsSync(/* turbopackIgnore: true */ path)) {
    vitTrackSessionPromise = undefined;
    vitTrackSessionPath = undefined;
    return Promise.resolve(null);
  }
  if (vitTrackSessionPromise && vitTrackSessionPath === path) return vitTrackSessionPromise;
  vitTrackSessionPath = path;
  vitTrackSessionPromise = ort.InferenceSession.create(path, { logSeverityLevel: 3, intraOpNumThreads: detectorThreadLimit(), interOpNumThreads: 1, executionMode: "sequential" })
    .then((session) => session.inputNames.includes("template") && session.inputNames.includes("search") && session.outputNames.includes("output1") && session.outputNames.includes("output2") && session.outputNames.includes("output3") ? session : null)
    .catch((error: unknown) => {
      console.warn("Object tracker model unavailable:", error instanceof Error ? error.message : String(error));
      return null;
    });
  return vitTrackSessionPromise;
}

export function getHumanSegmentationSession(): Promise<ort.InferenceSession | null> {
  const path = process.env.HUMAN_SEGMENTATION_MODEL_PATH || join(process.cwd(), "var", "models", "human_segmentation_pphumanseg_2023mar.onnx");
  if (!existsSync(/* turbopackIgnore: true */ path)) {
    humanSegmentationSessionPromise = undefined;
    humanSegmentationSessionPath = undefined;
    return Promise.resolve(null);
  }
  if (humanSegmentationSessionPromise && humanSegmentationSessionPath === path) return humanSegmentationSessionPromise;
  humanSegmentationSessionPath = path;
  humanSegmentationSessionPromise = ort.InferenceSession.create(path, { logSeverityLevel: 3, intraOpNumThreads: detectorThreadLimit(), interOpNumThreads: 1, executionMode: "sequential" })
    .then((session) => session.inputNames.includes("x") ? session : null)
    .catch((error: unknown) => {
      console.warn("Human segmentation model unavailable:", error instanceof Error ? error.message : String(error));
      return null;
    });
  return humanSegmentationSessionPromise;
}

/** Optional local appearance-embedding model for reacquiring people after occlusion or a camera cut. */
export function getPersonReidSession(): Promise<ort.InferenceSession | null> {
  const path = process.env.PERSON_REID_MODEL_PATH || join(process.cwd(), "var", "models", "person-reidentification-retail-0286.onnx");
  if (!existsSync(/* turbopackIgnore: true */ path)) {
    personReidSessionPromise = undefined;
    personReidSessionPath = undefined;
    return Promise.resolve(null);
  }
  if (personReidSessionPromise && personReidSessionPath === path) return personReidSessionPromise;
  personReidSessionPath = path;
  personReidSessionPromise = ort.InferenceSession.create(path, {
    logSeverityLevel: 3,
    intraOpNumThreads: detectorThreadLimit(),
    interOpNumThreads: 1,
    executionMode: "sequential",
  }).then(async (session) => {
    const input = session.inputMetadata.find((metadata) => metadata.name === "data");
    const output = session.outputMetadata.find((metadata) => metadata.name === session.outputNames[0]);
    if (!input?.isTensor || input.shape.join(",") !== "1,3,256,128" || !output?.isTensor || output.shape.join(",") !== "1,256") {
      await session.release();
      return null;
    }
    return session;
  }).catch((error: unknown) => {
    console.warn("Person re-identification model unavailable:", error instanceof Error ? error.message : String(error));
    return null;
  });
  return personReidSessionPromise;
}
