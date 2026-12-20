/**
 * What the pickers search, kept on this device: each library's papers (only the fields the picker
 * shows and matches), its highlights, and which paper each file belongs to. One Zotero at a time
 * keeps it current (the authority): the app when it answers, else the web. Pure apart from the
 * store it is given, so it runs in tests.
 *
 * Filling and updating are the same step. Zotero lists every item's version in one cheap request;
 * anything whose version differs from the copy here is fetched by key, and anything no longer
 * listed is dropped. A library whose version hasn't moved answers 304 and costs nothing more.
 */
import type { AnnotationData, AnnotationInfo } from "./annotations.ts";
import type { CslItem, CslName } from "./csl.ts";
import { ZoteroError } from "./csl.ts";
import { type PickerEntry, fold, search, toEntry, tokens } from "./search.ts";

/** Bumped when what a saved library holds changes shape, so an old copy is refilled rather than read. */
export const CACHE_FORMAT = 2;

/** The three lists a library keeps: top-level items, annotations and attachments. */
export type Kind = "papers" | "highlights" | "files";

/** An item as Zotero sends it, with its CSL-JSON parsed (top-level items only). */
export interface RawItem {
  key: string;
  version: number;
  data: AnnotationData & { dateModified?: string; tags?: { tag: string }[] };
  csljson?: CslItem;
}

export interface CachedPaper {
  csl: CslItem;
  dateModified: string;
}

export interface CachedHighlight {
  type: string;
  text: string;
  comment: string;
  /** Tag names, space-separated, for matching */
  tags: string;
  pageLabel: string;
  /** The file (attachment) it is on */
  file: string;
  dateModified: string;
}

interface KindStore<R> {
  /** Every key Zotero listed, with the version this copy holds; skipped items (notes, say) too */
  versions: Map<string, number>;
  records: Map<string, R>;
}

/** One library as saved: the unit of an IndexedDB record. */
export interface LibraryRecord {
  format: number;
  /** Group ID, or "" for the personal library */
  id: string;
  name: string | null;
  /** The Zotero the versions came from (CacheServer.id): versions from another mean nothing */
  authority: string;
  /** The library's version once everything up to it is in, else null (a fill not finished) */
  version: number | null;
  /** Whether a sync from this authority has finished at least once */
  filled?: boolean;
  papers: KindStore<CachedPaper>;
  highlights: KindStore<CachedHighlight>;
  /** The paper of each file that holds highlights, or null for a standalone file */
  files: KindStore<string | null>;
}

