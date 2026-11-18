import { describe, expect, it } from "vitest";
import { DEFAULT_MANUAL_EDIT, manualEditSchema, streamerCameraSegments, usesAdvancedStreamer, validateManualEditRange, type ManualEditSettings } from "./manual-edit";
import { activeCameraSegment, addCameraChange, addScene, manualZoomAt, removeCameraChange, removeScene, setCameraBox, setCameraShare, setPointZoom, setSceneCenter } from "./streamer-edit";

const camera = { cx: 0.84, cy: 0.2, height: 0.36 };
const edit = (rest: Partial<ManualEditSettings> = {}): ManualEditSettings => ({ ...DEFAULT_MANUAL_EDIT, streamer: { camera }, ...rest });
const ok = (result: { edit: ManualEditSettings; problem?: string }) => {
  expect(result.problem).toBeUndefined();
  return result.edit;
};

describe("webcam changes of place", () => {
  it("splits the stretch at the chosen second, with the same box in both for now", () => {
    const next = ok(addCameraChange(edit(), 20, 8));
    expect(next.streamer?.cameraShots).toEqual([{ start: 8, end: 20, ...camera }]);
    expect(streamerCameraSegments(next.streamer!, 20).map((segment) => [segment.start, segment.end])).toEqual([[0, 8], [8, 20]]);
  });

  it("splits an inner stretch and keeps the order", () => {
    let next = ok(addCameraChange(edit(), 20, 12));
    next = ok(addCameraChange(next, 20, 6));
    expect(streamerCameraSegments(next.streamer!, 20).map((segment) => [segment.start, segment.end])).toEqual([[0, 6], [6, 12], [12, 20]]);
  });

  it("refuses a change too close to the start, the end or another change", () => {
    const withChange = ok(addCameraChange(edit(), 20, 10));
    for (const time of [0.2, 19.8, 10.2, 9.8]) expect(addCameraChange(withChange, 20, time).problem).toMatch(/demasiado cerca/);
    expect(addCameraChange(edit({ streamer: undefined }), 20, 8).problem).toMatch(/Activa primero/);
  });

  it("moves the webcam of one stretch without touching the others", () => {
    let next = ok(addCameraChange(edit(), 20, 8));
    next = ok(setCameraBox(next, 20, 1, { cx: 0.15, cy: 0.8 }));
    expect(next.streamer?.camera).toEqual(camera);
    expect(next.streamer?.cameraShots).toEqual([{ start: 8, end: 20, cx: 0.15, cy: 0.8, height: 0.36 }]);
    next = ok(setCameraBox(next, 20, 0, { height: 0.5 }));
    expect(next.streamer?.camera).toEqual({ ...camera, height: 0.5 });
    expect(next.streamer?.cameraShots?.[0].cx).toBe(0.15);
  });

  it("resizes only the stretch asked for", () => {
    const next = ok(setCameraBox(ok(addCameraChange(edit(), 20, 8)), 20, 1, { height: 0.2 }));
    expect(next.streamer?.camera.height).toBe(0.36);
    expect(next.streamer?.cameraShots?.[0].height).toBe(0.2);
  });

  it("removing a change lets the stretch before it go on, and with none left the edit is back to one box", () => {
    const two = ok(addCameraChange(ok(addCameraChange(edit(), 20, 6)), 20, 12));
    const merged = ok(removeCameraChange(two, 20, 1));
    expect(streamerCameraSegments(merged.streamer!, 20).map((segment) => [segment.start, segment.end])).toEqual([[0, 12], [12, 20]]);
    const single = ok(removeCameraChange(merged, 20, 1));
    expect(single.streamer?.cameraShots).toBeUndefined();
    expect(usesAdvancedStreamer(single)).toBe(false);
    expect(removeCameraChange(single, 20, 1).problem).toMatch(/no existe/);
    expect(removeCameraChange(single, 20, 0).problem).toMatch(/no existe/);
  });

  it("finds the stretch that holds a moment", () => {
    const next = ok(addCameraChange(edit(), 20, 8));
    expect(activeCameraSegment(next.streamer!, 20, 3)).toBe(0);
    expect(activeCameraSegment(next.streamer!, 20, 8)).toBe(1);
    expect(activeCameraSegment(next.streamer!, 20, 20)).toBe(1);
  });

  it("makes edits the server accepts", () => {
    const next = ok(setCameraBox(ok(addCameraChange(edit(), 20, 8)), 20, 1, { cx: 0.15, cy: 0.8 }));
    expect(manualEditSchema.safeParse(next).success).toBe(true);
    expect(validateManualEditRange(next, 20)).toBeNull();
  });

  it("does not modify the edit it was given", () => {
    const original = edit();
    addCameraChange(original, 20, 8);
    expect(original.streamer?.cameraShots).toBeUndefined();
  });
});

