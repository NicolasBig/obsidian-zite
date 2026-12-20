import { App, Editor, Notice, SuggestModal, renderMatches } from "obsidian";
import { type AnnotationInfo, annotationSummary } from "./annotations.ts";
import { escapeLinkText, itemUri } from "./citations.ts";
import { ZoteroError } from "./csl.ts";
import type { LibraryIndex } from "./library.ts";
import { type Mark, type Segment, highlightRuns } from "./richtext.ts";
import { type PickerEntry, matchRanges } from "./search.ts";

const MARK_TAG: Record<Mark, keyof HTMLElementTagNameMap> = { i: "em", b: "strong", sub: "sub", sup: "sup", sc: "span" };

/**
 * Renders a title's formatted parts as DOM nodes (never innerHTML), with the query's matches in
 * Obsidian's suggestion-highlight style, so a match can run across italic or subscript parts.
 */
function renderRichMatches(el: HTMLElement, segments: Segment[], ranges: [number, number][]): void {
  for (const run of highlightRuns(segments, ranges)) {
    let parent: HTMLElement = el;
    for (const mark of run.marks) {
      parent = parent.createEl(MARK_TAG[mark], mark === "sc" ? { cls: "zite-small-caps" } : {});
    }
    if (run.highlight) parent.createSpan({ cls: "suggestion-highlight", text: run.text });
    else parent.appendText(run.text);
  }
}


/** Searches annotations in one library; ZoteroClient.searchAnnotations. */
export interface AnnotationSearch {
  searchAnnotations(groupId: string | null, query: string, limit: number): Promise<AnnotationInfo[]>;
  /** How far a download of every annotation (reading from the web) has got, which a search waits for */
  annotationLoading?(): { loaded: number; total: number | null } | null;
  /** Hears when that download gets further */
  onAnnotationProgress?(listener: () => void): () => void;
}

/** What the picker lists: items from the in-memory index, or annotations from Zotero. */
export type PickerMode = "items" | "annotations";

type Suggestion =
  | { kind: "item"; entry: PickerEntry }
  /** entry is the item the annotation's file belongs to, which the citation cites */
  | { kind: "annotation"; annotation: AnnotationInfo; entry: PickerEntry };

const PLACEHOLDER: Record<PickerMode, string> = {
  items: "Search Zotero by title, author, journal or year",
  annotations: "Search Zotero highlights and comments",
};

/** Wait this long after typing stops before asking Zotero, which searches annotations itself. */
const ANNOTATION_DEBOUNCE_MS = 250;
const ANNOTATION_LIMIT = 25;

export class CitationModal extends SuggestModal<Suggestion> {
  private lastError: string | null = null;
  /** The query whose first load failed, so it is not retried on every re-render */
  private failedQuery: string | null = null;
  /** How many suggestions the list shows now */
  private shown = 0;
  private unsubscribe: (() => void) | null = null;
  /** Annotation results for the last query Zotero answered, or its error */
  /** complete: every library answered (otherwise its search is still out, or was dropped for another query) */
  private annotationResults: { query: string; results: Suggestion[]; error: string | null; complete: boolean } | null =
    null;
  private unsubscribeProgress: (() => void) | null = null;
  private annotationTimer: number | null = null;
  /** Bumped per annotation search, so a late answer to an older query is dropped */
  private annotationSeq = 0;
  /** The query whose search is waiting on the debounce or on Zotero */
  private annotationPending: string | null = null;

  constructor(
    app: App,
    private index: LibraryIndex,
    private zotero: AnnotationSearch,
    private editor: Editor,
    private mode: PickerMode,
  ) {
    super(app);
    this.emptyStateText = "Type to search your Zotero libraries";
    this.limit = 50;
    this.applyMode();
    this.scope.register([], "Tab", () => {
      this.mode = this.mode === "items" ? "annotations" : "items";
      // A search that failed (the web busy, say) is tried again on coming back.
      if (this.annotationResults?.error) this.annotationResults = null;
      this.applyMode();
      this.inputEl.dispatchEvent(new Event("input"));
      return false;
    });
  }

  private applyMode(): void {
    this.setPlaceholder(PLACEHOLDER[this.mode]);
    this.showInstructions(null);
  }

  /** The key hints, led by how far a highlight download has got while one is under way. */
  /** problem: an error to show above results (some libraries failed), since the empty-state text is hidden then */
  private showInstructions(loading: { loaded: number; total: number | null } | null, problem: string | null = null): void {
    const hints = [
      { command: "↑↓", purpose: "to navigate" },
      { command: "↵", purpose: "to cite" },
      { command: "tab", purpose: this.mode === "items" ? "to search highlights" : "to search items" },
      { command: "esc", purpose: "to dismiss" },
    ];
    if (loading && this.mode === "annotations") {
      const n = (x: number) => x.toLocaleString();
      const count = loading.total === null ? "" : `: ${n(loading.loaded)} of ${n(loading.total)}`;
      hints.unshift({ command: "", purpose: `Loading highlights from zotero.org${count}` });
    }
    if (problem && this.mode === "annotations") hints.unshift({ command: "", purpose: `Some highlights are missing: ${problem} Tab twice to try again.` });
    this.setInstructions(hints);
  }

