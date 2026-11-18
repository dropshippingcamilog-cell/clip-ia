import { describe, expect, it } from "vitest";
import { availableTabs, resolveTab, tabForHash, type TabContext } from "./editor-tabs";

const base: TabContext = { hasVideo: true, humorMode: false, manualMode: false, kingLeagueMode: false, followLayout: true };

describe("las pestañas del editor", () => {
  it("un clip normal tiene recorte, encuadre, subtítulos, adelanto y mejoras", () => {
    expect(availableTabs(base)).toEqual(["trim", "frame", "captions", "hook", "viral", "extras"]);
  });

  it("Humor cambia el adelanto por el texto del meme", () => {
    expect(availableTabs({ ...base, humorMode: true })).toEqual(["trim", "frame", "meme", "captions", "viral", "extras"]);
  });

  it("el texto del meme solo está con «Seguir al hablante» y sin edición manual", () => {
    expect(availableTabs({ ...base, humorMode: true, followLayout: false })).not.toContain("meme");
    expect(availableTabs({ ...base, humorMode: true, manualMode: true })).not.toContain("meme");
  });

  it("en edición manual no hay mejoras, pero sí adelanto", () => {
    expect(availableTabs({ ...base, manualMode: true })).toEqual(["trim", "frame", "captions", "hook", "viral"]);
  });

  it("King League no tiene mejoras opcionales", () => {
    expect(availableTabs({ ...base, kingLeagueMode: true })).not.toContain("extras");
  });

  it("sin video solo quedan encuadre y subtítulos", () => {
    expect(availableTabs({ ...base, hasVideo: false })).toEqual(["frame", "captions"]);
  });

  it("si la pestaña pedida ya no existe, abre la primera", () => {
    expect(resolveTab("meme", ["trim", "frame"])).toBe("trim");
    expect(resolveTab("frame", ["trim", "frame"])).toBe("frame");
  });

  it("un enlace con # abre su pestaña", () => {
    expect(tabForHash("#editor-hook")).toBe("hook");
    expect(tabForHash("editor-camera")).toBe("frame");
    expect(tabForHash("#editor-preview")).toBeNull();
    expect(tabForHash("")).toBeNull();
  });
});
