/** Thrown by withTimeout when the work takes too long. */
export class TimeoutError extends Error {}

/**
 * Settles like `work`, or rejects with TimeoutError after `ms`. The work itself is not cancelled
 * (Obsidian's requestUrl takes no AbortSignal); its late answer is ignored.
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(`No answer after ${ms / 1000} s`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
