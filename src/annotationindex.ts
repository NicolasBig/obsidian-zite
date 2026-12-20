/**
 * Every annotation of a library, held in memory so highlights can be searched through Zotero's web
 * API. The web API's search covers item fields, creators and year, but not annotation text or
 * comments, which the local API searches for us.
 */
import type { AnnotationData } from "./annotations.ts";

export interface RawAnnotation {
  key: string;
  /** The item's version, which the web API sends with every item */
  version?: number;
  data: AnnotationData & { dateModified?: string };
}

export interface AnnotationIndexSource {
  /** Every annotation's version in a library, or null when nothing changed since sinceVersion */
  annotationVersions(
    groupId: string | null,
    sinceVersion: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null>;
  /** One page of a library's annotations */
  annotationPage(groupId: string | null, start: number, limit: number): Promise<RawAnnotation[]>;
  /** Annotations by key */
  annotationItems(groupId: string | null, keys: string[]): Promise<RawAnnotation[]>;
}

interface Library {
  /** Library version from the last refresh; null until loaded, or when some keys still need fetching */
  version: number | null;
  loaded: boolean;
  versions: Map<string, number>;
  items: Map<string, RawAnnotation>;
}

/** The web API's largest page */
const PAGE_SIZE = 100;
/** Pages a first load asks for at once: a library with thousands of annotations takes minutes one page at a time */
const PARALLEL_PAGES = 4;

export class AnnotationIndex {
  /** By group ID; "" is the personal library */
  private libraries = new Map<string, Library>();
  private running = new Map<string, Promise<void>>();
  /** A first load under way or failed part-way: the pages read so far, picked up from there next time */
  private partial = new Map<string, Map<string, RawAnnotation>>();
  /** How many annotations each first load under way expects */
  private totals = new Map<string, number | null>();
  /** Bumped by clear(), so a refresh started before it does not store its answer */
  private generation = 0;
  private progressListeners = new Set<() => void>();
  private destroyed = false;

  private source: AnnotationIndexSource;

  constructor(source: AnnotationIndexSource) {
    this.source = source;
  }

  /**
   * Annotations whose text or comment contains every word of the query, most recently changed first.
   * Waits for a first load, which takes a while in a big library (see loading() and onProgress()).
   */
  async search(groupId: string | null, query: string, limit: number): Promise<RawAnnotation[]> {
    // clear() during the wait drops what it was loading: load again rather than answer from nothing.
    let generation;
    do {
      generation = this.generation;
      try {
        await this.refresh(groupId);
      } catch (e) {
        // Loaded before and the web out of reach: every annotation is still here to search. A refusal
        // (the key lost access, say) is reported.
        const unreachable = (e as { kind?: string } | null)?.kind === "unreachable";
        if (!unreachable || !this.libraries.get(groupId ?? "")?.loaded) throw e;
      }
    } while (generation !== this.generation && !this.destroyed);
    if (this.destroyed) throw new Error("Zite was unloaded");
    const items = this.libraries.get(groupId ?? "")?.items;
    return items ? matchAnnotations([...items.values()], query, limit) : [];
  }

  /**
   * First loads under way, summed over libraries: annotations read so far and expected (null until
   * every library has said how many it has). Null if none is under way.
   */
  loading(): { loaded: number; total: number | null } | null {
    if (!this.totals.size) return null;
    let loaded = 0;
    let total: number | null = 0;
    for (const [id, n] of this.totals) {
      loaded += Math.min(this.partial.get(id)?.size ?? 0, n ?? Infinity);
      total = n === null || total === null ? null : total + n;
    }
    return { loaded, total };
  }

  /** Loads a library's annotations the first time, then fetches only what changed. Calls share a refresh. */
  refresh(groupId: string | null): Promise<void> {
    const id = groupId ?? "";
    let run = this.running.get(id);
    if (!run) {
      const started = this.run(groupId).finally(() => {
        // clear() may have let a newer refresh take this one's place: leave that one be.
        if (this.running.get(id) === started) this.running.delete(id);
      });
      run = started;
      this.running.set(id, run);
    }
    return run;
  }

