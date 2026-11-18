import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { channels } from "@/lib/db/schema";
import { isChannelId } from "@/lib/channels-server";
import { CHANNEL_COOKIE, NO_CHANNEL } from "@/lib/channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Enters a channel (or the projects without one, "none") and opens its home page. Only changes what is shown. */
export async function GET(request: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const home = new URL("/dashboard", request.url);
  const picker = new URL("/channels", request.url);
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.redirect(new URL("/login", request.url), 303);
  const { channelId } = await params;
  if (channelId !== NO_CHANNEL) {
    if (!isChannelId(channelId)) return NextResponse.redirect(picker, 303);
    const [channel] = await getDatabase().select({ id: channels.id }).from(channels).where(and(eq(channels.id, channelId), eq(channels.ownerId, session.user.id))).limit(1);
    if (!channel) return NextResponse.redirect(picker, 303);
  }
  const response = NextResponse.redirect(home, 303);
  response.cookies.set(CHANNEL_COOKIE, channelId, { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
  return response;
}
