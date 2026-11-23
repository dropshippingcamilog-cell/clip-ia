import { describe, expect, it } from "vitest";
import { CAMERA_PANEL_HEIGHT, GAME_PANEL_HEIGHT, OUTPUT_WIDTH, streamerPanelsFromFaces, type SeenFace } from "./streamer-panels";

const W = 1920;
const H = 1080;
/** A webcam overlay in the bottom-left corner: a 90 px face that barely moves. */
const webcam = (i: number): SeenFace => ({ cx: 200 + (i % 2), cy: 860, width: 70, height: 90 });
const frames = (count: number, extra: (i: number) => SeenFace[] = () => []) => Array.from({ length: count }, (_, i) => [webcam(i), ...extra(i)]);

describe("formato de streamer", () => {
  it("encuentra la cámara superpuesta y arma cámara arriba y juego abajo", () => {
    const panels = streamerPanelsFromFaces(frames(12), W, H)!;
    expect(panels).not.toBeNull();
    // The webcam panel has the shape of the top 40 % and contains the face.
    expect(panels.camera.width / panels.camera.height).toBeCloseTo(OUTPUT_WIDTH / CAMERA_PANEL_HEIGHT, 1);
    expect(panels.camera.x).toBeLessThan(200);
    expect(panels.camera.x + panels.camera.width).toBeGreaterThan(200);
    expect(panels.camera.y + panels.camera.height).toBeLessThanOrEqual(H);
    // The game panel is full height, has the shape of the lower 60 % and leaves the webcam out.
    expect(panels.game.height).toBe(H);
    expect(panels.game.width / panels.game.height).toBeCloseTo(OUTPUT_WIDTH / GAME_PANEL_HEIGHT, 1);
    expect(panels.game.x).toBeGreaterThanOrEqual(200 + 90 * 2 - 2);
    for (const value of [panels.camera.x, panels.camera.y, panels.camera.width, panels.camera.height, panels.game.x, panels.game.width]) expect(value % 2).toBe(0);
  });

  it("no lo usa cuando la cara ocupa el cuadro (directo sin juego)", () => {
    const big = Array.from({ length: 12 }, () => [{ cx: 960, cy: 500, width: 300, height: 380 }]);
    expect(streamerPanelsFromFaces(big, W, H)).toBeNull();
  });

  it("ignora caras del juego que aparecen y se mueven", () => {
    const panels = streamerPanelsFromFaces(frames(12, (i) => (i % 3 === 0 ? [{ cx: 600 + i * 70, cy: 400, width: 60, height: 80 }] : [])), W, H)!;
    expect(panels.camera.x).toBeLessThan(200);
  });

  it("mantiene la webcam aunque una detección aislada salte de lugar", () => {
    const noisy = frames(12, (i) => i === 5 ? [{ cx: 275, cy: 860, width: 70, height: 90 }] : []);
    const detections = noisy.flat();
    const oldCenter = detections.reduce((sum, face) => sum + face.cx, 0) / detections.length;
    const oldMaximumDrift = Math.max(...detections.map((face) => Math.hypot(face.cx - oldCenter, face.cy - 860))) / W;
    const panels = streamerPanelsFromFaces(noisy, W, H);

    expect(oldMaximumDrift).toBeGreaterThan(0.03);
    expect(panels).not.toBeNull();
    expect(Math.abs(panels!.face.cx - 200)).toBeLessThanOrEqual(1);
  });

  it("si la cara aparece en pocos fotogramas no inventa una cámara", () => {
    const rare = Array.from({ length: 12 }, (_, i) => (i < 4 ? [webcam(i)] : []));
    expect(streamerPanelsFromFaces(rare, W, H)).toBeNull();
  });

  it("respeta la cara que marcó el usuario", () => {
    const twoCams = frames(12, () => [{ cx: 1700, cy: 200, width: 70, height: 90 }]);
    expect(streamerPanelsFromFaces(twoCams, W, H, { cx: 1700, cy: 200 })!.camera.x).toBeGreaterThan(1300);
  });
});

