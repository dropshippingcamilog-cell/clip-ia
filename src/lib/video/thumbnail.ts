import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { escapeAssText } from "@/lib/clips/captions";
import { ffmpegBinary, run } from "@/lib/video/ffmpeg";
import { OUTPUT_HEIGHT, OUTPUT_WIDTH } from "@/lib/video/render";
import type { ThumbnailMoment } from "@/lib/video/faces";

// Clickbait-style cover for a vertical clip: a punchy frame with the face large, colours pushed a little, and two or
// three huge words with a thick outline, one of them in a highlight colour. Built with FFmpeg + libass, no paid AI.

/** Highlight colours as ASS &HBBGGRR; each "another thumbnail" uses the next one. */
const ACCENTS = ["&H0000E6FF&", "&H008AF05E&", "&H003C3CFF&", "&H00FFD24A&"];
const MIN_LINE_CHARS = 8;
const MAX_LINE_CHARS = 20;
const MAX_LINES = 3;
// Leave a small clear strip at the bottom while keeping the text in the lower third of the cover.
const TEXT_BOTTOM_MARGIN = 0.12;
const TEXT_MAX_HEIGHT = 0.34;
/** Where the face centre sits from the top of the cover: high enough for the text block below it. */
const FACE_CENTRE_AT = 0.27;

function wrapAt(words: string[], maxLineChars: number) {
  const lines: string[] = [];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && `${last} ${word}`.length <= maxLineChars) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** Letter size that makes the longest line fill the width and the whole block fit the lower part of the cover. */
function coverFontSize(lines: string[], width = OUTPUT_WIDTH, height = OUTPUT_HEIGHT, maxHeight = TEXT_MAX_HEIGHT) {
  const longest = Math.max(...lines.map((line) => line.length), 4);
  // Impact is condensed (≈0.45 em per capital with wide letters like M or W); fill about 88% of the width, which
  // leaves room for the outline and the slight tilt.
  const byWidth = (width * 0.88) / (longest * 0.45);
  // The text block may take up to ~34% of the height (line height ≈ 1.05 em).
  const byHeight = (height * maxHeight) / (lines.length * 1.05);
  return Math.round(Math.max(110, Math.min(300, byWidth, byHeight)));
}

// ---- Legible on a phone, and the channel's own look ----

/** How the text is drawn on this particular picture: how much the background is darkened, the outline and the room it may take. */
export type CoverLook = { darken: number; outlineScale: number; textMaxHeight: number };
export const NEUTRAL_LOOK: CoverLook = { darken: 0.62, outlineScale: 1, textMaxHeight: TEXT_MAX_HEIGHT };

/** A channel's cover style: a fixed highlight colour and tilt (so its covers look like a family) and its logo in the corner. */
export type CoverBrand = { accent?: "yellow" | "green" | "red" | "blue"; tilt?: "left" | "right" | "none"; logoPath?: string };
const ACCENT_BY_NAME = { yellow: 0, green: 1, red: 2, blue: 3 } as const;

const PROBE_WIDTH = 54;
const PROBE_HEIGHT = 96;
/** The part of the cover the text sits on, as a share of its height. */
const TEXT_ZONE = { from: 0.5, to: 0.9 };

/** How bright (0-1) and how busy (0-1, average change between neighbouring pixels) the area behind the text is. */
export function measureBackdrop(gray: ArrayLike<number>, width = PROBE_WIDTH, height = PROBE_HEIGHT) {
  const top = Math.floor(height * TEXT_ZONE.from);
  const bottom = Math.min(height, Math.ceil(height * TEXT_ZONE.to));
  let sum = 0;
  let count = 0;
  let change = 0;
  let pairs = 0;
  for (let row = top; row < bottom; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const value = gray[row * width + column];
      sum += value;
      count += 1;
      if (column > 0) { change += Math.abs(value - gray[row * width + column - 1]); pairs += 1; }
    }
  }
  if (!count) return null;
  return { brightness: sum / count / 255, busy: pairs ? change / pairs / 255 : 0 };
}

/**
 * The look that keeps the text readable: a bright background darkens more and a busy one gets a thicker outline; the text
 * never grows into the face. A calm, dark enough picture keeps the usual look exactly.
 */
