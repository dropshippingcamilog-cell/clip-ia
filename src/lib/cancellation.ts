import { AsyncLocalStorage } from "node:async_hooks";

// Lets the user pause or cancel work that is already running. The worker runs each job inside runCancellable() with
// a signal that fires when the job is paused, cancelled or deleted; the long steps (FFmpeg and yt-dlp, AI requests,
// rate-limit waits) read it from here, so no signature has to carry it and the queue is freed right away.

const current = new AsyncLocalStorage<AbortSignal>();

export class WorkCancelledError extends Error {
  constructor() {
    super("El trabajo se detuvo porque el usuario lo pausó o canceló.");
    this.name = "WorkCancelledError";
  }
}

export function runCancellable<T>(signal: AbortSignal, work: () => Promise<T>) {
  return current.run(signal, work);
}

export function currentSignal() {
  return current.getStore();
}

export function isCancelled() {
  return currentSignal()?.aborted === true;
}

export function throwIfCancelled() {
  if (isCancelled()) throw new WorkCancelledError();
}

/** A request timeout that also ends as soon as the user pauses or cancels the work. */
export function requestSignal(timeoutMs: number) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = currentSignal();
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/** Waits like setTimeout, but stops early (with WorkCancelledError) when the work is paused or cancelled. */
export function cancellableSleep(ms: number) {
  return new Promise<void>((resolve, reject) => {
    const signal = currentSignal();
    if (signal?.aborted) return reject(new WorkCancelledError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(new WorkCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
