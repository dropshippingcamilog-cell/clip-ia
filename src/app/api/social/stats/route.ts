import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { hasSameOrigin, noStore } from "@/lib/http";
import { refreshStats } from "@/lib/social/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Reads the latest views, likes and comments of published posts (all, or the given ones). */
export async function POST(request: Request) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const parsed = z.object({ postIds: z.array(z.string().uuid()).max(200).optional() }).strict().safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ message: "Solicitud no válida." }, { status: 400 });
  const result = await refreshStats(session.user.id, parsed.data.postIds);
  return NextResponse.json(result, { headers: noStore });
}
