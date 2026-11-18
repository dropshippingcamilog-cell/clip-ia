import { ProviderError } from "@/lib/providers/deepgram";
import { cancellableSleep } from "@/lib/cancellation";

type WaitOptions = {
  /** Called before each pause so the job can tell the user it is waiting. */
  onWait?: (seconds: number, error: ProviderError) => void | Promise<void>;
  maxAttempts?: number;
  maxWaitSeconds?: number;
  maxTotalWaitSeconds?: number;
  sleep?: (ms: number) => Promise<void>;
};

// Ends early when the user pauses or cancels the job, so a long rate-limit pause does not hold the queue.
const defaultSleep = cancellableSleep;

/**
 * Runs a provider call and, when the provider answers with a rate limit and says how long to wait,
 * waits that long and tries again instead of failing the whole job. Free tiers (Groq, Gemini…) need this.
 */
export async function withProviderWaits<T>(call: () => Promise<T>, options: WaitOptions = {}): Promise<T> {
  const { onWait, maxAttempts = 12, maxWaitSeconds = 15 * 60, maxTotalWaitSeconds = 2 * 60 * 60, sleep = defaultSleep } = options;
  let waited = 0;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof ProviderError) || error.retryAfterSeconds === undefined || attempt >= maxAttempts) throw error;
      const seconds = Math.min(Math.max(1, error.retryAfterSeconds) + 1, maxWaitSeconds);
      if (waited + seconds > maxTotalWaitSeconds) throw error;
      await onWait?.(seconds, error);
      await sleep(seconds * 1000);
      waited += seconds;
    }
  }
}

export function describeWait(seconds: number) {
  return seconds < 90 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`;
}
