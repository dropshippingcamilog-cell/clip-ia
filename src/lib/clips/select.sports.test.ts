import { describe, expect, it } from "vitest";
import { buildClipInstructions, clipRequestSchema } from "@/lib/clips/select";

describe("sports clip selection", () => {
  it("keeps Escena movida as a render preference without changing speaker-follow clip selection", () => {
    const normal = clipRequestSchema.parse({ maxClips: 4, duration: "short", layout: "follow" });
    const scene = clipRequestSchema.parse({ maxClips: 4, duration: "short", layout: "follow", busyScene: true });

    expect(scene.busyScene).toBe(true);
    expect(buildClipInstructions(scene, "es")).toBe(buildClipInstructions(normal, "es"));
  });

  it("adapts selection guidance to Cámara exterior without using camera movement as a quality gate", () => {
    const context = { sourceTitle: "MI OPINIÓN SOBRE EL ODIO ENTRE COMUNIDADES", transcriptOverview: "Una conversación sobre comunidades y desacuerdos." };
    const base = { maxClips: 4, duration: "short" as const };
    const exterior = buildClipInstructions({ ...base, layout: "exterior" }, "es", [], context);
    const follow = buildClipInstructions({ ...base, layout: "follow" }, "es", [], context);
    expect(exterior).toContain("For Cámara exterior");
    expect(exterior).toContain("Do not treat those movements or background people as important events by themselves");
    expect(follow).toContain("For speaker-follow framing");
    expect(exterior).not.toBe(follow);
  });

  it("keeps complete challenge interactions eligible in speaker-follow framing", () => {
    const prompt = buildClipInstructions({ maxClips: 8, duration: "auto", layout: "follow" }, "es", [], {
      sourceTitle: "20 participantes vs. un artista",
      transcriptOverview: "Un reto con distintas rondas, bromas, sorpresas y reacciones.",
    });
    expect(prompt).toContain("In challenge, reality and other interactive videos");
    expect(prompt).toContain("speaker-follow is a framing objective, not a requirement that every clip be a monologue");
  });

  it("keeps visual-style modes from changing the content category or adding motion requirements", () => {
    const base = { maxClips: 4, duration: "short" as const };
    expect(buildClipInstructions({ ...base, layout: "crop" }, "es")).toContain("fixed 9:16 crop, the crop is a rendering choice, not a content category");
    expect(buildClipInstructions({ ...base, layout: "blur" }, "es")).toContain("full-frame blur, the blurred side fill is a rendering choice, not a content category");
    expect(buildClipInstructions({ ...base, layout: "follow", autoLayout: true }, "es")).toContain("Automatic framing is chosen separately for each clip during rendering");
  });

  it("for action framing keeps the event outcome central and adapts to the selected target", () => {
    const base = { maxClips: 3, duration: "short" as const, layout: "motion" as const };
    const ball = buildClipInstructions({ ...base, motionTarget: "ball" }, "es");
    const action = buildClipInstructions({ ...base, motionTarget: "action" }, "es");
    expect(ball).toContain("keep the ball action and its outcome");
    expect(action).toContain("complete action or event sequence with its result");
    expect(action).not.toContain("In soccer, keep the ball action");
  });

  it("adds sport-specific story guidance only for action-framing sports videos", () => {
    const base = { maxClips: 3, duration: "short" as const, focus: undefined };
    const sports = buildClipInstructions({ ...base, layout: "motion" }, "es", [], {
      sourceTitle: "Partido de baloncesto",
      transcriptOverview: "NBA: el último triple cambia el marcador y fuerza la prórroga.",
    });
    expect(sports).toContain("context points to baloncesto");
    expect(sports).toContain("decisive play");

    const generalFraming = buildClipInstructions({ ...base, layout: "follow" }, "es", [], {
      sourceTitle: "Partido de baloncesto",
      transcriptOverview: "NBA: el último triple cambia el marcador y fuerza la prórroga.",
    });
    expect(generalFraming).not.toContain("The available video context points to");
  });

  it("keeps motion-mode sports guidance off unrelated topics", () => {
    const prompt = buildClipInstructions({ maxClips: 2, duration: "medium", layout: "motion" }, "es", [], {
      sourceTitle: "Conversación",
      transcriptOverview: "Una persona explica por qué no debe pelearse por los problemas de sus amigos.",
    });
    expect(prompt).not.toContain("The available video context points to");
  });
});

describe("Kick streamer clip selection", () => {
  it("automatically prioritizes substantiated controversy while preserving context", () => {
    const prompt = buildClipInstructions({
      maxClips: 4,
      duration: "short",
      layout: "follow",
      contentMode: "kick_streamer",
    }, "es");

    expect(prompt).toContain("Actively search for genuinely contentious moments");
    expect(prompt).toContain("retain enough of the prompt or preceding claim");
    expect(prompt).toContain("do not present an allegation as established fact");
    expect(prompt).toContain("does not understand what happened on screen");
  });
});
