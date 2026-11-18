import { and, eq } from "drizzle-orm";
import { toNextJsHandler } from "better-auth/next-js";
import { NextResponse } from "next/server";
import { getAuth } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { ownerEmail as configuredOwnerEmail } from "@/lib/owner-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ownerEmail = configuredOwnerEmail();

function unavailable(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const configurationError = /no está configurada|no cumple la longitud|Correo no configurado/i.test(message);
  return NextResponse.json(
    {
      code: configurationError ? "AUTH_CONFIGURATION_REQUIRED" : "AUTH_SERVICE_UNAVAILABLE",
      message: configurationError
        ? message
        : "No fue posible completar la solicitud de autenticación. Revisa la configuración del servicio.",
    },
    { status: configurationError ? 503 : 503 },
  );
}

async function handle(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", request: Request) {
  try {
    if (method === "POST" && new URL(request.url).pathname.endsWith("/sign-up/email")) {
      const db = getDatabase();
      const [owner] = await db.select({ id: user.id }).from(user).where(
        and(eq(user.email, ownerEmail), eq(user.role, "owner")),
      ).limit(1);
      if (!owner) {
        return NextResponse.json(
          { code: "OWNER_SETUP_PENDING", message: "El propietario inicial aún no está configurado. El registro abrirá cuando termine la inicialización." },
          { status: 503 },
        );
      }
    }
    const handlers = toNextJsHandler(getAuth());
    return await handlers[method](request);
  } catch (error) {
    return unavailable(error);
  }
}

export const GET = (request: Request) => handle("GET", request);
export const POST = (request: Request) => handle("POST", request);
export const PUT = (request: Request) => handle("PUT", request);
export const PATCH = (request: Request) => handle("PATCH", request);
export const DELETE = (request: Request) => handle("DELETE", request);
