import { describe, expect, it } from "vitest";
import { appendClipBackfill } from "./select";

describe("complementary clip selection", () => {
  it("fills only empty slots, keeps the accepted clips first, and skips overlapping repeats", () => {
    const accepted = [{ rank: 1, startSeconds: 10, endSeconds: 40, title: "El momento aceptado", score: 90 }];
    const additions = [
      { rank: 1, startSeconds: 12, endSeconds: 24, title: "Repetido", score: 98 },
      { rank: 2, startSeconds: 35, endSeconds: 65, title: "La respuesta", score: 88 },
      { rank: 3, startSeconds: 80, endSeconds: 110, title: "El desenlace", score: 84 },
      { rank: 4, startSeconds: 120, endSeconds: 150, title: "Excedente", score: 80 },
    ];

    const result = appendClipBackfill(accepted, additions, 3);

    expect(result.map(({ title, rank }) => [title, rank])).toEqual([
      ["El momento aceptado", 1],
      ["La respuesta", 2],
      ["El desenlace", 3],
    ]);
    expect(accepted).toEqual([{ rank: 1, startSeconds: 10, endSeconds: 40, title: "El momento aceptado", score: 90 }]);
  });

  it("does not replace or reorder a full set", () => {
    const selected = [
      { rank: 1, startSeconds: 10, endSeconds: 40, title: "Primero" },
      { rank: 2, startSeconds: 50, endSeconds: 80, title: "Segundo" },
    ];
    expect(appendClipBackfill(selected, [{ rank: 1, startSeconds: 100, endSeconds: 130, title: "Extra" }], 2)).toBe(selected);
  });
});
