import { describe, expect, it } from "vitest";
import { toDetectorX, toDetectorY } from "@/lib/video/reframe";
import type { ClipScan, ScanFace } from "./clip-scan";
import { detailedScanImprovesSpeakerEvidence, isSpeakerProfileRecoveryMode, shouldScanForDistantSpeaker, speakerDetailFrames, speakerFaceDiagnostics } from "./speaker-detail";

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 8;
const intervals = [{ start: 0, end: 8 }];

function face(cx: number, cy: number, height: number, appearance: number[], aspect = 0.8, score = 0.9): ScanFace {
  const width = height * (HEIGHT / WIDTH) * aspect;
  return {
    x1: toDetectorX(cx - width / 2, WIDTH, HEIGHT), x2: toDetectorX(cx + width / 2, WIDTH, HEIGHT),
    y1: toDetectorY(cy - height / 2, WIDTH, HEIGHT), y2: toDetectorY(cy + height / 2, WIDTH, HEIGHT),
    score, activity: 0, appearance, lips: null,
  };
}

function scanOf(faces: ScanFace[][], wideShotFaces = false, extra: Partial<Pick<ClipScan, "motion" | "jumps">> = {}): ClipScan {
  const times = faces.map((_, index) => index / FPS);
  return {
    sourceWidth: WIDTH, sourceHeight: HEIGHT, duration: faces.length / FPS, fps: FPS, times, sceneCuts: [],
    jumps: extra.jumps ?? times.map(() => false), faces, motion: extra.motion ?? [],
    tiles: { columns: 1, rows: 1, tile: 8, frames: 0, meanLuma: [], lumaStd: [], edges: [], change: [] },
    voice: null, wideShotFaces, withFaces: true, colors: { grass: 0, wood: 0, blueCourt: 0, samples: 0 },
  };
}

