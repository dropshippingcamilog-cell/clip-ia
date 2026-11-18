"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PLATFORM_LABELS, SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/platforms";

type Account = { id: string; platform: SocialPlatform; name: string; avatarUrl: string | null };

/** The channel's connected networks: connect (the network's own page opens) or disconnect each account. */
export function ChannelSocial({ channelId, accounts, apps, notice }: { channelId: string; accounts: Account[]; apps: Record<SocialPlatform, boolean>; notice?: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState(notice ?? "");

  async function disconnect(account: Account) {
    if (!confirm(`¿Desconectar ${account.name} de ${PLATFORM_LABELS[account.platform]}?\n\nLo que ya publicaste se queda en la red.`)) return;
    setBusy(account.id);
    const response = await fetch(`/api/social/accounts/${account.id}`, { method: "DELETE" });
    const body = await response.json().catch(() => ({}));
    setMessage(response.ok ? `${account.name} desconectada.` : body.message ?? "No se pudo desconectar.");
    setBusy("");
    router.refresh();
  }

  return <section className="channel-social">
    <h2>Redes del canal</h2>
    <p>Conecta las cuentas donde este canal publica. Al conectar se abre la página oficial de cada red para que des el permiso.</p>
    {message && <p className="channel-form-message" role="status">{message}</p>}
    <div className="channel-social-grid">
      {SOCIAL_PLATFORMS.map((platform) => {
        const connected = accounts.filter((account) => account.platform === platform);
        return <div key={platform} className="channel-social-card">
          <b>{PLATFORM_LABELS[platform]}</b>
          {connected.map((account) => <div key={account.id} className="channel-social-account">
            {/* eslint-disable-next-line @next/next/no-img-element -- picture served by the network */}
            {account.avatarUrl ? <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" /> : <span className="channel-social-dot" aria-hidden="true" />}
            <span>{account.name}</span>
            <button type="button" className="text-link" onClick={() => void disconnect(account)} disabled={busy === account.id}>{busy === account.id ? "…" : "Desconectar"}</button>
          </div>)}
          {apps[platform]
            ? <a className="button button-soft button-small" href={`/api/social/connect/${platform}?channelId=${channelId}`}>{connected.length ? "Conectar otra cuenta" : "Conectar"}</a>
            : <small>Primero configura la app de {PLATFORM_LABELS[platform]} en <a href="/admin">Administración</a>.</small>}
        </div>;
      })}
    </div>
  </section>;
}
