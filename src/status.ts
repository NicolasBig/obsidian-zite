import type { ItemCache } from "./cache.ts";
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
 * The two rules that keep retries storm-free:
 * - A fetch that could not reach Zotero only asks for a ping, which alone decides "offline". It
 *   never retries by itself: if the ping succeeds while that fetch keeps failing, retrying here
 *   would loop. Its items wait for the next state change, focus, note open or Reload.
 * - Failed items are retried when the state becomes online.
 * Returns a function that disconnects both.
 */
export function connectCacheToStatus(cache: ItemCache, status: ZoteroStatus): () => void {
  const offOutcome = cache.onFetchOutcome((e) => {
    if (e === null) status.reportSuccess();
    else if (isUnavailable(e)) void status.check();
  });
  const offChange = status.onChange((state) => {
    if (state === "online") cache.retryFailed();
  });
  return () => {
    offOutcome();
    offChange();
  };
}
