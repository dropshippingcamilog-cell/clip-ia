import { describe, expect, it } from "vitest";
import { BALL_MODE_GOAL_HANDOFF_SECONDS, followCelebration, GOAL_NET_SECONDS } from "./motion";
import { applyBallTrack } from "./object-tracking";

const times = Array.from({ length: 41 }, (_, index) => index * 0.25);
const flat = (cx: number) => times.map((t) => ({ t, cx }));
const noCuts = times.map(() => null);

describe("followCelebration", () => {
  const ball = flat(0.2);
  const action = flat(0.8);

  it("keeps the ball until the goal is in the net", () => {
    const path = followCelebration(ball, action, 5);
    for (const point of path.filter((sample) => sample.t <= 5 + GOAL_NET_SECONDS)) expect(point.cx).toBe(0.2);
  });

  it("moves to the celebration after the goal, with a short blend", () => {
    const path = followCelebration(ball, action, 5);
    const at = (t: number) => path.find((sample) => sample.t === t)!.cx;
    expect(at(5.5)).toBeGreaterThan(0.2);
    expect(at(5.5)).toBeLessThan(0.8);
    expect(at(7)).toBeCloseTo(0.8, 5);
    expect(at(10)).toBeCloseTo(0.8, 5);
  });

  it("changes nothing when the goal is after the clip", () => {
    expect(followCelebration(ball, action, 40)).toEqual(ball);
  });

  it("allows the dedicated ball mode to keep the ball through the shot before blending", () => {
    const path = followCelebration(ball, action, 5, undefined, BALL_MODE_GOAL_HANDOFF_SECONDS);
    const at = (t: number) => path.find((sample) => sample.t === t)!.cx;
    expect(at(5.25)).toBe(0.2);
    expect(at(6)).toBeGreaterThan(0.2);
    expect(at(6)).toBeLessThan(0.8);
  });
});

describe("applyBallTrack holdUntil", () => {
  // The ball is seen from 0 to 3 s, moving right, and then never again.
  const observations = times.map((t) => (t <= 3 ? [{ cx: 0.1 + t * 0.1, cy: 0.5, confidence: 0.9 }] : []));
  const base = flat(0.9);

  it("hands over to the generic action track a couple of seconds after the ball is lost", () => {
    const { path } = applyBallTrack(base, observations as never, noCuts);
    expect(path.find((sample) => sample.t === 7)!.cx).toBeGreaterThan(0.8);
  });

  it("keeps leading the ball until the goal when it is told a goal is coming", () => {
    const { path } = applyBallTrack(base, observations as never, noCuts, { holdUntil: 8 });
    // Still where the ball was heading, far from the action track's 0.9.
    expect(path.find((sample) => sample.t === 7)!.cx).toBeLessThan(0.7);
    // After the hold the generic track takes over again.
    expect(path.find((sample) => sample.t === 10)!.cx).toBeGreaterThan(0.8);
  });

  it("keeps a two-dimensional ball trajectory over a high-confidence background object", () => {
    const detections = times.map((t, index) => {
      const ball = { cx: 0.2 + t * 0.03, cy: 0.3, confidence: 0.58 };
      const background = { cx: 0.4, cy: 0.95, confidence: 0.99 };
      return index === 0 ? [background, ball] : [ball, background];
    });
    const regular = applyBallTrack(flat(0.1), detections as never, noCuts);
    const reinforced = applyBallTrack(flat(0.1), detections as never, noCuts, { soccerBallTracking: true, verticalScale: 0.5625 });
    const regularAtTwo = regular.path.find((sample) => sample.t === 2)!.cx;
    const reinforcedAtTwo = reinforced.path.find((sample) => sample.t === 2)!.cx;
    expect(regularAtTwo).toBeGreaterThan(0.35);
    expect(reinforcedAtTwo).toBeLessThan(0.3);
  });

  it("rejects an isolated high-confidence jump and resumes the confirmed trajectory", () => {
    const detections = times.map((t, index) => index === 8
      ? [{ cx: 0.95, cy: 0.05, confidence: 0.99 }]
      : [{ cx: 0.2 + t * 0.03, cy: 0.3, confidence: 0.58 }]);
    const { path } = applyBallTrack(flat(0.1), detections as never, noCuts, { soccerBallTracking: true, verticalScale: 0.5625 });
    const atTwo = path.find((sample) => sample.t === 2)!.cx;
    expect(atTwo).toBeLessThan(0.3);
    expect(path.find((sample) => sample.t === 2.5)!.cx).toBeLessThan(0.32);
  });

  it("keeps the legacy tracking result identical unless ball-mode tracking is explicitly enabled", () => {
    const detections = times.map((t) => t < 2 ? [{ cx: 0.2 + t * 0.08, cy: 0.4, confidence: 0.7 }] : []);
    expect(applyBallTrack(flat(0.75), detections as never, noCuts, { soccerBallTracking: false }))
      .toEqual(applyBallTrack(flat(0.75), detections as never, noCuts));
  });
});
