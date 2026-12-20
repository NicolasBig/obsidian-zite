import { App, Editor, Notice, SuggestModal, renderMatches } from "obsidian";
import { type AnnotationInfo, annotationSummary } from "./annotations.ts";
import { escapeLinkText, itemUri } from "./citations.ts";
import { ZoteroError } from "./csl.ts";
import { type Mark, type Segment, highlightRuns } from "./richtext.ts";
import { type PickerEntry, matchRanges } from "./search.ts";
import type { ZoteroCache } from "./zoterocache.ts";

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


/** What the picker lists: papers, or highlights, both from the search cache. */
export type PickerMode = "items" | "annotations";

type Suggestion =
  | { kind: "item"; entry: PickerEntry }
  /** entry is the item the annotation's file belongs to, which the citation cites */
  | { kind: "annotation"; annotation: AnnotationInfo; entry: PickerEntry };

const PLACEHOLDER: Record<PickerMode, string> = {
  items: "Search Zotero by title, author, journal or year",
  annotations: "Search Zotero highlights and comments",
};

const HINT: Record<PickerMode, string> = {
  items: "Type to search your Zotero libraries",
  annotations: "Type to search the text and comments of your Zotero highlights",
};

const NONE: Record<PickerMode, string> = {
  items: "No matching items in Zotero",
  annotations: "No matching highlights in Zotero",
};

export class CitationModal extends SuggestModal<Suggestion> {
  private lastError: string | null = null;
  /** The query whose first load failed, so it is not retried on every re-render */
  private failedQuery: string | null = null;
  /** The suggestions on screen */
  private shownNow: Suggestion[] = [];
  private unsubscribe: (() => void) | null = null;
  /** What was cited so far with the + button or Shift+Enter, which keep the picker open */
  private added: string[] = [];
  private addedEl: HTMLElement | null = null;

  constructor(
    app: App,
    private index: ZoteroCache,
    private editor: Editor,
    private mode: PickerMode,
    private onInsert?: () => void,
  ) {
    super(app);
    this.emptyStateText = HINT[mode];
    this.limit = 50;
    this.applyMode();
    this.scope.register([], "Tab", () => {
      this.mode = this.mode === "items" ? "annotations" : "items";
      this.applyMode();
      this.inputEl.dispatchEvent(new Event("input"));
      return false;
    });
    this.scope.register(["Shift"], "Enter", () => {
      this.addSelected();
      return false;
    });
  }

  /** Cites the highlighted result and keeps the picker open for the next one, in the same citation. */
  private addSelected(): void {
    const chooser = (this as unknown as { chooser?: Chooser }).chooser;
    const suggestion = this.shownNow[chooser?.selectedItem ?? 0];
    if (suggestion) this.add(suggestion);
  }

  private add(suggestion: Suggestion): void {
    this.onChooseSuggestion(suggestion);
    this.added.push(suggestion.entry.linkText);
    this.addedEl?.setText(`Cited: ${this.added.join(" · ")}`);
    this.addedEl?.show();
    this.inputEl.value = "";
    this.inputEl.dispatchEvent(new Event("input"));
    this.inputEl.focus();
  }

  selectSuggestion(value: Suggestion, evt: MouseEvent | KeyboardEvent): void {
    if (evt?.shiftKey) this.add(value);
    else super.selectSuggestion(value, evt);
  }

  private applyMode(): void {
    this.setPlaceholder(PLACEHOLDER[this.mode]);
    this.showInstructions();
  }

  /** The key hints, led by how far a first fill has got while one is under way. */
  private showInstructions(): void {
    const hints = [
      { command: "↑↓", purpose: "to navigate" },
      { command: "↵", purpose: "to cite" },
      { command: "shift ↵ or +", purpose: "to cite and add another" },
      { command: "tab", purpose: this.mode === "items" ? "to search highlights" : "to search items" },
      { command: "esc", purpose: "to dismiss" },
    ];
    const loading = this.index.loading();
    if (loading) {
      const n = (x: number) => x.toLocaleString();
      hints.unshift({ command: "", purpose: `Loading your Zotero library: ${n(loading.loaded)} of ${n(loading.total)}` });
    }
    this.setInstructions(hints);
  }

