// Social networks a clip can be published to, their limits, and how a post's text is put together.
// Pure: shared by the web (publish panel) and the worker (publishing).

export const SOCIAL_PLATFORMS = ["youtube", "instagram", "tiktok"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const PLATFORM_LABELS: Record<SocialPlatform, string> = { youtube: "YouTube Shorts", instagram: "Instagram Reels", tiktok: "TikTok" };

/** Text limits of each network (characters), and how many hashtags read well there. */
export const PLATFORM_LIMITS: Record<SocialPlatform, { title: number; caption: number; hashtags: number }> = {
  youtube: { title: 100, caption: 5000, hashtags: 5 },
  instagram: { title: 0, caption: 2200, hashtags: 8 },
  tiktok: { title: 0, caption: 2200, hashtags: 6 },
};

/** The text of one post: YouTube has a title; Instagram and TikTok only the caption. Hashtags without "#". */
export type PostCopy = { title?: string; caption: string; hashtags: string[] };
export type SocialCopy = Partial<Record<SocialPlatform, PostCopy>> & { writtenAt?: string };

/** "#Gol del año!" → "goldelaño": letters and digits only, as the networks link them. */
export function normalizeHashtag(tag: string) {
  return tag.normalize("NFC").replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "").slice(0, 60);
}

/** Hashtags without repeats (ignoring case), the channel's own first, up to the network's number. */
export function mergeHashtags(own: string[], channel: string[], limit: number) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of [...channel, ...own].map(normalizeHashtag)) {
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The final text sent to the network: the caption and then the hashtags, cut to the network's limit without
 * breaking a hashtag. YouTube Shorts also gets "#Shorts" so it is listed as a Short.
 */
export function composePost(platform: SocialPlatform, copy: PostCopy, channelHashtags: string[] = []) {
  const limits = PLATFORM_LIMITS[platform];
  const tags = mergeHashtags(platform === "youtube" ? [...copy.hashtags, "Shorts"] : copy.hashtags, channelHashtags, limits.hashtags + (platform === "youtube" ? 1 : 0));
  const tagLine = tags.map((tag) => `#${tag}`).join(" ");
  const room = limits.caption - (tagLine ? tagLine.length + 2 : 0);
  const caption = copy.caption.trim().slice(0, Math.max(0, room)).trim();
  const text = [caption, tagLine].filter(Boolean).join("\n\n");
  const title = platform === "youtube" ? (copy.title?.trim() || caption.split("\n")[0] || "Clip").slice(0, limits.title) : undefined;
  return { title, text, tags };
}

/** Problems that stop a post before it is sent (shown in the publish panel). */
export function postProblems(platform: SocialPlatform, copy: PostCopy) {
  const problems: string[] = [];
  if (platform === "youtube" && !copy.title?.trim()) problems.push("Falta el título de YouTube.");
  if (platform === "youtube" && /[<>]/.test(copy.title ?? "")) problems.push("YouTube no acepta los signos < y > en el título.");
  if (!copy.caption.trim() && platform !== "youtube") problems.push("Falta el texto de la publicación.");
  return problems;
}

/** How a post goes out. "draft": TikTok sends it to the app's inbox to finish there. */
export const POST_MODES = ["public", "private", "draft"] as const;
export type PostMode = (typeof POST_MODES)[number];

export const POST_STATES = ["scheduled", "publishing", "processing", "published", "draft_sent", "failed", "cancelled"] as const;
export type PostState = (typeof POST_STATES)[number];
export const POST_STATE_LABELS: Record<PostState, string> = {
  scheduled: "Programada",
  publishing: "Subiendo",
  processing: "La red la está procesando",
  published: "Publicada",
  draft_sent: "Enviada como borrador",
  failed: "Falló",
  cancelled: "Cancelada",
};

/** When the worker should handle a post: now, or at its time. YouTube uploads at once and publishes at its time itself. */
export function queueStart(platform: SocialPlatform, scheduledAt: Date, now = Date.now()) {
  return platform === "youtube" || scheduledAt.getTime() <= now ? new Date(now) : scheduledAt;
}
