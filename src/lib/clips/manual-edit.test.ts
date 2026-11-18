import { describe, expect, it } from "vitest";
import { DEFAULT_MANUAL_EDIT, MAX_MANUAL_KEYFRAMES, manualEditSchema, manualSplitOverlap, resolveManualEdit, validateManualSplitGeometry } from "@/lib/clips/manual-edit";

describe("manual edit keyframes", () => {
  it("keeps room to add manual corrections after loading an automatic path", () => {
    const keyframes = Array.from({ length: MAX_MANUAL_KEYFRAMES }, (_, index) => ({
      t: index,
      cx: 0.5,
      cy: 0.5,
    }));

    expect(manualEditSchema.safeParse({ ...DEFAULT_MANUAL_EDIT, keyframes }).success).toBe(true);
    expect(manualEditSchema.safeParse({ ...DEFAULT_MANUAL_EDIT, keyframes: [...keyframes, { t: 241, cx: 0.5, cy: 0.5 }] }).success).toBe(false);
  });

  it("keeps a saved manual edit on rerenders unless the request explicitly clears it", () => {
    const saved = { ...DEFAULT_MANUAL_EDIT, keyframes: [{ t: 2, cx: 0.72, cy: 0.4 }] };
    expect(resolveManualEdit(undefined, saved)).toEqual(saved);
    expect(resolveManualEdit(null, saved)).toBeNull();
  });

  it("detects split panels that render the same landscape crop", () => {
    const sameLandscapeRegion = manualSplitOverlap({ cx: 0.5, cy: 0.28 }, { cx: 0.5, cy: 0.72 }, 16 / 9, "portrait");
    expect(sameLandscapeRegion).toBe(1);
    expect(validateManualSplitGeometry({
      ...DEFAULT_MANUAL_EDIT,
      splitShots: [{ start: 1, end: 3, top: { cx: 0.5, cy: 0.28 }, bottom: { cx: 0.5, cy: 0.72 } }],
    }, 16 / 9)).toContain("División 1");
  });

  it("accepts distinctly framed panels and accounts for portrait sources", () => {
    expect(manualSplitOverlap({ cx: 0.2, cy: 0.5 }, { cx: 0.8, cy: 0.5 }, 16 / 9, "portrait")).toBeLessThan(0.82);
    expect(manualSplitOverlap({ cx: 0.5, cy: 0.25 }, { cx: 0.5, cy: 0.75 }, 9 / 16, "portrait")).toBeLessThan(0.82);
  });
});
