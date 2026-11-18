import type { CSSProperties } from "react";
import { channelInitials } from "@/lib/channels";

/** The round picture of a channel: its logo, or its initials on its colour. Optional count badge and "working" dot. */
export function ChannelAvatar({ name, color, logoUrl, size = 120, badge = 0, working = false, icon }: {
  name: string;
  color: string;
  logoUrl: string | null;
  size?: number;
  badge?: number;
  working?: boolean;
  /** Shown instead of the initials (e.g. for "Sin canal"). */
  icon?: string;
}) {
  const style = { "--channel-color": color, "--avatar-size": `${size}px` } as CSSProperties;
  return <span className="channel-avatar" style={style}>
    {/* eslint-disable-next-line @next/next/no-img-element -- private logo served by our own route */}
    {logoUrl ? <img src={logoUrl} alt="" /> : <span className="channel-avatar-initials" aria-hidden="true">{icon ?? channelInitials(name)}</span>}
    {badge > 0 && <span className="channel-avatar-badge" title={`${badge} ${badge === 1 ? "clip listo" : "clips listos"} hoy`}>{badge > 99 ? "99+" : badge}</span>}
    {working && badge === 0 && <span className="channel-avatar-dot" title="Trabajando ahora" />}
  </span>;
}
