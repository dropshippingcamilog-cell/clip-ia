import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, transcripts } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { resolveAi } from "@/lib/ai/settings";
import { withProviderWaits } from "@/lib/ai/rate-limit";
import { fallbackCopy, writeSocialCopy } from "@/lib/ai/social-copy";
import { loadClipForSocial, socialPanelData } from "@/lib/social/clip-context";
import { normalizeHashtag, type SocialCopy } from "@/lib/social/platforms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ clipId: string }> };

/** Everything the publish panel shows for a clip. */
export async function GET(request: Request, { params }: Params) {
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const data = await socialPanelData(session.user.id, (await params).clipId).catch(() => null);
  return data ? NextResponse.json(data, { headers: noStore }) : NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
}

/** Writes the post texts for each network with the AI (or from the clip itself when the AI is not available). */
export async function POST(request: Request, { params }: Params) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const loaded = await loadClipForSocial(session.user.id, (await params).clipId);
  if (!loaded) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
  const { clip, channel } = loaded;
  const [transcript] = await getDatabase().select({ language: transcripts.language }).from(transcripts).where(eq(transcripts.jobId, clip.transcriptJobId)).limit(1);
  const kingLeagueMode = clip.renderOptions?.contentMode === "king_league_italy";
  const campaignTags = kingLeagueMode ? ["KLClip", "KingsCupItaly", "Italia"] : [];
  const copyClip = {
    title: clip.title,
    hook: clip.hook,
    excerpt: clip.excerpt,
    hashtags: [...new Set([...clip.hashtags, ...campaignTags])],
    language: kingLeagueMode ? "Italian" : transcript?.language ?? null,
  };
  let copy: SocialCopy | null = null;
  let note: string | null = null;
  const ai = await resolveAi("clips").catch(() => null);
  if (ai) {
    copy = await withProviderWaits(() => writeSocialCopy(ai, copyClip, { name: channel?.name ?? "Clip IA", tone: channel?.tone, hashtags: channel?.hashtags }), { maxWaitSeconds: 60, maxTotalWaitSeconds: 120, maxAttempts: 2 })
      .catch((error: unknown) => { note = `La IA no pudo escribir los textos (${error instanceof Error ? error.message : "error"}); se usaron textos del clip.`; return null; });
  } else note = "No hay IA configurada; se usaron textos del clip.";
  copy ??= fallbackCopy(copyClip);
  if (kingLeagueMode) {
    const requiredTags = campaignTags.map(normalizeHashtag).filter(Boolean);
    for (const post of [copy.youtube, copy.instagram, copy.tiktok]) {
      if (post) post.hashtags = [...new Set([...requiredTags, ...post.hashtags])].slice(0, 10);
    }
  }
  copy.writtenAt = new Date().toISOString();
  await getDatabase().update(clips).set({ socialCopy: copy }).where(eq(clips.id, clip.id));
  return NextResponse.json({ copy, note }, { headers: noStore });
}

const postCopy = z.object({ title: z.string().trim().max(100).optional(), caption: z.string().max(2200), hashtags: z.array(z.string().max(60)).max(15) });
const saveSchema = z.object({ youtube: postCopy.optional(), instagram: postCopy.optional(), tiktok: postCopy.optional() }).strict();

/** Saves the texts the creator edited. */
export async function PUT(request: Request, { params }: Params) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const parsed = saveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Textos no válidos." }, { status: 400 });
  const clean = (copy?: z.infer<typeof postCopy>) => copy && { ...copy, hashtags: copy.hashtags.map(normalizeHashtag).filter(Boolean) };
  const copy: SocialCopy = { youtube: clean(parsed.data.youtube), instagram: clean(parsed.data.instagram), tiktok: clean(parsed.data.tiktok), writtenAt: new Date().toISOString() };
  const [saved] = await getDatabase().update(clips).set({ socialCopy: copy }).where(and(eq(clips.id, (await params).clipId), eq(clips.ownerId, session.user.id))).returning({ id: clips.id });
  return saved ? NextResponse.json({ ok: true }, { headers: noStore }) : NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
}
