import { describe, expect, it } from "vitest";
import { cropKeyPositionAt } from "@/lib/video/reframe";
import { blendShotCropKeys, planSoccerShotFollow } from "./soccer-shot-follow";
import type { MotionAction } from "./object-tracking";
import type { SportsObject } from "./sports-detector";

const fps = 4;
const times = Array.from({ length: 20 }, (_, index) => index / fps);
const base = times.map((t) => ({ t, cx: 0.24 }));
const noCuts: Array<number | null> = times.map(() => null);
const ball = (cx: number, cy = 0.72): SportsObject => ({ cx, cy, width: 0.012, height: 0.02, confidence: 0.9 });
const player = (cx: number): SportsObject => ({ cx, cy: 0.56, width: 0.12, height: 0.35, confidence: 0.9 });
const kickCue: MotionAction = { cx: 0.25, cy: 0.7, energy: 1200 };

function shotSamples() {
  const observations: SportsObject[][] = times.map(() => []);
  observations[0] = [ball(0.22)];
  observations[1] = [ball(0.24)];
  observations[2] = [ball(0.25)];
  observations[3] = [ball(0.45)];
  observations[4] = [ball(0.66)];
  observations[5] = [ball(0.82)];
  observations[6] = [ball(0.9)];
  observations[7] = [ball(0.92)];
  observations[8] = [ball(0.92)];
  observations[9] = [ball(0.92)];
  const players: Array<SportsObject[] | null> = times.map(() => null);
  players[0] = [player(0.25)];
  players[1] = [player(0.25)];
  players[2] = [player(0.25)];
  players[6] = [player(0.9)];
  players[7] = [player(0.92)];
  players[8] = [player(0.92)];
  players[9] = [player(0.92)];
  const actions: MotionAction[][] = times.map(() => []);
  actions[2] = [kickCue];
  return { observations, players, actions };
}

