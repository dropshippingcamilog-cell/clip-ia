import { describe, expect, it } from "vitest";
import { facesOnConfirmedSpeakerTracks, FOLLOW_LAYOUT_STABILITY, isSustainedCameraSpeakerTurn, SHARED_SPEAKER_FOLLOW_POLICY, shouldEnableAutomaticSpeakerLayout, usesSharedSpeakerFollowPolicy } from "./speaker-follow-policy";

describe("mejoras compartidas de Seguir al hablante", () => {
  it("Normal y Escena movida usan las mismas protecciones automáticas", () => {
    expect(usesSharedSpeakerFollowPolicy("normal", true, false)).toBe(true);
    expect(usesSharedSpeakerFollowPolicy("scene", true, false)).toBe(true);
    expect(SHARED_SPEAKER_FOLLOW_POLICY.splitScreen).toEqual({
      maxOverlapFraction: 0.3,
      keepFaceOutOfOtherPanel: true,
      faceMarginFraction: 0.06,
      maxFaceHeightFraction: 0.45,
      headroomMultiplier: 4.4,
    });
    expect(SHARED_SPEAKER_FOLLOW_POLICY.holdOcclusionSeconds).toBe(0.9);
    expect(SHARED_SPEAKER_FOLLOW_POLICY.faceMarginFraction).toBe(0.24);
  });

  it("no extiende esas reglas a Cámara exterior, seguimiento manual ni rutas no adaptativas", () => {
    expect(usesSharedSpeakerFollowPolicy("exterior", true, false)).toBe(false);
    expect(usesSharedSpeakerFollowPolicy("normal", true, true)).toBe(false);
    expect(usesSharedSpeakerFollowPolicy("scene", false, false)).toBe(false);
  });

  it("solo deja participar en la división a las caras confirmadas en ese plano", () => {
    const speaker = { name: "speaker" };
    const listener = { name: "listener" };
    const trackOf = new Map([[speaker, 4], [listener, 8]]);

    expect(facesOnConfirmedSpeakerTracks([[speaker, listener]], trackOf, [new Set([4])])).toEqual([[speaker]]);
    expect(facesOnConfirmedSpeakerTracks([[speaker, listener]], trackOf, [new Set([4, 8])])).toEqual([[speaker, listener]]);
  });

  it("mantiene la composición compartida durante respuestas breves", () => {
    expect(isSustainedCameraSpeakerTurn({ start: 1, end: 2.7 })).toBe(false);
    expect(isSustainedCameraSpeakerTurn({ start: 1, end: 3.8 })).toBe(true);
    expect(FOLLOW_LAYOUT_STABILITY).toEqual({ minSegmentSeconds: 3, maxChangesPerMinute: 4, strictMinimum: true });
  });

  it("enables automatic composition only with reliable diarized sync", () => {
    const defaults = { musicMode: false, streamerMode: false, hasExplicitPair: false, manualTargets: 0, hasDiarizedConversation: true };
    expect(shouldEnableAutomaticSpeakerLayout({ ...defaults, speakingSyncConfident: true })).toBe(true);
    expect(shouldEnableAutomaticSpeakerLayout({ ...defaults, speakingSyncConfident: false })).toBe(false);
    expect(shouldEnableAutomaticSpeakerLayout({ ...defaults, hasDiarizedConversation: false, speakingSyncConfident: false })).toBe(true);
    expect(shouldEnableAutomaticSpeakerLayout({ ...defaults, speakingSyncConfident: true, manualTargets: 1 })).toBe(false);
  });
});
