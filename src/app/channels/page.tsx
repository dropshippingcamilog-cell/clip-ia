import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { listChannels, readActiveChannel } from "@/lib/channels-server";
import { NO_CHANNEL } from "@/lib/channels";
import { ChannelAvatar } from "@/app/channels/channel-avatar";

export const dynamic = "force-dynamic";

const plural = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/** "¿Qué canal vas a trabajar?": one circle per channel; tapping it opens that channel's space. */
export default async function ChannelsPage() {
  const session = await getSession(await headers());
  if (!session) redirect("/login");
  const { channels, unassigned } = await listChannels(session.user.id);
  const active = await readActiveChannel(session.user.id, channels);
  const activeId = active?.kind === "channel" ? active.channel.id : active?.kind === "none" ? NO_CHANNEL : null;

  return <main className="channels-shell">
    <header className="channels-header">
      <Link href="/" className="brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
    </header>
    <section className="channels-picker">
      <h1>¿Qué canal vas a <span className="gradient-text">trabajar</span>?</h1>
      <p>{channels.length ? "Cada canal tiene sus propios videos, clips y ajustes." : "Crea un perfil por cada canal donde publicas: cada uno tendrá sus propios videos, clips y ajustes."}</p>
      <div className="channels-grid">
        {channels.map((channel) => <div key={channel.id} className={`channel-tile${channel.id === activeId ? " current" : ""}`}>
          <a className="channel-tile-link" href={`/api/channels/${channel.id}/enter`} aria-label={`Entrar al canal ${channel.name}`}>
            <ChannelAvatar name={channel.name} color={channel.color} logoUrl={channel.logoUrl} badge={channel.readyClips} working={channel.working} />
            <b>{channel.name}</b>
            <small>{plural(channel.projects, "proyecto", "proyectos")}</small>
          </a>
          <Link className="channel-tile-edit" href={`/channels/${channel.id}/edit`} aria-label={`Editar el canal ${channel.name}`} title="Editar canal">✎</Link>
        </div>)}
        {unassigned.projects > 0 && <div className={`channel-tile channel-tile-none${activeId === NO_CHANNEL ? " current" : ""}`}>
          <a className="channel-tile-link" href={`/api/channels/${NO_CHANNEL}/enter`} aria-label="Ver los proyectos sin canal">
            <ChannelAvatar name="Sin canal" color="#2a312d" logoUrl={null} icon="▤" badge={unassigned.readyClips} working={unassigned.working} />
            <b>Sin canal</b>
            <small>{plural(unassigned.projects, "proyecto", "proyectos")} por ordenar</small>
          </a>
        </div>}
        <div className="channel-tile channel-tile-new">
          <Link className="channel-tile-link" href="/channels/new">
            <span className="channel-avatar channel-avatar-new" aria-hidden="true"><span className="channel-avatar-initials">+</span></span>
            <b>Nuevo canal</b>
            <small>Logo, nombre y estilo</small>
          </Link>
        </div>
      </div>
      {channels.length > 0 && <p className="channels-hint">Toca un círculo para entrar. Con el lápiz cambias su logo, nombre o estilo.</p>}
    </section>
  </main>;
}
