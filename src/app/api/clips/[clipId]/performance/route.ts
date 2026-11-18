import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  rating: z.enum(["great", "ok", "poor"]).nullable(),
  views: z.number().int().nonnegative().max(10_000_000_000).optional(),
}).strict();

/**
 * Notes how a clip did once published (or clears it with rating null). The next clip searches get these results
 * as examples of what works for this creator.
 */
export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ message: "Resultado no válido." }, { status: 400 });
    const { clipId } = await params;
    const { rating, views } = parsed.data;
    const performance = rating ? { rating, ...(views !== undefined ? { views } : {}), notedAt: new Date().toISOString() } : null;
    const [updated] = await getDatabase().update(clips).set({ performance })
      .where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).returning({ id: clips.id, performance: clips.performance });
    if (!updated) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    return NextResponse.json({ ok: true, performance: updated.performance }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo guardar el resultado." }, { status: 503 });
  }
}
