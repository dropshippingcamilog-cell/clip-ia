import { describe, expect, it } from "vitest";
import { buildVideoFilter } from "./render";
import { applyBallTrack } from "./tracking/object-tracking";

const panels = { camera: { x: 1500, y: 20, width: 380, height: 300 }, game: { x: 454, y: 0, width: 1012, height: 1080 } };

describe("streamer layout in the video", () => {
  it("keeps the fixed two-panel layout when nothing moves or switches", () => {
    const graph = buildVideoFilter("kick_streamer", true, null, { expression: "0", cropWidth: 0, height: 0, streamer: panels });
    expect(graph).toContain("split=2[camerasource][gamesource]");
    expect(graph).toContain("crop=w=1012:h=1080:x=454:y=0");
    expect(graph).not.toContain("overlay");
  });

  it("moves the game panel with the action", () => {
    const graph = buildVideoFilter("kick_streamer", true, null, { expression: "0", cropWidth: 0, height: 0, streamer: { ...panels, gameX: "300+(t*10)" } });
    expect(graph).toContain("x='min(max(300+(t*10),0),max(0,iw-ow))'");
  });

  it("fills GTAVI's game panel with a sharp crop and no blurred filler", () => {
    const graph = buildVideoFilter("kick_streamer", true, null, {
      expression: "0",
      cropWidth: 0,
      height: 0,
      streamer: {
        camera: { x: 1400, y: 30, width: 480, height: 320 },
        game: { x: 0, y: 0, width: 1920, height: 1080 },
        cameraShare: 0.33,
        gameFit: true,
      },
    });

    expect(graph).toContain("crop=w=906:h=1080:x=506:y=0");
    expect(graph).toContain("scale=1080:1286:flags=lanczos");
    expect(graph).not.toContain("boxblur");
  });

  it("zooms GTAVI's game panel towards the locked player and sharpens a small webcam", () => {
    const graph = buildVideoFilter("kick_streamer", true, null, {
      expression: "0",
      cropWidth: 0,
      height: 0,
      streamer: {
        camera: { x: 1400, y: 30, width: 480, height: 320 },
        game: { x: 0, y: 0, width: 1920, height: 1080 },
        cameraShare: 0.33,
        gameFit: true,
        gameZoom: { factor: 1.18, anchorY: 0.65 },
        cameraSharpen: true,
      },
    });

    // The zoomed view keeps the same centre as the unzoomed 906 px view and drops the sky above the player.
    expect(graph).toContain("crop=w=766:h=914:x=576:y=166");
    expect(graph).toContain("scale=1080:634:flags=lanczos,unsharp=5:5:0.55:5:5:0.0,setsar=1[camera]");
  });

  it("keeps the default webcam scaler outside GTAVI", () => {
    const graph = buildVideoFilter("kick_streamer", true, null, { expression: "0", cropWidth: 0, height: 0, streamer: panels });
    expect(graph).toContain("scale=1080:768,setsar=1[camera]");
    expect(graph).not.toContain("unsharp");
  });

  it("shows the streamer alone outside the game spans", () => {
    const graph = buildVideoFilter("kick_streamer", true, "captions.ass", { expression: "640", cropWidth: 608, height: 1080, streamer: { ...panels, stackSpans: [{ start: 0, end: 10 }, { start: 20, end: 30 }] } });
    expect(graph).toContain("split=3[fullsource][camerasource][gamesource]");
    expect(graph).toContain("enable='between(t,0.000,10.000)+between(t,20.000,30.000)'");
    expect(graph.endsWith(",ass=captions.ass[v]")).toBe(true);
  });
});

describe("fast plays in the action mode", () => {
  it("lays the wider shot over the action strip during fast plays", () => {
    const graph = buildVideoFilter("motion", true, null, { expression: "500", cropWidth: 608, height: 1080, wide: { expression: "300", cropWidth: 1064, shots: [{ start: 4, end: 7 }] } });
    expect(graph).toContain("[widelayer]");
    expect(graph).toContain("enable='between(t,4.000,7.000)'");
  });

  it("records the moments the ball is out of sight", () => {
    const base = Array.from({ length: 80 }, (_, index) => ({ t: index / 8, cx: 0.5 }));
    // Ball seen from 1 s to 3 s, then lost until the end (10 s).
    const observations = base.map((point) => (point.t >= 1 && point.t <= 3 ? [{ cx: 0.3 + point.t * 0.05, cy: 0.5, width: 0.01, height: 0.01, confidence: 0.8 }] : []));
    const result = applyBallTrack(base, observations, base.map(() => null));
    expect(result.soccerSegments).toBe(1);
    expect(result.lostSpans[0].start).toBeCloseTo(3.4, 1);
    expect(result.lostSpans[0].end).toBeCloseTo(9.875, 2);
    // Right after losing it, the camera keeps the ball's course instead of jumping back to the action track.
    const justAfter = result.path.find((point) => point.t >= 3.25)!;
    expect(justAfter.cx).toBeGreaterThan(0.45);
  });
});

describe("Cámara exterior in the renderer", () => {
  it("uses the speaker crop and can widen the shot without inheriting action framing", () => {
    const graph = buildVideoFilter("exterior", true, null, {
      expression: "500",
      cropWidth: 608,
      height: 1080,
      wide: { expression: "300", cropWidth: 1064, shots: [{ start: 5, end: 11 }] },
    });
    expect(graph).toContain("[widelayer]");
    expect(graph).toContain("enable='between(t,5.000,11.000)'");
    expect(graph).not.toContain("[actionlayer]");
  });
});
