"use client";

import { useEffect, useState } from "react";
import { PLATFORM_LABELS, SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/platforms";

type AppStatus = { configured: boolean; clientId?: string; secretHint?: string };
type Status = Record<SocialPlatform, AppStatus> & { publicUrl: string; redirects: Record<SocialPlatform, string | null> };

const GUIDE: Record<SocialPlatform, { console: string; idLabel: string; secretLabel: string; steps: string }> = {
  youtube: {
    console: "https://console.cloud.google.com/apis/credentials",
    idLabel: "ID de cliente (Client ID)",
    secretLabel: "Secreto de cliente (Client secret)",
    steps: "En Google Cloud: crea un proyecto, activa «YouTube Data API v3», configura la pantalla de consentimiento (agrégate como usuario de prueba) y crea un «ID de cliente OAuth» de tipo «Aplicación web» con esta dirección de redirección.",
  },
  instagram: {
    console: "https://developers.facebook.com/apps/",
    idLabel: "ID de la app de Instagram",
    secretLabel: "Clave secreta de la app de Instagram",
    steps: "En Meta for Developers: crea una app, agrega el producto «Instagram» → «API con inicio de sesión de Instagram», agrega tu cuenta de Instagram (de empresa o creador) como evaluador y pega esta dirección en «URI de redirección de OAuth válidos».",
  },
  tiktok: {
    console: "https://developers.tiktok.com/apps/",
    idLabel: "Client key",
    secretLabel: "Client secret",
    steps: "En TikTok for Developers: crea una app, agrega «Login Kit» y «Content Posting API» (con «Direct Post»), y pega esta dirección en «Redirect URI». Hasta que TikTok apruebe la app, los videos se suben en privado o como borrador.",
  },
};

/** Administración → Redes sociales: the owner's free developer apps on each network, and the public address. */
export function SocialSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [forms, setForms] = useState<Record<SocialPlatform, { clientId: string; clientSecret: string }>>({ youtube: { clientId: "", clientSecret: "" }, instagram: { clientId: "", clientSecret: "" }, tiktok: { clientId: "", clientSecret: "" } });
  const [publicUrl, setPublicUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const response = await fetch("/api/admin/social", { cache: "no-store" });
      if (!response.ok || !alive) return;
      const body = await response.json() as Status;
      if (!alive) return;
      setStatus(body);
      setPublicUrl(body.publicUrl);
      setForms({
        youtube: { clientId: body.youtube.clientId ?? "", clientSecret: "" },
        instagram: { clientId: body.instagram.clientId ?? "", clientSecret: "" },
        tiktok: { clientId: body.tiktok.clientId ?? "", clientSecret: "" },
      });
    };
    void load();
    return () => { alive = false; };
  }, [version]);

  async function put(body: unknown, key: string, done: string) {
    setBusy(key);
    setMessage("");
    const response = await fetch("/api/admin/social", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const reply = await response.json().catch(() => ({}));
    setMessage(response.ok ? done : reply.message ?? "No se pudo guardar.");
    setBusy("");
    setVersion((value) => value + 1);
  }

  if (!status) return <section className="admin-panel"><div className="panel-heading"><div><h2>Redes sociales</h2><p>Cargando…</p></div></div></section>;
  return <section className="admin-panel social-settings">
    <div className="panel-heading"><div><h2>Redes sociales</h2><p>Para publicar directo desde Clip IA, crea una «app» gratis en cada red (una sola vez) y pega aquí sus códigos. Luego conecta las cuentas en el perfil de cada canal.</p></div></div>
    <div className="social-public-url">
      <label><span>Dirección pública (https) para Instagram y TikTok</span>
        <input type="url" value={publicUrl} onChange={(event) => setPublicUrl(event.target.value)} placeholder="https://tu-tunel.trycloudflare.com" /></label>
      <button type="button" className="button button-soft button-small" onClick={() => void put({ publicUrl: publicUrl.trim() }, "url", "Dirección guardada.")} disabled={busy === "url"}>Guardar</button>
      <small>Instagram y TikTok solo devuelven al usuario a direcciones https. Un túnel gratis (por ejemplo «cloudflared tunnel --url http://localhost:3100») da esa dirección para este PC. YouTube no la necesita.</small>
    </div>
    {SOCIAL_PLATFORMS.map((platform) => {
      const app = status[platform];
      const redirect = status.redirects[platform];
      const guide = GUIDE[platform];
      return <div key={platform} className="social-app">
        <div className="social-app-head"><b>{PLATFORM_LABELS[platform]}</b><span className={app.configured ? "config-dot ready" : "config-dot"} /><small>{app.configured ? `Configurada · secreto ${app.secretHint}` : "Sin configurar"}</small></div>
        <p>{guide.steps} <a href={guide.console} target="_blank" rel="noreferrer">Abrir la consola de desarrolladores</a></p>
        <div className="social-redirect">
          <span>Dirección de redirección:</span>
          {redirect ? <><code>{redirect}</code><button type="button" className="text-link" onClick={() => void navigator.clipboard.writeText(redirect).then(() => setMessage("Dirección copiada."))}>Copiar</button></> : <em>Primero guarda la dirección pública (https).</em>}
        </div>
        <div className="social-app-fields">
          <label><span>{guide.idLabel}</span><input type="text" value={forms[platform].clientId} onChange={(event) => setForms((previous) => ({ ...previous, [platform]: { ...previous[platform], clientId: event.target.value } }))} autoComplete="off" /></label>
          <label><span>{guide.secretLabel}</span><input type="password" value={forms[platform].clientSecret} onChange={(event) => setForms((previous) => ({ ...previous, [platform]: { ...previous[platform], clientSecret: event.target.value } }))} placeholder={app.configured ? "Déjalo vacío para conservar el actual" : ""} autoComplete="new-password" /></label>
        </div>
        <div className="social-app-actions">
          <button type="button" className="button button-primary button-small" disabled={busy === platform || !forms[platform].clientId.trim() || (!app.configured && !forms[platform].clientSecret.trim())} onClick={() => void put({ platform, clientId: forms[platform].clientId.trim(), ...(forms[platform].clientSecret.trim() ? { clientSecret: forms[platform].clientSecret.trim() } : {}) }, platform, `${PLATFORM_LABELS[platform]} guardada.`)}>Guardar</button>
          {app.configured && <button type="button" className="button button-soft button-small" disabled={busy === platform} onClick={() => { if (confirm(`¿Quitar la app de ${PLATFORM_LABELS[platform]}? Las cuentas conectadas dejarán de poder publicar.`)) void put({ platform, remove: true }, platform, `${PLATFORM_LABELS[platform]} quitada.`); }}>Quitar</button>}
        </div>
      </div>;
    })}
    {message && <p className="channel-form-message" role="status">{message}</p>}
  </section>;
}