describe("full-frame scenes", () => {
  it("adds a scene inside the clip, keeping them in time order", () => {
    let next = ok(addScene(edit(), 20, { start: 12, end: 15, mode: "game" }));
    next = ok(addScene(next, 20, { start: 3, end: 6, mode: "camera" }));
    expect(next.streamer?.scenes?.map((scene) => [scene.start, scene.end, scene.mode])).toEqual([[3, 6, "camera"], [12, 15, "game"]]);
  });

  it("clips a scene that goes past the end, and refuses one too short or overlapping another", () => {
    expect(ok(addScene(edit(), 20, { start: 18, end: 30, mode: "game" })).streamer?.scenes?.[0].end).toBe(20);
    expect(addScene(edit(), 20, { start: 5, end: 5.2, mode: "game" }).problem).toMatch(/medio segundo/);
    const one = ok(addScene(edit(), 20, { start: 5, end: 9, mode: "game" }));
    expect(addScene(one, 20, { start: 8, end: 12, mode: "camera" }).problem).toMatch(/se superpone/);
    expect(ok(addScene(one, 20, { start: 9, end: 12, mode: "camera" })).streamer?.scenes).toHaveLength(2);
  });

  it("removes a scene and, with none left, no trace of them", () => {
    const one = ok(addScene(edit(), 20, { start: 5, end: 9, mode: "game" }));
    const none = ok(removeScene(one, 0));
    expect(none.streamer?.scenes).toBeUndefined();
    expect(usesAdvancedStreamer(none)).toBe(false);
    expect(removeScene(none, 0).problem).toMatch(/no existe/);
  });

  it("sets where a full-camera scene is centred, and only for those", () => {
    const next = ok(addScene(ok(addScene(edit(), 20, { start: 3, end: 6, mode: "camera" })), 20, { start: 8, end: 10, mode: "game" }));
    expect(ok(setSceneCenter(next, 0, { cx: 0.5, cy: 0.4 })).streamer?.scenes?.[0]).toMatchObject({ cx: 0.5, cy: 0.4 });
    expect(setSceneCenter(next, 1, { cx: 0.5, cy: 0.4 }).problem).toMatch(/Solo las escenas de cámara/);
  });
});

describe("the webcam share", () => {
  it("is saved when it is not the default, kept within the limits, and leaves no trace at the default", () => {
    expect(setCameraShare(edit(), 0.3).streamer?.share).toBe(0.3);
    expect(setCameraShare(edit(), 0.1).streamer?.share).toBe(0.25);
    expect(setCameraShare(edit(), 0.9).streamer?.share).toBe(0.55);
    const back = setCameraShare(setCameraShare(edit(), 0.3), 0.4);
    expect("share" in back.streamer!).toBe(false);
    expect(usesAdvancedStreamer(back)).toBe(false);
  });

  it("does nothing without the streamer layout", () => {
    expect(setCameraShare(DEFAULT_MANUAL_EDIT, 0.3)).toBe(DEFAULT_MANUAL_EDIT);
  });
});

describe("zoom at a moment", () => {
  const points = [{ t: 0, cx: 0.3, cy: 0.5 }, { t: 10, cx: 0.7, cy: 0.5, zoom: 1.8 }];

  it("falls back to the general zoom where a point has none, and eases between points", () => {
    expect(manualZoomAt([], 1.3, 5)).toBe(1.3);
    expect(manualZoomAt(points, 1.2, 0)).toBe(1.2);
    expect(manualZoomAt(points, 1.2, 10)).toBe(1.8);
    expect(manualZoomAt(points, 1.2, 15)).toBe(1.8);
    expect(manualZoomAt(points, 1.2, 5)).toBeCloseTo(1.5, 6);
    expect(manualZoomAt(points, 1.2, 2.5)).toBeLessThan(manualZoomAt(points, 1.2, 7.5));
  });

  it("gives the point at that moment its zoom, or makes a point there", () => {
    const base = edit({ keyframes: points });
    expect(setPointZoom(base, 10.05, 1.5, { cx: 0.5, cy: 0.5 })?.keyframes[1]).toMatchObject({ t: 10, zoom: 1.5 });
    const created = setPointZoom(base, 4, 1.6, { cx: 0.45, cy: 0.5 })!;
    expect(created.keyframes.map((point) => [point.t, point.zoom])).toEqual([[0, undefined], [4, 1.6], [10, 1.8]]);
    expect(created.keyframes[1]).toMatchObject({ cx: 0.45, cy: 0.5 });
  });

  it("takes a point's own zoom away so the general zoom applies again, and makes no point for that", () => {
    const base = edit({ keyframes: points });
    const cleared = setPointZoom(base, 10, undefined, { cx: 0.5, cy: 0.5 })!;
    expect("zoom" in cleared.keyframes[1]).toBe(false);
    expect(usesAdvancedStreamer(cleared)).toBe(false);
    expect(setPointZoom(base, 4, undefined, { cx: 0.5, cy: 0.5 })).toBe(base);
  });

  it("keeps the zoom within 1 and 2, and refuses a new point past the limit", () => {
    const base = edit({ keyframes: points });
    expect(setPointZoom(base, 0, 5, { cx: 0.5, cy: 0.5 })?.keyframes[0].zoom).toBe(2);
    expect(setPointZoom(base, 0, 0.2, { cx: 0.5, cy: 0.5 })?.keyframes[0].zoom).toBe(1);
    const full = edit({ keyframes: Array.from({ length: 240 }, (_, index) => ({ t: index * 0.1, cx: 0.5, cy: 0.5 })) });
    expect(setPointZoom(full, 30, 1.5, { cx: 0.5, cy: 0.5 })).toBeNull();
  });
});
