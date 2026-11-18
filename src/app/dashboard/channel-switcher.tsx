import Link from "next/link";
import { headers } from "next/headers";
import { getSession } from "@/lib/auth";
import { listChannels, readActiveChannel } from "@/lib/channels-server";
import { NO_CHANNEL } from "@/lib/channels";
import { ChannelAvatar } from "@/app/channels/channel-avatar";

/** The current channel's circle at the top of the sidebar; opening it lists the other channels to jump to. */
export async function ChannelSwitcher() {
  const session = await getSession(await headers()).catch(() => null);
  if (!session) return null;
  const { channels, unassigned } = await listChannels(session.user.id).catch(() => ({ channels: [], unassigned: { projects: 0, readyClips: 0, working: false } }));
  const active = await readActiveChannel(session.user.id, channels).catch(() => null);
  if (!channels.length && !active) return <Link className="channel-switcher-create" href="/channels/new"><span aria-hidden="true">+</span> Crear perfiles por canal</Link>;

  const current = active?.kind === "channel" ? active.channel : null;
  const others = channels.filter((channel) => channel.id !== current?.id);
  const showNone = unassigned.projects > 0 && active?.kind !== "none";

  return <details className="channel-switcher">
    <summary>
      {current
        ? <ChannelAvatar name={current.name} color={current.color} logoUrl={current.logoUrl} size={38} />
        : <ChannelAvatar name="Sin canal" color="#2a312d" logoUrl={null} icon="▤" size={38} />}
      <span className="channel-switcher-label"><small>Canal</small><b>{current?.name ?? (active ? "Sin canal" : "Todos los proyectos")}</b></span>
      <span className="channel-switcher-caret" aria-hidden="true">▾</span>
    </summary>
    <div className="channel-switcher-menu">
      {others.length > 0 && <small className="channel-switcher-heading">Cambiar a</small>}
      {others.map((channel) => <a key={channel.id} className="channel-switcher-item" href={`/api/channels/${channel.id}/enter`}>
        <ChannelAvatar name={channel.name} color={channel.color} logoUrl={channel.logoUrl} size={30} badge={channel.readyClips} working={channel.working} />
        <span>{channel.name}</span>
      </a>)}
      {showNone && <a className="channel-switcher-item" href={`/api/channels/${NO_CHANNEL}/enter`}>
        <ChannelAvatar name="Sin canal" color="#2a312d" logoUrl={null} icon="▤" size={30} badge={unassigned.readyClips} working={unassigned.working} />
        <span>Sin canal</span>
      </a>}
      <div className="channel-switcher-links">
        {current && <Link href={`/channels/${current.id}/edit`}>✎ Editar este canal</Link>}
        <Link href="/channels">◎ Ver todos los perfiles</Link>
      </div>
    </div>
  </details>;
}
