import { describe, expect, it } from "vitest";
import { cameraPathFromTracking, manualKeyframesFromPath, renderedPathMatches, type CameraPathPoint, type RenderedCameraPath } from "./camera-path";

const centerAt = (keyframes: Array<{ t: number; cx: number; linear?: boolean }>, time: number) => {
  const after = keyframes.findIndex((point) => point.t >= time);
  if (after <= 0) return keyframes[Math.max(0, after)].cx;
  const from = keyframes[after - 1];
  const to = keyframes[after];
  const progress = (time - from.t) / Math.max(0.001, to.t - from.t);
  const eased = to.linear ? progress : progress * progress * (3 - 2 * progress);
  return from.cx + (to.cx - from.cx) * eased;
};

describe("rendered camera path", () => {
  it("converts tracked crop keys to centre fractions and keeps straight moves", () => {
    const { points, splits } = cameraPathFromTracking({ keys: [{ t: 0, x: 0 }, { t: 2, x: 1312, linear: true }], sourceWidth: 1920, cropWidth: 608, split: null });
    expect(points).toEqual([{ t: 0, center: 0.1583 }, { t: 2, center: 0.8417, linear: true }]);
    expect(splits).toEqual([]);
  });

  it("keeps every point of a path that fits", () => {
    const points: CameraPathPoint[] = [{ t: 0, center: 0.3 }, { t: 1, center: 0.4, linear: true }, { t: 2, center: 0.6 }];
    expect(manualKeyframesFromPath(points, 2)).toEqual([{ t: 0, cx: 0.3, cy: 0.5 }, { t: 1, cx: 0.4, cy: 0.5, linear: true }, { t: 2, cx: 0.6, cy: 0.5 }]);
  });

  it("simplifies a long path without turning shot changes into pans", () => {
    // 60 s at 10 points per second with a slow drift and a hard cut every 6 s.
    const points: CameraPathPoint[] = [];
    for (let index = 0; index <= 600; index += 1) {
      const t = index / 10;
      const shot = Math.floor(t / 6);
      points.push({ t, center: (shot % 2 ? 0.7 : 0.3) + 0.05 * Math.sin(t / 2), linear: true });
    }
    const keyframes = manualKeyframesFromPath(points, 60, 200);
    expect(keyframes.length).toBeLessThanOrEqual(200);
    // Right after each cut the camera is already at the new shot, as in the render.
    for (let cut = 6; cut < 60; cut += 6) {
      const expected = points.find((point) => point.t >= cut + 0.05)!.center;
      expect(Math.abs(centerAt(keyframes, cut + 0.05) - expected)).toBeLessThan(0.03);
    }
    // Everywhere else it stays within a few tenths of a percent of the original.
    const worst = Math.max(...points.map((point) => Math.abs(centerAt(keyframes, point.t) - point.center)));
    expect(worst).toBeLessThan(0.03);
  });

  it("only matches the clip range and framing it was rendered for", () => {
    const path: RenderedCameraPath = { start: 10, end: 40, layout: "motion", motionTarget: "ball", points: [{ t: 0, center: 0.5 }], cuts: 0 };
    expect(renderedPathMatches(path, { start: 10, end: 40, layout: "motion", motionTarget: "ball" })).toBe(true);
    expect(renderedPathMatches(path, { start: 10, end: 41, layout: "motion", motionTarget: "ball" })).toBe(false);
    expect(renderedPathMatches(path, { start: 10, end: 40, layout: "follow" })).toBe(false);
    expect(renderedPathMatches(path, { start: 10, end: 40, layout: "motion", motionTarget: "auto" })).toBe(false);
    expect(renderedPathMatches(undefined, { start: 10, end: 40, layout: "motion" })).toBe(false);
  });

  it("keeps a Cámara exterior route distinct for the manual editor", () => {
    const path: RenderedCameraPath = { start: 0, end: 20, layout: "exterior", points: [{ t: 0, center: 0.5 }], cuts: 0 };
    expect(renderedPathMatches(path, { start: 0, end: 20, layout: "exterior" })).toBe(true);
    expect(renderedPathMatches(path, { start: 0, end: 20, layout: "follow" })).toBe(false);
  });
});

describe("streamer layout in the manual editor", async () => {
  const { cameraPathFromStreamerPanels } = await import("./camera-path");
  const { streamerCameraWindow, validateManualEditRange, DEFAULT_STREAMER_CAMERA } = await import("./manual-edit");
  const { buildVideoFilter } = await import("@/lib/video/render");

  it("turns the automatic panels into the webcam box and the game position", () => {
    const path = cameraPathFromStreamerPanels({ camera: { x: 1400, y: 40, width: 480, height: 342 }, game: { x: 300, y: 0, width: 1012, height: 1080 } }, 1920, 1080);
    expect(path.streamer.camera).toEqual({ cx: 0.8542, cy: 0.1954, height: 0.3167 });
    expect(path.points).toEqual([{ t: 0, center: 0.4198 }]);
  });

  it("keeps the actual moving GTAVI game crop in the manual editor path", () => {
    const path = cameraPathFromStreamerPanels({
      camera: { x: 32, y: 88, width: 470, height: 276 },
      game: { x: 506, y: 0, width: 906, height: 1080 },
      gameKeys: [{ t: 0, x: 506, linear: true }, { t: 4, x: 700, linear: true }],
    }, 1920, 1080);

    expect(path.points).toEqual([{ t: 0, center: 0.4995, linear: true }, { t: 4, center: 0.6005, linear: true }]);
  });

  it("keeps the webcam box inside the picture with the top panel's shape", () => {
    const box = streamerCameraWindow({ cx: 0.98, cy: 0.02, height: 0.3 }, 16 / 9);
    expect(box.left + box.width).toBeCloseTo(1, 6);
    expect(box.top).toBe(0);
    expect((box.width * 16 / 9) / box.height).toBeCloseTo(1080 / 768, 3);
  });

  it("only allows the streamer layout in portrait without split screens", () => {
    const base = { format: "portrait" as const, zoom: 1, keyframes: [], splitShots: [], streamer: { camera: DEFAULT_STREAMER_CAMERA } };
    expect(validateManualEditRange(base, 10)).toBeNull();
    expect(validateManualEditRange({ ...base, format: "square" }, 10)).toMatch(/vertical/);
    expect(validateManualEditRange({ ...base, splitShots: [{ start: 1, end: 2, top: { cx: 0.3, cy: 0.5 }, bottom: { cx: 0.7, cy: 0.5 } }] }, 10)).toMatch(/divisiones/);
  });

  it("renders the webcam on top and the game below", () => {
    const graph = buildVideoFilter("kick_streamer", true, null, null, 6, { format: "portrait", zoom: 1, keyframes: [{ t: 0, cx: 0.4, cy: 0.5 }], splitShots: [], streamer: { camera: DEFAULT_STREAMER_CAMERA } }, 30);
    expect(graph).toContain("scale=1080:768");
    expect(graph).toContain("scale=1080:1152");
    expect(graph).toContain("vstack=inputs=2");
  });
});

describe("points at the end of the clip", () => {
  it("never land past the clip's end after rounding", async () => {
    const { manualKeyframesFromPath } = await import("./camera-path");
    const { validateManualEditRange } = await import("./manual-edit");
    const duration = 1253.754 - 1177.841;
    const keyframes = manualKeyframesFromPath([{ t: 0, center: 0.4 }], duration);
    expect(keyframes.at(-1)!.t).toBeLessThanOrEqual(duration);
    expect(validateManualEditRange({ format: "portrait", zoom: 1, keyframes, splitShots: [] }, duration)).toBeNull();
  });
});
