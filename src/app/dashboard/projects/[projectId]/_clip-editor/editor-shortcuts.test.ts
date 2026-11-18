import { describe, expect, it } from "vitest";
import { shortcutFor, type ShortcutEvent } from "./editor-shortcuts";

const key = (name: string, extra: Partial<ShortcutEvent> = {}): ShortcutEvent => ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: { tag: "BODY" }, ...extra });
const open = { canSave: true, playerOpen: true };

describe("los atajos del editor", () => {
  it("Ctrl+S (o Cmd+S) guarda, incluso escribiendo en un campo", () => {
    expect(shortcutFor(key("s", { ctrlKey: true }), open)).toEqual({ type: "save" });
    expect(shortcutFor(key("S", { metaKey: true, target: { tag: "INPUT", type: "text" } }), open)).toEqual({ type: "save" });
  });

  it("si no hay nada que guardar, Ctrl+S no hace nada (y no se pierde otra cosa)", () => {
    expect(shortcutFor(key("s", { ctrlKey: true }), { ...open, canSave: false })).toBeNull();
  });

  it("Espacio reproduce y pausa solo con un video abierto", () => {
    expect(shortcutFor(key(" "), open)).toEqual({ type: "toggle-play" });
    expect(shortcutFor(key(" "), { ...open, playerOpen: false })).toBeNull();
  });

  it("Espacio no se roba a un botón, un enlace, un campo ni el propio video", () => {
    for (const tag of ["BUTTON", "A", "SUMMARY", "INPUT", "TEXTAREA", "SELECT", "VIDEO"]) expect(shortcutFor(key(" ", { target: { tag } }), open)).toBeNull();
  });

  it("las flechas mueven un fotograma, y con Shift un segundo", () => {
    expect(shortcutFor(key("ArrowRight"), open)).toEqual({ type: "step", delta: 0.04 });
    expect(shortcutFor(key("ArrowLeft"), open)).toEqual({ type: "step", delta: -0.04 });
    expect(shortcutFor(key("ArrowRight", { shiftKey: true }), open)).toEqual({ type: "step", delta: 1 });
  });

  it("las flechas no se usan al escribir, en un deslizador, en una pestaña ni en el video", () => {
    expect(shortcutFor(key("ArrowLeft", { target: { tag: "INPUT", type: "number" } }), open)).toBeNull();
    expect(shortcutFor(key("ArrowLeft", { target: { tag: "TEXTAREA" } }), open)).toBeNull();
    expect(shortcutFor(key("ArrowLeft", { target: { tag: "INPUT", type: "range" } }), open)).toBeNull();
    expect(shortcutFor(key("ArrowLeft", { target: { tag: "BUTTON", role: "tab" } }), open)).toBeNull();
    expect(shortcutFor(key("ArrowLeft", { target: { tag: "VIDEO" } }), open)).toBeNull();
    expect(shortcutFor(key("ArrowLeft", { target: { tag: "DIV", editable: true } }), open)).toBeNull();
  });

  it("con Ctrl o Alt las flechas y el espacio quedan para el navegador, y Ctrl+Z para el historial", () => {
    expect(shortcutFor(key("ArrowLeft", { ctrlKey: true }), open)).toBeNull();
    expect(shortcutFor(key("ArrowLeft", { altKey: true }), open)).toBeNull();
    expect(shortcutFor(key("z", { ctrlKey: true }), open)).toBeNull();
  });
});
