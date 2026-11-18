import type { CameraJitter } from "@/lib/video/framing/plan-check";

/** Warn-only, mode-specific checks for continuity that remains imperfect after the existing render corrections. */
export function continuityReviewWarnings(options: {
  layout: "follow" | "exterior" | "motion" | "crop" | "blur" | "kick_streamer";
  duration: number;
  cameraJitter?: CameraJitter | null;
  actionTargetSwitches?: number | null;
  actionConfidence?: number | null;
  streamerCameraFaceShare?: number | null;
}) {
  const minutes = Math.max(1 / 6, options.duration / 60);
  return [
    ...(options.layout === "follow" && options.cameraJitter?.jittery
      ? ["El seguimiento del hablante aún cambia bruscamente fuera de cortes de cámara; revisa la continuidad en Editar."]
      : []),
    ...(options.layout === "exterior" && options.cameraJitter?.jittery
      ? ["La cámara exterior aún cambia bruscamente fuera de cortes; se recomienda revisar la continuidad en Editar."]
      : []),
    ...(options.layout === "motion" && options.actionTargetSwitches != null && options.actionConfidence != null
      && options.actionTargetSwitches / minutes >= 8 && options.actionConfidence < 0.5
      ? ["El objetivo de acción cambió varias veces con evidencia débil; revisa que el encuadre conserve la jugada en Editar."]
      : []),
    ...(options.layout === "kick_streamer" && options.streamerCameraFaceShare != null && options.streamerCameraFaceShare < 0.3
      ? ["La cámara del streamer aparece de forma irregular en el panel; revisa la composición en Editar."]
      : []),
  ];
}
