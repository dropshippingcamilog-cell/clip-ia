import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { mediaAssets, videoJobs } from "@/lib/db/schema";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para consultar el análisis." }, { status: 401, headers: noStore });
    const { assetId } = await params;
    const db = getDatabase();
    const [asset] = await db.select({ id: mediaAssets.id, projectId: mediaAssets.projectId, originalName: mediaAssets.originalName, state: mediaAssets.state, durationSeconds: mediaAssets.durationSeconds })
      .from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
    if (!asset) return NextResponse.json({ message: "No se encontró el video." }, { status: 404, headers: noStore });
    const jobs = await db.select({ id: videoJobs.id, kind: videoJobs.kind, state: videoJobs.state, progress: videoJobs.progress, errorMessage: videoJobs.errorMessage, options: videoJobs.options, updatedAt: videoJobs.updatedAt })
      .from(videoJobs).where(and(eq(videoJobs.assetId, asset.id), eq(videoJobs.ownerId, session.user.id))).orderBy(desc(videoJobs.updatedAt)).limit(12);
    const latest = (kind: string) => {
      const job = jobs.find((item) => item.kind === kind);
      return job ? { id: job.id, state: job.state, progress: job.progress, errorMessage: job.errorMessage } : null;
    };
    const transcription = latest("transcribe");
    const transcriptionRow = jobs.find((job) => job.kind === "transcribe");
    const clipsRow = jobs.find((job) => job.kind === "clips");
    const recommendation = clipsRow?.options?.recommendation ?? transcriptionRow?.options?.recommendation ?? null;
    return NextResponse.json({
      asset,
      importJob: latest("import"),
      transcriptionJob: transcription,
      clipJob: latest("clips"),
      recommendation,
    }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo consultar el progreso del análisis." }, { status: 503, headers: noStore });
  }
}
