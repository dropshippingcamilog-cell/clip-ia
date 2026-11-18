import { describe, expect, it } from "vitest";
import { clipRequestSchema, framingSelectionInstructions, isNormalKickStreamer, kickStreamerClipInstructions } from "./select";
import { parseKickGameVisualReview, parseKickStreamVisualReview } from "@/lib/ai/clip-visual-judge";

describe("perfil GTAVI de Streamer de Kick", () => {
  it("mantiene el prompt Normal idéntico y añade reglas solo al perfil GTAVI", () => {
    expect(kickStreamerClipInstructions()).toBe(kickStreamerClipInstructions("normal"));
    expect(kickStreamerClipInstructions()).not.toContain("GTA VI");
    expect(kickStreamerClipInstructions("gtavi")).toContain("The visual movement scan only points to timestamps");
    expect(kickStreamerClipInstructions("normal")).toContain("first map changing stretches by activity and topic");
    expect(kickStreamerClipInstructions("normal")).toContain("do not impose category quotas");
    expect(kickStreamerClipInstructions("normal")).toContain("Avoid generic labels such as 'the biggest moment'");
    expect(kickStreamerClipInstructions("gtavi")).not.toContain("first map changing stretches by activity and topic");
    expect(kickStreamerClipInstructions("gtavi")).not.toContain("do not impose category quotas");
  });

  it("reconoce solo el perfil Normal y conserva como Normal las solicitudes antiguas", () => {
    expect(isNormalKickStreamer({ contentMode: "kick_streamer", kickStreamerProfile: "normal" })).toBe(true);
    expect(isNormalKickStreamer({ contentMode: "kick_streamer" })).toBe(true);
    expect(isNormalKickStreamer({ contentMode: "kick_streamer", kickStreamerProfile: "gtavi" })).toBe(false);
    expect(isNormalKickStreamer({ contentMode: "general" })).toBe(false);
  });

  it("añade la prioridad de encuadre solo al perfil Normal de Kick", () => {
    const kickNormal = framingSelectionInstructions({ layout: "follow", autoLayout: false, motionTarget: "auto", contentMode: "kick_streamer", kickStreamerProfile: "normal" });
    const gtavi = framingSelectionInstructions({ layout: "follow", autoLayout: false, motionTarget: "auto", contentMode: "kick_streamer", kickStreamerProfile: "gtavi" });
    const otherMode = framingSelectionInstructions({ layout: "follow", autoLayout: false, motionTarget: "auto", contentMode: "music" });
    expect(kickNormal).toContain("During gameplay, preserve the game action");
    expect(gtavi).not.toContain("During gameplay, preserve the game action");
    expect(otherMode).not.toContain("Normal Streamer de Kick");
  });

  it("acepta GTAVI solo cuando el modo de contenido es Streamer de Kick", () => {
    expect(clipRequestSchema.safeParse({ contentMode: "kick_streamer", kickStreamerProfile: "gtavi" }).success).toBe(true);
    expect(clipRequestSchema.safeParse({ contentMode: "general", kickStreamerProfile: "gtavi" }).success).toBe(false);
    expect(clipRequestSchema.safeParse({ contentMode: "general" }).success).toBe(true);
  });

  it("solo conserva candidatos con respuesta visual estructurada", () => {
    const parsed = parseKickGameVisualReview(JSON.stringify({ clips: [
      { number: 1, eligible: true, confidence: 84, eventType: "pursuit", title: "Escapa de la policía", hook: "La persecución termina al cruzar el puente.", reason: "Los fotogramas muestran la persecución y la salida del vehículo de la zona." },
      { number: 2, eligible: false, confidence: 25, eventType: "other", title: "", hook: "", reason: "" },
    ] }));

    expect(parsed).toHaveLength(2);
    expect(parsed?.[0]).toMatchObject({ eligible: true, confidence: 84, eventType: "pursuit" });
    expect(parsed?.[1]).toMatchObject({ eligible: false, confidence: 25 });
    expect(parseKickGameVisualReview("not json")).toBeNull();
  });

  it("valida por separado la revision visual general de Streamer Kick Normal", () => {
    const parsed = parseKickStreamVisualReview(JSON.stringify({ clips: [
      { number: 1, eligible: true, confidence: 80, momentType: "reaction", title: "La reaccion al fallo en la ultima jugada", hook: "La jugada cambia y el streamer reacciona de inmediato.", reason: "Los fotogramas muestran el fallo y la reaccion posterior." },
      { number: 2, eligible: false, confidence: 20, momentType: "other", title: "", hook: "", reason: "" },
    ] }));
    expect(parsed).toHaveLength(2);
    expect(parsed?.[0]).toMatchObject({ eligible: true, confidence: 80, momentType: "reaction" });
    expect(parseKickStreamVisualReview(JSON.stringify({ clips: [{ number: 1, eligible: true, confidence: 90, momentType: "mission", title: "x", hook: "y", reason: "z" }] }))).toBeNull();
  });
});
