import { describe, expect, it } from "vitest";
import { applyPairwiseOrder, buildPairwisePrompt, orderFromPairwise, type Finalist } from "./pairwise";
import { byPriority, penalized } from "./select";

const finalist = (number: number): Finalist => ({ number, title: `T${number}`, hook: "h", seconds: 30, excerpt: "texto" });
const three = [finalist(1), finalist(2), finalist(3)];

describe("comparación por parejas", () => {
  it("lista todas las parejas e incluye el catálogo del modo", () => {
    const prompt = buildPairwisePrompt(three, { layout: "motion" });
    expect(prompt).toContain("Pairs: 1-2, 1-3, 2-3");
    expect(prompt).toContain("great_goal:");
  });

  it("ordena por victorias y deja los empates en su orden", () => {
    // 1-2 gana 2, 1-3 gana 3, 2-3 gana 2 → 2 (2 victorias), 3 (1), 1 (0).
    expect(orderFromPairwise('{"wins":["2","3","2"]}', three)).toEqual([2, 3, 1]);
    expect(orderFromPairwise('texto {"wins":[1,3,2]} más', three)).toEqual([1, 2, 3]);
  });

  it("no se fía de respuestas ilegibles o incompletas", () => {
    expect(orderFromPairwise("nada", three)).toBeNull();
    expect(orderFromPairwise('{"wins":["9"]}', three)).toBeNull();
  });

  it("reordena solo los finalistas y el orden aguanta las penalizaciones posteriores", () => {
    const ranked = [{ id: "a", score: 80 }, { id: "b", score: 78 }, { id: "c", score: 75 }, { id: "d", score: 72 }];
    const reordered = applyPairwiseOrder(ranked, [3, 1, 2]);
    expect(reordered.map((clip) => clip.id)).toEqual(["c", "a", "b", "d"]);
    expect(reordered).toHaveLength(4);
    // A later step takes 3 points off the first one: it stays ahead of the others.
    const after = [penalized(reordered[0], 3), ...reordered.slice(1)].sort(byPriority);
    expect(after.map((clip) => clip.id)).toEqual(["c", "a", "b", "d"]);
    // The score that decides how many pass is untouched.
    expect(reordered.find((clip) => clip.id === "c")?.score).toBe(75);
  });
});
