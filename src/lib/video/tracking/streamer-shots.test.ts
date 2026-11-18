import { describe, expect, it } from "vitest";
import { streamerOverlayShots, streamerPanelsFromFaces, type SeenFace } from "./streamer-panels";

const W = 1920;
const H = 1080;
const face = (cx: number, cy: number, height = 110): SeenFace => ({ cx, cy, width: height * 0.8, height });
const topRight = face(1620, 215);
const bottomLeft = face(290, 860);
const frames = (places: Array<SeenFace | null>, extra: SeenFace[][] = []) => places.map((place, index) => [...(place ? [{ ...place, cx: place.cx + (index % 2) * 3 }] : []), ...(extra[index] ?? [])]);

describe("a webcam overlay that changes place", () => {
  it("finds two shots when the webcam moves from the top right to the bottom left", () => {
    const shots = streamerOverlayShots(frames([topRight, topRight, topRight, topRight, topRight, topRight, bottomLeft, bottomLeft, bottomLeft, bottomLeft, bottomLeft, bottomLeft]), W, H)!;
    expect(shots).toHaveLength(2);
    expect([shots[0].fromFrame, shots[0].toFrame]).toEqual([0, 5]);
    expect([shots[1].fromFrame, shots[1].toFrame]).toEqual([6, 11]);
    // The webcam panel of each shot is centred on its own overlay.
    expect(shots[0].camera.x + shots[0].camera.width / 2).toBeGreaterThan(1500);
    expect(shots[1].camera.x + shots[1].camera.width / 2).toBeLessThan(500);
    expect(shots[1].camera.y).toBeGreaterThan(H / 2);
    // And the game panel stays clear of it.
    expect(shots[0].game.x + shots[0].game.width).toBeLessThanOrEqual(1620 - 110 * 2 + 6);
    expect(shots[1].game.x).toBeGreaterThanOrEqual(290 + 110 * 2 - 6);
  });

  it("brings a webcam back to a place it already had (A, B, A)", () => {
    const shots = streamerOverlayShots(frames([topRight, topRight, topRight, bottomLeft, bottomLeft, bottomLeft, topRight, topRight, topRight, topRight]), W, H)!;
    expect(shots.map((shot) => [shot.fromFrame, shot.toFrame])).toEqual([[0, 2], [3, 5], [6, 9]]);
    expect(shots[0].camera).toEqual(shots[2].camera);
  });

  it("is null when the webcam stays in one place, so the single layout is used as before", () => {
    expect(streamerOverlayShots(frames(Array(12).fill(topRight)), W, H)).toBeNull();
    expect(streamerPanelsFromFaces(frames(Array(12).fill(topRight)), W, H)).not.toBeNull();
  });

  it("does not take one bad detection for a move", () => {
    const places: Array<SeenFace | null> = Array(12).fill(topRight);
    places[5] = bottomLeft;
    expect(streamerOverlayShots(frames(places), W, H)).toBeNull();
  });

  it("does not take a second place seen in only two frames for a shot", () => {
    const places: Array<SeenFace | null> = [...Array(10).fill(topRight), bottomLeft, bottomLeft];
    expect(streamerOverlayShots(frames(places), W, H)).toBeNull();
  });

  it("two faces that are both there all the time are not a move (the commonest place wins everywhere)", () => {
    const second = Array.from({ length: 12 }, () => [bottomLeft]);
    expect(streamerOverlayShots(frames(Array(12).fill(topRight), second), W, H)).toBeNull();
  });

  it("two places that are really one webcam seen a little apart are one place", () => {
    const places = [...Array(6).fill(topRight), ...Array(6).fill(face(1620 + 80, 215))];
    expect(streamerOverlayShots(frames(places), W, H)).toBeNull();
  });

  it("ignores big faces (the streamer filling the screen) and needs enough sampled frames", () => {
    const big = face(960, 540, 420);
    expect(streamerOverlayShots(frames([topRight, topRight, topRight, big, big, big, big, big, big, big]), W, H)).toBeNull();
    expect(streamerOverlayShots(frames([topRight, topRight, bottomLeft, bottomLeft, bottomLeft]), W, H)).toBeNull();
  });

  it("keeps the shot when the webcam is hidden for a frame or two between its places", () => {
    const shots = streamerOverlayShots(frames([topRight, topRight, topRight, topRight, null, null, bottomLeft, bottomLeft, bottomLeft, bottomLeft]), W, H)!;
    expect(shots).toHaveLength(2);
    expect(shots[0].toFrame).toBeGreaterThanOrEqual(3);
    expect(shots[1].fromFrame).toBeLessThanOrEqual(6);
    expect(shots[0].toFrame + 1).toBe(shots[1].fromFrame);
  });
});
