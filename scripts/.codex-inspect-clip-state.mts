import { eq } from "drizzle-orm";
import { getDatabase, closeDatabase } from "../src/lib/db/index.ts";
import { clips } from "../src/lib/db/schema.ts";

const db = getDatabase();
try {
  const [clip] = await db.select().from(clips).where(eq(clips.id, "60e4aa34-4482-4445-9ee2-ee3671242c1f")).limit(1);
  const options = clip?.renderOptions;
  const path = options?.renderedPath as { points?: Array<{ t: number; center: number; layout?: string }> } | undefined;
  console.log(JSON.stringify({
    state: clip?.renderState,
    size: clip?.renderSizeBytes,
    splitMode: options?.splitMode,
    edgeSafety: options?.edgeSafety,
    splits: options?.splits,
    points: path?.points?.filter((point) => [0.5, 6.5, 8.5, 15.5, 20, 24].some((t) => Math.abs(t - point.t) < 0.25)),
    pointCount: path?.points?.length,
  }, null, 2));
} finally {
  await closeDatabase();
}
