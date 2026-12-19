/** Every top-level item of every Zotero library, held in memory so the picker can match as you type. */
import type { ItemRef } from "./citations.ts";
import { ZoteroError } from "./csl.ts";
import { type PickerEntry, search, toEntry } from "./search.ts";
import type { LibraryItem } from "./zotero.ts";

export interface LibrarySource {
  groups(): Promise<{ id: string; name: string }[]>;
  versions(
    groupId: string | null,
    sinceVersion: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null>;
  topItems(groupId: string | null, start: number, limit: number): Promise<{ items: LibraryItem[]; keys: string[] }>;
  items(groupId: string | null, keys: string[]): Promise<LibraryItem[]>;
  recentItems(groupId: string | null, limit: number): Promise<LibraryItem[]>;
  /** Read after a request: which Zotero answered, and whether its versions move on local edits */
  server(): { id: string | null; localVersions: boolean };
}

interface Library {
  name: string | null;
  /** Library version from the last refresh; null until the first load finishes, or if Zotero sent none */
  version: number | null;
  loaded: boolean;
  /** Item key → item version */
  versions: Map<string, number>;
  entries: Map<string, PickerEntry>;
}

const PAGE_SIZE = 1000;
/** Before Zotero 10, how many recently modified items each refresh rechecks, since versions do not show local edits */
const RECENT = 50;

export class LibraryIndex {
  /** By group ID; "" is the personal library */
  private libraries = new Map<string, Library>();
  private running: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private flat: PickerEntry[] | null = null;
  /** True once a refresh has read at least one library */
  ready = false;
  lastError: string | null = null;
  private serverId: string | null = null;
  private destroyed = false;

  private source: LibrarySource;

