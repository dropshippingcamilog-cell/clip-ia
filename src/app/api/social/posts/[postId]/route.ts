import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { socialPosts } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cancels a post that has not gone out yet (the worker skips cancelled posts), or removes a failed/cancelled one
 * from the list. A post already published stays on the network: delete it there.
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ postId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const { postId } = await params;
  const db = getDatabase();
  const owned = and(eq(socialPosts.id, postId), eq(socialPosts.ownerId, session.user.id));
  const [cancelled] = await db.update(socialPosts).set({ state: "cancelled", updatedAt: new Date() }).where(and(owned, eq(socialPosts.state, "scheduled"))).returning({ id: socialPosts.id });
  if (cancelled) return NextResponse.json({ ok: true, cancelled: true }, { headers: noStore });
  const [removed] = await db.delete(socialPosts).where(and(owned, inArray(socialPosts.state, ["failed", "cancelled"]))).returning({ id: socialPosts.id });
  if (removed) return NextResponse.json({ ok: true, removed: true }, { headers: noStore });
  return NextResponse.json({ message: "Esta publicación ya salió o se está subiendo; no se puede cancelar desde aquí." }, { status: 409 });
}