  onOpen(): void {
    void super.onOpen();
    const box = this.inputEl.parentElement;
    if (box) {
      box.addClass("zite-search-box");
      const plus = box.createEl("button", {
        text: "+",
        cls: "zite-add-button",
        attr: { type: "button", "aria-label": "Cite this one and add another" },
      });
      // mousedown, not click, so the input keeps its focus and the highlighted result.
      plus.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.addSelected();
      });
      this.addedEl = createDiv({ cls: "zite-added" });
      box.insertAdjacentElement("afterend", this.addedEl);
      this.addedEl.hide();
    }
    // Search what is cached, and pick up anything changed in Zotero since. When the results for the
    // query on screen change (a fill going along, or the sync landing), show them, keeping the one
    // the user arrowed to selected.
    this.unsubscribe = this.index.onChange(() => {
      this.showInstructions();
      const text = this.emptyStateText;
      const fresh = this.suggest(this.inputEl.value);
      // Also when the list stays empty but says something else now (loading done, an error).
      if (!sameSuggestions(this.shownNow, fresh) || (!fresh.length && this.emptyStateText !== text)) {
        this.redrawKeepingSelection();
      }
    });
    this.index.refresh().catch(() => {});
  }

  onClose(): void {
    super.onClose();
    this.unsubscribe?.();
  }

  /**
   * Redraws the results, keeping the one the user arrowed to selected. Uses the SuggestModal's
   * chooser, which Obsidian doesn't document; without it the first result is selected.
   */
  private redrawKeepingSelection(): void {
    const chooser = (this as unknown as { chooser?: Chooser }).chooser;
    const before = this.shownNow[chooser?.selectedItem ?? 0];
    this.inputEl.dispatchEvent(new Event("input"));
    if (!before || typeof chooser?.setSelectedItem !== "function") return;
    const index = this.shownNow.findIndex((s) => suggestionKey(s) === suggestionKey(before));
    if (index > 0) chooser.setSelectedItem(index, null);
  }

  getSuggestions(query: string): Suggestion[] {
    this.shownNow = this.suggest(query);
    return this.shownNow;
  }

  /** The results for a query, setting the text shown when there are none. */
  private suggest(query: string): Suggestion[] {
    const q = query.trim();
    if (q.length < 2) {
      this.emptyStateText = HINT[this.mode];
      return [];
    }
    if (!this.index.ready) {
      // Nothing cached yet: the onChange listener shows results as the first fill brings them. A
      // failed load is reported once per query.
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
    this.emptyStateText = this.index.lastError ?? (this.index.loading() ? "No match yet. Still loading your Zotero libraries…" : NONE[this.mode]);
    if (this.mode === "items") return this.index.search(q, this.limit).map((entry) => ({ kind: "item", entry }));
    return this.index.searchHighlights(q, this.limit).map(({ annotation, entry }) => ({ kind: "annotation", annotation, entry }));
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
    this.onInsert?.();
  }
}

/** The part of SuggestModal's undocumented chooser that redrawKeepingSelection uses */
interface Chooser {
  selectedItem?: number;
  setSelectedItem?(index: number, event: Event | null): void;
}

function suggestionKey(s: Suggestion): string {
  const ref = s.kind === "annotation" ? s.annotation.ref : s.entry.ref;
  return `${s.kind}:${ref.groupId ?? ""}/${ref.key}`;
}

function sameSuggestions(a: Suggestion[], b: Suggestion[]): boolean {
  return a.length === b.length && a.every((s, i) => suggestionKey(s) === suggestionKey(b[i]));
}
