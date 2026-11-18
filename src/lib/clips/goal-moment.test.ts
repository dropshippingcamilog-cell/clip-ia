import { describe, expect, it } from "vitest";
import { goalMoment, looksLikeGoalClip } from "./goal-moment";

describe("looksLikeGoalClip", () => {
  it("recognises goal clips in English and Spanish", () => {
    expect(looksLikeGoalClip("Fleetwood Strike First, Arsenal Level Moments Later A clear build-up, a goal, and an immediate equaliser")).toBe(true);
    expect(looksLikeGoalClip("Penalty shootout with a decisive winning kick")).toBe(true);
    expect(looksLikeGoalClip("El golazo de Messi que empató el partido")).toBe(true);
  });

  it("leaves other clips alone", () => {
    expect(looksLikeGoalClip("A great save by the goalkeeper and a long clearance")).toBe(false);
    expect(looksLikeGoalClip("La entrevista del entrenador después del partido")).toBe(false);
  });
});

describe("goalMoment", () => {
  const cues = [{ peakSeconds: 10, excessDb: 8 }, { peakSeconds: 24, excessDb: 13 }, { peakSeconds: 41, excessDb: 9 }];
  const text = "A clear build-up, a goal and the celebration";

  it("is the strongest roar of a goal clip", () => {
    expect(goalMoment({ text, length: 44, cues })).toBe(24);
  });

  it("is null for a clip that is not about a goal", () => {
    expect(goalMoment({ text: "A tactical explanation of the pressing", length: 44, cues })).toBeNull();
  });

  it("ignores roars that are too weak, at the very start or with nothing after them", () => {
    expect(goalMoment({ text, length: 44, cues: [{ peakSeconds: 24, excessDb: 5 }] })).toBeNull();
    expect(goalMoment({ text, length: 44, cues: [{ peakSeconds: 0.8, excessDb: 14 }] })).toBeNull();
    expect(goalMoment({ text, length: 44, cues: [{ peakSeconds: 43.5, excessDb: 14 }] })).toBeNull();
  });

  it("takes the earlier roar when two are equally strong", () => {
    expect(goalMoment({ text, length: 44, cues: [{ peakSeconds: 30, excessDb: 12 }, { peakSeconds: 18, excessDb: 12 }] })).toBe(18);
  });
});
