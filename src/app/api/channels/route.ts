import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { channels } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { buildChannelLogoKey, writeObject } from "@/lib/storage";
import { readChannelForm } from "@/lib/channel-form-server";
import { CHANNEL_COOKIE } from "@/lib/channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Creates a channel profile and enters it. */
export async function POST(request: Request) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para crear canales." }, { status: 401 });
    const result = await readChannelForm(request);
    if ("error" in result) return NextResponse.json({ message: result.error }, { status: 400 });
    const { form } = result;
    const db = getDatabase();
    const ownerId = session.user.id;
    const [channel] = await db.insert(channels).values({ ownerId, name: form.name, color: form.color, sourceUrl: form.sourceUrl, defaults: form.defaults }).returning({ id: channels.id });
    if (form.logo) {
      const key = buildChannelLogoKey(ownerId, channel.id, form.logo.extension);
      await writeObject(key, form.logo.bytes);
      await db.update(channels).set({ logoObjectKey: key }).where(eq(channels.id, channel.id));
    }
    const response = NextResponse.json({ channel }, { status: 201, headers: noStore });
    response.cookies.set(CHANNEL_COOKIE, channel.id, { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
    return response;
  } catch (error) {
    console.error("Channel create failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ message: "No fue posible crear el canal." }, { status: 503 });
  }
}