describe("adaptive distant-speaker scan", () => {
  it("requests detail for repeated small faces during speech, not for close-ups or silent frames", () => {
    const close = face(0.5, 0.4, 0.28, [1, 0, 0]);
    const distant = face(0.78, 0.45, 0.08, [0, 1, 0]);
    const onlyClose = scanOf(Array.from({ length: FPS * 8 }, () => [close]));
    const distantDuringSpeech = scanOf(Array.from({ length: FPS * 8 }, (_, index) => index < 12 ? [close, distant] : [close]));

    expect(shouldScanForDistantSpeaker(onlyClose, intervals)).toBe(false);
    expect(shouldScanForDistantSpeaker(distantDuringSpeech, intervals)).toBe(true);
    expect(shouldScanForDistantSpeaker(distantDuringSpeech, [{ start: 3, end: 8 }])).toBe(false);
  });

  it("recovers a persistent small face but rejects a brief bystander detection", () => {
    const main = face(0.42, 0.4, 0.25, [1, 0, 0]);
    const distant = face(0.78, 0.42, 0.075, [0, 1, 0]);
    const base = scanOf(Array.from({ length: FPS * 8 }, () => [main]));
    const persistent = scanOf(Array.from({ length: FPS * 8 }, () => [main, distant]), true);
    const brief = scanOf(Array.from({ length: FPS * 8 }, (_, index) => [main, ...(index === 20 || index === 21 ? [distant] : [])]), true);

    expect(detailedScanImprovesSpeakerEvidence(base, persistent, intervals)).toBe(true);
    expect(detailedScanImprovesSpeakerEvidence(base, brief, intervals)).toBe(false);
  });

  it("allows a speaker-focused mode to request detail when speech has poor face coverage", () => {
    const facePresent = face(0.5, 0.4, 0.24, [1, 0, 0]);
    const sparse = scanOf(Array.from({ length: FPS * 8 }, (_, index) => index < 8 ? [facePresent] : []));
    expect(shouldScanForDistantSpeaker(sparse, intervals, true)).toBe(true);
    expect(shouldScanForDistantSpeaker(sparse, intervals, false)).toBe(false);
  });

  it("requests a detailed scan in Escena movida only when camera movement overlaps face dropouts", () => {
    const facePresent = face(0.5, 0.4, 0.24, [1, 0, 0]);
    const frames = Array.from({ length: FPS * 8 }, (_, index) => [10, 12, 14, 16].includes(index) ? [] : [facePresent]);
    const motion = frames.map((_, index) => index >= 8 && index <= 20
      ? { dx: 4, dy: 0, difference: 18, actions: [] }
      : { dx: 0, dy: 0, difference: 0, actions: [] });
    const base = scanOf(frames, false, { motion });

    expect(shouldScanForDistantSpeaker(base, intervals, true)).toBe(false);
    expect(shouldScanForDistantSpeaker(base, intervals, true, true)).toBe(true);
    expect(shouldScanForDistantSpeaker(scanOf(frames), intervals, true, true)).toBe(false);
  });

  it("keeps the detailed result only when it persistently restores faces during moving-camera dropouts", () => {
    const main = face(0.5, 0.4, 0.24, [1, 0, 0]);
    const recovered = face(0.78, 0.42, 0.1, [0, 1, 0]);
    const missing = new Set([10, 12, 14, 16]);
    const baseFaces = Array.from({ length: FPS * 8 }, (_, index) => missing.has(index) ? [] : [main]);
    const detailedFaces = baseFaces.map((faces, index) => missing.has(index) ? [main, recovered] : faces);
    const motion = baseFaces.map((_, index) => index >= 8 && index <= 20
      ? { dx: 4, dy: 0, difference: 18, actions: [] }
      : { dx: 0, dy: 0, difference: 0, actions: [] });
    const base = scanOf(baseFaces, false, { motion });
    const detailed = scanOf(detailedFaces, true);

    expect(detailedScanImprovesSpeakerEvidence(base, detailed, intervals)).toBe(false);
    expect(detailedScanImprovesSpeakerEvidence(base, detailed, intervals, true)).toBe(true);
    const oneFrameRecovery = scanOf(detailedFaces.map((faces, index) => missing.has(index) ? index === 10 ? [main, recovered] : [] : faces), true);
    expect(detailedScanImprovesSpeakerEvidence(base, oneFrameRecovery, intervals, true)).toBe(false);
  });

  it("requests a profile recovery pass only when a weak, narrow view persists during speech", () => {
    const profile = face(0.5, 0.4, 0.19, [1, 0, 0], 0.55, 0.72);
    const frontal = face(0.5, 0.4, 0.19, [1, 0, 0]);
    const scan = scanOf(Array.from({ length: FPS * 8 }, (_, index) => index >= 16 && index < 32 ? [profile] : [frontal]));

    expect(shouldScanForDistantSpeaker(scan, intervals, true)).toBe(false);
    expect(shouldScanForDistantSpeaker(scan, intervals, true, false, true)).toBe(true);
    const frames = speakerDetailFrames(scan, intervals);
    expect(frames.length).toBeGreaterThan(6);
    expect(frames.length).toBeLessThan(scan.times.length);
    expect(speakerFaceDiagnostics(scan, intervals).profileRiskSamples).toBe(16);
    expect(shouldScanForDistantSpeaker({ ...scan, wideShotFaces: true }, intervals, true)).toBe(false);
    expect(shouldScanForDistantSpeaker({ ...scan, wideShotFaces: true }, intervals, true, false, true)).toBe(true);
  });

  it("keeps the profile recovery path exclusive to normal and moving-scene speaker follow", () => {
    expect(isSpeakerProfileRecoveryMode({ layout: "follow" })).toBe(true);
    expect(isSpeakerProfileRecoveryMode({ layout: "follow", musicMode: false, hookMode: false })).toBe(true);
    expect(isSpeakerProfileRecoveryMode({ layout: "exterior", exteriorMode: true })).toBe(false);
    expect(isSpeakerProfileRecoveryMode({ layout: "follow", manualTargetCount: 1 })).toBe(false);
    expect(isSpeakerProfileRecoveryMode({ layout: "follow", musicMode: true })).toBe(false);
    expect(isSpeakerProfileRecoveryMode({ layout: "follow", hookMode: true })).toBe(false);
    expect(isSpeakerProfileRecoveryMode({ layout: "kick_streamer", streamerMode: true })).toBe(false);
  });

  it("accepts a sustained profile refinement only when it remains anchored to the same visible person", () => {
    const profile = face(0.5, 0.4, 0.19, [1, 0, 0], 0.55, 0.72);
    const refined = { ...profile, score: 0.8 };
    const base = scanOf(Array.from({ length: FPS * 8 }, () => [profile]));
    const detailed = scanOf(Array.from({ length: FPS * 8 }, () => [refined]), true);

    expect(detailedScanImprovesSpeakerEvidence(base, detailed, intervals, false, true)).toBe(true);
    const briefRefinement = scanOf(Array.from({ length: FPS * 8 }, (_, index) => [index < 2 ? refined : profile]), true);
    expect(detailedScanImprovesSpeakerEvidence(base, briefRefinement, intervals, false, true)).toBe(false);

    const main = face(0.2, 0.4, 0.24, [1, 0, 0]);
    const unrelatedProfile = face(0.82, 0.4, 0.19, [0, 0, 1], 0.55, 0.8);
    const noAnchor = scanOf(Array.from({ length: FPS * 8 }, () => [main]));
    const unrelatedDetail = scanOf(Array.from({ length: FPS * 8 }, () => [main, unrelatedProfile]), true);
    expect(detailedScanImprovesSpeakerEvidence(noAnchor, unrelatedDetail, intervals, false, true)).toBe(false);
  });
});
