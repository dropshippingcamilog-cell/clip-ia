import { describe, expect, it } from "vitest";
import type { FaceObservation } from "./geometry";
import { chooseSpeakerPath, isSustainedCameraHandoff, retainStableFaceObservations } from "./speaker-path";

const face = (score: number): FaceObservation => ({
  x1: 0.3,
  y1: 0.2,
  x2: 0.5,
  y2: 0.6,
  score,
  activity: 0,
});

describe("stable face observations", () => {
  it("does not use a face from the previous camera shot to confirm a weak detection", () => {
    const frames = [[face(0.9)], [face(0.58)]];
    const result = retainStableFaceObservations(frames, 0.67, 1, [null, 1]);

    expect(result[1]).toEqual([]);
  });

  it("still confirms a weak detection from the same shot", () => {
    const frames = [[face(0.9)], [face(0.58)]];
    const result = retainStableFaceObservations(frames, 0.67, 1);

    expect(result[1]).toEqual(frames[1]);
  });
});

describe("seguimiento con varios participantes", () => {
  const competingFaces = (smallActivity: number, voiceSync = 1): FaceObservation[][] =>
    Array.from({ length: 20 }, () => [
      { x1: 0.25, y1: 0.2, x2: 0.55, y2: 0.8, score: 0.95, activity: 0.5 },
      { x1: 0.72, y1: 0.38, x2: 0.8, y2: 0.62, score: 0.95, activity: smallActivity, voiceSync },
    ]);

  it("separa el umbral de paneo del tiempo mínimo de los demás diseños", () => {
    expect(isSustainedCameraHandoff(2.4, 2.4, 2.2)).toBe(true);
    expect(isSustainedCameraHandoff(2.4, 2.4, 2.8)).toBe(false);
    expect(isSustainedCameraHandoff(3.0, 2.25, 2.8)).toBe(true);
  });

  it("does not let a distant background face take the focus on mouth motion alone", () => {
    const times = Array.from({ length: 20 }, (_, index) => index / 4);
    const path = chooseSpeakerPath(competingFaces(5.8), times, [], {
      activeSpeakerFollows: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
    });

    expect(path.at(-1)?.cx).toBeCloseTo(0.4, 1);
  });

  it("keeps the foreground speaker framed when an unsynchronized background face remains after they leave view", () => {
    const fps = 4;
    const times = Array.from({ length: 32 }, (_, index) => index / fps);
    const foreground: FaceObservation = {
      x1: 0.25, y1: 0.2, x2: 0.55, y2: 0.8, score: 0.95, activity: 0.5, appearance: Array(6).fill(1),
    };
    const background: FaceObservation = {
      x1: 0.72, y1: 0.38, x2: 0.8, y2: 0.62, score: 0.95, activity: 5, appearance: Array(6).fill(0),
    };
    const frames = times.map((_, index) => index < 12 ? [foreground, background] : [background]);

    const path = chooseSpeakerPath(frames, times, [], {
      activeSpeakerFollows: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
      holdOcclusionSeconds: 0.9,
    });

    expect(path.slice(12).every((sample) => sample.cx != null && Math.abs(sample.cx - 0.4) < 0.02)).toBe(true);
  });

  it("still follows a distant speaker when lip movement matches the voice", () => {
    const times = Array.from({ length: 20 }, (_, index) => index / 4);
    const path = chooseSpeakerPath(competingFaces(3.6, 1.35), times, [], {
      activeSpeakerFollows: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
      minimumCameraHandoffSeconds: 2.8,
    });

    expect(path.at(-1)?.cx).toBeCloseTo(0.76, 1);
  });

  it("does not let a listener's reaction during diarization padding replace the visible speaker", () => {
    const fps = 8;
    const times = Array.from({ length: 96 }, (_, index) => index / fps);
    const frames = times.map((time): FaceObservation[] => {
      const inSpeech = time < 2 || time >= 10;
      return [
        { x1: 0.25, y1: 0.2, x2: 0.55, y2: 0.8, score: 0.95, activity: inSpeech ? 8 : 0.5 },
        { x1: 0.72, y1: 0.38, x2: 0.8, y2: 0.62, score: 0.95, activity: time >= 2 && time < 10 ? 12 : time >= 10 ? 7.2 : 0.5 },
      ];
    });
    const path = chooseSpeakerPath(frames, times, [], {
      speakers: [{ start: 0, end: 12, speaker: "speaker_0" }],
      speechIntervals: [{ start: 0, end: 2 }, { start: 10, end: 12 }],
      primarySpeaker: "speaker_0",
      activeSpeakerFollows: true,
      adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
    });

    expect(path.slice(80, 96).every((sample) => sample.cx != null && Math.abs(sample.cx - 0.4) < 0.02)).toBe(true);
  });

  it("holds the established speaker when an occlusion leaves two ambiguous nearby identities", () => {
    const fps = 4;
    const times = Array.from({ length: 24 }, (_, index) => index / fps);
    const main: FaceObservation = {
      x1: 0.25, y1: 0.2, x2: 0.55, y2: 0.8, score: 0.95, activity: 8, appearance: Array(6).fill(1),
    };
    const firstCandidate: FaceObservation = {
      x1: 0.33, y1: 0.2, x2: 0.41, y2: 0.8, score: 0.95, activity: 0.5, appearance: Array(6).fill(0),
    };
    const secondCandidate: FaceObservation = {
      x1: 0.39, y1: 0.2, x2: 0.47, y2: 0.8, score: 0.95, activity: 0.5, appearance: Array(6).fill(0),
    };
    const frames = times.map((_, index) => index < 10 ? [main] : index < 13 ? [] : [firstCandidate, secondCandidate]);

    const path = chooseSpeakerPath(frames, times, [], {
      activeSpeakerFollows: true,
      protectDistantSpeaker: true,
      minimumActiveTurn: 1,
      minimumLeadTurn: 2,
    });

    expect(path[13].cx).toBeCloseTo(0.4, 2);
  });

  it("entrega el encuadre a turnos sostenidos de una tercera persona", () => {
    const fps = 4;
    const times = Array.from({ length: 120 }, (_, index) => index / fps);
    const frames = times.map((time) => {
      const active = Math.floor(time / 3) % 3;
      return [0.2, 0.5, 0.8].map((center, participant): FaceObservation => ({
        x1: center - 0.06,
        y1: 0.2,
        x2: center + 0.06,
        y2: 0.6,
        score: 0.9,
        activity: participant === active ? 8 : 0.2,
      }));
    });
    const baseline = chooseSpeakerPath(frames, times, [], { activeSpeakerFollows: true, minimumLeadTurn: 2.2 });
    const confirmedTurns: Array<{ start: number; end: number }> = [];
    const improved = chooseSpeakerPath(frames, times, [], {
      activeSpeakerFollows: true,
      adaptiveMultiParticipant: true,
      minimumLeadTurn: 2.2,
      minimumCameraHandoffSeconds: 2.8,
      speakerFollowTurns: confirmedTurns,
    });
    const at = (path: typeof improved, seconds: number) => path[Math.round(seconds * fps)].cx;

    expect(confirmedTurns.length).toBeGreaterThanOrEqual(8);
    expect(at(baseline, 3)).toBeCloseTo(0.2, 1);
    expect(at(improved, 3)).toBeCloseTo(0.5, 1);
    expect(at(baseline, 6)).toBeCloseTo(0.2, 1);
    expect(at(improved, 6)).toBeCloseTo(0.8, 1);
  });

  it("mantiene el hablante principal durante una respuesta breve que no confirma el relevo", () => {
    const fps = 8;
    const times = Array.from({ length: 64 }, (_, index) => index / fps);
    const frames = times.map((time): FaceObservation[] => {
      const activeCenter = time < 3 || time >= 5.3 ? 0.3 : 0.72;
      return [0.3, 0.72].map((center): FaceObservation => ({
        x1: center - 0.08,
        y1: 0.2,
        x2: center + 0.08,
        y2: 0.62,
        score: 0.95,
        activity: center === activeCenter ? 8 : 0.5,
      }));
    });
    const speakerFollowTurns: Array<{ start: number; end: number }> = [];
    const path = chooseSpeakerPath(frames, times, [], {
      activeSpeakerFollows: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
      minimumActiveTurn: 1.5,
      minimumLeadTurn: 2.2,
      minimumCameraHandoffSeconds: 2.8,
      speakerFollowTurns,
    });
    const replyStart = Math.round(3.1 * fps);
    const replyEnd = Math.round(5.2 * fps);

    expect(path.slice(replyStart, replyEnd).every((sample) => Math.abs((sample.cx ?? 0) - 0.3) < 0.03)).toBe(true);
    expect(speakerFollowTurns.some((turn) => turn.start > 2.7 && turn.start < 4.8)).toBe(false);
  });

  it("compensa una panorámica coherente al mantener enlazado al hablante en Escena movida", () => {
    const fps = 4;
    const times = Array.from({ length: 8 }, (_, index) => index / fps);
    const frames = times.map((_, index): FaceObservation[] => {
      if (index >= 6) return [];
      const center = 0.12 + index * 0.14;
      return [{ x1: center - 0.055, y1: 0.2, x2: center + 0.055, y2: 0.62, score: 0.95, activity: 8, voiceSync: 1.35, appearance: [0.8, 0.2, 0, 0, 0, 0] }];
    });
    const cameraMotion = times.map((_, index) => index > 0 && index < 6 ? { dx: 0.14, dy: 0 } : null);
    const run = (motion?: typeof cameraMotion) => {
      const turns: Array<{ start: number; end: number }> = [];
      chooseSpeakerPath(frames, times, [], {
        speechIntervals: [{ start: 0, end: 1.5 }],
        activeSpeakerFollows: true,
        adaptiveSpeakerTurns: true,
        adaptiveMultiParticipant: true,
        protectDistantSpeaker: true,
        sceneFastSpeakerHandoffs: true,
        cameraMotion: motion,
        speakerFollowTurns: turns,
      });
      return turns;
    };

    expect(run()).toHaveLength(0);
    expect(run(cameraMotion)).toHaveLength(1);
  });

  it("recupera prudentemente el mismo hablante tras un corte solo con apariencia y voz/labios concordantes", () => {
    const fps = 4;
    const times = Array.from({ length: 32 }, (_, index) => index / fps);
    const originalAppearance = [0.8, 0.2, 0, 0, 0, 0];
    const similarAppearance = [0.78, 0.22, 0, 0, 0, 0];
    const otherAppearance = [0, 0, 0.8, 0.2, 0, 0];
    const frames = times.map((_, index): FaceObservation[] => {
      if (index < 16) return [
        { x1: 0.24, y1: 0.2, x2: 0.36, y2: 0.62, score: 0.95, activity: 8, appearance: originalAppearance },
        { x1: 0.64, y1: 0.2, x2: 0.76, y2: 0.62, score: 0.95, activity: 2, appearance: otherAppearance },
      ];
      return [
        { x1: 0.24, y1: 0.2, x2: 0.36, y2: 0.62, score: 0.95, activity: 7.2, appearance: otherAppearance },
        { x1: 0.64, y1: 0.2, x2: 0.76, y2: 0.62, score: 0.95, activity: 6.3, voiceSync: 1.35, appearance: similarAppearance },
      ];
    });
    const cuts = times.map((_, index) => index === 16 ? times[index] : null);
    const baseline = chooseSpeakerPath(frames, times, cuts, {
      speechIntervals: [{ start: 0, end: 8 }], activeSpeakerFollows: true, adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true, protectDistantSpeaker: true,
    });
    const scene = chooseSpeakerPath(frames, times, cuts, {
      speechIntervals: [{ start: 0, end: 8 }], activeSpeakerFollows: true, adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true, protectDistantSpeaker: true, reidentifyAcrossCuts: true,
    });

    expect(baseline[20].cx).toBeCloseTo(0.3, 1);
    expect(scene[20].cx).toBeCloseTo(0.7, 1);
  });

  it("mantiene la identidad del hablante diarizado cuando la cámara corta a una persona más prominente", () => {
    const fps = 4;
    const times = Array.from({ length: 32 }, (_, index) => index / fps);
    const originalAppearance = [1, 0, 0, 0, 0, 0];
    const returningAppearance = [0.2, 0.2, 0.2, 0.2, 0.2, 0];
    const distractorAppearance = [0, 0, 0, 0, 0, 1];
    const frames = times.map((_, index): FaceObservation[] => index < 16 ? [
      { x1: 0.24, y1: 0.2, x2: 0.36, y2: 0.62, score: 0.95, activity: 8, appearance: originalAppearance },
      { x1: 0.64, y1: 0.2, x2: 0.76, y2: 0.62, score: 0.95, activity: 2, appearance: distractorAppearance },
    ] : [
      { x1: 0.24, y1: 0.2, x2: 0.36, y2: 0.62, score: 0.95, activity: 8, appearance: distractorAppearance },
      { x1: 0.64, y1: 0.2, x2: 0.76, y2: 0.62, score: 0.95, activity: 7, voiceSync: 1.35, appearance: returningAppearance },
    ]);
    const cuts = times.map((_, index) => index === 16 ? times[index] : null);
    const options = {
      speakers: [{ start: 0, end: 4, speaker: "speaker_a" }, { start: 4, end: 8, speaker: "speaker_a" }],
      speechIntervals: [{ start: 0, end: 8 }],
      activeSpeakerFollows: true,
      adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
    };
    const baseline = chooseSpeakerPath(frames, times, cuts, options);
    const reidentified = chooseSpeakerPath(frames, times, cuts, { ...options, reidentifyAcrossCuts: true });

    expect(baseline[20].cx).toBeCloseTo(0.3, 1);
    expect(reidentified[20].cx).toBeCloseTo(0.7, 1);
  });

  it("acelera solo un turno breve con voz/labios confirmados en Escena movida", () => {
    const fps = 8;
    const times = Array.from({ length: 24 }, (_, index) => index / fps);
    const frames = times.map((_, index): FaceObservation[] => {
      const reply = index >= 16;
      return [
        { x1: 0.22, y1: 0.2, x2: 0.38, y2: 0.62, score: 0.95, activity: reply ? 0.5 : 8, appearance: [0.8, 0.2, 0, 0, 0, 0] },
        { x1: 0.62, y1: 0.2, x2: 0.78, y2: 0.62, score: 0.95, activity: reply ? 8 : 0.5, voiceSync: reply ? 1.35 : 1, appearance: [0, 0, 0.8, 0.2, 0, 0] },
      ];
    });
    const options = {
      speakers: [{ start: 0, end: 2, speaker: "speaker_a" }, { start: 2, end: 3, speaker: "speaker_b" }],
      speechIntervals: [{ start: 0, end: 3 }], activeSpeakerFollows: true, adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true, protectDistantSpeaker: true, minimumActiveTurn: 1.5, minimumLeadTurn: 2.2,
    };
    const regularTurns: Array<{ start: number; end: number }> = [];
    const sceneTurns: Array<{ start: number; end: number }> = [];
    const regular = chooseSpeakerPath(frames, times, [], { ...options, speakerFollowTurns: regularTurns });
    const scene = chooseSpeakerPath(frames, times, [], { ...options, sceneFastSpeakerHandoffs: true, speakerFollowTurns: sceneTurns });

    expect(regularTurns.some((turn) => turn.start >= 1.9)).toBe(false);
    expect(sceneTurns.some((turn) => turn.start >= 1.9)).toBe(true);
    expect(regular[20].cx).toBeCloseTo(0.3, 1);
    expect(scene[20].cx).toBeCloseTo(0.7, 1);
  });

  it("holds the current framing when two distant faces compete without a clear voice/lip match", () => {
    const fps = 8;
    const times = Array.from({ length: 96 }, (_, index) => index / fps);
    const frames = times.map((time): FaceObservation[] => {
      const response = time >= 3 && time < 6;
      return [
        { x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.68, score: 0.95, activity: response ? 5.2 : 8, voiceSync: response ? 1.35 : 1.3 },
        { x1: 0.68, y1: 0.2, x2: 0.84, y2: 0.62, score: 0.95, activity: response ? 7 : 0.5, voiceSync: response ? 1.3 : 1 },
      ];
    });
    const turns: Array<{ start: number; end: number }> = [];
    const path = chooseSpeakerPath(frames, times, [], {
      speechIntervals: [{ start: 0, end: 12 }],
      activeSpeakerFollows: true,
      adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
      speakerFollowTurns: turns,
    });

    expect(path.slice(24, 48).every((sample) => Math.abs((sample.cx ?? 0) - 0.3) < 0.03)).toBe(true);
    expect(turns.some((turn) => turn.start >= 2.5 && turn.start < 3.5)).toBe(false);
  });

  it("still hands off to a distant speaker with sustained visual dominance and clear synchronization", () => {
    const fps = 8;
    const times = Array.from({ length: 80 }, (_, index) => index / fps);
    const frames = times.map((time): FaceObservation[] => {
      const response = time >= 3 && time < 7;
      return [
        { x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.68, score: 0.95, activity: response ? 0.5 : 8, voiceSync: response ? 1 : 1.3 },
        { x1: 0.68, y1: 0.2, x2: 0.84, y2: 0.62, score: 0.95, activity: response ? 8 : 0.5, voiceSync: response ? 1.35 : 1 },
      ];
    });
    const turns: Array<{ start: number; end: number }> = [];
    const path = chooseSpeakerPath(frames, times, [], {
      speechIntervals: [{ start: 0, end: 10 }],
      activeSpeakerFollows: true,
      adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
      minimumCameraHandoffSeconds: 2.8,
      speakerFollowTurns: turns,
    });

    expect(path.slice(28, 56).some((sample) => (sample.cx ?? 0) > 0.65)).toBe(true);
    expect(turns.some((turn) => turn.start >= 3.5 && turn.start < 4.5)).toBe(true);
  });

  it("does not let one diarization label pin the crop to a later brief respondent", () => {
    const fps = 8;
    const times = Array.from({ length: 64 }, (_, index) => index / fps);
    const frames = times.map((time): FaceObservation[] => {
      const response = time >= 3 && time < 5.5;
      return [
        { x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.68, score: 0.95, activity: response ? 0.5 : 4.8 },
        { x1: 0.68, y1: 0.2, x2: 0.84, y2: 0.62, score: 0.95, activity: response ? 8 : 0.5 },
      ];
    });
    const path = chooseSpeakerPath(frames, times, [], {
      speakers: [{ start: 0, end: 8, speaker: "speaker_0" }],
      speechIntervals: [{ start: 0, end: 8 }],
      primarySpeaker: "speaker_0",
      activeSpeakerFollows: true,
      adaptiveSpeakerTurns: true,
      adaptiveMultiParticipant: true,
      protectDistantSpeaker: true,
    });

    expect(path.slice(24, 44).every((sample) => Math.abs((sample.cx ?? 0) - 0.3) < 0.03)).toBe(true);
  });
});
