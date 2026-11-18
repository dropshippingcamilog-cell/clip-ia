import { describe, expect, it } from "vitest";
import { captionOverrideSchema, captionOverridesForRange } from "./caption-edit";

describe("subtitle text correction", () => {
  const original = [
    { start: 10, end: 12, text: "Emprender toma tiempo." },
    { start: 12, end: 13, text: "Sigue." },
  ];

  it("keeps source timings relative to a trimmed clip and changes only subtitle text", () => {
    const edited = [{ ...original[0], text: "Emprender toma su tiempo." }, original[1]];
    expect(captionOverridesForRange(edited, original, 10.5, 13)).toEqual([
      { start: 0, end: 1.5, text: "Emprender toma su tiempo." },
      { start: 1.5, end: 2.5, text: "Sigue." },
    ]);
  });

  it("does not create an override when the transcript text is unchanged", () => {
    expect(captionOverridesForRange(original, original, 10, 13)).toBeNull();
  });

  it("rejects invalid or oversized cue payloads", () => {
    expect(captionOverrideSchema.safeParse([{ start: 2, end: 1, text: "mal" }]).success).toBe(false);
    expect(captionOverrideSchema.safeParse([{ start: -1, end: 1, text: "mal" }]).success).toBe(false);
  });
});
