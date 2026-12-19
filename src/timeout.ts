/** Thrown by withTimeout when the work takes too long. */
export class TimeoutError extends Error {}

/**
 * Settles like `work`, or rejects with TimeoutError after `ms`. The work itself is not cancelled
 * (Obsidian's requestUrl takes no AbortSignal); its late answer is ignored.
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new TimeoutError(`No answer after ${ms / 1000} s`)), ms);
    work.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (e: unknown) => {
        window.clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
