import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { socialAccounts, socialPosts } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { getJobQueue, SOCIAL_QUEUE } from "@/lib/queue";
import { loadClipForSocial } from "@/lib/social/clip-context";
import { composePost, POST_MODES, postProblems, queueStart, SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/platforms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  accountId: z.string().uuid(),
  mode: z.enum(POST_MODES),
  title: z.string().trim().max(100).optional(),
  caption: z.string().max(2200),
  hashtags: z.array(z.string().max(60)).max(15),
  scheduledAt: z.string().datetime({ offset: true }).optional(),
}).strict();
const requestSchema = z.object({ posts: z.array(postSchema).min(1).max(6) }).strict();

/** Publishes the clip now or schedules it, on the chosen accounts of its channel. */
export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Datos de publicación no válidos." }, { status: 400 });
  const ownerId = session.user.id;
  const loaded = await loadClipForSocial(ownerId, (await params).clipId);
  if (!loaded) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
  if (loaded.clip.renderState !== "completed" || !loaded.clip.renderObjectKey) return NextResponse.json({ message: "Primero renderiza el clip." }, { status: 409 });
  const db = getDatabase();
  const accountIds = [...new Set(parsed.data.posts.map((post) => post.accountId))];
  const accounts = await db.select({ id: socialAccounts.id, platform: socialAccounts.platform }).from(socialAccounts).where(and(eq(socialAccounts.ownerId, ownerId), inArray(socialAccounts.id, accountIds)));
  const now = Date.now();
  const rows: Array<typeof socialPosts.$inferInsert> = [];
  for (const post of parsed.data.posts) {
    const account = accounts.find((item) => item.id === post.accountId);
    if (!account || account.platform !== post.platform) return NextResponse.json({ message: "Una de las cuentas no está conectada." }, { status: 400 });
    const problems = postProblems(post.platform, { title: post.title, caption: post.caption, hashtags: post.hashtags });
    if (problems.length) return NextResponse.json({ message: problems[0] }, { status: 400 });
    const scheduledAt = post.scheduledAt ? new Date(post.scheduledAt) : new Date(now);
    if (scheduledAt.getTime() < now - 60_000 || scheduledAt.getTime() > now + 180 * 24 * 3600 * 1000) return NextResponse.json({ message: "La fecha debe ser futura y dentro de los próximos 6 meses." }, { status: 400 });
    if (post.platform === "instagram" && post.mode !== "public") return NextResponse.json({ message: "Instagram solo permite publicar en público." }, { status: 400 });
    if (post.platform === "youtube" && post.mode === "draft") return NextResponse.json({ message: "YouTube no tiene borradores: usa privado." }, { status: 400 });
    const composed = composePost(post.platform, { title: post.title, caption: post.caption, hashtags: post.hashtags }, loaded.channel?.hashtags ?? []);
    rows.push({ ownerId, clipId: loaded.clip.id, channelId: loaded.channel?.id ?? null, accountId: post.accountId, platform: post.platform, mode: post.mode, title: composed.title ?? null, caption: composed.text, scheduledAt, state: "scheduled" });
  }
  const created = await db.insert(socialPosts).values(rows).returning({ id: socialPosts.id, platform: socialPosts.platform, scheduledAt: socialPosts.scheduledAt });
  try {
    const queue = await getJobQueue();
    for (const post of created) {
      await queue.send(SOCIAL_QUEUE, { postId: post.id, ownerId }, { startAfter: queueStart(post.platform as SocialPlatform, post.scheduledAt, now), singletonKey: `post:${post.id}` });
    }
  } catch {
    await db.update(socialPosts).set({ state: "failed", errorMessage: "La cola de procesamiento no está disponible.", updatedAt: new Date() }).where(inArray(socialPosts.id, created.map((post) => post.id)));
    return NextResponse.json({ message: "No se pudo enviar a la cola. ¿Está abierto Clip IA?" }, { status: 503 });
  }
  return NextResponse.json({ posts: created }, { status: 201, headers: noStore });
}
