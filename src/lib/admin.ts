import "server-only";

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { hasSameOrigin } from "@/lib/http";

/** Session of the platform owner, or the error response to return. State-changing calls also need a same-origin request. */
export async function requireOwner(request: Request, { mutation = true } = {}) {
  if (mutation && !hasSameOrigin(request)) return { error: NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 }) };
  const session = await getSession(request.headers);
  if (!session) return { error: NextResponse.json({ message: "Inicia sesión." }, { status: 401 }) };
  if (session.user.role !== "owner") return { error: NextResponse.json({ message: "Solo el propietario puede cambiar esta configuración." }, { status: 403 }) };
  return { session };
}
