import { App, Editor, Notice, SuggestModal, renderMatches } from "obsidian";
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
      parent = parent.createEl(MARK_TAG[mark], mark === "sc" ? { cls: "zotsidian-small-caps" } : {});
    }
    if (run.highlight) parent.createSpan({ cls: "suggestion-highlight", text: run.text });
    else parent.appendText(run.text);
  }
}

export class CitationModal extends SuggestModal<PickerEntry> {
  private lastError: string | null = null;
  /** The query whose first load failed, so it is not retried on every re-render */
  private failedQuery: string | null = null;
  /** How many suggestions the list shows now */
  private shown = 0;
  private unsubscribe: (() => void) | null = null;

  constructor(
    app: App,
    private index: LibraryIndex,
    private editor: Editor,
  ) {
    super(app);
    this.setPlaceholder("Search Zotero by title, author, journal or year");
    this.emptyStateText = "Type to search your Zotero libraries";
    this.limit = 50;
  }

  onOpen(): void {
    super.onOpen();
    // Search what is already loaded, and pick up anything added to Zotero since the last refresh.
    // Re-run the query only while the list is empty (loading, or nothing matched yet), so a refresh
    // landing late never moves the selection the user is arrowing through.
    this.unsubscribe = this.index.onChange(() => {
      if (this.shown === 0) this.inputEl.dispatchEvent(new Event("input"));
    });
    this.index.refresh().catch(() => {});
  }

  onClose(): void {
    super.onClose();
    this.unsubscribe?.();
  }

  getSuggestions(query: string): PickerEntry[] {
    const results = this.suggest(query);
    this.shown = results.length;
    return results;
  }

  private suggest(query: string): PickerEntry[] {
    if (query.trim().length < 2) return [];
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
    return this.index.search(query, this.limit);
  }

  renderSuggestion(entry: PickerEntry, el: HTMLElement): void {
    const query = this.inputEl.value;
    el.addClass("zotsidian-suggestion");
    const titleEl = el.createDiv({ cls: "zotsidian-suggestion-title" });
    renderRichMatches(titleEl, entry.titleSegments, matchRanges(entry.title, query));
    renderMatches(el.createDiv({ cls: "zotsidian-suggestion-meta" }), entry.meta, matchRanges(entry.meta, query));
    if (entry.libraryName) el.createDiv({ cls: "zotsidian-suggestion-library", text: entry.libraryName });
  }

  onChooseSuggestion(entry: PickerEntry): void {
    const link = `[${escapeLinkText(entry.linkText)}](${itemUri(entry.ref)})`;
    const cursor = this.editor.getCursor("from");
    const before = this.editor.getLine(cursor.line).slice(0, cursor.ch);
    const prefix = before.length && !/\s$/.test(before) ? " " : "";
    this.editor.replaceSelection(prefix + link);
  }
}
