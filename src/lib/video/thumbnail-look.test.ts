import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildThumbnailAss, coverBrand, coverLook, measureBackdrop, NEUTRAL_LOOK, renderThumbnail, thumbnailCrop } from "@/lib/video/thumbnail";
import { channelDefaultsSchema } from "@/lib/channels";
import { ffmpegBinary } from "@/lib/video/ffmpeg";

const WIDTH = 54;
const HEIGHT = 96;
const picture = (value: (x: number, y: number) => number) => Uint8Array.from({ length: WIDTH * HEIGHT }, (_, index) => value(index % WIDTH, Math.floor(index / WIDTH)));

describe("measureBackdrop", () => {
  it("tells a dark calm area from a bright busy one", () => {
    const dark = measureBackdrop(picture(() => 40))!;
    expect(dark.brightness).toBeLessThan(0.2);
    expect(dark.busy).toBe(0);
    const bright = measureBackdrop(picture((x) => (x % 2 ? 250 : 120)))!;
    expect(bright.brightness).toBeGreaterThan(0.6);
    expect(bright.busy).toBeGreaterThan(0.4);
  });

  it("only looks at the part behind the text", () => {
    const topBright = measureBackdrop(picture((_, y) => (y < HEIGHT * 0.4 ? 255 : 10)))!;
    expect(topBright.brightness).toBeLessThan(0.1);
  });
});

describe("coverLook", () => {
  const moment = { face: { cx: 0.5, cy: 0.5, height: 0.2 }, sourceWidth: 1920, sourceHeight: 1080 };
  const crop = thumbnailCrop(moment);

  it("keeps the usual look for a calm, dark enough picture", () => {
    expect(coverLook(moment, crop, { brightness: 0.3, busy: 0.02 })).toEqual(NEUTRAL_LOOK);
    expect(coverLook(moment, crop, null)).toEqual(NEUTRAL_LOOK);
  });

  it("darkens a bright background and thickens the outline on a busy one", () => {
    expect(coverLook(moment, crop, { brightness: 0.85, busy: 0.02 }).darken).toBeGreaterThan(0.62);
    const busy = coverLook(moment, crop, { brightness: 0.3, busy: 0.2 });
    expect(busy.outlineScale).toBeGreaterThan(1);
    expect(busy.darken).toBeGreaterThan(0.62);
    expect(coverLook(moment, crop, { brightness: 1, busy: 1 }).darken).toBeLessThanOrEqual(0.82);
    expect(coverLook(moment, crop, { brightness: 1, busy: 1 }).outlineScale).toBeLessThanOrEqual(1.4);
  });

  it("makes the text smaller when the face comes down into its zone", () => {
    // A tall crop that cannot move up: the face ends up low in the cover.
    const low = { face: { cx: 0.5, cy: 0.85, height: 0.25 }, sourceWidth: 1080, sourceHeight: 1920 };
    const look = coverLook(low, thumbnailCrop(low), null);
    expect(look.textMaxHeight).toBeLessThan(NEUTRAL_LOOK.textMaxHeight);
    expect(look.textMaxHeight).toBeGreaterThanOrEqual(0.2);
  });

  it("leaves a face with room under it alone", () => {
    expect(coverLook(moment, crop, null).textMaxHeight).toBe(NEUTRAL_LOOK.textMaxHeight);
  });

  it("a thicker outline and a smaller block show up in the subtitle file", () => {
    const base = buildThumbnailAss("Nunca compres sin esto", "nunca", 0);
    const bold = buildThumbnailAss("Nunca compres sin esto", "nunca", 0, null, 1080, 1920, { look: { darken: 0.7, outlineScale: 1.4, textMaxHeight: 0.22 } });
    const outline = (ass: string) => Number(ass.match(/Style: Cover,Impact,(\d+),.*?,0,1,(\d+),/)?.[2]);
    const size = (ass: string) => Number(ass.match(/Style: Cover,Impact,(\d+),/)?.[1]);
    expect(size(bold)).toBeLessThan(size(base));
    expect(outline(bold) / size(bold)).toBeGreaterThan(outline(base) / size(base));
  });
});