  /** Hears when a first load gets a page further, so a progress count can move. */
  onProgress(listener: () => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private progressed(): void {
    this.progressListeners.forEach((l) => l());
  }

  /** Stops any load under way (at its next page) and forgets everything, listeners too. */
  destroy(): void {
    this.destroyed = true;
    this.clear();
    this.progressListeners.clear();
  }

  clear(): void {
    this.generation++;
    this.libraries.clear();
    this.running.clear();
    this.partial.clear();
    this.totals.clear();
  }

  private async run(groupId: string | null): Promise<void> {
    const generation = this.generation;
    const id = groupId ?? "";
    const lib = this.libraries.get(id) ?? { version: null, loaded: false, versions: new Map(), items: new Map() };
    // A first load counts as under way from the start, before the API says how many there are.
    if (!lib.loaded) {
      this.totals.set(id, null);
      this.progressed();
    }
    try {
      await this.load(groupId, id, lib, generation);
    } finally {
      if (generation === this.generation) this.totals.delete(id);
    }
  }

  private async load(groupId: string | null, id: string, lib: Library, generation: number): Promise<void> {
    // Versions first: anything edited while the items load gets a newer version and is caught next time.
    const answer = await this.source.annotationVersions(groupId, lib.loaded ? lib.version : null);
    if (generation !== this.generation) return;
    if (!answer) return;
    const versions = new Map(Object.entries(answer.versions));
    let items: Map<string, RawAnnotation>;
    if (!lib.loaded) {
      // Pick up where a failed load stopped. Pages may have shifted since, so anything missed or
      // changed is found by version below and fetched by key.
      // A copy: pages of the run that failed may still land, and must not write into this one.
      items = new Map(this.partial.get(id) ?? []);
      this.partial.set(id, items);
      this.totals.set(id, versions.size);
      this.progressed();
      // Several pages at a time. A short or empty page ends the load, as does a batch with nothing
      // new, should the API ignore start.
      for (let start = items.size; ; start += PAGE_SIZE * PARALLEL_PAGES) {
        const starts = Array.from({ length: PARALLEL_PAGES }, (_, i) => start + i * PAGE_SIZE);
        const before = items.size;
        // Each page is kept as it lands, and a page that fails (the web busy, say) doesn't stop the
        // load: the gap it leaves is found by version below and fetched by key. A batch that fails
        // whole does stop it.
        const settled = await Promise.allSettled(
          starts.map((s) =>
            this.source.annotationPage(groupId, s, PAGE_SIZE).then((page) => {
              if (generation === this.generation) {
                for (const a of page) items.set(a.key, a);
                this.progressed();
              }
              return page.length;
            }),
          ),
        );
        if (generation !== this.generation) return;
        const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
        if (failed && settled.every((r) => r.status === "rejected")) throw failed.reason;
        const lengths = settled.map((r) => (r.status === "fulfilled" ? r.value : PAGE_SIZE));
        if (items.size === before || lengths.some((n) => n < PAGE_SIZE)) break;
      }
      const stale = [...versions].filter(([key, v]) => items.get(key)?.version !== v).map(([key]) => key);
      if (stale.length) for (const a of await this.source.annotationItems(groupId, stale)) items.set(a.key, a);
      if (generation !== this.generation) return;
      this.partial.delete(id);
    } else {
      const stale = [...versions].filter(([key, v]) => lib.versions.get(key) !== v).map(([key]) => key);
      const fresh = stale.length ? await this.source.annotationItems(groupId, stale) : [];
      items = new Map(lib.items);
      for (const key of stale) items.delete(key);
      for (const a of fresh) items.set(a.key, a);
    }
    if (generation !== this.generation) return;
    for (const key of items.keys()) if (!versions.has(key)) items.delete(key);
    // Anything with a version but no item (deleted or changed mid-load) is fetched by key next time.
    let complete = true;
    for (const key of versions.keys()) {
      if (!items.has(key)) {
        versions.delete(key);
        complete = false;
      }
    }
    this.libraries.set(id, { version: complete ? answer.version : null, loaded: true, versions, items });
  }
}

/** Annotations whose text or comment contains every word of the query, most recently changed first. */
export function matchAnnotations(items: RawAnnotation[], query: string, limit: number): RawAnnotation[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found = items.filter(({ data }) => {
    const text = `${data.annotationText ?? ""} ${data.annotationComment ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  found.sort((a, b) => (b.data.dateModified ?? "").localeCompare(a.data.dateModified ?? ""));
  return found.slice(0, limit);
}
