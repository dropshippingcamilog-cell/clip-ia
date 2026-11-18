import { NextResponse } from "next/server";
import { requireOwner } from "@/lib/admin";
import { isProviderId } from "@/lib/ai/catalog";
import { refreshProviderModels } from "@/lib/ai/settings";
import { ProviderError } from "@/lib/providers/deepgram";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const { provider } = await params;
  if (!isProviderId(provider)) return NextResponse.json({ message: "Proveedor desconocido." }, { status: 404 });
  try {
    const models = await refreshProviderModels(provider);
    return NextResponse.json({ ok: true, models: { clips: models.clips.length, transcription: models.transcription.length } }, { headers: noStore });
  } catch (error) {
    if (error instanceof ProviderError) return NextResponse.json({ message: error.message }, { status: 502 });
    return NextResponse.json({ message: "No fue posible actualizar los modelos." }, { status: 503 });
  }
}
