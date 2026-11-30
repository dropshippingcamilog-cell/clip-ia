import "server-only";
import { NextResponse } from "next/server";
import { hasSameOrigin, noStore } from "@/lib/http";

type OwnerBody = {
  email?: string;
  password?: string;
  questions?: unknown;
  answers?: unknown;
  setupCode?: string;
};

const attempts = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 10 * 60 * 1000;

function allowed(key: string, limit: number) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}

/** POST JSON con comprobación de origen, límite de intentos por IP y respuestas sin caché. */
export async function ownerPost<T>(
  request: Request,
  action: string,
  limit: number,
  run: (body: OwnerBody) => Promise<T | void>,
) {
  if (!hasSameOrigin(request)) {
    return NextResponse.json({ code: "BAD_ORIGIN", message: "Origen no permitido." }, { status: 403, headers: noStore });
  }
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!allowed(`${action}:${ip}`, limit)) {
    return NextResponse.json({ code: "RATE_LIMITED", message: "Demasiados intentos. Espera unos minutos." }, { status: 429, headers: noStore });
  }
  let body: OwnerBody;
  try {
    body = (await request.json()) as OwnerBody;
  } catch {
    return NextResponse.json({ code: "BAD_REQUEST", message: "Solicitud no válida." }, { status: 400, headers: noStore });
  }
  try {
    const result = await run(body ?? {});
    return NextResponse.json(result ?? { ok: true }, { headers: noStore });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo completar la solicitud.";
    return NextResponse.json({ code: "OWNER_REQUEST_FAILED", message }, { status: 409, headers: noStore });
  }
}
