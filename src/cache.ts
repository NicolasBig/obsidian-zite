import { type ItemRef, itemId } from "./citations.ts";
import { ZoteroError, type ZoteroItem } from "./csl.ts";

const RETRY_MS = 15000;

export interface ItemSource {
  fetch(refs: ItemRef[]): Promise<Map<string, ZoteroItem>>;
}

export type ItemState = "loaded" | "loading" | "missing" | "failed";

/** Holds fetched Zotero items for the session and notifies listeners when entries change. */
export class ItemCache {
  private items = new Map<string, ZoteroItem>();
  /** Items Zotero answered for but did not return */
  private missing = new Set<string>();
  /** Items whose fetch failed (Zotero closed, bad style); retried after RETRY_MS */
  private failed = new Set<string>();
  private pending = new Set<string>();
  private queue: ItemRef[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private listeners = new Set<(ids: Set<string>) => void>();
  /** Bumped by clear(), so answers to requests made before it are dropped */
  private generation = 0;
  lastError: string | null = null;
  version = 0;

  private client: ItemSource;
  private flushDelayMs: number;

  constructor(client: ItemSource, flushDelayMs = 30) {
    this.client = client;
    this.flushDelayMs = flushDelayMs;
  }

  onUpdate(listener: (ids: Set<string>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(ref: ItemRef): ZoteroItem | undefined {
    return this.items.get(itemId(ref));
  }

  state(ref: ItemRef): ItemState {
    const id = itemId(ref);
    if (this.items.has(id)) return "loaded";
    if (this.missing.has(id)) return "missing";
    if (this.failed.has(id)) return "failed";
    return "loading";
  }

  /** Queues fetches for refs not yet loaded. */
  request(refs: ItemRef[]): void {
    for (const ref of refs) {
      const id = itemId(ref);
      if (this.items.has(id) || this.missing.has(id) || this.failed.has(id) || this.pending.has(id)) continue;
      this.pending.add(id);
      this.queue.push(ref);
    }
    if (this.queue.length && this.flushTimer === null) {
      this.flushTimer = setTimeout(() => void this.flush(), this.flushDelayMs);
    }
  }

  /** Fetches refs now and waits for them. */
  async load(refs: ItemRef[]): Promise<void> {
    const need = refs.filter((r) => !this.items.has(itemId(r)));
    if (!need.length) return;
    const generation = this.generation;
    const got = await this.client.fetch(need);
    if (generation === this.generation) this.store(need, got);
  }

  /** Forgets every entry, for example after the citation style changes. */
  clear(): void {
    this.generation++;
    this.items.clear();
    this.missing.clear();
    this.failed.clear();
    this.pending.clear();
    this.queue = [];
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.retryTimers.forEach(clearTimeout);
    this.retryTimers.clear();
    this.lastError = null;
    this.notify(null);
  }

  /** Re-renders without refetching, for display-only setting changes. */
  refresh(): void {
    this.notify(null);
  }

  destroy(): void {
    this.clear();
    this.listeners.clear();
  }

  private notify(ids: Set<string> | null): void {
    this.version++;
    const all = ids ?? new Set(["*"]);
    this.listeners.forEach((l) => l(all));
  }

  private store(refs: ItemRef[], got: Map<string, ZoteroItem>): void {
    const ids = new Set<string>();
    for (const ref of refs) {
      const id = itemId(ref);
      ids.add(id);
      this.pending.delete(id);
      this.failed.delete(id);
      const item = got.get(id);
      if (item) this.items.set(id, item);
      else this.missing.add(id);
    }
    this.lastError = null;
    this.notify(ids);
  }

  private async flush(): Promise<void> {
    this.flushTimer = null;
    const batch = this.queue;
    this.queue = [];
    const generation = this.generation;
    let got: Map<string, ZoteroItem>;
    try {
      got = await this.client.fetch(batch);
    } catch (e) {
      if (generation !== this.generation) return;
      this.lastError = e instanceof ZoteroError ? e.message : String(e);
      const ids = new Set(batch.map(itemId));
      for (const id of ids) {
        this.pending.delete(id);
        this.failed.add(id);
      }
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        for (const id of ids) this.failed.delete(id);
        this.notify(ids);
      }, RETRY_MS);
      this.retryTimers.add(timer);
      this.notify(ids);
      return;
    }
    if (generation === this.generation) this.store(batch, got);
  }
}
