import type { ManualCameraShot, ManualEditSettings, ManualPoint, ManualStreamerCamera } from "@/lib/clips/manual-edit";
import type { CameraPathPoint } from "@/lib/clips/camera-path";
import type { CaptionStyle as CaptionPreset } from "@/lib/clips/caption-style";

export type CameraPathPreview = {
  duration: number;
  points: CameraPathPoint[];
  keyframes: number;
  cuts: number;
  splitShots: number;
  target: string;
  /** The camera the clip's last render used (not a fresh analysis). */
  rendered?: boolean;
  /** Streamer layout: the webcam box shown on top (and where it moved to later); the points then place the game panel. */
  streamer?: { camera: ManualStreamerCamera; cameraShots?: ManualCameraShot[] };
  confidence?: number;
  manualTrackedSamples?: number;
  manualTrackedTargets?: number;
  splits?: ManualEditSettings["splitShots"];
};
export type FacePreview = { x: number; y: number; width: number; height: number; cx: number; cy: number; score: number };
export type ManualFaceTarget = { t: number; cx: number; cy: number };
export type ManualMotionTarget = { t: number; cx: number; cy: number; width: number; height: number };
export type NormalizedBox = { x: number; y: number; width: number; height: number };
export type Layout = "crop" | "blur" | "follow" | "exterior" | "motion" | "kick_streamer";
export type MotionTarget = "auto" | "ball" | "action";
export type CaptionStyle = CaptionPreset | "none";
/** camera: shot points (the game panel in streamer mode) · split: split screens · streamer: the webcam box. */
export type ManualTool = "camera" | "split" | "streamer" | "scene";
export type ManualSplitDraft = { start: number | null; end: number | null; top: ManualPoint | null; bottom: ManualPoint | null };
