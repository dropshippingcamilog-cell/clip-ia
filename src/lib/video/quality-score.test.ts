import { describe, expect, it } from "vitest";
import { assessTechnicalQuality, type TechnicalQualityEvidence } from "./quality-score";

const clearEvidence: TechnicalQualityEvidence = {
  hasVideo: true,
  hasAudio: true,
  pictureChecked: true,
  blackSeconds: 0,
  frozenSeconds: 0,
  captionsRequested: true,
  sourceCaptionsPreserved: false,
  speechDetected: true,
  subtitleCueCount: 24,
  captionPlacementCrowded: false,
  longCaptionWordCount: 0,
  framingRelevant: true,
  framingEvidenceAvailable: true,
  faceCoverage: 0.92,
  faceEdgeRisk: 0.01,
  actionCoverage: null,
  singerPathCoverage: null,
  singerCropCoverage: null,
  continuityRelevant: true,
  continuityChecked: true,
  continuityIssueCount: 0,
  splitReviewNeeded: false,
  usedSafeFallback: false,
};

describe("puntuación técnica del render", () => {
  it("separa el render limpio de las métricas editoriales y verifica los controles disponibles", () => {
    const result = assessTechnicalQuality(clearEvidence);

    expect(result.score).toBe(100);
    expect(result.coverage).toEqual({ completed: 8, total: 8 });
    expect(result.checks.integrity).toBe("passed");
    expect(result.checks.dimensions).toBe("passed");
    expect(result.checks.duration).toBe("passed");
    expect(result.deductions).toEqual([]);
  });

  it("descuenta problemas medidos y conserva por separado los controles no disponibles", () => {
    const result = assessTechnicalQuality({
      ...clearEvidence,
      pictureChecked: true,
      blackSeconds: 2,
      frozenSeconds: 4,
      captionsRequested: true,
      subtitleCueCount: 0,
      framingEvidenceAvailable: false,
      continuityChecked: false,
    });

    expect(result.score).toBe(64);
    expect(result.checks.picture).toBe("review");
    expect(result.checks.captions).toBe("not_available");
    expect(result.checks.framing).toBe("not_available");
    expect(result.checks.continuity).toBe("not_available");
    expect(result.coverage.completed).toBeLessThan(result.coverage.total);
  });

  it("no penaliza el audio ausente cuando la fuente tampoco tenía una pista de audio", () => {
    const result = assessTechnicalQuality({ ...clearEvidence, hasVideo: false, hasAudio: false, pictureChecked: false });

    expect(result.checks.audio).toBe("not_applicable");
    expect(result.checks.picture).toBe("not_applicable");
    expect(result.score).toBe(100);
  });

  it("descuenta un tramo largo sin ningún rostro aunque la cobertura global sea alta", () => {
    const result = assessTechnicalQuality({ ...clearEvidence, faceCoverage: 0.8, facelessSeconds: 8 });

    expect(result.score).toBe(88);
    expect(result.checks.framing).toBe("review");
    expect(result.deductions).toEqual([
      { area: "framing", points: 12, reason: "Hay un tramo de 8 s sin ningún rostro visible en el encuadre." },
    ]);
  });

  it("no descuenta tramos sin rostro cortos ni cuando no se midió", () => {
    expect(assessTechnicalQuality({ ...clearEvidence, facelessSeconds: 3.5 }).score).toBe(100);
    expect(assessTechnicalQuality({ ...clearEvidence, facelessSeconds: null }).score).toBe(100);
    expect(assessTechnicalQuality({ ...clearEvidence }).score).toBe(100);
  });

  it("descuenta 12 puntos de encuadre cuando el seguimiento cayó al encuadre fijo estable", () => {
    const result = assessTechnicalQuality({ ...clearEvidence, stableFallback: true });

    expect(result.score).toBe(88);
    expect(result.checks.framing).toBe("review");
    expect(result.deductions).toEqual([
      { area: "framing", points: 12, reason: "No se pudo seguir al hablante con fiabilidad; se usó un encuadre fijo y conviene revisarlo." },
    ]);
  });
});
