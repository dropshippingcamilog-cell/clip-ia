import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/admin";
import { MAX_COOKIES_FILE_BYTES, parseCookiesFile } from "@/lib/imports";
import { removeImportCookies, saveImportCookies } from "@/lib/import-settings";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cookiesSchema = z.object({ cookies: z.string().max(MAX_COOKIES_FILE_BYTES) }).strict();

/** Stores a cookies.txt export (only the import platforms' cookies are kept). The content is never echoed back. */
export async function PUT(request: Request) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const parsed = cookiesSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Pega o sube un archivo cookies.txt de hasta 2 MB." }, { status: 400 });
  const cookies = parseCookiesFile(parsed.data.cookies);
  if ("error" in cookies) return NextResponse.json({ message: cookies.error }, { status: 400 });
  try {
    await saveImportCookies(cookies, auth.session.user.id);
    return NextResponse.json({ ok: true, count: cookies.count, domains: cookies.domains }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible guardar las cookies." }, { status: 503 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  try {
    await removeImportCookies(auth.session.user.id);
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible quitar las cookies." }, { status: 503 });
  }
}
