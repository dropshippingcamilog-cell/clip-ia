import { NextResponse } from "next/server";
import { noStore } from "@/lib/http";
import { getOwnerState } from "@/lib/owner-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getOwnerState(), { headers: noStore });
  } catch {
    return NextResponse.json({ code: "UNAVAILABLE", message: "No se pudo comprobar la cuenta. Revisa que la base de datos esté funcionando." }, { status: 503, headers: noStore });
  }
}
