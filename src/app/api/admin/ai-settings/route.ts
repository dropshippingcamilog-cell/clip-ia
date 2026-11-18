import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/admin";
import { PROVIDER_IDS } from "@/lib/ai/catalog";
import { MODEL_ID_PATTERN, saveSelection } from "@/lib/ai/settings";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const selectionSchema = z.object({
  capability: z.enum(["clips", "transcription"]),
  provider: z.enum(PROVIDER_IDS),
  model: z.string().trim().regex(MODEL_ID_PATTERN),
}).strict();

export async function PUT(request: Request) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const parsed = selectionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Selección de modelo no válida." }, { status: 400 });
  try {
    await saveSelection(parsed.data.capability, { provider: parsed.data.provider, model: parsed.data.model }, auth.session.user.id);
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return NextResponse.json({ message: error instanceof Error ? error.message : "No fue posible guardar la selección." }, { status: 400 });
  }
}
