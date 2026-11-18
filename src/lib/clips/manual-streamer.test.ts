import { describe, expect, it } from "vitest";
import {
  DEFAULT_MANUAL_EDIT,
  manualEditSchema,
  STREAMER_CAMERA_ASPECT,
  STREAMER_GAME_ASPECT,
  streamerCameraAspect,
  streamerCameraAt,
  streamerCameraSegments,
  streamerCameraWindow,
  streamerGameAspect,
  streamerShareOf,
  streamerStackSpans,
  usesAdvancedStreamer,
  validateManualEditRange,
  type ManualEditSettings,
  type ManualStreamer,
} from "./manual-edit";
import { CAMERA_PANEL_HEIGHT, GAME_PANEL_HEIGHT, streamerPanelHeights } from "@/lib/video/tracking/streamer-panels";

const camera = { cx: 0.84, cy: 0.2, height: 0.36 };
const streamerEdit = (streamer: Partial<ManualStreamer> = {}, rest: Partial<ManualEditSettings> = {}): ManualEditSettings => ({ ...DEFAULT_MANUAL_EDIT, streamer: { camera, ...streamer }, ...rest });

describe("the streamer edit data", () => {
  it("still accepts what was saved before these options existed", () => {
    const saved = { format: "portrait", zoom: 1.2, keyframes: [{ t: 0, cx: 0.4, cy: 0.5 }, { t: 5, cx: 0.5, cy: 0.5, linear: true }], splitShots: [], streamer: { camera } };
    expect(manualEditSchema.safeParse(saved).success).toBe(true);
  });

  it("accepts a share, other webcam positions, scenes and a zoom at a point", () => {
    const edit = {
      format: "portrait",
      zoom: 1,
      keyframes: [{ t: 0, cx: 0.4, cy: 0.5, zoom: 1.6 }],
      splitShots: [],
      streamer: {
        camera,
        share: 0.3,
        cameraShots: [{ start: 4, end: 9, cx: 0.15, cy: 0.8, height: 0.3 }],
        scenes: [{ start: 10, end: 14, mode: "camera", cx: 0.5, cy: 0.4 }, { start: 15, end: 18, mode: "game" }],
      },
    };
    expect(manualEditSchema.safeParse(edit).success).toBe(true);
  });

  it("refuses values outside the limits", () => {
    const base = { format: "portrait", zoom: 1, keyframes: [], splitShots: [] };
    expect(manualEditSchema.safeParse({ ...base, streamer: { camera, share: 0.1 } }).success).toBe(false);
    expect(manualEditSchema.safeParse({ ...base, streamer: { camera, share: 0.8 } }).success).toBe(false);
    expect(manualEditSchema.safeParse({ ...base, keyframes: [{ t: 0, cx: 0.5, cy: 0.5, zoom: 3 }], streamer: { camera } }).success).toBe(false);
    expect(manualEditSchema.safeParse({ ...base, streamer: { camera, scenes: [{ start: 1, end: 2, mode: "chat" }] } }).success).toBe(false);
    expect(manualEditSchema.safeParse({ ...base, streamer: { camera, cameraShots: [{ start: 1, end: 2, cx: 2, cy: 0.5, height: 0.3 }] } }).success).toBe(false);
    expect(manualEditSchema.safeParse({ ...base, streamer: { camera, cameraShots: Array.from({ length: 13 }, (_, index) => ({ start: index, end: index + 0.5, cx: 0.5, cy: 0.5, height: 0.3 })) } }).success).toBe(false);
    expect(manualEditSchema.safeParse({ ...base, streamer: { camera, extra: 1 } }).success).toBe(false);
  });
});

describe("panel shapes for the webcam share", () => {
  it("the default share gives the sizes the layout always had", () => {
    expect(streamerPanelHeights()).toEqual({ camera: CAMERA_PANEL_HEIGHT, game: GAME_PANEL_HEIGHT });
    expect(streamerCameraAspect()).toBeCloseTo(STREAMER_CAMERA_ASPECT, 9);
    expect(streamerGameAspect()).toBeCloseTo(STREAMER_GAME_ASPECT, 9);
  });

  it("splits the 1920 pixels into two even heights, within the allowed limits", () => {
    for (const share of [0.25, 0.3, 0.4, 0.5, 0.55]) {
      const { camera: top, game } = streamerPanelHeights(share);
      expect(top + game).toBe(1920);
      expect(top % 2).toBe(0);
      expect(game % 2).toBe(0);
    }
    expect(streamerPanelHeights(0.1).camera).toBe(streamerPanelHeights(0.25).camera);
    expect(streamerPanelHeights(0.9).camera).toBe(streamerPanelHeights(0.55).camera);
    expect(streamerPanelHeights(Number.NaN)).toEqual(streamerPanelHeights());
  });

  it("a taller webcam panel is a less wide box, and the box keeps the panel's shape", () => {
    expect(streamerCameraAspect(0.5)).toBeLessThan(streamerCameraAspect(0.3));
    const window = streamerCameraWindow(camera, 16 / 9, 0.3);
    expect((window.width * 16 / 9) / window.height).toBeCloseTo(streamerCameraAspect(0.3), 3);
    expect(streamerShareOf({ camera })).toBe(0.4);
    expect(streamerShareOf({ camera, share: 0.3 })).toBe(0.3);
  });
});

