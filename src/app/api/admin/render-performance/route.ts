import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/admin";
import { noStore } from "@/lib/http";
import { RENDER_PERFORMANCE_PROFILES } from "@/lib/video/render-performance-profile";
import { saveRenderPerformanceProfile } from "@/lib/video/render-performance-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ profile: z.enum(["low", "medium", "fast", "super_fast"]) }).strict();

export async function PUT(request: Request) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Perfil de renderizado no válido." }, { status: 400 });
  try {
    await saveRenderPerformanceProfile(parsed.data.profile, auth.session.user.id);
    return NextResponse.json({ ok: true, profile: parsed.data.profile, label: RENDER_PERFORMANCE_PROFILES[parsed.data.profile].label }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo guardar el perfil de renderizado." }, { status: 503 });
  }
}
