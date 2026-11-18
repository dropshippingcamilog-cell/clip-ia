import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { transcripts, videoJobs } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para consultar esta tarea." }, { status: 401 });
    const { jobId } = await params;
    const db = getDatabase();
    const [job] = await db.select().from(videoJobs).where(and(eq(videoJobs.id, jobId), eq(videoJobs.ownerId, session.user.id))).limit(1);
    if (!job) return NextResponse.json({ message: "No se encontró la tarea." }, { status: 404 });
    const [transcript] = await db.select({ id: transcripts.id, provider: transcripts.provider, model: transcripts.model, language: transcripts.language, text: transcripts.text, timedSegments: transcripts.timedSegments, createdAt: transcripts.createdAt }).from(transcripts).where(and(eq(transcripts.jobId, job.id), eq(transcripts.ownerId, session.user.id))).limit(1);
    return NextResponse.json({ job, transcript: transcript ?? null }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ message: "No fue posible consultar el estado de la tarea." }, { status: 503 });
  }
}