  constructor(source: LibrarySource) {
    this.source = source;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  search(query: string, limit?: number): PickerEntry[] {
    this.flat ??= [...this.libraries.values()].flatMap((lib) => [...lib.entries.values()]);
    return search(this.flat, query, limit);
  }

  /** The libraries read so far by group ID, null for the personal library; at least the personal one. */
  libraryIds(): (string | null)[] {
    const ids = [...this.libraries.keys()].map((id) => id || null);
    return ids.length ? ids : [null];
  }

  /** The picker entry for a top-level item, if the index holds it. */
  entry(ref: ItemRef): PickerEntry | undefined {
    return this.libraries.get(ref.groupId ?? "")?.entries.get(ref.key);
  }

  get size(): number {
    let n = 0;
    for (const lib of this.libraries.values()) n += lib.entries.size;
    return n;
  }

  /**
   * Loads libraries the first time, then picks up items added, changed or removed since.
   * Calls made while a refresh runs share it. Rejects with the first error if no library could be read.
   */
  refresh(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  /** Forgets everything and loads every library again from scratch. */
  reload(): Promise<void> {
    return (this.running ?? Promise.resolve()).catch(() => {}).then(() => {
      this.libraries.clear();
      this.flat = null;
      this.ready = false;
      return this.refresh();
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.listeners.clear();
    this.libraries.clear();
    this.flat = null;
  }

  private async run(): Promise<void> {
    let changed = false;
    let wanted: Map<string, string | null>;
    let groupsError: unknown = null;
    try {
      const groups = await this.source.groups();
      wanted = new Map([["", null], ...groups.map((g): [string, string] => [g.id, g.name])]);
      for (const id of this.libraries.keys()) {
        if (!wanted.has(id)) {
          this.libraries.delete(id);
          changed = true;
        }
      }
    } catch (e) {
      // Still refresh the personal library and the groups already known.
      groupsError = e;
      wanted = new Map([["", null], ...[...this.libraries].map(([id, lib]): [string, string | null] => [id, lib.name])]);
    }
    if (this.destroyed) return;
    // Another Zotero profile has its own versions, which could look unchanged: start over.
    const { id: serverId } = this.source.server();
    if (serverId !== null) {
      if (this.serverId !== null && serverId !== this.serverId && this.libraries.size) {
        this.libraries.clear();
        changed = true;
      }
      this.serverId = serverId;
    }
    const results = await Promise.allSettled(
      [...wanted].map(async ([id, name]) => {
        let lib = this.libraries.get(id);
        if (!lib) {
          lib = { name, version: null, loaded: false, versions: new Map(), entries: new Map() };
          this.libraries.set(id, lib);
        }
        if (lib.name !== name) {
          lib.name = name;
          for (const [key, entry] of lib.entries) lib.entries.set(key, { ...entry, libraryName: name });
          changed = true;
        }
        if (await this.refreshLibrary(id || null, lib)) changed = true;
      }),
    );
    if (this.destroyed) return;
    const failure =
      results.find((r): r is PromiseRejectedResult => r.status === "rejected") ??
      (groupsError ? ({ status: "rejected", reason: groupsError } as PromiseRejectedResult) : undefined);
    if (changed) this.flat = null;
    if (failure) {
      this.fail(failure.reason);
      // A group that cannot be read should not hide the others, so only fail when nothing loaded.
      if (results.every((r) => r.status === "rejected")) {
        if (changed) this.listeners.forEach((l) => l());
        throw failure.reason;
      }
    } else {
      this.lastError = null;
    }
    // Ready before listeners run, so a picker re-running its query sees the loaded index.
    this.ready = true;
    if (changed) this.listeners.forEach((l) => l());
  }

  /** Returns true if the library's entries changed. */
  private async refreshLibrary(groupId: string | null, lib: Library): Promise<boolean> {
    // Versions first: anything edited while the items load gets a newer version and is caught next time.
    const { localVersions } = this.source.server();
    const answer = await this.source.versions(groupId, localVersions ? lib.version : null);
    if (!answer) return false;
    const versions = new Map(Object.entries(answer.versions));
    let changed = false;
    let complete = true;
    if (!lib.loaded) {
      const loaded = new Map<string, PickerEntry>();
      const seen = new Set<string>();
      // Page until no new keys arrive, trusting neither Total-Results nor that Zotero honours the limit.
      for (let start = 0; ; ) {
        const page = await this.source.topItems(groupId, start, PAGE_SIZE);
        const before = seen.size;
        page.keys.forEach((k) => seen.add(k));
        // An empty page ends the load; so does a repeated one, should Zotero ever ignore start.
        if (seen.size === before) break;
        for (const { item, dateModified } of page.items) loaded.set(item.ref.key, toEntry(item, lib.name, dateModified));
        start += page.keys.length;
      }
      // Pages can shift if items are deleted mid-load. Forget the version of anything not received,
      // so the next refresh fetches it by key.
      for (const key of versions.keys()) {
        if (!seen.has(key)) {
          versions.delete(key);
          complete = false;
        }
      }
      lib.entries = loaded;
      changed = true;
    } else {
      const stale = [...versions].filter(([key, v]) => lib.versions.get(key) !== v).map(([key]) => key);
      const gone = [...lib.entries.keys()].filter((key) => !versions.has(key));
      // Fetch everything before touching entries, so a failed fetch leaves the index as it was.
      const fresh = stale.length ? await this.source.items(groupId, stale) : [];
      // Before Zotero 10, versions miss local edits, so also recheck the most recently modified items.
      const recent = localVersions ? [] : await this.source.recentItems(groupId, RECENT);
      // A stale key that came back empty is gone too (deleted meanwhile, or now a note or attachment).
      for (const key of [...gone, ...stale]) lib.entries.delete(key);
      for (const { item, dateModified } of fresh) lib.entries.set(item.ref.key, toEntry(item, lib.name, dateModified));
      changed = gone.length > 0 || stale.length > 0;
      for (const { item, dateModified } of recent) {
        if (!versions.has(item.ref.key) || lib.entries.get(item.ref.key)?.dateModified === dateModified) continue;
        lib.entries.set(item.ref.key, toEntry(item, lib.name, dateModified));
        changed = true;
      }
    }
    lib.versions = versions;
    // With items missing, skip the unchanged-library shortcut next time so they are fetched by key.
    lib.version = complete ? answer.version : null;
    lib.loaded = true;
    return changed;
  }

  private fail(e: unknown): void {
    this.lastError = e instanceof ZoteroError ? e.message : String(e);
  }
}
