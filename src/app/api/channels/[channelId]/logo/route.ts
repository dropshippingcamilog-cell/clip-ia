import { readFile } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { channels } from "@/lib/db/schema";
import { getLocalObjectPath } from "@/lib/storage";
import { isChannelId } from "@/lib/channels-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;

/** The logo of a channel (private: only its owner sees it). */
export async function GET(request: Request, { params }: { params: Promise<{ channelId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return new NextResponse(null, { status: 401 });
    const { channelId } = await params;
    if (!isChannelId(channelId)) return new NextResponse(null, { status: 404 });
    const [channel] = await getDatabase().select({ key: channels.logoObjectKey }).from(channels).where(and(eq(channels.id, channelId), eq(channels.ownerId, session.user.id))).limit(1);
    if (!channel?.key) return new NextResponse(null, { status: 404 });
    const bytes = await readFile(getLocalObjectPath(channel.key));
    const extension = channel.key.split(".").pop() as keyof typeof TYPES;
    // The address carries the logo version (?v=), so the browser may keep it.
    return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": TYPES[extension] ?? "application/octet-stream", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
