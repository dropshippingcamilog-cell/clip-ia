import { describe, expect, it } from "vitest";
import { clipRequestSchema, framingSelectionInstructions, isNormalKickStreamer, kickStreamerClipInstructions } from "./select";
import { defaultImprovements } from "./render-defaults";
import { CAMERA_SHARE, CHARLA_CAMERA_SHARE, GTAVI_CAMERA_SHARE, MAX_CAMERA_SHARE, MIN_CAMERA_SHARE, streamerPanelHeights } from "@/lib/video/tracking/streamer-panels";

describe("perfil «Charla y reacciones» de Streamer de Kick", () => {
  it("tiene sus propias instrucciones y no cambia las de Normal ni GTAVI", () => {
    const charla = kickStreamerClipInstructions("charla");
    expect(charla).toContain("Charla y reacciones");
    expect(charla).toContain("self-contained mini-story");
    expect(charla).not.toBe(kickStreamerClipInstructions("normal"));
    expect(charla).not.toBe(kickStreamerClipInstructions("gtavi"));
    expect(kickStreamerClipInstructions("normal")).not.toContain("Charla y reacciones");
    expect(kickStreamerClipInstructions("gtavi")).not.toContain("Charla y reacciones");
    expect(kickStreamerClipInstructions()).toBe(kickStreamerClipInstructions("normal"));
  });

  it("no cuenta como Normal y da su propia guía de encuadre", () => {
    expect(isNormalKickStreamer({ contentMode: "kick_streamer", kickStreamerProfile: "charla" })).toBe(false);
    const base = { layout: "follow" as const, autoLayout: false, motionTarget: "auto" as const, contentMode: "kick_streamer" as const };
    const charla = framingSelectionInstructions({ ...base, kickStreamerProfile: "charla" });
    expect(charla).toContain("Charla y reacciones");
    expect(charla).not.toContain("During gameplay, preserve the game action");
    expect(framingSelectionInstructions({ ...base, kickStreamerProfile: "normal" })).toContain("During gameplay, preserve the game action");
  });

  it("solo se acepta con Streamer de Kick, seguir al hablante y sin Automático", () => {
    expect(clipRequestSchema.safeParse({ contentMode: "kick_streamer", kickStreamerProfile: "charla" }).success).toBe(true);
    expect(clipRequestSchema.safeParse({ contentMode: "general", kickStreamerProfile: "charla" }).success).toBe(false);
    const auto = clipRequestSchema.safeParse({ contentMode: "kick_streamer", kickStreamerProfile: "charla", autoLayout: true });
    expect(auto.success).toBe(false);
    if (!auto.success) expect(auto.error.issues.some((issue) => issue.message.includes("Charla y reacciones requiere"))).toBe(true);
  });

  it("la cámara de Charla es la más grande y queda dentro de los límites", () => {
    expect(CHARLA_CAMERA_SHARE).toBeGreaterThan(CAMERA_SHARE);
    expect(CAMERA_SHARE).toBeGreaterThan(GTAVI_CAMERA_SHARE);
    expect(CHARLA_CAMERA_SHARE).toBeGreaterThanOrEqual(MIN_CAMERA_SHARE);
    expect(CHARLA_CAMERA_SHARE).toBeLessThanOrEqual(MAX_CAMERA_SHARE);
    const charla = streamerPanelHeights(CHARLA_CAMERA_SHARE);
    const normal = streamerPanelHeights(CAMERA_SHARE);
    expect(charla.camera).toBeGreaterThan(normal.camera);
    expect(charla.game).toBeLessThan(normal.game);
    expect(charla.camera + charla.game).toBe(normal.camera + normal.game);
  });

  it("no cambia las mejoras por defecto de Kick y deja los silencios apagados", () => {
    expect(defaultImprovements("kick_streamer")).toEqual({ streamerLayout: true, fps60: true, captionKeywords: true, smoothCamera: true, coldOpen: true });
    expect(defaultImprovements("kick_streamer", { kickStreamerProfile: "charla" }).tightenPauses).toBeUndefined();
    expect(defaultImprovements("kick_streamer", { kickStreamerProfile: "gtavi" }).tightenPauses).toBeUndefined();
  });
});
