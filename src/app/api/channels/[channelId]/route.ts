import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { channels } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { buildChannelLogoKey, removeObject, writeObject } from "@/lib/storage";
import { readChannelForm } from "@/lib/channel-form-server";
import { isChannelId } from "@/lib/channels-server";
import { CHANNEL_COOKIE } from "@/lib/channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ channelId: string }> };

async function ownedChannel(request: Request, channelId: string) {
  const session = await getSession(request.headers);
  if (!session) return { status: 401 as const };
  if (!isChannelId(channelId)) return { status: 404 as const };
  const [channel] = await getDatabase().select().from(channels).where(and(eq(channels.id, channelId), eq(channels.ownerId, session.user.id))).limit(1);
  return channel ? { channel, ownerId: session.user.id } : { status: 404 as const };
}

/** Changes a channel's name, logo, colour, link or starting settings. */
export async function PATCH(request: Request, { params }: Params) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const found = await ownedChannel(request, (await params).channelId);
    if ("status" in found) return NextResponse.json({ message: found.status === 401 ? "Inicia sesión para editar canales." : "No se encontró el canal." }, { status: found.status });
    const result = await readChannelForm(request);
    if ("error" in result) return NextResponse.json({ message: result.error }, { status: 400 });
    const { form } = result;
    let logoObjectKey = found.channel.logoObjectKey;
    if (form.logo) {
      const key = buildChannelLogoKey(found.ownerId, found.channel.id, form.logo.extension);
      await writeObject(key, form.logo.bytes);
      if (logoObjectKey && logoObjectKey !== key) await removeObject(logoObjectKey).catch(() => undefined);
      logoObjectKey = key;
    } else if (form.removeLogo && logoObjectKey) {
      await removeObject(logoObjectKey).catch(() => undefined);
      logoObjectKey = null;
    }
    await getDatabase().update(channels)
      .set({ name: form.name, color: form.color, sourceUrl: form.sourceUrl, defaults: form.defaults, logoObjectKey, updatedAt: new Date() })
      .where(eq(channels.id, found.channel.id));
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (error) {
    console.error("Channel update failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ message: "No fue posible guardar el canal." }, { status: 503 });
  }
}

/** Deletes a channel profile. Its projects and clips stay, under "Sin canal". */
export async function DELETE(request: Request, { params }: Params) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const found = await ownedChannel(request, (await params).channelId);
    if ("status" in found) return NextResponse.json({ message: found.status === 401 ? "Inicia sesión para eliminar canales." : "No se encontró el canal." }, { status: found.status });
    await getDatabase().delete(channels).where(eq(channels.id, found.channel.id));
    if (found.channel.logoObjectKey) await removeObject(found.channel.logoObjectKey).catch(() => undefined);
    const response = NextResponse.json({ ok: true }, { headers: noStore });
    response.cookies.delete(CHANNEL_COOKIE);
    return response;
  } catch {
    return NextResponse.json({ message: "No fue posible eliminar el canal." }, { status: 503 });
  }
}
