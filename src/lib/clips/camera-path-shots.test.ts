import { describe, expect, it } from "vitest";
import { cameraPathFromStreamerPanels } from "./camera-path";
import { manualEditSchema, DEFAULT_MANUAL_EDIT } from "./manual-edit";

const first = { camera: { x: 1400, y: 40, width: 480, height: 342 }, game: { x: 300, y: 0, width: 1012, height: 1080 } };
const second = { camera: { x: 40, y: 700, width: 480, height: 342 }, game: { x: 600, y: 0, width: 1012, height: 1080 } };

describe("the webcam that changes place, as an editable path", () => {
  it("is the same as before when the webcam stays in one place", () => {
    const single = cameraPathFromStreamerPanels(first, 1920, 1080);
    expect(single.streamer).toEqual({ camera: { cx: 0.8542, cy: 0.1954, height: 0.3167 } });
    expect(single.points).toEqual([{ t: 0, center: 0.4198 }]);
    expect(cameraPathFromStreamerPanels({ ...first, shots: [{ start: 0, end: 20, ...first }] }, 1920, 1080)).toEqual(single);
    expect(cameraPathFromStreamerPanels({ ...first, shots: null }, 1920, 1080)).toEqual(single);
  });

  it("makes the first place the base box and the later ones webcam shots", () => {
    const path = cameraPathFromStreamerPanels({ ...first, shots: [{ start: 0, end: 8.5, ...first }, { start: 8.5, end: 20, ...second }] }, 1920, 1080);
    expect(path.streamer.camera).toEqual({ cx: 0.8542, cy: 0.1954, height: 0.3167 });
    expect(path.streamer.cameraShots).toEqual([{ start: 8.5, end: 20, cx: 0.1458, cy: 0.8065, height: 0.3167 }]);
  });

  it("moves the game panel with a jump at the change, not a slow pan", () => {
    const path = cameraPathFromStreamerPanels({ ...first, shots: [{ start: 0, end: 8.5, ...first }, { start: 8.5, end: 20, ...second }] }, 1920, 1080);
    expect(path.points).toEqual([{ t: 0, center: 0.4198 }, { t: 8.46, center: 0.4198 }, { t: 8.5, center: 0.576 }]);
  });

  it("does not add a webcam shot for a place that is the base box again (A, B, A)", () => {
    const path = cameraPathFromStreamerPanels({ ...first, shots: [{ start: 0, end: 5, ...first }, { start: 5, end: 10, ...second }, { start: 10, end: 20, ...first }] }, 1920, 1080);
    expect(path.streamer.cameraShots).toHaveLength(1);
    expect(path.points.map((point) => point.t)).toEqual([0, 4.96, 5, 9.96, 10]);
  });

  it("gives a streamer edit the manual editor accepts", () => {
    const path = cameraPathFromStreamerPanels({ ...first, shots: [{ start: 0, end: 8.5, ...first }, { start: 8.5, end: 20, ...second }] }, 1920, 1080);
    const edit = { ...DEFAULT_MANUAL_EDIT, keyframes: path.points.map((point) => ({ t: point.t, cx: point.center, cy: 0.5 })), streamer: path.streamer };
    expect(manualEditSchema.safeParse(edit).success).toBe(true);
  });
});