export function coverLook(moment: Pick<ThumbnailMoment, "face" | "sourceWidth" | "sourceHeight">, crop: { width: number; height: number; x: number; y: number }, backdrop: { brightness: number; busy: number } | null): CoverLook {
  let darken: number = NEUTRAL_LOOK.darken;
  let outlineScale = 1;
  if (backdrop) {
    if (backdrop.brightness > 0.5) darken = Math.min(0.82, darken + (backdrop.brightness - 0.5) * 0.7);
    if (backdrop.busy > 0.06) {
      outlineScale = Math.min(1.4, 1 + (backdrop.busy - 0.06) * 3);
      darken = Math.min(0.82, darken + Math.min(0.08, (backdrop.busy - 0.06) * 0.8));
    }
  }
  let textMaxHeight: number = NEUTRAL_LOOK.textMaxHeight;
  const face = moment.face;
  if (face) {
    // Where the chin ends in the cover, as a share of its height.
    const scale = OUTPUT_WIDTH / crop.width;
    const faceBottom = (((face.cy + face.height / 2) * moment.sourceHeight - crop.y) * scale) / OUTPUT_HEIGHT;
    const room = 1 - TEXT_BOTTOM_MARGIN - faceBottom - 0.02;
    if (Number.isFinite(room) && room < textMaxHeight) textMaxHeight = Math.max(0.2, room);
  }
  return { darken: Math.round(darken * 100) / 100, outlineScale: Math.round(outlineScale * 100) / 100, textMaxHeight: Math.round(textMaxHeight * 1000) / 1000 };
}

/** The brand the cover is drawn with, from the channel's settings; undefined fields keep the usual look. */
export function coverBrand(style: { accent?: string; tilt?: string; logo?: boolean } | null | undefined, logoPath: string | null): CoverBrand | null {
  if (!style) return null;
  const accent = style.accent && style.accent in ACCENT_BY_NAME ? style.accent as keyof typeof ACCENT_BY_NAME : undefined;
  const tilt = style.tilt === "left" || style.tilt === "right" || style.tilt === "none" ? style.tilt : undefined;
  const logo = style.logo === true && logoPath ? logoPath : undefined;
  if (!accent && !tilt && !logo) return null;
  return { ...(accent ? { accent } : {}), ...(tilt ? { tilt } : {}), ...(logo ? { logoPath: logo } : {}) };
}

/**
 * Splits the text into uppercase lines without ever cutting it: tries several line widths and keeps the layout
 * (at most three lines when possible) whose letters come out biggest.
 */
export function wrapThumbnailText(text: string) {
  const words = text.replace(/\s+/g, " ").trim().toLocaleUpperCase("es").split(" ").filter(Boolean);
  let best: string[] = words;
  let bestScore = -1;
  for (let maxLineChars = MIN_LINE_CHARS; maxLineChars <= MAX_LINE_CHARS; maxLineChars += 1) {
    const lines = wrapAt(words, maxLineChars);
    // Over three lines only when nothing else fits; then the size decides.
    const score = coverFontSize(lines) - (lines.length > MAX_LINES ? 1000 : 0);
    if (score > bestScore) {
      best = lines;
      bestScore = score;
    }
  }
  return best;
}

const normalizeWord = (word: string) => word.toLocaleLowerCase("es").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]/gu, "");

/** Where the red arrow points: the tip sits next to the face, the body comes from the side with more room. */
export type CoverArrow = { tipX: number; tipY: number; fromRight: boolean };

// Arrow pointing right, tip at (ARROW_TIP_X, ARROW_TIP_Y) of the drawing; rotated around the tip to aim at the face.
const ARROW_DRAWING = "m 0 58 l 160 58 l 160 0 l 280 95 l 160 190 l 160 132 l 0 132";
const ARROW_TIP_X = 280;
const ARROW_TIP_Y = 95;

function arrowEvent(arrow: CoverArrow) {
  // \frz turns counter-clockwise: 205° aims left and a little down, 335° aims right and a little down.
  const angle = arrow.fromRight ? 205 : 335;
  const x = Math.round(arrow.tipX - ARROW_TIP_X);
  const y = Math.round(arrow.tipY - ARROW_TIP_Y);
  return `Dialogue: 1,0:00:00.00,0:00:05.00,Cover,,0,0,0,,{\\an7\\pos(${x},${y})\\org(${Math.round(arrow.tipX)},${Math.round(arrow.tipY)})\\frz${angle}\\1c&H1E1EFF&\\3c&H00FFFFFF&\\bord9\\shad7\\4c&H000000&\\4a&H60&\\p1}${ARROW_DRAWING}{\\p0}`;
}

/**
 * Tip of the arrow beside the face, or null when it would not point at anything clear: no face, two or more people
 * (it would be unclear at whom), a face so close that it fills the cover, no room for the arrow's body, or a face so
 * low that the arrow would run into the text.
 */