/** Where saved libraries live: IndexedDB in Obsidian (see idbstore.ts), memory in tests. */
export interface CacheStore {
  load(): Promise<LibraryRecord[]>;
  save(record: LibraryRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

/** One Zotero to read from, fixed for a whole sync: every request goes there and nowhere else. */
export interface CacheServer {
  /** zotero.org rather than the app */
  web: boolean;
  /** The source setting puts the app first (auto): the web doesn't replace what the app filled */
  appFirst: boolean;
  /** Keys per request when fetching by key */
  batch: number;
  /** Items per page when filling */
  pageSize: number;
  /** Which Zotero this is, known once it has answered: the app's server ID, or web:<user ID> */
  id(): string | null;
  /** Whether requests still go here: false once auto mode moves between the app and the web */
  inUse(): boolean;
  /** Whether versions move on every edit: the web, and the app from Zotero 10 */
  localVersions(): boolean;
  groups(): Promise<{ id: string; name: string }[]>;
  /** Every key of a kind with its version, and the library's version; null if unchanged since `since`. */
  versions(
    groupId: string | null,
    kind: Kind,
    since: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null>;
  /** Items by key; keys Zotero doesn't return (deleted meanwhile) are left out. */
  items(groupId: string | null, kind: Kind, keys: string[]): Promise<RawItem[]>;
  /** One page of a kind, most recently modified first. Pages may shift as items change. */
  page(groupId: string | null, kind: Kind, start: number, limit: number): Promise<RawItem[]>;
  /** The most recently modified items of a kind, newest first */
  recent(groupId: string | null, kind: Kind, limit: number): Promise<RawItem[]>;
}

/** A highlight found by a search, with the paper it cites. */
export interface HighlightHit {
  annotation: AnnotationInfo;
  entry: PickerEntry;
}

interface Library {
  record: LibraryRecord;
  /** Picker entries of the papers, built as they arrive */
  entries: Map<string, PickerEntry>;
  /** Each highlight's text and comment, folded for matching */
  folded: Map<string, string>;
}

/** Order filled: files last, as only those that hold highlights are needed. */
const KINDS: Kind[] = ["papers", "highlights", "files"];
/** Requests out at once while fetching by key */
const PARALLEL = 4;
/** Before Zotero 10, versions miss local edits: also recheck this many recently modified items. */
const RECENT = 50;
/** Items built between pauses while reading the saved copy */
const SLICE = 500;

export class ZoteroCache {
  /** True once there is something to search: a saved copy, or a library synced */
  ready = false;
  lastError: string | null = null;
  /** By group ID; "" is the personal library */
  private libraries = new Map<string, Library>();
  private loaded: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  /** Set by reload(): the next sync forgets every version, so everything is fetched again */
  private refetch = false;
  /** Bumped by forgetWeb() and destroy(), so a sync started before stops applying what it reads */
  private generation = 0;
  private listeners = new Set<() => void>();
  private flat: PickerEntry[] | null = null;
  /** A first fill under way: items fetched and to fetch */
  private filling: { done: number; total: number } | null = null;
  private destroyed = false;

  /** The Zotero to sync from now, or null when none may be used */
  private server: () => CacheServer | null;
  private store: CacheStore;

  constructor(server: () => CacheServer | null, store: CacheStore) {
    this.server = server;
    this.store = store;
  }

  /** Hears when what a search would find changes: as a fill goes along, and after each sync. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Papers matching every word of the query, best first. */
  search(query: string, limit?: number): PickerEntry[] {
    this.flat ??= [...this.libraries.values()].flatMap((lib) => [...lib.entries.values()]);
    return search(this.flat, query, limit);
  }

  /**
   * Highlights that match every word of the query in their text, comment, tags, or paper (title,
   * authors, journal, year), and whose paper is known. Those matching more words in their own text come
   * first, then the most recently changed.
   */
  searchHighlights(query: string, limit: number): HighlightHit[] {
    const words = tokens(query);
    if (!words.length) return [];
    const hits: { lib: Library; key: string; h: CachedHighlight; entry: PickerEntry; score: number }[] = [];
    for (const lib of this.libraries.values()) {
      const { highlights, files } = lib.record;
      outer: for (const [key, h] of highlights.records) {
        const paper = files.records.get(h.file);
        const entry = paper ? lib.entries.get(paper) : undefined;
        if (!entry) continue;
        const own = lib.folded.get(key) ?? "";
        let score = 0;
        for (const w of words) {
          if (own.includes(w)) score++;
          else if (!entry.haystack.includes(w)) continue outer;
        }
        hits.push({ lib, key, h, entry, score });
      }
    }
    hits.sort((a, b) => b.score - a.score || (a.h.dateModified < b.h.dateModified ? 1 : a.h.dateModified > b.h.dateModified ? -1 : 0));
    return hits.slice(0, limit).map(({ lib, key, h, entry }) => ({
      entry,
      annotation: {
        ref: { groupId: lib.record.id || null, key },
        type: h.type,
        text: h.text,
        comment: h.comment,
        pageLabel: h.pageLabel,
        attachmentKey: h.file,
        parentKey: entry.ref.key,
      },
    }));
  }

  /** The picker entry for a paper, if the cache holds it. */
  entry(ref: { groupId: string | null; key: string }): PickerEntry | undefined {
    return this.libraries.get(ref.groupId ?? "")?.entries.get(ref.key);
  }

  get size(): number {
    let n = 0;
    for (const lib of this.libraries.values()) n += lib.entries.size;
    return n;
  }

  /** How far a first fill has got, or null if none is under way. */
  loading(): { loaded: number; total: number } | null {
    return this.filling && this.filling.total ? { loaded: this.filling.done, total: this.filling.total } : null;
  }

  /**
   * Reads the saved copy the first time, then brings it up to date. Calls made meanwhile share the
   * sync. Rejects with the first error if no library could be read.
   */
  refresh(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  /** The source moved (the app came back, say): sync again after any sync under way. */
  sourceChanged(): Promise<void> {
    if (this.running) this.again = true;
    return this.refresh();
  }

  /**
   * Fetches everything again from the Zotero in use. What is cached stays searchable until
   * replaced, and stays saved if Zotero can't be reached.
   */
  reload(): Promise<void> {
    this.refetch = true;
    return this.sourceChanged();
  }

  /** Drops, here and saved, every library read from zotero.org: after a key change, it may be another user's. */
  async forgetWeb(): Promise<void> {
    await (this.loaded ??= this.load());
    // A sync under way may hold one of them: stop it saving it back.
    this.generation++;
    const gone = [...this.libraries].filter(([, lib]) => lib.record.authority.startsWith("web:")).map(([id]) => id);
    for (const id of gone) this.libraries.delete(id);
    this.ready = this.libraries.size > 0;
    this.changed();
    for (const id of gone) await this.store.remove(id).catch(() => {});
  }

  destroy(): void {
    this.destroyed = true;
    this.generation++;
    this.listeners.clear();
    this.libraries.clear();
    this.flat = null;
  }

  private changed(): void {
    this.flat = null;
    this.listeners.forEach((l) => l());
  }

  private async run(): Promise<void> {
    for (;;) {
      this.again = false;
      try {
        await this.sync();
      } catch (e) {
        // A sync asked for by sourceChanged() still runs, even when this one failed.
        if (!this.again || this.destroyed) throw e;
        continue;
      }
      if (!this.again || this.destroyed) return;
    }
  }

  private async load(): Promise<void> {
    const generation = this.generation;
    let records: LibraryRecord[] = [];
    try {
      records = await this.store.load();
    } catch {
      // Unreadable (storage off, say): fill from Zotero as if new.
    }
    for (const record of records) {
      if (record.format !== CACHE_FORMAT) {
        // Refilled in the current format if still wanted; dropped either way.
        await this.store.remove(record.id).catch(() => {});
        continue;
      }
      const lib = await this.open(record);
      if (generation !== this.generation) return;
      this.libraries.set(record.id, lib);
    }
    if (this.libraries.size) {
      this.ready = true;
      this.changed();
    }
  }

  /** Builds what searches need from a saved library, a slice at a time so Obsidian stays responsive. */
  private async open(record: LibraryRecord): Promise<Library> {
    const lib: Library = { record, entries: new Map(), folded: new Map() };
    let n = 0;
    for (const [key, paper] of record.papers.records) {
      lib.entries.set(key, paperEntry(record, key, paper));
      if (++n % SLICE === 0) await pause();
    }
    for (const [key, h] of record.highlights.records) {
      lib.folded.set(key, foldHighlight(h));
      if (++n % SLICE === 0) await pause();
    }
    return lib;
  }

  private async sync(): Promise<void> {
    await (this.loaded ??= this.load());
    const generation = this.generation;
    if (this.refetch) {
      this.refetch = false;
      for (const { record } of this.libraries.values()) {
        record.version = null;
        for (const kind of KINDS) record[kind].versions = new Map();
      }
    }
    const server = this.server();
    if (!server || this.destroyed) return;
    let groups: { id: string; name: string }[] | null = null;
    let groupsError: unknown = null;
    try {
      groups = await server.groups();
    } catch (e) {
      groupsError = e;
    }
    if (generation !== this.generation) return;
    const authority = server.id();
    if (authority === null) {
      if (groupsError) throw this.fail(groupsError);
      return;
    }
    // While the app is away, the web stands in only for what the app hasn't filled: a library the
    // app filled holds the same synced items, and the app is back soon. Nor does the web's group
    // list (a key may read fewer groups) prune what the app read.
    const standIn = server.web && server.appFirst;
    const fromApp = (lib: Library) => !lib.record.authority.startsWith("web:");
    let wanted: Map<string, string | null>;
    if (groups && !(standIn && [...this.libraries.values()].some(fromApp))) {
      wanted = new Map([["", null], ...groups.map((g): [string, string] => [g.id, g.name])]);
      for (const id of [...this.libraries.keys()]) {
        if (wanted.has(id)) continue;
        this.libraries.delete(id);
        await this.store.remove(id).catch(() => {});
        this.changed();
      }
    } else {
      // Without the group list, still sync the personal library and the groups already known.
      wanted = new Map([["", null], ...[...this.libraries].map(([id, lib]): [string, string | null] => [id, lib.record.name])]);
    }
    const results = await Promise.allSettled(
      [...wanted]
        .filter(([id]) => {
          const lib = this.libraries.get(id);
          return !(standIn && lib && fromApp(lib) && lib.record.filled);
        })
        .map(([id, name]) => this.syncLibrary(server, authority, id, name, generation)),
    );
    this.filling = null;
    if (generation !== this.generation) return;
    // Standing in with nothing to fill: a web error here is no news, the app's copy is in use.
    if (standIn && !results.length) {
      this.lastError = null;
      return;
    }
    const failure =
      results.find((r): r is PromiseRejectedResult => r.status === "rejected") ??
      (groupsError ? { status: "rejected" as const, reason: groupsError } : undefined);
    if (failure) {
      this.fail(failure.reason);
      // A group that can't be read shouldn't hide the others, so fail only when nothing synced.
      if (results.every((r) => r.status === "rejected")) {
        this.changed();
        throw failure.reason;
      }
    } else {
      this.lastError = null;
    }
    this.ready = true;
    this.changed();
  }

  private async syncLibrary(
    server: CacheServer,
    authority: string,
    id: string,
    name: string | null,
    generation: number,
  ): Promise<void> {
    let lib = this.libraries.get(id);
    if (!lib) {
      lib = { record: emptyRecord(id, name, authority), entries: new Map(), folded: new Map() };
      this.libraries.set(id, lib);
    }
    const { record } = lib;
    if (record.authority !== authority) {
      // Another Zotero counts versions its own way: fetch everything from it again. Between the app
      // and the web, which hold the same synced library, what is here stays searchable until
      // replaced. Another web user or app profile is another library: start empty.
      if (record.authority.startsWith("web:") === authority.startsWith("web:")) {
        for (const kind of KINDS) for (const key of [...record[kind].records.keys()]) this.remove(lib, kind, key);
        this.changed();
      }
      record.authority = authority;
      record.version = null;
      record.filled = false;
      for (const kind of KINDS) record[kind].versions = new Map();
      // Saved now, so another user's items don't stay on this device if the new one can't be read.
      await this.store.save(record).catch(() => {});
      if (generation !== this.generation) return;
    }
    if (record.name !== name) {
      record.name = name;
      for (const [key, paper] of record.papers.records) lib.entries.set(key, paperEntry(record, key, paper));
      this.changed();
    }
    const groupId = id || null;
    const localVersions = server.localVersions();
    // Library version first: anything edited while the items load gets a newer one and is caught next time.
    const papers = await server.versions(groupId, "papers", localVersions ? record.version : null);
    if (generation !== this.generation || !papers) return;
    const [highlights, files] = await Promise.all([
      server.versions(groupId, "highlights", null),
      server.versions(groupId, "files", null),
    ]);
    if (generation !== this.generation) return;
    const lists: Record<Kind, Map<string, number>> = {
      papers: new Map(Object.entries(papers.versions)),
      highlights: new Map(Object.entries(highlights?.versions ?? {})),
      files: new Map(Object.entries(files?.versions ?? {})),
    };
    let complete = true;
    /** Whether any kind changed, so the record needs saving */
    let touched = false;
    for (const kind of KINDS) {
      let listed = lists[kind];
      if (kind === "files") {
        // Only files that hold highlights: Zotero is slow to send attachments (a few ms each), and
        // a big library has thousands without any.
        const needed = new Set([...record.highlights.records.values()].map((h) => h.file));
        listed = new Map([...listed].filter(([key]) => needed.has(key)));
      }
      const store = record[kind];
      let changed = false;
      for (const key of [...store.versions.keys(), ...store.records.keys()]) {
        if (listed.has(key)) continue;
        store.versions.delete(key);
        if (this.remove(lib, kind, key)) changed = true;
      }
      const isStale = ([key, v]: [string, number]) => store.versions.get(key) !== v;
      let stale = [...listed].filter(isStale);
      const fill = store.versions.size === 0 && stale.length > 0;
      if (fill) this.filling = { done: this.filling?.done ?? 0, total: (this.filling?.total ?? 0) + stale.length };
      const landed = (n: number) => {
        // Zotero restarted on another profile meanwhile: what came since isn't this authority's.
        if (server.id() !== authority || !server.inUse()) {
          throw new ZoteroError("Zotero changed while Zite was reading it. Try again in a moment.");
        }
        if (fill && this.filling) this.filling.done = Math.min(this.filling.done + n, this.filling.total);
        changed = true;
        this.ready = true;
        this.changed();
      };
      // Many to fetch (a fill): pages are far cheaper than keys. Pages can shift as items change
      // meanwhile, so what they miss is fetched by key below.
      if (kind !== "files" && stale.length > server.pageSize) {
        for (let start = 0; ; start += server.pageSize * PARALLEL) {
          const starts = Array.from({ length: PARALLEL }, (_, i) => start + i * server.pageSize);
          const pages = await Promise.all(starts.map((s) => server.page(groupId, kind, s, server.pageSize)));
          if (generation !== this.generation) return;
          let n = 0;
          for (const item of pages.flat()) {
            // Added after the list was read: the next sync has it.
            if (!listed.has(item.key) || store.versions.get(item.key) === item.version) continue;
            store.versions.set(item.key, item.version);
            this.apply(lib, kind, item);
            n++;
          }
          landed(n);
          if (pages.some((p) => p.length < server.pageSize) || n === 0) break;
        }
        stale = [...listed].filter(isStale);
      }
      // Newest first, so a long fill brings the recent ones first.
      stale.sort((a, b) => b[1] - a[1]);
      const batches: string[][] = [];
      for (let i = 0; i < stale.length; i += server.batch) batches.push(stale.slice(i, i + server.batch).map(([key]) => key));
      for (let i = 0; i < batches.length; i += PARALLEL) {
        const round = batches.slice(i, i + PARALLEL);
        const answers = await Promise.all(round.map((keys) => server.items(groupId, kind, keys)));
        if (generation !== this.generation) return;
        round.forEach((keys, j) => {
          const wanted = new Set(keys);
          for (const item of answers[j]) {
            if (!wanted.delete(item.key)) continue;
            store.versions.set(item.key, item.version);
            this.apply(lib, kind, item);
          }
          // Listed but not sent: deleted meanwhile, or no longer this kind. The next sync looks again.
          for (const key of wanted) {
            complete = false;
            this.remove(lib, kind, key);
          }
        });
        landed(round.reduce((n, keys) => n + keys.length, 0));
      }
      if (!localVersions && kind !== "files") {
        for (const item of await server.recent(groupId, kind, RECENT)) {
          if (generation !== this.generation) return;
          if (!listed.has(item.key)) continue;
          const known = store.records.get(item.key);
          // Unchanged, or a top-level note or file that holds no record.
          if (known === undefined ? store.versions.get(item.key) === item.version : dateOf(known) === (item.data.dateModified ?? "")) continue;
          store.versions.set(item.key, item.version);
          this.apply(lib, kind, item);
          changed = true;
        }
      }
      touched ||= changed;
      if (changed && generation === this.generation) {
        // Saved as each kind finishes, so a fill cut short picks up where it stopped.
        await this.store.save(record).catch(() => {});
        if (generation !== this.generation) return;
        this.changed();
      }
    }
    const version = complete ? papers.version : null;
    if (generation !== this.generation || (version === record.version && record.filled && !touched)) return;
    record.version = version;
    record.filled = true;
    await this.store.save(record).catch(() => {});
  }

  private apply(lib: Library, kind: Kind, item: RawItem): void {
    const { record } = lib;
    const { data } = item;
    if (kind === "files") {
      if (data.itemType === "attachment") record.files.records.set(item.key, data.parentItem ?? null);
      else record.files.records.delete(item.key);
    } else if (kind === "papers") {
      // Standalone notes and files are top-level too: their versions are kept, so they aren't
      // fetched again, but they're no papers.
      if (data.itemType === "note" || data.itemType === "attachment" || !item.csljson) {
        this.remove(lib, kind, item.key);
        return;
      }
      const paper = { csl: compactCsl(item.csljson), dateModified: data.dateModified ?? "" };
      record.papers.records.set(item.key, paper);
      lib.entries.set(item.key, paperEntry(record, item.key, paper));
    } else {
      if (data.itemType !== "annotation" || !data.parentItem) {
        this.remove(lib, kind, item.key);
        return;
      }
      const h: CachedHighlight = {
        type: data.annotationType ?? "",
        text: (data.annotationText ?? "").trim(),
        comment: (data.annotationComment ?? "").trim(),
        tags: (data.tags ?? []).map((t) => t.tag).join(" "),
        pageLabel: (data.annotationPageLabel ?? "").trim(),
        file: data.parentItem,
        dateModified: data.dateModified ?? "",
      };
      record.highlights.records.set(item.key, h);
      lib.folded.set(item.key, foldHighlight(h));
    }
  }

  /** Returns true if there was a record to remove. */
  private remove(lib: Library, kind: Kind, key: string): boolean {
    const had = lib.record[kind].records.delete(key);
    if (kind === "papers") lib.entries.delete(key);
    if (kind === "highlights") lib.folded.delete(key);
    return had;
  }

  private fail(e: unknown): unknown {
    this.lastError = e instanceof ZoteroError ? e.message : String(e);
    return e;
  }
}

function pause(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function emptyRecord(id: string, name: string | null, authority: string): LibraryRecord {
  const kind = () => ({ versions: new Map(), records: new Map() });
  return { format: CACHE_FORMAT, id, name, authority, version: null, papers: kind(), highlights: kind(), files: kind() };
}

function paperEntry(record: LibraryRecord, key: string, paper: CachedPaper): PickerEntry {
  return toEntry({ ref: { groupId: record.id || null, key }, csl: paper.csl }, record.name, paper.dateModified);
}

function foldHighlight(h: CachedHighlight): string {
  return ` ${fold(`${h.text} ${h.comment} ${h.tags}`)} `;
}

function dateOf(record: unknown): string | undefined {
  return (record as { dateModified?: string } | undefined)?.dateModified;
}

/** The CSL fields the picker shows, matches and puts in link text; a fraction of the whole. */
export function compactCsl(csl: CslItem): CslItem {
  const names = (list?: CslName[]) =>
    list?.map((n) => {
      const out: CslName = {};
      if (n.family) out.family = n.family;
      if (n.given) out.given = n.given;
      if (n.literal) out.literal = n.literal;
      return out;
    });
  const out: CslItem = { id: csl.id };
  if (csl.title) out.title = csl.title;
  const author = names(csl.author);
  if (author?.length) out.author = author;
  const editor = names(csl.editor);
  if (editor?.length) out.editor = editor;
  for (const field of ["container-title", "container-title-short", "journalAbbreviation"] as const) {
    if (csl[field]) out[field] = csl[field];
  }
  const parts = csl.issued?.["date-parts"]?.[0];
  if (parts?.[0]) out.issued = { "date-parts": [[parts[0]]] };
  else if (csl.issued?.literal) out.issued = { literal: csl.issued.literal };
  return out;
}
