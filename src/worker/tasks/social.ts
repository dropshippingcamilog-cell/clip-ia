import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { socialPosts } from "@/lib/db/schema";
import { getJobQueue, SOCIAL_QUEUE, type SocialTask } from "@/lib/queue";
import { SocialApiError } from "@/lib/social/oauth";
import { failPost, refreshStats, runPost } from "@/lib/social/run";
import { maxRetries } from "../shared";

/** At most about 40 minutes of checks (every 30 s) while a network processes a video. */
const MAX_CHECKS = 80;

/**
 * A social post: published when its time comes (the queue holds it until then), checked again while the network
 * processes the video, and its results read a day and three days after it went out.
 */
export async function processSocial(task: SocialTask, attempt: number) {
  const queue = await getJobQueue();
  if (task.kind === "stats") {
    const result = await refreshStats(task.ownerId, [task.postId]).catch((error: unknown) => ({ updated: 0, failures: [error instanceof Error ? error.message : String(error)] }));
    if (result.failures.length) console.warn("Social post results unavailable", { postId: task.postId, failures: result.failures });
    return;
  }
  try {
    const { again } = await runPost(task.postId);
    if (again) {
      const checks = (task.checks ?? 0) + 1;
      if (checks > MAX_CHECKS) {
        await failPost(task.postId, "La red tardó demasiado en procesar el video. Revisa la publicación directamente en la red.");
        return;
      }
      await queue.send(SOCIAL_QUEUE, { ...task, checks }, { startAfter: 30 });
      return;
    }
    const [post] = await getDatabase().select({ state: socialPosts.state, platform: socialPosts.platform }).from(socialPosts).where(eq(socialPosts.id, task.postId)).limit(1);
    if (post?.state === "published") {
      console.info("Social post published", { postId: task.postId, platform: post.platform });
      for (const hours of [24, 72]) await queue.send(SOCIAL_QUEUE, { postId: task.postId, ownerId: task.ownerId, kind: "stats" }, { startAfter: new Date(Date.now() + hours * 3600 * 1000) });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Rate limits and network hiccups are tried again by the queue; a refusal from the network is reported.
    const retryable = error instanceof SocialApiError ? error.retryable : true;
    if (retryable && attempt < maxRetries) {
      console.warn("Social post failed; it will be tried again", { postId: task.postId, attempt, message });
      throw error;
    }
    console.error("Social post failed", { postId: task.postId, message });
    await failPost(task.postId, message);
  }
}