  onOpen(): void {
    void super.onOpen();
    // Search what is already loaded, and pick up anything added to Zotero since the last refresh.
    // Re-run the query only while the list is empty (loading, or nothing matched yet), so a refresh
    // landing late never moves the selection the user is arrowing through.
    this.unsubscribe = this.index.onChange(() => {
      if (this.shown === 0) this.inputEl.dispatchEvent(new Event("input"));
    });
    this.index.refresh().catch(() => {});
    // A first search over the web waits for every highlight to download: show how far it has got.
    this.unsubscribeProgress =
      this.zotero.onAnnotationProgress?.(() => {
        if (this.mode === "annotations" && this.annotationPending !== null) {
          this.showInstructions(this.zotero.annotationLoading?.() ?? null);
        }
      }) ?? null;
  }

  onClose(): void {
    super.onClose();
    this.unsubscribe?.();
    this.unsubscribeProgress?.();
    if (this.annotationTimer !== null) window.clearTimeout(this.annotationTimer);
    this.annotationSeq++;
  }

  getSuggestions(query: string): Suggestion[] {
    const results = this.mode === "items" ? this.suggestItems(query) : this.suggestAnnotations(query);
    this.shown = results.length;
    return results;
  }

  private suggestItems(query: string): Suggestion[] {
    if (query.trim().length < 2) {
      this.emptyStateText = "Type to search your Zotero libraries";
      return [];
    }
    if (!this.index.ready) {
      // First open before the background load finished. Show that it is loading; the onChange
      // listener re-runs the query when it lands. A failed load is reported once per query.
      if (this.failedQuery === query && this.lastError) {
        this.emptyStateText = this.lastError;
        return [];
      }
      this.emptyStateText = "Loading your Zotero libraries…";
      this.index.refresh().catch((e) => {
        const msg = e instanceof ZoteroError ? e.message : String(e);
        if (msg !== this.lastError) new Notice(msg, 8000);
        this.lastError = msg;
        this.failedQuery = this.inputEl.value;
        this.inputEl.dispatchEvent(new Event("input"));
      });
      return [];
    }
    this.lastError = null;
    // Shown only when nothing matches: say so, or why some libraries may be missing.
    this.emptyStateText = this.index.lastError ?? "No matching items in Zotero";
    return this.index.search(query, this.limit).map((entry) => ({ kind: "item", entry }));
  }

  /**
   * Annotations are too many to hold in memory, so Zotero searches them. Results for the current
   * query come back here; a new query waits for typing to pause, then re-runs this when answered.
   */
  private suggestAnnotations(query: string): Suggestion[] {
    const q = query.trim();
    if (q.length < 2) {
      this.emptyStateText = "Type to search the text and comments of your Zotero highlights";
      return [];
    }
    const cached = this.annotationResults;
    // Results from some libraries only are good while their search goes on, not once it was dropped.
    if (cached?.query === q && (cached.complete || this.annotationPending === q)) {
      // Back to a query already answered: a search still waiting for another one is moot.
      if (this.annotationPending !== null && this.annotationPending !== q) {
        if (this.annotationTimer !== null) window.clearTimeout(this.annotationTimer);
        this.annotationTimer = null;
        this.annotationPending = null;
        this.annotationSeq++;
      }
      const loading = cached.complete ? null : (this.zotero.annotationLoading?.() ?? null);
      this.showInstructions(loading, cached.results.length ? cached.error : null);
      this.emptyStateText = cached.error ?? (cached.complete ? "No matching highlights in Zotero" : "Searching highlights…");
      return cached.results;
    }
    this.emptyStateText = "Searching highlights…";
    // A download already under way shows its count at once.
    this.showInstructions(this.zotero.annotationLoading?.() ?? null);
    // Re-runs for the same query (the item index loading, say) leave its search alone.
    if (this.annotationPending === q) return [];
    if (this.annotationTimer !== null) window.clearTimeout(this.annotationTimer);
    this.annotationPending = q;
    const seq = ++this.annotationSeq;
    this.annotationTimer = window.setTimeout(() => {
      this.annotationTimer = null;
      void this.searchAnnotations(q, seq);
    }, ANNOTATION_DEBOUNCE_MS);
    return [];
  }

