import { describe, expect, it } from "vitest";
import { enoughFramesRead, readRawFrames } from "./frames";

async function* chunks(parts: number[][]) {
  for (const part of parts) yield Buffer.from(part);
}
const collect = async (stream: AsyncIterable<Buffer>, frameBytes: number) => {
  const incomplete = { bytes: 0 };
  const frames: number[][] = [];
  for await (const frame of readRawFrames(stream, frameBytes, incomplete)) frames.push([...frame]);
  return { frames, incomplete: incomplete.bytes };
};

describe("lectura de cuadros crudos", () => {
  it("junta los trozos y entrega un cuadro completo cada vez", async () => {
    const result = await collect(chunks([[1, 2], [3, 4, 5, 6], [7, 8]]), 4);
    expect(result.frames).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
    expect(result.incomplete).toBe(0);
  });

  it("un último cuadro cortado no hace fallar la lectura: se anota cuánto llegó", async () => {
    const result = await collect(chunks([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10]]), 4);
    expect(result.frames).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
    expect(result.incomplete).toBe(2);
  });

  it("sin datos no entrega nada", async () => {
    expect(await collect(chunks([]), 4)).toEqual({ frames: [], incomplete: 0 });
  });
});

describe("cuántos cuadros bastan cuando la lectura termina antes", () => {
  it("el análisis sirve si se leyó al menos el 85 % de lo esperado", () => {
    expect(enoughFramesRead(85, 100)).toBe(true);
    expect(enoughFramesRead(100, 100)).toBe(true);
    expect(enoughFramesRead(84, 100)).toBe(false);
    expect(enoughFramesRead(0, 100)).toBe(false);
    expect(enoughFramesRead(1, 1)).toBe(true);
  });
});
