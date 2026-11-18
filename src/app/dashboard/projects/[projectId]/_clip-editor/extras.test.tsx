import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RenderExtrasPanel, savedExtras } from "./extras";

const panel = (layout: "follow" | "exterior" | "crop", captions: boolean, extras = savedExtras(null)) =>
  renderToStaticMarkup(<RenderExtrasPanel extras={extras} onChange={() => {}} layout={layout} hasTeaser={false} captions={captions} disabled={false} />);

describe("framing safety options in the editor", () => {
  it("start switched off and are restored only when exactly true", () => {
    const off = savedExtras(null);
    expect([off.edgeSafety, off.smoothJumps, off.captionAvoidance]).toEqual([false, false, false]);
    const on = savedExtras({ edgeSafety: true, smoothJumps: true, captionAvoidance: true });
    expect([on.edgeSafety, on.smoothJumps, on.captionAvoidance]).toEqual([true, true, true]);
    expect(savedExtras({ edgeSafety: "yes" }).edgeSafety).toBe(false);
  });

  it("defaults speaker follow to one person while retaining explicit split choices", () => {
    expect(savedExtras(null).splitMode).toBe("never");
    expect(savedExtras({ splitMode: "auto" }).splitMode).toBe("auto");
    expect(savedExtras({ splitMode: "always" }).splitMode).toBe("always");
  });

  it("follow shows the three options when captions are on", () => {
    const html = panel("follow", true);
    expect(html).toContain("Rostro seguro");
    expect(html).toContain("Saltos suaves");
    expect(html).toContain("Subtítulos esquivan");
  });

  it("the caption option needs captions, and the camera options need the follow layout", () => {
    const noCaptions = panel("follow", false);
    expect(noCaptions).toContain("Rostro seguro");
    expect(noCaptions).not.toContain("Subtítulos esquivan");
    const other = panel("crop", true);
    expect(other).not.toContain("Rostro seguro");
    expect(other).not.toContain("Saltos suaves");
    expect(other).not.toContain("Subtítulos esquivan");
  });

  it("shows a switched-on option as checked", () => {
    expect(panel("follow", true, savedExtras({ smoothJumps: true }))).toContain("1 activa");
  });
});
