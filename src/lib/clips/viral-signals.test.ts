import { describe, expect, it } from "vitest";
import { framabilityEvidence, pauseBeforePayoffEvidence, turnTakingEvidence } from "./viral-signals";

const seg = (start: number, end: number, speaker?: string) => ({ start, end, text: "x", ...(speaker ? { speaker } : {}) });

describe("señales de momento viral", () => {
  it("detecta una discusión rápida entre varias personas", () => {
    const fast = Array.from({ length: 12 }, (_, index) => seg(index * 2.5, index * 2.5 + 2.3, index % 2 ? "B" : "A"));
    expect(turnTakingEvidence({ start: 0, end: 30 }, fast)).toContain("lively exchange");
    const monologue = Array.from({ length: 12 }, (_, index) => seg(index * 2.5, index * 2.5 + 2.3, "A"));
    expect(turnTakingEvidence({ start: 0, end: 30 }, monologue)).toBeNull();
    expect(turnTakingEvidence({ start: 0, end: 30 }, [seg(0, 15, "A"), seg(15, 30, "B")])).toBeNull();
  });

  it("detecta la pausa antes del remate solo en la parte final", () => {
    expect(pauseBeforePayoffEvidence({ start: 0, end: 30 }, [seg(0, 20), seg(20.1, 24), seg(25.2, 28)])).toContain("pause");
    expect(pauseBeforePayoffEvidence({ start: 0, end: 30 }, [seg(0, 5), seg(6.5, 28)])).toBeNull();
    expect(pauseBeforePayoffEvidence({ start: 0, end: 30 }, [seg(0, 28)])).toBeNull();
  });

  it("dice cómo se verá en vertical, solo en los modos que necesitan ver una cara", () => {
    const face = { x1: 0.4, x2: 0.46, score: 0.95 };
    const tiny = { x1: 0.4, x2: 0.42, score: 0.95 };
    expect(framabilityEvidence("speaker", Array.from({ length: 10 }, () => [face]))?.evidence).toContain("clearly visible");
    expect(framabilityEvidence("speaker", Array.from({ length: 10 }, (_, index) => (index < 2 ? [face] : [tiny])))?.evidence).toContain("look poor");
    expect(framabilityEvidence("action", [[face]])).toBeNull();
    expect(framabilityEvidence("speaker", [])).toBeNull();
  });
});
