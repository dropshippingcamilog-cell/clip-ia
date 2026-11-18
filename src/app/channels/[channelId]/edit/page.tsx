import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { listChannels } from "@/lib/channels-server";
import { ChannelForm } from "@/app/channels/channel-form";
import { ChannelSocial } from "@/app/channels/channel-social";
import { listAccounts } from "@/lib/social/accounts";
import { getSocialApp } from "@/lib/social/settings";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/platforms";

export const dynamic = "force-dynamic";

export default async function EditChannelPage({ params, searchParams }: { params: Promise<{ channelId: string }>; searchParams: Promise<{ social?: string }> }) {
  const session = await getSession(await headers());
  if (!session) redirect("/login");
  const { channelId } = await params;
  const channel = (await listChannels(session.user.id)).channels.find((item) => item.id === channelId);
  if (!channel) notFound();
  const [accounts, apps, { social }] = await Promise.all([
    listAccounts(session.user.id, channel.id),
    Promise.all(SOCIAL_PLATFORMS.map(async (platform) => [platform, Boolean(await getSocialApp(platform))] as const)).then((entries) => Object.fromEntries(entries) as Record<SocialPlatform, boolean>),
    searchParams,
  ]);
  return <main className="channels-shell">
    <header className="channels-header">
      <Link href="/" className="brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
      <Link href="/channels" className="text-link">← Volver a los canales</Link>
    </header>
    <section className="channel-form-page">
      <h1>Editar canal</h1>
      <p>Cambia el logo, el nombre, el color o cómo arrancan sus videos.</p>
      <ChannelForm initial={{ id: channel.id, name: channel.name, color: channel.color, logoUrl: channel.logoUrl, sourceUrl: channel.sourceUrl, defaults: channel.defaults }} />
      <ChannelSocial channelId={channel.id} accounts={accounts.map(({ id, platform, name, avatarUrl }) => ({ id, platform, name, avatarUrl }))} apps={apps} notice={social ?? null} />
    </section>
  </main>;
}
