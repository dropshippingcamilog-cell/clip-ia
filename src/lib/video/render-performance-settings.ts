import "server-only";

import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { adminAuditLog, systemSettings } from "@/lib/db/schema";
import { isRenderPerformanceProfile, type RenderPerformanceProfile } from "@/lib/video/render-performance-profile";

const SETTING_KEY = "video.render-performance";

export async function getRenderPerformanceProfile(): Promise<RenderPerformanceProfile> {
  const [row] = await getDatabase().select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, SETTING_KEY)).limit(1);
  const value = row?.value;
  if (value && typeof value === "object" && !Array.isArray(value) && "profile" in value && isRenderPerformanceProfile(value.profile)) return value.profile;
  return "medium";
}

export async function saveRenderPerformanceProfile(profile: RenderPerformanceProfile, actorId: string) {
  const db = getDatabase();
  const value = { profile };
  await db.insert(systemSettings).values({ key: SETTING_KEY, value, updatedBy: actorId })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
  await db.insert(adminAuditLog).values({
    actorId,
    action: "render.performance_updated",
    resourceType: "system_setting",
    resourceId: SETTING_KEY,
    outcome: "success",
    details: { profile },
  });
}
