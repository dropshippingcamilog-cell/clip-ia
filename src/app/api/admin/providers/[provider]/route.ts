import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/admin";
import { isProviderId } from "@/lib/ai/catalog";
import { removeProvider, saveProviderKey } from "@/lib/ai/settings";
import { ProviderError } from "@/lib/providers/deepgram";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const keySchema = z.object({ apiKey: z.string().trim().min(8).max(500).regex(/^\S+$/, "La clave no puede tener espacios.") }).strict();

/** Saves a provider key after checking it against the provider (listing its models). The key is never echoed back. */
export async function PUT(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const { provider } = await params;
  if (!isProviderId(provider)) return NextResponse.json({ message: "Proveedor desconocido." }, { status: 404 });
  const parsed = keySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "La clave de API no tiene un formato válido." }, { status: 400 });
  try {
    const models = await saveProviderKey(provider, parsed.data.apiKey, auth.session.user.id);
    return NextResponse.json({ ok: true, models: { clips: models.clips.length, transcription: models.transcription.length } }, { headers: noStore });
  } catch (error) {
    if (error instanceof ProviderError) return NextResponse.json({ message: `No se guardó la clave: ${error.message}` }, { status: error.code === "provider_auth_error" ? 400 : 502 });
    return NextResponse.json({ message: "No fue posible guardar la clave. Revisa PostgreSQL." }, { status: 503 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const { provider } = await params;
  if (!isProviderId(provider)) return NextResponse.json({ message: "Proveedor desconocido." }, { status: 404 });
  try {
    await removeProvider(provider, auth.session.user.id);
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible quitar la clave." }, { status: 503 });
  }
}
