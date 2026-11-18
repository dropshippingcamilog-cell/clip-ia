// Small pure helpers of the clip editor: time labels, manual camera keyframes and the save/render requests.
import { manualCropWindow, type ManualEditSettings, type ManualPoint } from "@/lib/clips/manual-edit";
import { manualKeyframesFromPath } from "@/lib/clips/camera-path";
import type { CameraPathPreview, Layout, ManualSplitDraft } from "./types";

/** Framings that get automatic punch-ins (talking shots without split screens). */
export const zoomableLayout = (layout: Layout) => layout === "follow" || layout === "kick_streamer" || layout === "crop";

export const emptyManualSplitDraft = (): ManualSplitDraft => ({ start: null, end: null, top: null, bottom: null });

export function followTargetLabel(layout: Layout, index: number) {
  return layout === "kick_streamer" ? index === 0 ? "Streamer principal" : "Invitado" : `Hablante ${index + 1}`;
}

export function manualCenterAt(keyframes: ManualEditSettings["keyframes"], time: number): ManualPoint {
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  if (!sorted.length || time <= sorted[0].t) return sorted[0] ?? { cx: 0.5, cy: 0.5 };
  const after = sorted.findIndex((keyframe) => keyframe.t >= time);
  if (after < 0) return sorted.at(-1)!;
  const from = sorted[after - 1];
  const to = sorted[after];
  // Same easing as the render (cropExpression): smooth unless the point is a straight move.
  const progress = Math.max(0, Math.min(1, (time - from.t) / Math.max(0.001, to.t - from.t)));
  const eased = to.linear ? progress : progress * progress * (3 - 2 * progress);
  return { cx: from.cx + (to.cx - from.cx) * eased, cy: from.cy + (to.cy - from.cy) * eased };
}

export function clock(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function preciseClock(seconds: number) {
  const safe = Math.max(0, seconds);
  return `${clock(safe)}.${String(Math.floor((safe % 1) * 100)).padStart(2, "0")}`;
}

export function groupManualKeyframes(keyframes: ManualEditSettings["keyframes"], groupSeconds = 5) {
  const groups = new Map<number, ManualEditSettings["keyframes"]>();
  for (const keyframe of keyframes) {
    const start = Math.floor(keyframe.t / groupSeconds) * groupSeconds;
    groups.set(start, [...(groups.get(start) ?? []), keyframe]);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([start, points]) => ({ start, end: start + groupSeconds, points: [...points].sort((a, b) => a.t - b.t) }));
}

export function cropObjectPosition(point: ManualPoint, sourceAspect: number, outputAspect: number) {
  const crop = manualCropWindow(point, sourceAspect, outputAspect);
  const position = (start: number, size: number) => size >= 0.999 ? 50 : Math.max(0, Math.min(100, start / (1 - size) * 100));
  return `${position(crop.left, crop.width)}% ${position(crop.top, crop.height)}%`;
}

/** Editable points for a camera path; keeps the jumps at shot changes and the straight moves (lib/clips/camera-path). */
export function manualKeyframesFromCameraPath(path: CameraPathPreview): ManualEditSettings["keyframes"] {
  return manualKeyframesFromPath(path.points, Math.max(0, path.duration));
}

export async function send(url: string, method: "POST" | "PATCH", body: unknown) {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message ?? "No se pudo completar la solicitud.");
  return payload;
}