describe("webcam positions over time", () => {
  const streamer: ManualStreamer = { camera, cameraShots: [{ start: 4, end: 9, cx: 0.15, cy: 0.8, height: 0.3 }, { start: 12, end: 15, cx: 0.5, cy: 0.5, height: 0.5 }] };

  it("uses the base box outside the shots and each shot's box inside", () => {
    expect(streamerCameraAt(streamer, 1)).toEqual(camera);
    expect(streamerCameraAt(streamer, 4)).toEqual({ cx: 0.15, cy: 0.8, height: 0.3 });
    expect(streamerCameraAt(streamer, 8.99)).toEqual({ cx: 0.15, cy: 0.8, height: 0.3 });
    expect(streamerCameraAt(streamer, 9)).toEqual(camera);
    expect(streamerCameraAt({ camera }, 5)).toEqual(camera);
  });

  it("covers the whole clip with contiguous stretches", () => {
    const segments = streamerCameraSegments(streamer, 20);
    expect(segments.map(({ start, end }) => [start, end])).toEqual([[0, 4], [4, 9], [9, 12], [12, 15], [15, 20]]);
    expect(segments[0].box).toEqual(camera);
    expect(segments[1].box.cx).toBe(0.15);
    expect(segments[4].box).toEqual(camera);
    for (let index = 1; index < segments.length; index += 1) expect(segments[index].start).toBe(segments[index - 1].end);
  });

  it("is one stretch with the base box when there are no shots, and ignores what is past the end", () => {
    expect(streamerCameraSegments({ camera }, 10)).toEqual([{ start: 0, end: 10, box: camera }]);
    expect(streamerCameraSegments(streamer, 6).map(({ start, end }) => [start, end])).toEqual([[0, 4], [4, 6]]);
    expect(streamerCameraSegments(streamer, 0)).toEqual([]);
  });
});

describe("full-frame scenes", () => {
  it("leave the stacked layout everywhere else", () => {
    const streamer: ManualStreamer = { camera, scenes: [{ start: 10, end: 14, mode: "camera" }, { start: 2, end: 5, mode: "game" }] };
    expect(streamerStackSpans(streamer, 20)).toEqual([{ start: 0, end: 2 }, { start: 5, end: 10 }, { start: 14, end: 20 }]);
    expect(streamerStackSpans({ camera }, 20)).toEqual([{ start: 0, end: 20 }]);
    expect(streamerStackSpans({ camera, scenes: [{ start: 0, end: 20, mode: "game" }] }, 20)).toEqual([]);
  });
});

describe("usesAdvancedStreamer", () => {
  it("is false for an edit with one webcam box, the default share and the general zoom (it keeps its original render)", () => {
    expect(usesAdvancedStreamer(streamerEdit())).toBe(false);
    expect(usesAdvancedStreamer(streamerEdit({ share: 0.4 }))).toBe(false);
    expect(usesAdvancedStreamer(streamerEdit({}, { zoom: 1.5, keyframes: [{ t: 1, cx: 0.5, cy: 0.5 }] }))).toBe(false);
    expect(usesAdvancedStreamer(DEFAULT_MANUAL_EDIT)).toBe(false);
  });

  it("is true when any of the new options is used", () => {
    expect(usesAdvancedStreamer(streamerEdit({ share: 0.3 }))).toBe(true);
    expect(usesAdvancedStreamer(streamerEdit({ cameraShots: [{ start: 1, end: 2, cx: 0.5, cy: 0.5, height: 0.3 }] }))).toBe(true);
    expect(usesAdvancedStreamer(streamerEdit({ scenes: [{ start: 1, end: 2, mode: "game" }] }))).toBe(true);
    expect(usesAdvancedStreamer(streamerEdit({}, { keyframes: [{ t: 1, cx: 0.5, cy: 0.5, zoom: 1.4 }] }))).toBe(true);
  });
});

describe("validating the new streamer stretches", () => {
  it("accepts shots and scenes inside the clip", () => {
    const edit = streamerEdit({ cameraShots: [{ start: 1, end: 3, cx: 0.5, cy: 0.5, height: 0.3 }], scenes: [{ start: 4, end: 6, mode: "game" }] });
    expect(validateManualEditRange(edit, 10)).toBeNull();
  });

  it("refuses stretches out of the clip or overlapping each other, with a clear message", () => {
    expect(validateManualEditRange(streamerEdit({ cameraShots: [{ start: 1, end: 30, cx: 0.5, cy: 0.5, height: 0.3 }] }), 10)).toMatch(/cambio de posición de la cámara/i);
    expect(validateManualEditRange(streamerEdit({ cameraShots: [{ start: 1, end: 5, cx: 0.5, cy: 0.5, height: 0.3 }, { start: 4, end: 7, cx: 0.5, cy: 0.5, height: 0.3 }] }), 10)).toMatch(/Los cambios de posición de la cámara no pueden superponerse/);
    expect(validateManualEditRange(streamerEdit({ scenes: [{ start: 2, end: 8, mode: "game" }, { start: 6, end: 9, mode: "camera" }] }), 10)).toMatch(/Las escenas no pueden superponerse/);
    expect(validateManualEditRange(streamerEdit({ scenes: [{ start: 5, end: 5, mode: "game" }] }), 10)).toMatch(/inicio y final dentro del clip/);
  });

  it("keeps the earlier rules", () => {
    expect(validateManualEditRange(streamerEdit({}, { format: "square" }), 10)).toMatch(/solo funciona en vertical/);
    expect(validateManualEditRange(DEFAULT_MANUAL_EDIT, 10)).toBeNull();
  });
});
