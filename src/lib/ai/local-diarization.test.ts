import { describe, expect, it } from "vitest";
import { labelWithSpeakers } from "./local-diarization";

describe("labelWithSpeakers", () => {
  const turns = [
    { start: 0, end: 2, speaker: "SPEAKER_01" },
    { start: 2, end: 5, speaker: "SPEAKER_00" },
    { start: 5, end: 6, speaker: "SPEAKER_01" },
  ];

  it("gives each item the speaker covering most of it, numbered by first appearance", () => {
    const words = [
      { start: 0.2, end: 0.6, text: "hola" },
      { start: 1.8, end: 2.6, text: "qué" },
      { start: 5.1, end: 5.4, text: "bien" },
    ];
    expect(labelWithSpeakers(words, turns).map((word) => word.speaker)).toEqual(["speaker_0", "speaker_1", "speaker_0"]);
  });

  it("drops a provider's label when no turn covers the item and keeps zero-length words inside a turn", () => {
    const words = [
      { start: 7, end: 8, text: "fuera", speaker: "speaker_3" },
      { start: 3, end: 3, text: "eh" },
    ];
    const labelled = labelWithSpeakers(words, turns);
    expect(labelled[0].speaker).toBeUndefined();
    expect(labelled[1].speaker).toBe("speaker_0");
  });
});
