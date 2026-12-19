import { App, Editor, Notice, SuggestModal } from "obsidian";
import { escapeLinkText, itemUri } from "./citations.ts";
import { ZoteroError, type ZoteroItem, linkText, year } from "./csl.ts";
import { ZoteroClient } from "./zotero.ts";

interface Result {
  item: ZoteroItem;
  libraryName: string | null;
}

export class CitationModal extends SuggestModal<Result> {
  private timer: number | null = null;
  /** Settles the previous search as superseded when a newer one starts */
  private supersede: (() => void) | null = null;
  private groups: Promise<{ id: string; name: string }[]> | null = null;
  private lastError: string | null = null;

  constructor(
    app: App,
    private client: ZoteroClient,
    private editor: Editor,
  ) {
    super(app);
    this.setPlaceholder("Search Zotero by title, author or year");
    this.emptyStateText = "Type to search your Zotero libraries";
    this.limit = 200;
  }

  async getSuggestions(query: string): Promise<Result[]> {
    if (query.trim().length < 2) return [];
    // Wait for typing to pause so each keystroke does not hit Zotero.
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.supersede?.();
    const current = await new Promise<boolean>((resolve) => {
      this.supersede = () => resolve(false);
      this.timer = window.setTimeout(() => resolve(true), 200);
    });
    if (!current || this.inputEl.value !== query) return [];
    try {
      this.groups ??= this.client.groups().catch(() => []);
      const groups = await this.groups;
      const searches: Promise<Result[]>[] = [
        this.client.search(query).then((items) => items.map((item) => ({ item, libraryName: null }))),
        ...groups.map((g) =>
          this.client
            .search(query, g.id)
            .then((items) => items.map((item) => ({ item, libraryName: g.name })))
            .catch(() => [] as Result[]),
        ),
      ];
      const results = (await Promise.all(searches)).flat();
      this.emptyStateText = "No matching items in Zotero";
      this.lastError = null;
      return results;
    } catch (e) {
      const msg = e instanceof ZoteroError ? e.message : String(e);
      if (msg !== this.lastError) new Notice(msg, 8000);
      this.lastError = msg;
      this.emptyStateText = msg;
      return [];
    }
  }

  renderSuggestion({ item, libraryName }: Result, el: HTMLElement): void {
    el.addClass("zotsidian-suggestion");
    el.createDiv({ cls: "zotsidian-suggestion-title", text: item.csl.title ?? "Untitled" });
    const names = (item.csl.author ?? [])
      .slice(0, 3)
      .map((a) => a.family ?? a.literal ?? "")
      .filter(Boolean);
    const more = (item.csl.author?.length ?? 0) > 3 ? " et al." : "";
    const container = item.csl["container-title"] ?? "";
    const meta = [names.join(", ") + more, container, year(item.csl)].filter(Boolean).join(" · ");
    el.createDiv({ cls: "zotsidian-suggestion-meta", text: meta });
    if (libraryName) el.createDiv({ cls: "zotsidian-suggestion-library", text: libraryName });
  }

  onChooseSuggestion({ item }: Result): void {
    const link = `[${escapeLinkText(linkText(item.csl))}](${itemUri(item.ref)})`;
    const cursor = this.editor.getCursor("from");
    const before = this.editor.getLine(cursor.line).slice(0, cursor.ch);
    const prefix = before.length && !/\s$/.test(before) ? " " : "";
    this.editor.replaceSelection(prefix + link);
  }
}