export function coverArrow(moment: Pick<ThumbnailMoment, "face" | "sourceWidth" | "sourceHeight"> & { faces?: number }, crop: { width: number; height: number; x: number; y: number }, width = OUTPUT_WIDTH): CoverArrow | null {
  const face = moment.face;
  if (!face || (moment.faces ?? 1) > 1) return null;
  if ((face.height * moment.sourceHeight) / crop.height > 0.4) return null;
  const scale = width / crop.width;
  const centreX = (face.cx * moment.sourceWidth - crop.x) * scale;
  const centreY = (face.cy * moment.sourceHeight - crop.y) * scale;
  // Faces are a bit narrower than tall.
  const halfWidth = face.height * moment.sourceHeight * 0.4 * scale;
  const fromRight = centreX < width / 2;
  const tipX = fromRight ? centreX + halfWidth + 10 : centreX - halfWidth - 10;
  const reach = ARROW_TIP_X * 0.92;
  if (fromRight ? tipX + reach > width - 10 : tipX - reach < 10) return null;
  const tipY = centreY + face.height * moment.sourceHeight * scale * 0.1;
  if (tipY > OUTPUT_HEIGHT * (1 - TEXT_BOTTOM_MARGIN - TEXT_MAX_HEIGHT) - 40) return null;
  return { tipX, tipY, fromRight };
}

