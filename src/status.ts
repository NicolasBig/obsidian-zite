import type { ItemCache } from "./cache.ts";
import type { ItemRef } from "./citations.ts";
import { isUnavailable, type ZoteroError } from "./csl.ts";

export type ZoteroState = "unknown" | "online" | "offline";

export interface StatusOptions {
  /** First retry delay after Zotero goes offline */
  minDelayMs?: number;
  /** Longest wait between retries */
  maxDelayMs?: number;
}

/**
 * Tracks whether Zotero's local API is usable. While it is offline, pings it with exponential
 * backoff (5 s, 10 s, 20 s … up to 5 min). A ping touches no cached items and re-renders nothing;
 * listeners hear only when the state changes.
 */
export class ZoteroStatus {
  state: ZoteroState = "unknown";
  /** Why Zotero is offline, for the status-bar tooltip */
  message: string | null = null;

  private ping: () => Promise<void>;
  private minDelayMs: number;
  private maxDelayMs: number;
  private delayMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<boolean> | null = null;
  /** Set by destroy(), so a ping still under way cannot start the backoff again */
  private destroyed = false;
  private lastFailureAt = -Infinity;
  private listeners = new Set<(state: ZoteroState, previous: ZoteroState) => void>();

  constructor(ping: () => Promise<void>, options: StatusOptions = {}) {
    this.ping = ping;
    this.minDelayMs = options.minDelayMs ?? 5000;
    this.maxDelayMs = options.maxDelayMs ?? 5 * 60 * 1000;
    this.delayMs = this.minDelayMs;
  }

  onChange(listener: (state: ZoteroState, previous: ZoteroState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Pings now; a ping already under way is shared. Resolves true if Zotero is usable. */
  check(): Promise<boolean> {
    this.inFlight ??= this.ping()
      .then(
        () => {
          this.reportSuccess();
          return true;
        },
        (e: unknown) => {
          if (!isUnavailable(e)) {
            // Zotero answered, just not happily: it is running.
            this.reportSuccess();
            return true;
          }
          this.reportFailure(e);
          return false;
        },
      )
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /** A request reached Zotero, so it is up. */
  reportSuccess(): void {
    if (this.destroyed) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.message = null;
    this.set("online");
  }

  /** A request found Zotero unusable: go offline and keep retrying in the background. */
  reportFailure(e: ZoteroError): void {
    if (this.destroyed) return;
    this.message = e.message;
    // The backoff starts over only after a quiet spell of twice the longest wait. A failure soon
    // after the last one, even with a recovery in between (pings fine, one item keeps failing),
    // carries it on, so the indicator cannot flap every 5 s.
    const now = Date.now();
    if (now - this.lastFailureAt > 2 * this.maxDelayMs) this.delayMs = this.minDelayMs;
    this.lastFailureAt = now;
    this.set("offline");
    this.scheduleRetry();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  private scheduleRetry(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check();
    }, this.delayMs);
    this.delayMs = Math.min(this.delayMs * 2, this.maxDelayMs);
  }

  private set(state: ZoteroState): void {
    if (state === this.state) return;
    const previous = this.state;
    this.state = state;
    this.listeners.forEach((l) => l(state, previous));
  }
}

/**
 * How fetch failures and the status work together, without retry storms:
 * - A fetch that could not reach Zotero (or timed out) asks for a ping, which alone decides
 *   "offline". If Zotero is offline, its items are retried when it comes back online.
 * - If the ping succeeds anyway (say, the first formatted request after Zotero starts hung while
 *   the cheap ping answers), the items are retried on their own backoff: 5 s, 10 s … up to 5 min,
 *   starting over once no such failures remain. A request that keeps failing therefore costs one
 *   retry per backoff step, never a loop.
 * Returns a function that disconnects everything.
 */
export function connectCacheToStatus<T>(cache: ItemCache<T>, status: ZoteroStatus, options: StatusOptions = {}): () => void {
  const minDelayMs = options.minDelayMs ?? 5000;
  const maxDelayMs = options.maxDelayMs ?? 5 * 60 * 1000;
  let delayMs = minDelayMs;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  /** Items the last backoff retry sent, until their answer arrives */
  let retrying: ItemRef[] = [];

  const retryLater = () => {
    if (disposed || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      // Only what Zotero did not answer; refused items keep their one retry for a real recovery.
      retrying = cache.retryFailed(true);
    }, delayMs);
    delayMs = Math.min(delayMs * 2, maxDelayMs);
  };

  const offOutcome = cache.onFetchOutcome((e) => {
    if (e === null) {
      status.reportSuccess();
      // Start the backoff over only once nothing is waiting on it: not when another note's fetch
      // succeeds while a retried request is still out.
      const settled = !retrying.some((r) => cache.isPending(r));
      if (settled) retrying = [];
      if (settled && !cache.hasUnavailableFailures()) delayMs = minDelayMs;
    } else if (isUnavailable(e)) {
      void status.check().then((ok) => {
        if (ok) retryLater();
      });
    }
  });
  const offChange = status.onChange((state) => {
    if (state === "online") cache.retryFailed();
  });
  return () => {
    disposed = true;
    if (timer !== null) clearTimeout(timer);
    offOutcome();
    offChange();
  };
}
