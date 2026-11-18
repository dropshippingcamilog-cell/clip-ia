import type { ClipTechnicalQuality, TechnicalQualityCheck } from "@/lib/db/schema";

/** Evidence already measured by the render pipeline; unavailable checks are reported instead of guessed. */
export type TechnicalQualityEvidence = {
  hasVideo: boolean;
  hasAudio: boolean;
  pictureChecked: boolean;
  blackSeconds: number;
  frozenSeconds: number;
  captionsRequested: boolean;
  sourceCaptionsPreserved: boolean;
  speechDetected: boolean;
  subtitleCueCount: number;
  captionPlacementCrowded: boolean;
  longCaptionWordCount: number;
  framingRelevant: boolean;
  framingEvidenceAvailable: boolean;
  faceCoverage: number | null;
  faceEdgeRisk: number | null;
  actionCoverage: number | null;
  singerPathCoverage: number | null;
  singerCropCoverage: number | null;
  continuityRelevant: boolean;
  continuityChecked: boolean;
  continuityIssueCount: number;
  splitReviewNeeded: boolean;
  usedSafeFallback: boolean;
  /** The follow layout gave up tracking (too few faces) and used one fixed, stable framing. */
  stableFallback?: boolean;
  /** Share of the clip shown in the wide shot (0–1), when known. */
  wideShotRatio?: number | null;
  /** Share of face samples inside a wide shot where the face is tiny (0–1), when known. */
  wideTinyFaceRatio?: number | null;
  /** Longest stretch (seconds) of the output with no face at all, when known. */
  facelessSeconds?: number | null;
};

/** A stretch of the portrait this long with nobody in it means the camera lost the speaker. */
export const FACELESS_STRETCH_REVIEW_SECONDS = 4;

const clampScore = (score: number) => Math.max(0, Math.min(100, Math.round(score)));
const isCompletedCheck = (status: TechnicalQualityCheck) => status === "passed" || status === "review";

/**
 * Scores technical evidence only. The content-interest score stays in clips.score; this score never estimates virality.
 * Invalid files, resolution, duration or missing source audio are rejected by the render worker before this function runs.
 */
