import { z } from "zod";
import { DURATION_PRESETS, type ClipContentMode, type ClipLayout, type DurationPreset } from "@/lib/clips/select";
import { CAPTION_STYLES, type CaptionCustomization, type CaptionStyle } from "@/lib/clips/caption-style";
import { RENDER_PRESETS, type RenderPreset } from "@/lib/video/render-presets";

// Channel profiles: each channel the creator publishes to has its own projects, clips and starting settings.
// The chosen channel lives in a cookie; projects without a channel show up under "Sin canal".

export const CHANNEL_COOKIE = "clipia_channel";
/** Cookie value for the projects that belong to no channel yet. */
export const NO_CHANNEL = "none";

export const CHANNEL_MODES = ["auto", "follow", "exterior", "motion", "crop", "blur", "kick_streamer", "music", "hook", "humor", "king_league_italy", "movie_story", "movie_highlights"] as const;
export type ChannelMode = (typeof CHANNEL_MODES)[number];
export const CHANNEL_MODE_LABELS: Record<ChannelMode, string> = {
  auto: "Automático (recomendado)",
  follow: "Seguir al hablante",
  exterior: "Cámara exterior",
  motion: "Seguir la acción",
  crop: "Recorte fijo 9:16",
  blur: "Cuadro completo",
  kick_streamer: "Streamer de Kick",
  music: "Música",
  hook: "Hook",
  humor: "Humor",
  king_league_italy: "King League Italy",
  movie_story: "Película: resumen narrado",
  movie_highlights: "Película: mejores escenas",
};

/** Colours offered for channels without a logo (the circle shows the initials on this colour). */
export const CHANNEL_COLORS = ["#7c5cff", "#00c896", "#ff4f86", "#ffae1f", "#2f9bff", "#ff6a2b", "#8bd13f", "#b45cff"] as const;

/** Clip counts offered when starting a video (the same list as the new-video form). */
export const CLIP_COUNT_OPTIONS = [3, 5, 8, 12, 20] as const;
const nearestCount = (value: number) => CLIP_COUNT_OPTIONS.reduce((best, option) => (Math.abs(option - value) < Math.abs(best - value) ? option : best), 8 as number);

/** How the covers (thumbnails) of the channel look: a fixed highlight colour and tilt, and its logo in the corner. "auto" varies them as before. */
export const COVER_ACCENTS = ["auto", "yellow", "green", "red", "blue"] as const;
export const COVER_TILTS = ["auto", "left", "right", "none"] as const;
export const COVER_ACCENT_LABELS: Record<(typeof COVER_ACCENTS)[number], string> = { auto: "Cambia en cada portada", yellow: "Amarillo", green: "Verde", red: "Rojo", blue: "Azul" };
export const COVER_TILT_LABELS: Record<(typeof COVER_TILTS)[number], string> = { auto: "Alterna en cada portada", left: "Inclinado a la izquierda", right: "Inclinado a la derecha", none: "Recto" };
export type CoverStyle = { accent?: (typeof COVER_ACCENTS)[number]; tilt?: (typeof COVER_TILTS)[number]; logo?: boolean };

/** `tone` and `hashtags` shape the post texts of the channel (lib/ai/social-copy). `coverStyle` shapes its covers (lib/video/thumbnail). */
export type ChannelDefaults = { mode?: ChannelMode; duration?: DurationPreset; maxClips?: number; captionStyle?: CaptionStyle; captionCustomization?: CaptionCustomization; renderPreset?: RenderPreset; tone?: string; hashtags?: string[]; coverStyle?: CoverStyle };

const durationKeys = Object.keys(DURATION_PRESETS) as [DurationPreset, ...DurationPreset[]];
export const channelDefaultsSchema = z.object({
  mode: z.enum(CHANNEL_MODES).optional(),
  duration: z.enum(durationKeys).optional(),
  maxClips: z.number().int().min(1).max(20).optional(),
  captionStyle: z.enum(CAPTION_STYLES).optional(),
  captionCustomization: z.object({
    scale: z.number().int().min(70).max(125).optional(),
    highlightColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
    position: z.enum(["auto", "top", "bottom"]).optional(),
  }).strict().optional(),
  renderPreset: z.enum(Object.keys(RENDER_PRESETS) as [RenderPreset, ...RenderPreset[]]).optional(),
  tone: z.string().trim().max(200).optional(),
  hashtags: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  coverStyle: z.object({ accent: z.enum(COVER_ACCENTS).optional(), tilt: z.enum(COVER_TILTS).optional(), logo: z.boolean().optional() }).strict().optional(),
}).strict();

export const channelFieldsSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  sourceUrl: z.union([z.literal(""), z.string().trim().url().max(300)]).optional(),
  defaults: channelDefaultsSchema,
}).strict();

export const MAX_LOGO_BYTES = 3 * 1024 * 1024;
export const LOGO_TYPES: Record<string, "png" | "jpg" | "webp"> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** Up to two letters for the circle of a channel without a logo: "Millonarios Miami" → "MM". */
export function channelInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

/** Starting values of the "new video" form for this channel. */
export function quickStartDefaults(defaults?: ChannelDefaults | null): { layout: ClipLayout; contentMode: ClipContentMode; duration: DurationPreset; maxClips: number; autoLayout: boolean } {
  const mode = defaults?.mode ?? "follow";
  const contentModes: ClipContentMode[] = ["kick_streamer", "music", "hook", "humor", "king_league_italy", "movie_story", "movie_highlights"];
  const contentMode = contentModes.includes(mode as ClipContentMode) ? mode as ClipContentMode : "general";
  return {
    autoLayout: mode === "auto",
    layout: contentMode !== "general" || mode === "auto" ? "follow" : mode as ClipLayout,
    contentMode,
    duration: defaults?.duration ?? "auto",
    maxClips: nearestCount(defaults?.maxClips ?? 8),
  };
}

/** Channel pictures are only fetched from the platforms' own image servers. */
export function isAllowedAvatarUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    return /(^|\.)(ggpht\.com|googleusercontent\.com|ytimg\.com|kick\.com|cdninstagram\.com|tiktokcdn\.com|tiktokcdn-us\.com|fbcdn\.net)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/** Channel links whose name and picture can be looked up. */
export function isChannelLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)(youtube\.com|kick\.com|tiktok\.com|instagram\.com|twitch\.tv)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

export type ChannelThumbnail = { id?: string; url?: string; width?: number; height?: number };

/** Picks the channel picture: YouTube calls the round one "avatar"; otherwise the largest square image. */
export function channelAvatar(thumbnails: ChannelThumbnail[]) {
  const usable = thumbnails.filter((item) => item.url && isAllowedAvatarUrl(item.url));
  const avatar = usable.find((item) => item.id === "avatar_uncropped") ?? usable.find((item) => /avatar/i.test(item.id ?? ""));
  if (avatar) return avatar.url!;
  const square = usable.filter((item) => item.width && item.height && Math.abs(item.width - item.height) <= 2).sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  return square[0]?.url ?? null;
}