  private async searchAnnotations(query: string, seq: number): Promise<void> {
    const search = (groupId: string | null) => this.zotero.searchAnnotations(groupId, query, ANNOTATION_LIMIT);
    let error: string | null = null;
    const message = (e: unknown) => (e instanceof ZoteroError ? e.message : String(e));
    // Search the libraries known so far at once: a first search over the web has to download every
    // highlight, and shouldn't wait for the item index. The item index names each annotation's
    // item, so wait for its refresh too (shared with the one the picker started on opening), and
    // search again if it found more libraries.
    let libraries = this.index.libraryIds();
    let pending = libraries.map(search);
    // Settled early ones mustn't count as unhandled while the index refreshes.
    for (const p of pending) p.catch(() => {});
    try {
      await this.index.refresh().catch((e) => {
        if (!this.index.ready) throw e;
        // A failed refresh leaves the index as it was; say so, as highlights of items it lacks are left out.
        error = message(e);
      });
    } catch (e) {
      this.publishAnnotations(query, seq, [], message(e), true);
      return;
    }
    const now = this.index.libraryIds();
    if (now.length !== libraries.length || now.some((id, i) => id !== libraries[i])) {
      libraries = now;
      pending = libraries.map(search);
    }
    // Each library's results show as it finishes, so a big library still downloading doesn't hold
    // back the others. A library Zotero refuses doesn't hide the others' highlights.
    const found: AnnotationInfo[][] = libraries.map(() => []);
    const results = () => {
      const out: Suggestion[] = [];
      for (const annotation of found.flat()) {
        // Only annotations on a file that belongs to an item can be cited.
        if (!annotation.parentKey) continue;
        const entry = this.index.entry({ groupId: annotation.ref.groupId, key: annotation.parentKey });
        if (entry) out.push({ kind: "annotation", annotation, entry });
      }
      return out.slice(0, this.limit);
    };
    await Promise.all(
      pending.map((p, i) =>
        p.then(
          (annotations) => {
            found[i] = annotations;
            if (pending.length > 1) this.publishAnnotations(query, seq, results(), error, false);
          },
          (e: unknown) => {
            error ??= message(e);
          },
        ),
      ),
    );
    this.publishAnnotations(query, seq, results(), error, true);
  }

  /** Shows a highlight search's results; complete: every library has answered. */
  private publishAnnotations(query: string, seq: number, results: Suggestion[], error: string | null, complete: boolean): void {
    if (seq !== this.annotationSeq) return;
    if (complete) this.annotationPending = null;
    const before = this.annotationResults?.query === query ? this.annotationResults : null;
    this.annotationResults = { query, results, error, complete };
    if (this.mode !== "annotations") return;
    this.showInstructions(complete ? null : (this.zotero.annotationLoading?.() ?? null), results.length ? error : null);
    // Redraw unless the same results are on screen already, so the selection stays put.
    const same = before !== null && this.shown > 0 && before.error === error && sameAnnotations(before.results, results);
    if (!same && this.inputEl.value.trim() === query) this.inputEl.dispatchEvent(new Event("input"));
  }

  renderSuggestion(suggestion: Suggestion, el: HTMLElement): void {
    const query = this.inputEl.value;
    el.addClass("zite-suggestion");
    const { entry } = suggestion;
    if (suggestion.kind === "item") {
      const titleEl = el.createDiv({ cls: "zite-suggestion-title" });
      renderRichMatches(titleEl, entry.titleSegments, matchRanges(entry.title, query));
      renderMatches(el.createDiv({ cls: "zite-suggestion-meta" }), entry.meta, matchRanges(entry.meta, query));
    } else {
      const a = suggestion.annotation;
      const summary = annotationSummary(a);
      renderMatches(el.createDiv({ cls: "zite-suggestion-title zite-suggestion-quote" }), summary, matchRanges(summary, query));
      if (a.text && a.comment) {
        renderMatches(el.createDiv({ cls: "zite-suggestion-meta" }), a.comment, matchRanges(a.comment, query));
      }
      const where = [a.pageLabel ? `p. ${a.pageLabel}` : "", entry.title].filter(Boolean).join(" · ");
      el.createDiv({ cls: "zite-suggestion-meta", text: where });
    }
    if (entry.libraryName) el.createDiv({ cls: "zite-suggestion-library", text: entry.libraryName });
  }

  onChooseSuggestion(suggestion: Suggestion): void {
    const { entry } = suggestion;
    const annotation = suggestion.kind === "annotation" ? suggestion.annotation.ref.key : undefined;
    const link = `[${escapeLinkText(entry.linkText)}](${itemUri(entry.ref, annotation)})`;
    const cursor = this.editor.getCursor("from");
    const before = this.editor.getLine(cursor.line).slice(0, cursor.ch);
    const prefix = before.length && !/\s$/.test(before) ? " " : "";
    this.editor.replaceSelection(prefix + link);
  }
}

function sameAnnotations(a: Suggestion[], b: Suggestion[]): boolean {
  const key = (s: Suggestion) => (s.kind === "annotation" ? `${s.annotation.ref.groupId ?? ""}/${s.annotation.ref.key}` : "");
  return a.length === b.length && a.every((s, i) => key(s) === key(b[i]));
}
