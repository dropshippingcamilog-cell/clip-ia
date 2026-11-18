"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { composePost, PLATFORM_LABELS, PLATFORM_LIMITS, POST_STATE_LABELS, SOCIAL_PLATFORMS, type PostCopy, type PostMode, type PostState, type SocialCopy, type SocialPlatform } from "@/lib/social/platforms";

type Account = { id: string; platform: SocialPlatform; name: string; avatarUrl: string | null };
type Post = { id: string; platform: SocialPlatform; mode: PostMode; state: PostState; scheduledAt: string; url: string | null; errorMessage: string | null; stats: { views?: number; likes?: number; comments?: number } | null; accountId: string | null };
type PanelData = { copy: SocialCopy | null; channel: { id: string; name: string; hashtags: string[] } | null; accounts: Account[]; posts: Post[]; apps: Record<SocialPlatform, boolean>; renderReady: boolean };

const MODES: Record<SocialPlatform, Array<{ value: PostMode; label: string }>> = {
  youtube: [{ value: "public", label: "Público" }, { value: "private", label: "Privado" }],
  instagram: [{ value: "public", label: "Público" }],
  tiktok: [{ value: "draft", label: "Borrador (lo terminas en la app de TikTok)" }, { value: "public", label: "Público (privado hasta que TikTok apruebe la app)" }, { value: "private", label: "Solo yo" }],
};

