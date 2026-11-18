import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { hasSameOrigin, noStore } from "@/lib/http";
import { removeAccount } from "@/lib/social/accounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Disconnects an account from Clip IA (its tokens are deleted; posts already made stay on the network). */
export async function DELETE(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const { accountId } = await params;
  const removed = await removeAccount(session.user.id, accountId).catch(() => false);
  return removed ? NextResponse.json({ ok: true }, { headers: noStore }) : NextResponse.json({ message: "No se encontró la cuenta." }, { status: 404 });
}
