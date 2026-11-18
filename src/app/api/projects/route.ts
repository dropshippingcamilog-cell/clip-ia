import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { projects } from "@/lib/db/schema";
import { hasSameOrigin } from "@/lib/http";
import { channelForNewProject } from "@/lib/channels-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createProject = z.object({ name: z.string().trim().min(1).max(100) }).strict();

async function sessionFor(request: Request) {
  return getSession(request.headers);
}

export async function GET(request: Request) {
  try {
    const session = await sessionFor(request);
    if (!session) return NextResponse.json({ message: "Inicia sesión para ver tus proyectos." }, { status: 401 });
    const items = await getDatabase().select({ id: projects.id, name: projects.name, createdAt: projects.createdAt, updatedAt: projects.updatedAt })
      .from(projects).where(eq(projects.ownerId, session.user.id)).orderBy(desc(projects.updatedAt)).limit(100);
    return NextResponse.json({ projects: items });
  } catch {
    return NextResponse.json({ code: "SERVICE_UNAVAILABLE", message: "No fue posible consultar los proyectos. Revisa la configuración de PostgreSQL." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!hasSameOrigin(request)) {
    return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  }

  try {
    const session = await sessionFor(request);
    if (!session) return NextResponse.json({ message: "Inicia sesión para crear un proyecto." }, { status: 401 });
    const parsed = createProject.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ message: "El nombre debe tener entre 1 y 100 caracteres." }, { status: 400 });
    const db = getDatabase();
    const [project] = await db.insert(projects).values({ ownerId: session.user.id, channelId: await channelForNewProject(session.user.id), name: parsed.data.name }).returning({ id: projects.id, name: projects.name, createdAt: projects.createdAt });
    return NextResponse.json({ project }, { status: 201 });
  } catch {
    return NextResponse.json({ code: "SERVICE_UNAVAILABLE", message: "No fue posible crear el proyecto. Revisa la configuración de PostgreSQL." }, { status: 503 });
  }
}
