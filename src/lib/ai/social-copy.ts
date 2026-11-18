// Post texts for each network, written by the AI chosen for clips: a YouTube Shorts title and description, an
// Instagram Reels caption and a TikTok caption, with hashtags, in the clip's language and the channel's tone.
// If the AI fails, texts built from the clip's own title, hook and hashtags are used instead.

import { z } from "zod";
import type { ClipModelConfig } from "@/lib/ai/clips";
import { completeText } from "@/lib/ai/thumbnail-text";
import { normalizeHashtag, type PostCopy, type SocialCopy } from "@/lib/social/platforms";

export type CopyClip = { title: string; hook: string; excerpt: string; hashtags: string[]; language: string | null };
export type CopyChannel = { name: string; tone?: string | null; hashtags?: string[] };

const SYSTEM = "You are a senior social media editor for short vertical videos. You write titles and captions that make people stop scrolling and watch to the end, faithful to what the clip really shows. Never invent facts, names, results or quotes. Write naturally in the clip's language, like a person, not like an ad.";

export function buildCopyPrompt(clip: CopyClip, channel: CopyChannel) {
  return [
    `Write the post texts for this clip in the clip's language${clip.language ? ` (${clip.language})` : ""}.`,
    `Channel: ${channel.name.replace(/[\r\n<>]/g, " ").slice(0, 80)}.${channel.tone ? ` Channel tone: ${channel.tone.replace(/[\r\n<>]/g, " ").slice(0, 200)}.` : ""}`,
    "<clip>",
    `title: ${clip.title}`,
    `hook: ${clip.hook}`,
    `transcript excerpt: ${clip.excerpt.slice(0, 1500)}`,
    `suggested hashtags: ${clip.hashtags.join(", ")}`,
    "</clip>",
    "Rules per network:",
    "- youtube: \"title\" up to 90 characters, a curiosity gap that the clip resolves, no clickbait lies; \"caption\" 1-3 short sentences that add context; 3-5 hashtags.",
    "- instagram: \"caption\" with a strong first line (it is the only one shown before \"more\"), 2-4 short lines, a question or call to comment at the end; 5-8 hashtags mixing broad and specific.",
    "- tiktok: \"caption\" short and punchy (under 150 characters), conversational; 3-6 hashtags.",
    "Hashtags without the # sign, no spaces inside a hashtag. Do not repeat the same sentence across networks.",
    "Reply with minified JSON only: {\"youtube\":{\"title\":string,\"caption\":string,\"hashtags\":[string]},\"instagram\":{\"caption\":string,\"hashtags\":[string]},\"tiktok\":{\"caption\":string,\"hashtags\":[string]}}",
  ].join("\n");
}

const postSchema = z.object({ title: z.string().optional(), caption: z.string(), hashtags: z.array(z.string()).default([]) });
const replySchema = z.object({ youtube: postSchema, instagram: postSchema, tiktok: postSchema });

/** Reads the AI reply (tolerates code fences and text around the JSON). */
export function parseCopyReply(reply: string): SocialCopy | null {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = replySchema.safeParse(JSON.parse(reply.slice(start, end + 1)));
    if (!parsed.success) return null;
    const clean = (post: z.infer<typeof postSchema>, withTitle: boolean): PostCopy => ({
      ...(withTitle ? { title: (post.title ?? "").replace(/[<>]/g, "").trim().slice(0, 100) } : {}),
      caption: post.caption.trim().slice(0, 2000),
      hashtags: post.hashtags.map(normalizeHashtag).filter(Boolean).slice(0, 10),
    });
    const copy = { youtube: clean(parsed.data.youtube, true), instagram: clean(parsed.data.instagram, false), tiktok: clean(parsed.data.tiktok, false) };
    return copy.youtube.title && copy.instagram.caption && copy.tiktok.caption ? copy : null;
  } catch {
    return null;
  }
}

/** Texts from the clip itself, when the AI is not available. */
export function fallbackCopy(clip: CopyClip): SocialCopy {
  const tags = clip.hashtags.map(normalizeHashtag).filter(Boolean);
  const hook = clip.hook.trim();
  return {
    youtube: { title: clip.title.replace(/[<>]/g, "").slice(0, 100), caption: hook, hashtags: tags.slice(0, 5) },
    instagram: { caption: `${hook}\n\n¿Tú qué opinas? Te leo en los comentarios 👇`, hashtags: tags.slice(0, 8) },
    tiktok: { caption: hook.slice(0, 150), hashtags: tags.slice(0, 6) },
  };
}

export async function writeSocialCopy(config: ClipModelConfig, clip: CopyClip, channel: CopyChannel): Promise<SocialCopy | null> {
  const prompt = buildCopyPrompt(clip, channel);
  // Free models sometimes answer with prose instead of the JSON; one more try usually fixes it.
  return parseCopyReply(await completeText(config, prompt, SYSTEM, 1400)) ?? parseCopyReply(await completeText(config, prompt, SYSTEM, 1400));
}
