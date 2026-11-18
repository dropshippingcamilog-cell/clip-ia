import { describe, expect, it } from "vitest";
import { hookEffect, hookEffectNote, hookShouldStartOff, type HookSample } from "@/lib/clips/hook-learning";

const many = (count: number, rating: HookSample["rating"], withHook: boolean): HookSample[] => Array.from({ length: count }, () => ({ rating, withHook }));

describe("hookEffect", () => {
  it("says nothing with too few rated clips on a side", () => {
    const effect = hookEffect([...many(10, "great", true), ...many(3, "poor", false)]);
    expect(effect.verdict).toBe("few");
    expect(hookShouldStartOff(effect)).toBe(false);
    expect(hookEffectNote(effect)).toBeNull();
  });

  it("detects that the hook helps", () => {
    const effect = hookEffect([...many(5, "great", true), ...many(3, "ok", true), ...many(2, "poor", false), ...many(6, "ok", false)]);
    expect(effect.gap).toBeGreaterThanOrEqual(20);
    expect(effect.verdict).toBe("helps");
    expect(hookShouldStartOff(effect)).toBe(false);
    expect(hookEffectNote(effect)).toContain("mejor valorados");
  });

  it("detects that the hook hurts and starts new clips without it", () => {
    const effect = hookEffect([...many(5, "poor", true), ...many(2, "ok", true), ...many(4, "great", false), ...many(4, "ok", false)]);
    expect(effect.verdict).toBe("hurts");
    expect(hookShouldStartOff(effect)).toBe(true);
    expect(hookEffectNote(effect)).toContain("sin adelanto");
  });

  it("stays unclear when the sides are close", () => {
    const effect = hookEffect([...many(3, "great", true), ...many(3, "ok", true), ...many(3, "great", false), ...many(3, "ok", false)]);
    expect(effect.verdict).toBe("unclear");
    expect(hookEffectNote(effect)).toBeNull();
  });
});
