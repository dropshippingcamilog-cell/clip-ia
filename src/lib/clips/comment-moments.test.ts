import { describe, expect, it } from "vitest";
import { commentMoments, commentMomentsIn, formatCommentMoments } from "./comment-moments";

describe("momentos citados en los comentarios", () => {
  it("lee minutos y horas, agrupa menciones cercanas y ordena por menciones y me gusta", () => {
    const moments = commentMoments([
      { text: "3:45 jajaja no puede ser", like_count: 120 },
      { text: "el 3:50 me mató", like_count: 5 },
      { text: "1:02:10 lo mejor del video", like_count: 900 },
      { text: "nada que ver", like_count: 3000 },
    ], 4000);
    expect(moments).toHaveLength(2);
    expect(moments.map((moment) => moment.seconds).sort((a, b) => a - b)).toEqual([228, 3730]);
    const first = moments.find((moment) => moment.seconds === 228)!;
    expect(first.mentions).toBe(2);
    expect(first.sample).toContain("3:45");
  });

  it("ignora minutos imposibles o fuera del vídeo y menciones repetidas en un mismo comentario", () => {
    expect(commentMoments([{ text: "12:75 y 99:10" }], 600)).toEqual([]);
    expect(commentMoments([{ text: "2:00 2:00 2:00" }], 600)[0].mentions).toBe(1);
  });

  it("encuentra los momentos de un clip y los escribe para la búsqueda", () => {
    const moments = [{ seconds: 228, mentions: 2, likes: 125, sample: "3:45 jajaja" }];
    expect(commentMomentsIn(moments, { start: 220, end: 260 })).toHaveLength(1);
    expect(commentMomentsIn(moments, { start: 300, end: 340 })).toHaveLength(0);
    expect(formatCommentMoments(moments)).toContain("[228s] mentions=2");
    expect(formatCommentMoments([])).toBe("");
  });
});
