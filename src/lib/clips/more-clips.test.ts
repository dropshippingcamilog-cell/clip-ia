import { describe, expect, it } from "vitest";
import { buildClipInstructions, buildTranscriptOverview, clipRequestSchema, dropRepeatedClips, type TimedSegment } from "@/lib/clips/select";

describe("finding more clips of a video that already has some", () => {
  const existing = [{ start: 100, end: 160, title: "El perro flaco" }, { start: 300, end: 340, title: "La hormiga" }];

  it("drops new clips that repeat an existing moment", () => {
    const selected = [
      { startSeconds: 105, endSeconds: 158 }, // same moment, slightly different cut
      { startSeconds: 150, endSeconds: 210 }, // touches the end of one, mostly new
      { startSeconds: 500, endSeconds: 540 }, // new
      { startSeconds: 290, endSeconds: 330 }, // 30 of its 40 s are an existing clip
    ];
    expect(dropRepeatedClips(selected, existing)).toEqual([{ startSeconds: 150, endSeconds: 210 }, { startSeconds: 500, endSeconds: 540 }]);
    expect(dropRepeatedClips(selected, [])).toHaveLength(4);
  });

  it("tells the AI which moments already have clips, only when there are some", () => {
    const request = clipRequestSchema.parse({});
    expect(buildClipInstructions(request, "es", existing)).toContain("[100-160] El perro flaco; [300-340] La hormiga");
    expect(buildClipInstructions(request, "es")).not.toContain("already have clips");
  });

  it("uses a theme-neutral viral rubric and honors an optional specific theme", () => {
    const automatic = buildClipInstructions(clipRequestSchema.parse({}), "es", [], {
      sourceTitle: "Entrevista sobre viajes.mp4",
      transcriptOverview: "Un resumen repartido por todo el video.",
    });
    expect(automatic).toContain("do not assume a niche or favor any fixed category");
    expect(automatic).toContain("Video title or filename");
    expect(automatic).toContain("Un resumen repartido por todo el video.");
    expect(automatic).toContain("do not narrow the search to a preset topic");

    const focused = buildClipInstructions(clipRequestSchema.parse({ focus: "historias de viajes" }), "es");
    expect(focused).toContain("materially about this theme");
    expect(focused).toContain("historias de viajes");
  });

  it("preserves a compact overview from the beginning to the end of a long transcript", () => {
    const longTranscript: TimedSegment[] = Array.from({ length: 30 }, (_, index) => ({
      start: index * 60,
      end: index * 60 + 15,
      text: `section ${index}: ${"contextual detail ".repeat(30)}`,
    }));
    const overview = buildTranscriptOverview(longTranscript);
    expect(overview.length).toBeLessThanOrEqual(6000);
    expect(overview).toContain("section 0:");
    expect(overview).toContain("section 29:");
    expect(overview).toContain("section 15:");
  });
});
