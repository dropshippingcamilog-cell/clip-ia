import { describe, expect, it } from "vitest";
import { cancellableSleep, isCancelled, requestSignal, runCancellable, throwIfCancelled, WorkCancelledError } from "@/lib/cancellation";

describe("pausing and cancelling running work", () => {
  it("ends a long wait as soon as the work is stopped", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const waiting = runCancellable(controller.signal, () => cancellableSleep(60_000));
    setTimeout(() => controller.abort(), 20);
    await expect(waiting).rejects.toBeInstanceOf(WorkCancelledError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("only affects the job it belongs to", async () => {
    const controller = new AbortController();
    controller.abort();
    await runCancellable(controller.signal, async () => {
      expect(isCancelled()).toBe(true);
      expect(() => throwIfCancelled()).toThrow(WorkCancelledError);
      expect(requestSignal(10_000).aborted).toBe(true);
    });
    // Outside of a job nothing is stopped and plain waits still work.
    expect(isCancelled()).toBe(false);
    await expect(cancellableSleep(5)).resolves.toBeUndefined();
  });
});
