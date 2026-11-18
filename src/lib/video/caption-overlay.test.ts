import { describe, expect, it } from "vitest";
import { captionFrameSignal, summarizeEmbeddedCaptionSignals, type CaptionFrameSignal } from "./caption-overlay";

function frameWithSubtitle(line = 0) {
  const frame = new Uint8Array(320 * 240 * 3);
  for (let glyph = 0; glyph < 7; glyph += 1) {
    const x = 84 + glyph * 8 + (line % 3);
    const width = 3 + ((glyph + line) % 2);
    for (let y = 190; y < 198; y += 1) for (let column = x; column < x + width; column += 1) {
      const offset = (y * 320 + column) * 3;
      frame[offset] = 255; frame[offset + 1] = 255; frame[offset + 2] = 255;
    }
  }
  return frame;
}

describe("embedded subtitle evidence", () => {
  it("recognizes aligned, outlined glyph-like shapes in the lower subtitle band", () => {
    expect(captionFrameSignal(frameWithSubtitle(), 1920, 1080)).not.toBeNull();
    expect(captionFrameSignal(new Uint8Array(320 * 240 * 3), 1920, 1080)).toBeNull();
  });

  it("requires changing subtitle-like content at a stable baseline before reporting confidence", () => {
    const changing = Array.from({ length: 20 }, (_, index) => ({ baseline: 0.93, signature: `phrase-${index % 4}` } satisfies CaptionFrameSignal));
    const staticText = Array.from({ length: 20 }, () => ({ baseline: 0.93, signature: "static-lower-third" } satisfies CaptionFrameSignal));
    expect(summarizeEmbeddedCaptionSignals(changing).confidence).toBeGreaterThanOrEqual(0.72);
    expect(summarizeEmbeddedCaptionSignals(staticText).confidence).toBe(0);
  });

  it("keeps captions when the evidence is sparse or vertically inconsistent", () => {
    const sparse = Array.from({ length: 20 }, (_, index) => index < 4 ? ({ baseline: 0.93, signature: `phrase-${index}` }) : null);
    const unstable = Array.from({ length: 20 }, (_, index) => ({ baseline: index % 2 ? 0.82 : 0.95, signature: `phrase-${index % 4}` }));
    expect(summarizeEmbeddedCaptionSignals(sparse).confidence).toBe(0);
    expect(summarizeEmbeddedCaptionSignals(unstable).confidence).toBe(0);
  });
});