const emptyCopy = (): PostCopy => ({ title: "", caption: "", hashtags: [] });
const tagsText = (tags: string[]) => tags.map((tag) => `#${tag}`).join(" ");
const parseTags = (value: string) => value.split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "").trim()).filter(Boolean);
const formatDate = (value: string) => new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** "Publicar" on a rendered clip: texts per network (AI), copy and download, and publish now or later. */
export function PublishButton({ clipId, className = "asset-action-button clip-publish-button", children = "Publicar" }: { clipId: string; className?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={className} onClick={() => setOpen(true)}>{children}</button>
    {open && <PublishPanel clipId={clipId} onClose={() => setOpen(false)} />}
  </>;
}

function PublishPanel({ clipId, onClose }: { clipId: string; onClose: () => void }) {
  const [data, setData] = useState<PanelData | null>(null);
  const [tab, setTab] = useState<SocialPlatform>("youtube");
  const [copy, setCopy] = useState<Record<SocialPlatform, PostCopy>>({ youtube: emptyCopy(), instagram: emptyCopy(), tiktok: emptyCopy() });
  const [tagDrafts, setTagDrafts] = useState<Record<SocialPlatform, string>>({ youtube: "", instagram: "", tiktok: "" });
  const [accountId, setAccountId] = useState<Record<SocialPlatform, string>>({ youtube: "", instagram: "", tiktok: "" });
  const [mode, setMode] = useState<Record<SocialPlatform, PostMode>>({ youtube: "public", instagram: "public", tiktok: "draft" });
  const [when, setWhen] = useState<"now" | "later">("now");
  const [scheduledAt, setScheduledAt] = useState(() => localInput(new Date(Date.now() + 3600 * 1000)));
  const [busy, setBusy] = useState<"" | "load" | "write" | "save" | "publish">("load");
  const [message, setMessage] = useState("");

  function applyCopy(next: SocialCopy | null) {
    const filled = { youtube: next?.youtube ?? emptyCopy(), instagram: next?.instagram ?? emptyCopy(), tiktok: next?.tiktok ?? emptyCopy() };
    setCopy(filled);
    setTagDrafts({ youtube: tagsText(filled.youtube.hashtags), instagram: tagsText(filled.instagram.hashtags), tiktok: tagsText(filled.tiktok.hashtags) });
  }

  async function fetchPanel() {
    const response = await fetch(`/api/clips/${clipId}/social`, { cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { data: body as PanelData } : { error: (body.message as string | undefined) ?? "No se pudo cargar." };
  }

  async function reload() {
    const result = await fetchPanel();
    if (result.data) setData(result.data);
  }

  async function write() {
    setBusy("write");
    setMessage("");
    const response = await fetch(`/api/clips/${clipId}/social`, { method: "POST" });
    const body = await response.json().catch(() => ({}));
    if (response.ok) { applyCopy(body.copy); if (body.note) setMessage(body.note); } else setMessage(body.message ?? "No se pudieron escribir los textos.");
    setBusy("");
  }

  // First load; when the clip has no texts yet, the AI writes them right away.
  useEffect(() => {
    let alive = true;
    const start = async () => {
      const response = await fetch(`/api/clips/${clipId}/social`, { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!alive) return;
      if (!response.ok) { setMessage(body.message ?? "No se pudo cargar."); setBusy(""); return; }
      const loaded = body as PanelData;
      setData(loaded);
      const filled = { youtube: loaded.copy?.youtube ?? emptyCopy(), instagram: loaded.copy?.instagram ?? emptyCopy(), tiktok: loaded.copy?.tiktok ?? emptyCopy() };
      setCopy(filled);
      setTagDrafts({ youtube: tagsText(filled.youtube.hashtags), instagram: tagsText(filled.instagram.hashtags), tiktok: tagsText(filled.tiktok.hashtags) });
      setAccountId({ youtube: loaded.accounts.find((item) => item.platform === "youtube")?.id ?? "", instagram: loaded.accounts.find((item) => item.platform === "instagram")?.id ?? "", tiktok: loaded.accounts.find((item) => item.platform === "tiktok")?.id ?? "" });
      if (loaded.copy) { setBusy(""); return; }
      setBusy("write");
      const written = await fetch(`/api/clips/${clipId}/social`, { method: "POST" });
      const reply = await written.json().catch(() => ({}));
      if (!alive) return;
      if (written.ok && reply.copy) {
        const next = reply.copy as SocialCopy;
        const ready = { youtube: next.youtube ?? emptyCopy(), instagram: next.instagram ?? emptyCopy(), tiktok: next.tiktok ?? emptyCopy() };
        setCopy(ready);
        setTagDrafts({ youtube: tagsText(ready.youtube.hashtags), instagram: tagsText(ready.instagram.hashtags), tiktok: tagsText(ready.tiktok.hashtags) });
        if (reply.note) setMessage(reply.note);
      } else setMessage(reply.message ?? "No se pudieron escribir los textos.");
      setBusy("");
    };
    void start();
    return () => { alive = false; };
  }, [clipId]);

  // While something is going out (or about to), the list refreshes itself every few seconds.
  const latest = useRef<PanelData | null>(null);
  useEffect(() => { latest.current = data; }, [data]);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const posts = latest.current?.posts ?? [];
      const soon = Date.now() + 60_000;
      if (!posts.some((post) => post.state === "publishing" || post.state === "processing" || (post.state === "scheduled" && new Date(post.scheduledAt).getTime() <= soon))) return;
      const response = await fetch(`/api/clips/${clipId}/social`, { cache: "no-store" });
      if (!response.ok || !alive) return;
      const body = await response.json().catch(() => null);
      if (alive && body) setData(body as PanelData);
    };
    const timer = setInterval(() => { void tick(); }, 8000);
    return () => { alive = false; clearInterval(timer); };
  }, [clipId]);

  const current = copy[tab];
  const channelTags = useMemo(() => data?.channel?.hashtags ?? [], [data]);
  const preview = composePost(tab, current, channelTags);
  const update = (patch: Partial<PostCopy>) => setCopy((previous) => ({ ...previous, [tab]: { ...previous[tab], ...patch } }));

  async function save() {
    setBusy("save");
    const response = await fetch(`/api/clips/${clipId}/social`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(copy) });
    const body = await response.json().catch(() => ({}));
    setMessage(response.ok ? "Textos guardados." : body.message ?? "No se pudieron guardar.");
    setBusy("");
  }

  async function publish() {
    if (!accountId[tab]) return;
    setBusy("publish");
    setMessage("");
    const post = { platform: tab, accountId: accountId[tab], mode: mode[tab], ...(tab === "youtube" ? { title: current.title ?? "" } : {}), caption: current.caption, hashtags: current.hashtags, ...(when === "later" ? { scheduledAt: new Date(scheduledAt).toISOString() } : {}) };
    const response = await fetch(`/api/clips/${clipId}/posts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ posts: [post] }) });
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      setMessage(when === "later" ? `Programado para ${formatDate(new Date(scheduledAt).toISOString())}.` : "Enviado. La subida empieza en unos segundos.");
      await fetch(`/api/clips/${clipId}/social`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(copy) }).catch(() => undefined);
      await reload();
    } else setMessage(body.message ?? "No se pudo publicar.");
    setBusy("");
  }

  async function cancel(postId: string) {
    const response = await fetch(`/api/social/posts/${postId}`, { method: "DELETE" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) setMessage(body.message ?? "No se pudo cancelar.");
    await reload();
  }

  const accounts = data?.accounts.filter((item) => item.platform === tab) ?? [];
  const limits = PLATFORM_LIMITS[tab];
  return <div className="publish-overlay" role="dialog" aria-modal="true" aria-label="Publicar clip" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="publish-panel">
      <header className="publish-header">
        <h3>Publicar{data?.channel ? ` en ${data.channel.name}` : ""}</h3>
        <button type="button" className="publish-close" onClick={onClose} aria-label="Cerrar">×</button>
      </header>
      <nav className="publish-tabs">{SOCIAL_PLATFORMS.map((platform) => <button key={platform} type="button" className={platform === tab ? "selected" : ""} onClick={() => setTab(platform)}>{PLATFORM_LABELS[platform]}</button>)}</nav>
      {busy === "load" ? <p className="publish-note">Cargando…</p> : <>
        <div className="publish-fields">
          {tab === "youtube" && <label><span>Título <small>{(current.title ?? "").length}/{limits.title}</small></span>
            <input type="text" value={current.title ?? ""} maxLength={limits.title} onChange={(event) => update({ title: event.target.value })} disabled={busy === "write"} /></label>}
          <label><span>{tab === "youtube" ? "Descripción" : "Texto"} <small>{preview.text.length}/{limits.caption}</small></span>
            <textarea rows={tab === "instagram" ? 6 : 4} value={current.caption} onChange={(event) => update({ caption: event.target.value })} disabled={busy === "write"} /></label>
          <label><span>Hashtags <small>máx. {limits.hashtags}{channelTags.length ? ` · del canal: ${tagsText(channelTags)}` : ""}</small></span>
            <input type="text" value={tagDrafts[tab]} onChange={(event) => { setTagDrafts((previous) => ({ ...previous, [tab]: event.target.value })); update({ hashtags: parseTags(event.target.value) }); }} placeholder="#gol #futbol" disabled={busy === "write"} /></label>
          <details className="publish-preview"><summary>Vista previa del texto final</summary>{preview.title && <b>{preview.title}</b>}<p>{preview.text}</p></details>
          <div className="publish-row">
            <button type="button" className="button button-soft button-small" onClick={() => void write()} disabled={Boolean(busy)}>{busy === "write" ? "Escribiendo…" : "Escribir de nuevo con IA"}</button>
            <button type="button" className="button button-soft button-small" onClick={() => void navigator.clipboard.writeText([preview.title, preview.text].filter(Boolean).join("\n\n")).then(() => setMessage("Texto copiado."))}>Copiar texto</button>
            <a className="button button-soft button-small" href={`/api/clips/${clipId}/file?download=1`}>Descargar MP4</a>
            <button type="button" className="button button-soft button-small" onClick={() => void save()} disabled={Boolean(busy)}>Guardar textos</button>
          </div>
        </div>

        <section className="publish-send">
          <h4>Publicar directo</h4>
          {!data?.apps[tab]
            ? <p className="publish-note">Falta configurar la app de {PLATFORM_LABELS[tab]} en <a href="/admin">Administración → Redes sociales</a>. Mientras tanto, copia el texto y descarga el video para subirlo tú.</p>
            : !accounts.length
              ? <p className="publish-note">Este canal no tiene una cuenta de {PLATFORM_LABELS[tab]} conectada. {data?.channel ? <a href={`/channels/${data.channel.id}/edit`}>Conéctala en el perfil del canal</a> : "Mueve el proyecto a un canal y conéctala ahí."}.</p>
              : <>
                <div className="publish-grid">
                  <label><span>Cuenta</span><select value={accountId[tab]} onChange={(event) => setAccountId((previous) => ({ ...previous, [tab]: event.target.value }))}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
                  <label><span>Visibilidad</span><select value={mode[tab]} onChange={(event) => setMode((previous) => ({ ...previous, [tab]: event.target.value as PostMode }))}>{MODES[tab].map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                  <label><span>Cuándo</span><select value={when} onChange={(event) => setWhen(event.target.value as "now" | "later")}><option value="now">Ahora</option><option value="later">Programar</option></select></label>
                  {when === "later" && <label><span>Fecha y hora</span><input type="datetime-local" value={scheduledAt} min={localInput(new Date())} onChange={(event) => setScheduledAt(event.target.value)} /></label>}
                </div>
                {when === "later" && tab !== "youtube" && <p className="publish-note">Para programar en {PLATFORM_LABELS[tab]}, Clip IA debe estar abierto en este PC a esa hora. YouTube publica solo aunque el PC esté apagado.</p>}
                <button type="button" className="button button-primary" onClick={() => void publish()} disabled={Boolean(busy) || !data?.renderReady}>{busy === "publish" ? "Enviando…" : when === "later" ? `Programar en ${PLATFORM_LABELS[tab]}` : `Publicar en ${PLATFORM_LABELS[tab]}`}</button>
              </>}
        </section>

        {message && <p className="publish-message" role="status">{message}</p>}

        {Boolean(data?.posts.length) && <section className="publish-posts">
          <h4>Publicaciones de este clip</h4>
          {data!.posts.map((post) => <div key={post.id} className={`publish-post state-${post.state}`}>
            <b>{PLATFORM_LABELS[post.platform]}</b>
            <span>{POST_STATE_LABELS[post.state]} · {formatDate(post.scheduledAt)}</span>
            {post.stats && <span className="publish-stats">{post.stats.views ?? 0} vistas · {post.stats.likes ?? 0} me gusta</span>}
            {post.url && <a href={post.url} target="_blank" rel="noreferrer">Ver</a>}
            {(post.state === "scheduled" || post.state === "failed" || post.state === "cancelled") && <button type="button" className="text-link" onClick={() => void cancel(post.id)}>{post.state === "scheduled" ? "Cancelar" : "Quitar"}</button>}
            {post.errorMessage && <small className="publish-error">{post.errorMessage}</small>}
          </div>)}
        </section>}
      </>}
    </div>
  </div>;
}