describe("streamer de GTA VI: cámara que no está en todo el clip", () => {
  // Medido en un clip real: la cámara (arriba a la izquierda) sale en 5 de 12 muestras, la cara se mueve dentro del recuadro,
  // el resto es cámara a pantalla completa, juego sin cámara y personajes del juego (caras pequeñas y poco seguras).
  const cam = (x: number, y: number, height = 150, score = 0.93): SeenFace => ({ cx: x * W, cy: y * H, width: height * 0.8, height, score });
  const sample = [
    [cam(0.15, 0.19)], [cam(0.16, 0.19)], [], [], [], [],
    [cam(0.16, 0.19), { cx: 0.83 * W, cy: 0.54 * H, width: 100, height: 120, score: 0.67 }], [cam(0.17, 0.21), { cx: 0.52 * W, cy: 0.5 * H, width: 35, height: 43, score: 0.71 }],
    [{ cx: 0.64 * W, cy: 0.63 * H, width: 480, height: 600, score: 0.94 }], [cam(0.16, 0.21)], [{ cx: 0.58 * W, cy: 0.7 * H, width: 400, height: 500, score: 0.93 }], [],
  ];

  it("con las reglas normales no la encuentra, con las de GTA VI sí", () => {
    expect(streamerPanelsFromFaces(sample, W, H, undefined, 0.32)).toBeNull();
    const panels = streamerPanelsFromFaces(sample, W, H, undefined, 0.32, 0.33, true)!;
    expect(panels).not.toBeNull();
    expect(panels.camera.x).toBe(0);
    expect(panels.camera.y).toBeLessThan(100);
    expect(panels.face.cx / W).toBeCloseTo(0.16, 1);
  });

  it("acepta una cara que se mueve dentro del recuadro de la cámara", () => {
    const moving = Array.from({ length: 12 }, (_, i) => (i % 2 ? [cam(0.1 + (i % 4) * 0.03, 0.11 + (i % 3) * 0.04)] : []));
    expect(streamerPanelsFromFaces(moving, W, H, undefined, 0.32, 0.33, true)).not.toBeNull();
  });

  it("no toma por cámara a personajes del juego ni a una cara fija en el centro", () => {
    const game = Array.from({ length: 12 }, () => [{ cx: 0.83 * W, cy: 0.35 * H, width: 70, height: 90, score: 0.7 }]);
    expect(streamerPanelsFromFaces(game, W, H, undefined, 0.32, 0.33, true)).toBeNull();
    const centre = Array.from({ length: 12 }, () => [cam(0.5, 0.4, 150, 0.95)]);
    expect(streamerPanelsFromFaces(centre, W, H, undefined, 0.32, 0.33, true)).toBeNull();
  });

  it("pide al menos tres muestras con la cámara", () => {
    const rare = Array.from({ length: 12 }, (_, i) => (i < 2 ? [cam(0.15, 0.19)] : []));
    expect(streamerPanelsFromFaces(rare, W, H, undefined, 0.32, 0.33, true)).toBeNull();
  });
});

describe("dos caras dentro de la misma cámara", () => {
  // Fuente de 1920x1080: la cara real del streamer y, junto a ella, un póster que el detector toma por una cara más quieta.
  const real = (i: number): SeenFace => ({ cx: 1632 + (i % 3), cy: 345 + (i % 2), width: 80, height: 100, score: 0.93 });
  const poster: SeenFace = { cx: 1766, cy: 454, width: 60, height: 76, score: 0.77 };
  const clip = Array.from({ length: 12 }, (_, i) => [real(i), poster]);

  it("gana la cara de la que el detector está más seguro, aunque el póster esté más quieto", () => {
    const found = streamerPanelsFromFaces(clip, 1920, 1080);
    expect(found).not.toBeNull();
    expect(found!.face.cy).toBeLessThan(400);
    expect(found!.camera.y + found!.camera.height / 2).toBeLessThan(450);
  });

  it("sigue eligiendo la cara que está en más cuadros cuando la diferencia de presencia es grande", () => {
    const rare = Array.from({ length: 12 }, (_, i) => (i < 4 ? [real(i), poster] : [poster]));
    const found = streamerPanelsFromFaces(rare, 1920, 1080);
    expect(found!.face.cy).toBeGreaterThan(400);
  });
});
