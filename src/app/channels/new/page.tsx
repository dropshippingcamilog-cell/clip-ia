import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { ChannelForm } from "@/app/channels/channel-form";

export const dynamic = "force-dynamic";

export default async function NewChannelPage() {
  const session = await getSession(await headers());
  if (!session) redirect("/login");
  return <main className="channels-shell">
    <header className="channels-header">
      <Link href="/" className="brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
      <Link href="/channels" className="text-link">← Volver a los canales</Link>
    </header>
    <section className="channel-form-page">
      <h1>Nuevo canal</h1>
      <p>Pega el enlace del canal para traer su nombre y logo, o escríbelos a mano.</p>
      <ChannelForm />
    </section>
  </main>;
}