describe("soccer shot framing inside a fixed portrait crop", () => {
  it("keeps the carrier during possession, follows the ball after a release, then returns after recovery", () => {
    const input = shotSamples();
    const plan = planSoccerShotFollow(base, input.observations, input.players, input.actions, noCuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(1);
    expect(plan.path[1].cx).toBeCloseTo(base[1].cx, 5);
    expect(plan.path[2].cx).toBeCloseTo(base[2].cx, 5);
    expect(plan.path[4].cx).toBeGreaterThan(0.6);
    expect(plan.path[5].cx).toBeGreaterThan(plan.path[4].cx);
    expect(plan.path[10].cx).toBeCloseTo(base[10].cx, 5);
    expect(plan.weights[5]).toBeGreaterThan(0.8);
  });

  it("leads a briefly lost ball through the shot before handing back to the action path", () => {
    const input = shotSamples();
    for (let index = 5; index < input.observations.length; index += 1) input.observations[index] = [];
    input.players[6] = null;
    input.players[7] = null;
    const plan = planSoccerShotFollow(base, input.observations, input.players, input.actions, noCuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(1);
    expect(plan.path[5].cx).toBeGreaterThan(0.55);
    expect(plan.path[7].cx).toBeGreaterThan(base[7].cx);
    expect(plan.path[12].cx).toBeCloseTo(base[12].cx, 5);
  });

  it("does not hand the camera back when a fast ball merely passes near a player", () => {
    const input = shotSamples();
    input.observations[6] = [ball(0.91)];
    input.observations[7] = [ball(0.99)];
    input.observations[8] = [ball(0.99)];
    input.players[6] = [player(0.91)];
    input.players[7] = [player(0.99)];
    input.players[8] = [player(0.99)];
    for (let index = 9; index < input.observations.length; index += 1) input.observations[index] = [];
    const plan = planSoccerShotFollow(base, input.observations, input.players, input.actions, noCuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(1);
    expect(plan.weights[7]).toBeGreaterThan(0.5);
    expect(plan.shots[0].end).toBeGreaterThan(times[7]);
  });

  it("keeps a long, still-moving shot in frame beyond the old 3.6 s lock", () => {
    const longTimes = Array.from({ length: 32 }, (_, index) => index / fps);
    const longBase = longTimes.map((t) => ({ t, cx: 0.24 }));
    const observations: SportsObject[][] = longTimes.map(() => []);
    [0.1, 0.12, 0.14, 0.34].forEach((cx, index) => { observations[index] = [ball(cx)]; });
    for (let index = 4; index < observations.length; index += 1) {
      observations[index] = [ball(Math.min(0.98, 0.34 + (index - 3) * 0.0375))];
    }
    const players: Array<SportsObject[] | null> = longTimes.map(() => null);
    players[0] = [player(0.12)];
    players[1] = [player(0.12)];
    players[2] = [player(0.14)];
    const actions: MotionAction[][] = longTimes.map(() => []);
    actions[2] = [kickCue];
    const cuts = longTimes.map(() => null);
    const previous = planSoccerShotFollow(longBase, observations, players, actions, cuts, { fps, verticalScale: 9 / 16 });
    const improved = planSoccerShotFollow(longBase, observations, players, actions, cuts, { fps, verticalScale: 9 / 16, maximumLockSeconds: 5.8 });

    expect(previous.shotCount).toBe(1);
    expect(improved.shotCount).toBe(1);
    expect(improved.shots[0].end - previous.shots[0].end).toBeGreaterThan(1);
    expect(previous.path[20].cx).toBeCloseTo(longBase[20].cx, 3);
    expect(improved.path[20].cx).toBeGreaterThan(0.8);
  });

  it("keeps the normal action framing for a short kick immediately controlled by a teammate", () => {
    const input = shotSamples();
    input.observations[3] = [ball(0.45)];
    input.observations[4] = [ball(0.47)];
    input.players[4] = [player(0.47)];
    for (let index = 5; index < input.observations.length; index += 1) input.observations[index] = [];
    const plan = planSoccerShotFollow(base, input.observations, input.players, input.actions, noCuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(0);
    expect(plan.path).toEqual(base);
  });

  it("reacquires the ball after a longer detector gap and continues the shot follow", () => {
    const input = shotSamples();
    for (let index = 5; index < 9; index += 1) input.observations[index] = [];
    input.observations[9] = [ball(0.95)];
    input.observations[10] = [ball(0.98)];
    for (let index = 5; index < input.players.length; index += 1) input.players[index] = null;
    const plan = planSoccerShotFollow(base, input.observations, input.players, input.actions, noCuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(1);
    expect(plan.path[7].cx).toBeGreaterThan(0.5);
    expect(plan.path[9].cx).toBeGreaterThan(0.7);
  });

  it("rejects an isolated off-trajectory detection after an occlusion", () => {
    const input = shotSamples();
    for (let index = 5; index < input.observations.length; index += 1) input.observations[index] = [];
    input.observations[9] = [ball(0.05)];
    for (let index = 5; index < input.players.length; index += 1) input.players[index] = null;
    const plan = planSoccerShotFollow(base, input.observations, input.players, input.actions, noCuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(1);
    expect(plan.path[7].cx).toBeGreaterThan(0.6);
  });

  it("confirms recovery across sparse detector samples without requiring consecutive video frames", () => {
    const sampleTimes = Array.from({ length: 12 }, (_, index) => index / 2);
    const sparseBase = sampleTimes.map((t) => ({ t, cx: 0.24 }));
    const observations: SportsObject[][] = sampleTimes.map(() => []);
    observations[0] = [ball(0.2)];
    observations[1] = [ball(0.22)];
    observations[2] = [ball(0.24)];
    observations[3] = [ball(0.65)];
    observations[4] = [ball(0.9)];
    observations[6] = [ball(0.9)];
    observations[8] = [ball(0.9)];
    observations[10] = [ball(0.9)];
    const players: Array<SportsObject[] | null> = sampleTimes.map(() => null);
    players[0] = [player(0.22)];
    players[1] = [player(0.22)];
    players[2] = [player(0.24)];
    players[6] = [player(0.9)];
    players[8] = [player(0.9)];
    players[10] = [player(0.9)];
    const actions: MotionAction[][] = sampleTimes.map(() => []);
    actions[2] = [kickCue];
    const cuts = sampleTimes.map(() => null);
    const plan = planSoccerShotFollow(sparseBase, observations, players, actions, cuts, { fps: 2, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(1);
    expect(plan.shots[0].end).toBe(sampleTimes[8]);
    expect(plan.path[9].cx).toBeCloseTo(sparseBase[9].cx, 5);
  });

  it("ends the ball lock at a broadcast cut and does not carry the shot into the next view", () => {
    const input = shotSamples();
    const cuts = [...noCuts];
    cuts[4] = times[4];
    const plan = planSoccerShotFollow(base, input.observations, input.players, input.actions, cuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(1);
    expect(plan.weights.slice(4).every((weight) => weight === 0)).toBe(true);
  });

  it("leaves the existing action path unchanged when a ball release is not confirmed", () => {
    const empty = times.map(() => [] as SportsObject[]);
    const players = times.map(() => null);
    const actions = times.map(() => [] as MotionAction[]);
    const plan = planSoccerShotFollow(base, empty, players, actions, noCuts, { fps, verticalScale: 9 / 16 });

    expect(plan.shotCount).toBe(0);
    expect(plan.path).toEqual(base);
    expect(plan.weights.every((weight) => weight === 0)).toBe(true);
  });

  it("splices the fast pan only into the shot window and keeps the crop width outside it", () => {
    const sampleTimes = Array.from({ length: 17 }, (_, index) => index / 4);
    const points = sampleTimes.map((t) => ({ t, cx: 0.5 }));
    const weights = sampleTimes.map((_, index) => index >= 4 && index <= 8 ? 0.9 : 0);
    const baseKeys = [{ t: 0, x: 100 }, { t: 4, x: 300 }];
    const fastKeys = [{ t: 0, x: 100 }, { t: 4, x: 700 }];
    const merged = blendShotCropKeys(baseKeys, fastKeys, points, weights);

    expect(cropKeyPositionAt(merged, 0)).toBeCloseTo(cropKeyPositionAt(baseKeys, 0), 5);
    expect(cropKeyPositionAt(merged, 4)).toBeCloseTo(cropKeyPositionAt(baseKeys, 4), 5);
    expect(cropKeyPositionAt(merged, 1.5)).toBeGreaterThan(cropKeyPositionAt(baseKeys, 1.5));
  });
});
