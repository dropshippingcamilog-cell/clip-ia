import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { clipReviewSchema } from "@/lib/clips/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stores a review label for organizing clips; it never changes clip generation or render settings. */
export async function PATCH(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const parsed = clipReviewSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ message: "Estado de revisión no válido." }, { status: 400 });
    const { clipId } = await params;
    const [updated] = await getDatabase().update(clips).set({ reviewStatus: parsed.data.status, updatedAt: new Date() })
      .where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id)))
      .returning({ id: clips.id, reviewStatus: clips.reviewStatus });
    if (!updated) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    return NextResponse.json({ ok: true, status: updated.reviewStatus }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo guardar el estado de revisión." }, { status: 503 });
  }
}
