import { describe, expect, it } from "vitest";
import { clipDurationPreset } from "./select";

describe("Movie Story duration", () => {
  const base = { duration: "auto" as const, layout: "follow" as const, focus: undefined };

  it("uses two-to-five-minute narrated parts only for Movie Story", () => {
    expect(clipDurationPreset({ ...base, contentMode: "movie_story" })).toMatchObject({ min: 120, max: 330 });
    expect(clipDurationPreset({ ...base, contentMode: "movie_highlights" })).toMatchObject({ min: 15, max: 60 });
    expect(clipDurationPreset({ ...base, contentMode: "general" })).toMatchObject({ min: 30, max: 90 });
  });
});
