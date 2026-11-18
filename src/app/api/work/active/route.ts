import { and, desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { mediaAssets, videoJobs } from "@/lib/db/schema";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Active queue work is account-scoped and independent of the page that started it. */
export async function GET(request: Request) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ jobs: [] }, { headers: noStore });
    const jobs = await getDatabase().select({
      id: videoJobs.id,
      projectId: videoJobs.projectId,
      assetId: videoJobs.assetId,
      kind: videoJobs.kind,
      state: videoJobs.state,
      progress: videoJobs.progress,
      errorMessage: videoJobs.errorMessage,
      updatedAt: videoJobs.updatedAt,
      title: mediaAssets.originalName,
    }).from(videoJobs)
      .innerJoin(mediaAssets, eq(mediaAssets.id, videoJobs.assetId))
      .where(and(eq(videoJobs.ownerId, session.user.id), inArray(videoJobs.state, ["queued", "running", "retrying"]), inArray(videoJobs.kind, ["import", "transcribe", "clips"])))
      .orderBy(desc(videoJobs.updatedAt)).limit(12);
    return NextResponse.json({ jobs }, { headers: noStore });
  } catch {
    return NextResponse.json({ jobs: [] }, { status: 503, headers: noStore });
  }
}
