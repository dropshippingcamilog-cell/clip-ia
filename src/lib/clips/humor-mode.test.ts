import { describe, expect, it } from "vitest";
import { buildClipInstructions, clipDurationPreset, clipRequestSchema, framingSelectionInstructions, humorClipInstructions } from "./select";
import { matchesClipReviewFilters } from "./review";
import { humorDefaults, humorRenderOptions, humorWholeVideo } from "@/worker/tasks/humor-clips";
import type { MemeResult } from "@/lib/ai/meme-text";

describe("the Humor clip request", () => {
  it("is accepted with the speaker-follow framing, and with a level of cheekiness", () => {
    expect(clipRequestSchema.safeParse({ layout: "follow", contentMode: "humor" }).success).toBe(true);
    const request = clipRequestSchema.parse({ layout: "follow", contentMode: "humor", humorLevel: "medium" });
    expect(request.humorLevel).toBe("medium");
  });

  it("refuses another framing, the automatic one and an unknown level", () => {
    expect(clipRequestSchema.safeParse({ layout: "motion", contentMode: "humor" }).success).toBe(false);
    expect(clipRequestSchema.safeParse({ layout: "follow", contentMode: "humor", autoLayout: true }).success).toBe(false);
    expect(clipRequestSchema.safeParse({ layout: "follow", contentMode: "humor", humorLevel: "spicy" }).success).toBe(false);
  });

  it("does not change what the other modes accept", () => {
    expect(clipRequestSchema.safeParse({ layout: "motion", contentMode: "general" }).success).toBe(true);
    expect(clipRequestSchema.safeParse({ layout: "follow", contentMode: "music" }).success).toBe(true);
    expect(clipRequestSchema.safeParse({ layout: "follow", contentMode: "hook" }).success).toBe(true);
    expect(clipRequestSchema.safeParse({ layout: "follow", contentMode: "hook", autoLayout: true }).success).toBe(false);
  });
});

describe("the Humor clip search instructions", () => {
  const base = { maxClips: 5, duration: "auto" as const, layout: "follow" as const };

  it("ask for funny moments, with the cheekiness chosen and never anything explicit", () => {
    const soft = buildClipInstructions({ ...base, contentMode: "humor" }, "es");
    expect(soft).toContain("Humor mode");
    expect(soft).toContain("Keep it light");
    const medium = buildClipInstructions({ ...base, contentMode: "humor", humorLevel: "medium" }, "es");
    expect(medium).toContain("Cheeky is welcome");
    expect(medium).toContain("Never write anything sexually explicit");
  });

  it("are not added to any other mode", () => {
    for (const contentMode of ["general", "music", "hook", "kick_streamer"] as const) {
      const text = buildClipInstructions({ ...base, contentMode }, "es");
      expect(text).not.toContain("Humor mode");
    }
    expect(buildClipInstructions(base, "es")).not.toContain("Humor mode");
  });

  it("do not need dialogue and keep clips short", () => {
    expect(framingSelectionInstructions({ ...base, contentMode: "humor" })).toContain("never requires dialogue");
    expect(clipDurationPreset({ ...base, focus: undefined, contentMode: "humor" })).toMatchObject({ min: 6, max: 30 });
    expect(clipDurationPreset({ ...base, focus: undefined, duration: "shorts", contentMode: "humor" })).toMatchObject({ min: 20, max: 58 });
    expect(humorClipInstructions()).toContain("Keep it light");
  });
});

describe("humorWholeVideo", () => {
  it("takes a short video as one whole clip, and nothing longer or unknown", () => {
    expect(humorWholeVideo(12)).toBe(true);
    expect(humorWholeVideo(75)).toBe(true);
    expect(humorWholeVideo(75.5)).toBe(false);
    expect(humorWholeVideo(900)).toBe(false);
    expect(humorWholeVideo(0.4)).toBe(false);
    expect(humorWholeVideo(null)).toBe(false);
    expect(humorWholeVideo(undefined)).toBe(false);
    expect(humorWholeVideo(Number.NaN)).toBe(false);
  });
});

describe("how a Humor clip starts out", () => {
  it("is the Humor mode with the speech extras off and a calm camera", () => {
    expect(humorDefaults()).toMatchObject({ contentMode: "humor", smoothCamera: true, autoZoom: false, tightenPauses: false, coldOpen: false, captionKeywords: false, softColorCorrection: false, audioNoiseReduction: false });
  });

  it("takes the recommended text and keeps the other versions for the editor", () => {
    const meme: MemeResult = {
      summary: "x",
      title: "y",
      best: 1,
      options: [
        { format: "when_me", setup: "Cuando llueve", punch: "Yo:", punchAt: 3 },
        { format: "pov", setup: "POV: es lunes", punch: null, punchAt: null },
      ],
    };
    const options = humorRenderOptions(meme);
    expect(options.memeText).toEqual({ setup: "POV: es lunes", punch: null, punchAt: null });
    expect(options.memeOptions).toHaveLength(2);
    expect(humorRenderOptions(null)).toEqual({});
    expect(humorRenderOptions({ ...meme, options: [] })).toEqual({});
  });
});

describe("the clip list filter", () => {
  const humorClip = { title: "Baile", renderState: "completed", renderOptions: { layout: "follow", contentMode: "humor" } };
  const plainClip = { title: "Charla", renderState: "completed", renderOptions: { layout: "follow", contentMode: null } };

  it("finds Humor clips by their mode, and keeps the others where they were", () => {
    expect(matchesClipReviewFilters(humorClip, { mode: "humor" })).toBe(true);
    expect(matchesClipReviewFilters(humorClip, { mode: "follow" })).toBe(false);
    expect(matchesClipReviewFilters(plainClip, { mode: "follow" })).toBe(true);
    expect(matchesClipReviewFilters(plainClip, { mode: "humor" })).toBe(false);
  });
});
