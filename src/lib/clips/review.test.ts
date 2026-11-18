import { describe, expect, it } from "vitest";
import { clipReviewSchema, matchesClipReviewFilters, projectTagsSchema } from "./review";

describe("clip review workflow", () => {
  const clip = { title: "Finanzas para empezar", renderState: "completed", reviewStatus: "approved", renderOptions: { layout: "follow", contentMode: null } };

  it("accepts only explicit review states", () => {
    expect(clipReviewSchema.safeParse({ status: "approved" }).success).toBe(true);
    expect(clipReviewSchema.safeParse({ status: "deleted" }).success).toBe(false);
    expect(clipReviewSchema.safeParse({ status: "pending", extra: true }).success).toBe(false);
  });

  it("filters clips by title, review status, mode and render state without changing the list", () => {
    expect(matchesClipReviewFilters(clip, { query: "finanzas", review: "approved", mode: "follow", render: "completed" })).toBe(true);
    expect(matchesClipReviewFilters(clip, { review: "discarded" })).toBe(false);
    expect(matchesClipReviewFilters(clip, { mode: "music" })).toBe(false);
  });

  it("normalizes project tags and removes duplicates", () => {
    expect(projectTagsSchema.parse([" #Futbol ", "Futbol", "Podcast"])).toEqual(["Futbol", "Podcast"]);
  });
});
