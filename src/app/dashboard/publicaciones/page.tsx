import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, socialAccounts, socialPosts } from "@/lib/db/schema";
import { AppShell } from "@/app/dashboard/app-shell";
import { readActiveChannel } from "@/lib/channels-server";
import { PLATFORM_LABELS, POST_STATE_LABELS, type PostState, type SocialPlatform } from "@/lib/social/platforms";
import { PostActions, RefreshStatsButton } from "@/app/dashboard/publicaciones/post-actions";

export const dynamic = "force-dynamic";

const dayKey = (date: Date) => new Intl.DateTimeFormat("es-CO", { year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const dayLabel = (date: Date) => new Intl.DateTimeFormat("es-CO", { weekday: "short", day: "numeric", month: "short" }).format(date);
const timeLabel = (date: Date) => new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short" }).format(date);

/** The channel's posts of the last 90 days, and the next 14 days of the calendar. */
async function loadPublication(ownerId: string, channelId: string | null) {
  const now = Date.now();
  const since = new Date(now - 90 * 24 * 3600 * 1000);
  const posts = await getDatabase().select({
    id: socialPosts.id, platform: socialPosts.platform, mode: socialPosts.mode, state: socialPosts.state, scheduledAt: socialPosts.scheduledAt, url: socialPosts.url,
    errorMessage: socialPosts.errorMessage, stats: socialPosts.stats, clipTitle: clips.title, clipId: clips.id, projectId: clips.projectId, account: socialAccounts.name,
  }).from(socialPosts).innerJoin(clips, eq(clips.id, socialPosts.clipId)).leftJoin(socialAccounts, eq(socialAccounts.id, socialPosts.accountId))
    .where(and(eq(socialPosts.ownerId, ownerId), channelId ? eq(socialPosts.channelId, channelId) : isNull(socialPosts.channelId), gte(socialPosts.scheduledAt, since)))
    .orderBy(desc(socialPosts.scheduledAt)).limit(300);
  const upcoming = posts.filter((post) => ["scheduled", "publishing", "processing"].includes(post.state)).sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  const history = posts.filter((post) => !["scheduled", "publishing", "processing"].includes(post.state));
  const published = posts.filter((post) => post.state === "published");
  const totals = published.reduce((sum, post) => ({ views: sum.views + (post.stats?.views ?? 0), likes: sum.likes + (post.stats?.likes ?? 0), comments: sum.comments + (post.stats?.comments ?? 0) }), { views: 0, likes: 0, comments: 0 });
  const best = [...published].sort((a, b) => (b.stats?.views ?? 0) - (a.stats?.views ?? 0))[0];
  // The next two weeks, with how many posts go out each day.
  const days = Array.from({ length: 14 }, (_, index) => new Date(now + index * 24 * 3600 * 1000));
  const perDay = new Map<string, number>();
  for (const post of upcoming) perDay.set(dayKey(post.scheduledAt), (perDay.get(dayKey(post.scheduledAt)) ?? 0) + 1);
  return { upcoming, history, published, totals, best, days, perDay };
}

/** "Publicación": the channel's calendar (what goes out and when), its history and how its posts are doing. */
export default async function PublicationPage() {
  const session = await getSession(await headers());
  if (!session) redirect("/login");
  const active = await readActiveChannel(session.user.id);
  if (!active) redirect("/channels");
  const channel = active.kind === "channel" ? active.channel : null;
  const { upcoming, history, published, totals, best, days, perDay } = await loadPublication(session.user.id, channel?.id ?? null);
  type PostRow = (typeof upcoming)[number];

  const row = (post: PostRow) => <div key={post.id} className={`publication-row state-${post.state}`}>
    <span className={`publication-platform platform-${post.platform}`}>{PLATFORM_LABELS[post.platform as SocialPlatform]}</span>
    <div className="publication-main">
      <a href={`/dashboard/projects/${post.projectId}#clip-${post.clipId}`}>{post.clipTitle}</a>
      <small>{timeLabel(post.scheduledAt)}{post.account ? ` · ${post.account}` : ""} · {POST_STATE_LABELS[post.state as PostState]}{post.mode === "private" ? " (privado)" : post.mode === "draft" ? " (borrador)" : ""}</small>
      {post.errorMessage && <small className="publish-error">{post.errorMessage}</small>}
    </div>
    {post.stats && <span className="publication-stats">{(post.stats.views ?? 0).toLocaleString("es-CO")} vistas · {(post.stats.likes ?? 0).toLocaleString("es-CO")} me gusta</span>}
    {post.url && <a className="text-link" href={post.url} target="_blank" rel="noreferrer">Ver</a>}
    <PostActions postId={post.id} state={post.state as PostState} />
  </div>;

  return <AppShell user={session.user} active="publication" crumbs={[{ label: "Inicio", href: "/dashboard" }, { label: "Publicación" }]}>
    <div className="section-row"><h2>Publicación{channel ? ` · ${channel.name}` : " · Sin canal"}</h2><RefreshStatsButton /></div>
    <div className="publication-summary">
      <div><b>{published.length}</b><small>publicados (90 días)</small></div>
      <div><b>{totals.views.toLocaleString("es-CO")}</b><small>vistas</small></div>
      <div><b>{totals.likes.toLocaleString("es-CO")}</b><small>me gusta</small></div>
      <div><b>{upcoming.length}</b><small>programados</small></div>
      {best?.stats?.views ? <div className="publication-best"><small>Mejor clip</small><b>{best.clipTitle}</b><small>{best.stats.views.toLocaleString("es-CO")} vistas en {PLATFORM_LABELS[best.platform as SocialPlatform]}</small></div> : null}
    </div>
    <div className="publication-days">{days.map((day) => {
      const count = perDay.get(dayKey(day)) ?? 0;
      return <div key={day.toISOString()} className={`publication-day${count ? " busy" : ""}`}><small>{dayLabel(day)}</small><b>{count || "·"}</b></div>;
    })}</div>
    <h3 className="publication-heading">Próximas</h3>
    {upcoming.length ? upcoming.map(row) : <p className="publish-note">No hay nada programado. Abre un clip y toca «Publicar» para programarlo.</p>}
    <h3 className="publication-heading">Historial</h3>
    {history.length ? history.map(row) : <p className="publish-note">Todavía no hay publicaciones de este canal.</p>}
    <p className="publish-note">Los resultados se actualizan solos uno y tres días después de publicar; con «Actualizar resultados» los traes ahora. Con ellos la app aprende qué clips funcionan en este canal y busca más parecidos.</p>
  </AppShell>;
}