describe("channel cover style", () => {
  it("builds nothing for a channel without style, and keeps only what is set", () => {
    expect(coverBrand(undefined, null)).toBeNull();
    expect(coverBrand({}, null)).toBeNull();
    expect(coverBrand({ accent: "auto", tilt: "auto", logo: false }, "C:/logo.png")).toBeNull();
    expect(coverBrand({ accent: "green", tilt: "none", logo: true }, "C:/logo.png")).toEqual({ accent: "green", tilt: "none", logoPath: "C:/logo.png" });
    expect(coverBrand({ logo: true }, null)).toBeNull();
  });

  it("uses the channel's colour and tilt on every cover, whatever the variant", () => {
    const brand = { accent: "red" as const, tilt: "none" as const };
    for (const variant of [0, 1, 2, 3]) {
      const ass = buildThumbnailAss("Nunca compres sin esto", "nunca", variant, null, 1080, 1920, { brand });
      expect(ass).toContain("{\\c&H003C3CFF&\\fscx112");
      expect(ass).toContain("\\frz0}");
    }
  });

  it("without a brand the colour and tilt change from cover to cover, as before", () => {
    const first = buildThumbnailAss("Nunca compres sin esto", "nunca", 0);
    const second = buildThumbnailAss("Nunca compres sin esto", "nunca", 1);
    expect(first).not.toBe(second);
    expect(first).toContain("\\frz-3}");
    expect(second).toContain("\\frz3}");
  });

  it("is saved in the channel's settings and rejects anything else", () => {
    expect(channelDefaultsSchema.safeParse({ coverStyle: { accent: "green", tilt: "left", logo: true } }).success).toBe(true);
    expect(channelDefaultsSchema.safeParse({}).success).toBe(true);
    expect(channelDefaultsSchema.safeParse({ coverStyle: { accent: "pink" } }).success).toBe(false);
    expect(channelDefaultsSchema.safeParse({ coverStyle: { font: "Comic" } }).success).toBe(false);
  });
});

describe("renderThumbnail with a real video", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

  function makeVideo() {
    dir = mkdtempSync(join(tmpdir(), "cover-look-"));
    const video = join(dir, "source.mp4");
    const logo = join(dir, "logo.png");
    const a = spawnSync(ffmpegBinary(), ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:d=3:r=10", "-pix_fmt", "yuv420p", video], { windowsHide: true });
    const b = spawnSync(ffmpegBinary(), ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=orange:s=300x200:d=1", "-frames:v", "1", logo], { windowsHide: true });
    if (a.status !== 0 || b.status !== 0) throw new Error(`ffmpeg: ${a.stderr} ${b.stderr}`);
    const work = join(dir, "work");
    mkdirSync(work);
    return { video, logo, work };
  }
  const moment = { t: 1, score: 1, face: null, sourceWidth: 640, sourceHeight: 360 };

  it("draws the cover the usual way and, with a brand, the channel's logo in the corner", async () => {
    const { video, logo, work } = makeVideo();
    const plain = await renderThumbnail({ workDirectory: work, sourcePath: video, moment, text: "Nunca compres sin esto", highlight: "nunca" });
    expect(readFileSync(plain).length).toBeGreaterThan(5_000);

    const work2 = join(dir, "work2");
    mkdirSync(work2);
    const branded = await renderThumbnail({ workDirectory: work2, sourcePath: video, moment, text: "Nunca compres sin esto", highlight: "nunca", brand: { accent: "green", logoPath: logo } });
    expect(branded.endsWith("cover-brand.jpg")).toBe(true);
    expect(readFileSync(branded).length).toBeGreaterThan(5_000);

    // The corner holds the logo's colour now (orange), and a cover without a logo does not.
    const corner = (file: string) => {
      const raw = spawnSync(ffmpegBinary(), ["-loglevel", "error", "-i", file, "-vf", "crop=20:20:140:160,scale=1:1,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { windowsHide: true });
      return [...raw.stdout];
    };
    const [r, g, b] = corner(branded);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeGreaterThan(100);
    expect(g).toBeLessThan(200);
    expect(b).toBeLessThan(80);
    const [pr, , pb] = corner(plain);
    expect(pr > 200 && pb < 80).toBe(false);
  }, 60_000);

  it("keeps the plain cover when the logo cannot be drawn", async () => {
    const { video, work } = makeVideo();
    const result = await renderThumbnail({ workDirectory: work, sourcePath: video, moment, text: "Nunca compres sin esto", highlight: null, brand: { logoPath: join(dir, "missing.png") } });
    expect(result.endsWith("cover.jpg")).toBe(true);
    expect(readFileSync(result).length).toBeGreaterThan(5_000);
  }, 60_000);
});