export function assessTechnicalQuality(evidence: TechnicalQualityEvidence): ClipTechnicalQuality {
  const deductions: ClipTechnicalQuality["deductions"] = [];
  const deduct = (area: ClipTechnicalQuality["deductions"][number]["area"], points: number, reason: string) => {
    if (points > 0) deductions.push({ area, points, reason });
  };

  const blackSeconds = Number.isFinite(evidence.blackSeconds) ? Math.max(0, evidence.blackSeconds) : 0;
  const frozenSeconds = Number.isFinite(evidence.frozenSeconds) ? Math.max(0, evidence.frozenSeconds) : 0;
  if (evidence.hasVideo && evidence.pictureChecked && blackSeconds >= 1) {
    deduct("picture", Math.min(20, 10 + Math.ceil((blackSeconds - 1) * 2)), "Se detectó pantalla negra durante al menos 1 segundo.");
  }
  if (evidence.hasVideo && evidence.pictureChecked && frozenSeconds >= 3) {
    deduct("picture", Math.min(15, 8 + Math.ceil(frozenSeconds - 3)), "Se detectó una imagen congelada durante al menos 3 segundos.");
  }

  if (evidence.captionsRequested && !evidence.sourceCaptionsPreserved && evidence.speechDetected && evidence.subtitleCueCount === 0) {
    deduct("captions", 15, "No se generaron subtítulos para el habla detectada.");
  }
  if (evidence.captionsRequested && !evidence.sourceCaptionsPreserved && evidence.subtitleCueCount > 0 && evidence.captionPlacementCrowded) {
    deduct("captions", 8, "El área de subtítulos coincide con rostros, jugadas o marcadores en algunos pasajes.");
  }
  if (evidence.captionsRequested && !evidence.sourceCaptionsPreserved && evidence.longCaptionWordCount > 0) {
    deduct("captions", Math.min(5, Math.ceil(evidence.longCaptionWordCount / 2)), "Algunas palabras son largas y pueden requerir una revisión de lectura.");
  }

  if (evidence.framingRelevant && evidence.framingEvidenceAvailable) {
    if (evidence.faceCoverage !== null && evidence.faceCoverage < 0.5) {
      deduct("framing", evidence.faceCoverage < 0.3 ? 15 : 8, "El rostro principal aparece en pocos fotogramas del encuadre.");
    }
    if (evidence.faceEdgeRisk !== null && evidence.faceEdgeRisk > 0.05) {
      deduct("framing", evidence.faceEdgeRisk > 0.3 ? 16 : evidence.faceEdgeRisk > 0.15 ? 10 : 5, "El rostro quedó cerca del borde en parte del clip.");
    }
    if (evidence.wideTinyFaceRatio != null && evidence.wideTinyFaceRatio > 0.2) {
      deduct("framing", evidence.wideTinyFaceRatio > 0.5 ? 12 : 8, "Plano ancho con personas muy pequeñas y bandas desenfocadas en parte del clip.");
    } else if (evidence.wideShotRatio != null && evidence.wideShotRatio > 0.6) {
      deduct("framing", 5, "El clip usa plano ancho durante la mayor parte del tiempo.");
    }
    if (evidence.facelessSeconds != null && evidence.facelessSeconds >= FACELESS_STRETCH_REVIEW_SECONDS) {
      deduct("framing", Math.min(16, 6 + Math.ceil((evidence.facelessSeconds - FACELESS_STRETCH_REVIEW_SECONDS) * 1.5)), `Hay un tramo de ${Math.round(evidence.facelessSeconds)} s sin ningún rostro visible en el encuadre.`);
    }
    if (evidence.actionCoverage !== null && evidence.actionCoverage < 0.3) {
      deduct("framing", 12, "La acción principal aparece en pocos fotogramas del encuadre.");
    }
    if (evidence.singerPathCoverage !== null && evidence.singerPathCoverage < 0.25) {
      deduct("framing", 8, "No se pudo confirmar visualmente al intérprete en buena parte del clip.");
    } else if (evidence.singerCropCoverage !== null && evidence.singerCropCoverage < 0.85) {
      deduct("framing", 8, "El intérprete quedó parcial o fuera del recorte en algunos tramos.");
    }
  }

  if (evidence.continuityRelevant && evidence.continuityChecked && evidence.continuityIssueCount > 0) {
    deduct("continuity", Math.min(18, evidence.continuityIssueCount * 6), "La revisión detectó cambios de cámara o de objetivo que conviene comprobar.");
  }
  if (evidence.continuityRelevant && evidence.continuityChecked && evidence.splitReviewNeeded) {
    deduct("continuity", 6, "La pantalla dividida cambió con frecuencia.");
  }
  if (evidence.stableFallback) {
    deduct("framing", 12, "No se pudo seguir al hablante con fiabilidad; se usó un encuadre fijo y conviene revisarlo.");
  }
  if (evidence.usedSafeFallback) {
    deduct("composition", 5, "El render usó una composición segura de respaldo porque el seguimiento no se pudo aplicar.");
  }

  const hasSpeechCaptions = evidence.captionsRequested && evidence.speechDetected;
  const checks: ClipTechnicalQuality["checks"] = {
    integrity: "passed",
    dimensions: "passed",
    duration: "passed",
    audio: evidence.hasAudio ? "passed" : "not_applicable",
    captions: !evidence.captionsRequested
      ? "not_requested"
      : evidence.sourceCaptionsPreserved
        ? "source_preserved"
        : !hasSpeechCaptions
          ? "not_applicable"
          : evidence.subtitleCueCount > 0 ? "passed" : "not_available",
    picture: !evidence.hasVideo
      ? "not_applicable"
      : !evidence.pictureChecked
        ? "not_available"
        : blackSeconds >= 1 || frozenSeconds >= 3 ? "review" : "passed",
    framing: !evidence.framingRelevant
      ? "not_applicable"
      : !evidence.framingEvidenceAvailable
        ? "not_available"
        : deductions.some((item) => item.area === "framing" || item.area === "composition") ? "review" : "passed",
    continuity: !evidence.continuityRelevant
      ? "not_applicable"
      : !evidence.continuityChecked
        ? "not_available"
        : evidence.continuityIssueCount > 0 || evidence.splitReviewNeeded ? "review" : "passed",
  };
  const applicable = Object.values(checks).filter((status) => status !== "not_applicable" && status !== "not_requested");
  const completed = applicable.filter(isCompletedCheck).length;

  return {
    score: clampScore(100 - deductions.reduce((sum, item) => sum + item.points, 0)),
    coverage: { completed, total: applicable.length },
    deductions,
    checks,
  };
}
