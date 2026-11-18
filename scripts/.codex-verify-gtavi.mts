import { desc, eq } from "drizzle-orm";
import { getDatabase, closeDatabase } from "../src/lib/db/index.ts";
import { clips, clipRenderVersions } from "../src/lib/db/schema.ts";
const db = getDatabase();
try {
 for (const id of ["2e1a341c-5e74-47f9-8e43-7e86fd66a81c","33e3c92d-72dc-4b65-86fb-4429adc1b97d"]) {
  const [clip]=await db.select().from(clips).where(eq(clips.id,id)).limit(1);
  const versions=await db.select({version:clipRenderVersions.version,size:clipRenderVersions.sizeBytes}).from(clipRenderVersions).where(eq(clipRenderVersions.clipId,id)).orderBy(desc(clipRenderVersions.version));
  console.log(JSON.stringify({id,state:clip?.renderState,size:clip?.renderSizeBytes,quality:clip?.renderOptions?.technicalQuality?.score,framing:clip?.renderOptions?.technicalQuality?.checks.framing,pathPoints:clip?.renderOptions?.renderedPath?.points.length,firstCenter:clip?.renderOptions?.renderedPath?.points[0]?.center,lastCenter:clip?.renderOptions?.renderedPath?.points.at(-1)?.center,versions}));
 }
} finally {await closeDatabase();}