/** ASS subtitle file that draws the text block (and the arrow) once, for a single-frame render. */
export function buildThumbnailAss(text: string, highlight: string | null, variant = 0, arrow: CoverArrow | null = null, width = OUTPUT_WIDTH, height = OUTPUT_HEIGHT, style: { brand?: CoverBrand | null; look?: CoverLook } = {}) {
  const lines = wrapThumbnailText(text);
  const look = style.look ?? NEUTRAL_LOOK;
  const fontSize = coverFontSize(lines, width, height, look.textMaxHeight);
  // A channel with its own colour keeps it on every cover; otherwise each "another thumbnail" uses the next colour.
  const accent = ACCENTS[style.brand?.accent ? ACCENT_BY_NAME[style.brand.accent] : variant % ACCENTS.length];
  const marked = new Set((highlight ?? "").split(/\s+/).map(normalizeWord).filter(Boolean));
  const body = lines.map((line) => line.split(" ").map((word) => {
    const visible = escapeAssText(word);
    // The explosive word is coloured and a bit bigger than the rest.
    return marked.has(normalizeWord(word)) ? `{\\c${accent}\\fscx112\\fscy112}${visible}{\\c&H00FFFFFF&\\fscx100\\fscy100}` : visible;
  }).join(" ")).join("\\N");
  // A slight tilt makes the block feel energetic; the rotation origin is the block's centre-bottom.
  const tiltName = style.brand?.tilt;
  const tilt = tiltName === "none" ? 0 : tiltName === "left" ? -3 : tiltName === "right" ? 3 : variant % 2 === 0 ? -3 : 3;
  const marginV = Math.round(height * TEXT_BOTTOM_MARGIN);
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cover,Impact,${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H78000000,0,0,0,0,100,100,1,0,1,${Math.round((fontSize / 14) * look.outlineScale)},${Math.round(fontSize / 22)},2,40,40,${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,0:00:00.00,0:00:05.00,Cover,,0,0,0,,{\\org(${width / 2},${height - marginV})\\frz${tilt}}${body}`,
    ...(arrow ? [arrowEvent(arrow)] : []),
    "",
  ].join("\n");
}

/** 9:16 window over the source that makes the face big and keeps it in the upper half, above the text. */
export function thumbnailCrop(moment: Pick<ThumbnailMoment, "face" | "sourceWidth" | "sourceHeight">) {
  const { sourceWidth: W, sourceHeight: H, face } = moment;
  const ratio = OUTPUT_WIDTH / OUTPUT_HEIGHT;
  // A face about a quarter of the cover's height reads well on a phone; never zoom past 1.8x.
  let height = face ? Math.min(H, Math.max(H / 1.8, (face.height * H) / 0.26)) : H;
  let width = height * ratio;
  if (width > W) {
    width = W;
    height = Math.min(H, width / ratio);
  }
  const centreX = face ? face.cx * W : W / 2;
  const centreY = face ? face.cy * H : H / 2;
  const x = Math.min(Math.max(0, centreX - width / 2), W - width);
  // Face centre at ~27% from the top of the cover; the text block takes the part below it.
  const y = Math.min(Math.max(0, centreY - height * FACE_CENTRE_AT), H - height);
  const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
  return { width: even(width), height: even(height), x: Math.floor(x), y: Math.floor(y) };
}

/** Grabs the frame, frames it, boosts it and draws the text: one JPEG of 1080x1920. */
export async function renderThumbnail(options: { workDirectory: string; sourcePath: string; moment: ThumbnailMoment; text: string; highlight: string | null; variant?: number; /** false draws no arrow. */ arrow?: boolean; /** The channel's cover style (colour, tilt, logo). */ brand?: CoverBrand | null }) {
  const variant = options.variant ?? 0;
  const crop = thumbnailCrop(options.moment);
  // How bright and busy the picture is behind the text, so the letters stay readable on a phone. Any failure keeps the usual look.
  const look = process.env.COVER_LEGIBILITY === "false" ? NEUTRAL_LOOK : coverLook(options.moment, crop, await probeBackdrop(options, crop).catch(() => null));
  // Referenced by relative name with cwd = workDirectory, which avoids filter-graph path escaping on Windows.
  await writeFile(join(options.workDirectory, "cover.ass"), buildThumbnailAss(options.text, options.highlight, variant, options.arrow === false ? null : coverArrow(options.moment, crop), OUTPUT_WIDTH, OUTPUT_HEIGHT, { brand: options.brand, look }), "utf8");
  const filter = [
    `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,
    `scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:flags=lanczos,setsar=1`,
    // Punchier colours and a touch of sharpening, like hand-made covers.
    "eq=contrast=1.12:saturation=1.35:brightness=0.015",
    "unsharp=5:5:0.8",
    // Darken the part behind the text progressively so the white letters stand out on any background.
    "format=rgb24",
    `geq=r='r(X,Y)*(1-${look.darken}*clip((Y-H*0.4)/(H*0.4),0,1))':g='g(X,Y)*(1-${look.darken}*clip((Y-H*0.4)/(H*0.4),0,1))':b='b(X,Y)*(1-${look.darken}*clip((Y-H*0.4)/(H*0.4),0,1))'`,
    "vignette=angle=PI/5",
    "ass=cover.ass",
  ].join(",");
  const output = "cover.jpg";
  await run(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-ss", options.moment.t.toFixed(3), "-i", options.sourcePath, "-frames:v", "1", "-vf", filter, "-q:v", "2", output], { cwd: options.workDirectory, timeoutMs: 60_000 });
  // The channel's logo in the corner, in a second pass so a cover without it is exactly what it always was.
  if (options.brand?.logoPath) {
    const branded = await addLogo(options.workDirectory, output, options.brand.logoPath).catch(() => null);
    if (branded) return join(options.workDirectory, branded);
  }
  return join(options.workDirectory, output);
}

/** A small grey copy of the cropped picture (what the cover will show), to measure the area behind the text. */
async function probeBackdrop(options: { workDirectory: string; sourcePath: string; moment: ThumbnailMoment }, crop: { width: number; height: number; x: number; y: number }) {
  const file = "backdrop.gray";
  await run(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-ss", options.moment.t.toFixed(3), "-i", options.sourcePath, "-frames:v", "1",
    "-vf", `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=${PROBE_WIDTH}:${PROBE_HEIGHT},format=gray`, "-f", "rawvideo", file], { cwd: options.workDirectory, timeoutMs: 30_000 });
  const gray = await readFile(join(options.workDirectory, file));
  return gray.length === PROBE_WIDTH * PROBE_HEIGHT ? measureBackdrop(gray) : null;
}

/** Logo diameter and its place in the top-left corner of the 1080x1920 cover, clear of the face and of the app's own buttons. */
const LOGO_SIZE = 190;
const LOGO_LEFT = 56;
const LOGO_TOP = 70;

async function addLogo(workDirectory: string, cover: string, logoPath: string) {
  const output = "cover-brand.jpg";
  // The logo is cut to a circle, like the channel's avatar.
  const circle = `[1:v]scale=${LOGO_SIZE}:${LOGO_SIZE}:force_original_aspect_ratio=increase,crop=${LOGO_SIZE}:${LOGO_SIZE},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),W/2),255,0)'[logo]`;
  await run(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", cover, "-i", logoPath, "-filter_complex", `${circle};[0:v][logo]overlay=${LOGO_LEFT}:${LOGO_TOP}`, "-frames:v", "1", "-q:v", "2", output], { cwd: workDirectory, timeoutMs: 60_000 });
  return output;
}
