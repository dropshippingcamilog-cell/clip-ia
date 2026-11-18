import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SearchModeSelector } from "./search-mode-selector";

const callbacks = {
  layout: "follow" as const,
  motionTarget: "auto" as const,
  busyScene: false,
  onLayoutChange: () => undefined,
  onContentModeChange: () => undefined,
  onMotionTargetChange: () => undefined,
  onBusySceneChange: () => undefined,
};

describe("selector con el modo Humor", () => {
  it("ofrece Humor junto a los otros modos", () => {
    const html = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="general" />);
    expect(html).toContain('<option value="humor">Humor</option>');
    // The other modes are still there, in the same order.
    const order = ["follow", "exterior", "motion", "crop", "blur", "kick_streamer", "music", "hook", "humor"].map((value) => html.indexOf(`<option value="${value}"`));
    expect(order.every((position) => position > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("explica el modo al elegirlo y mantiene el seguimiento de hablantes", () => {
    const html = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="humor" />);
    expect(html).toContain('<option value="humor" selected="">Humor</option>');
    expect(html).toContain("texto de meme");
    expect(html).toContain("Escena movida");
  });

  it("no muestra la nota de Humor en los otros modos", () => {
    for (const contentMode of ["general", "music", "hook"] as const) {
      expect(renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode={contentMode} />)).not.toContain("texto de meme");
    }
  });
});
