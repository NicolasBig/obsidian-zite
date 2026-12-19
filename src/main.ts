import { App, type MarkdownPostProcessorContext, MarkdownView, Notice, Plugin, PluginSettingTab, Setting, TFile } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { type CitationIndex, indexCitations, itemId } from "./citations.ts";
import { ItemCache } from "./cache.ts";
import { EXPORT_CLASS, exportToGoogleDocs } from "./export.ts";
import { CitationModal } from "./modal.ts";
import { livePreviewExtension, processReadingSection, refreshCitations, renderBibliography } from "./render.ts";
import { ZoteroClient } from "./zotero.ts";

interface ZotsidianSettings {
  style: string;
  bibliographyHeading: string;
}

const DEFAULT_SETTINGS: ZotsidianSettings = {
  style: "nature",
  bibliographyHeading: "References",
};

export default class ZotsidianPlugin extends Plugin {
  settings: ZotsidianSettings = DEFAULT_SETTINGS;
  client!: ZoteroClient;
  cache!: ItemCache;
  /** Citation order last used in reading view, per file, to spot sections numbered with a stale order */
  private readingOrder = new Map<string, string>();
  private rerenderTimer: number | null = null;
  /** Reading view calls the post-processor once per section with the same note text */
  private lastIndex: { text: string; index: CitationIndex } | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.client = new ZoteroClient(() => this.settings.style);
    this.cache = new ItemCache(this.client);

    this.registerEditorExtension(livePreviewExtension(this.cache, () => this.settings.bibliographyHeading));
    this.registerMarkdownPostProcessor((el, ctx) => this.postProcess(el, ctx));
    this.register(this.cache.onUpdate((ids) => this.refreshViews(ids)));

    this.addCommand({
      id: "insert-citation",
      name: "Insert citation",
      editorCallback: (editor) => new CitationModal(this.app, this.client, editor).open(),
    });
    this.addCommand({
      id: "export-google-docs",
      name: "Export to Google Docs",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportGoogleDocs(file);
        return true;
      },
    });
    this.addCommand({
      id: "refresh-citations",
      name: "Reload citations from Zotero",
      callback: () => this.cache.clear(),
    });

    this.addSettingTab(new ZotsidianSettingTab(this.app, this));
  }

  onunload(): void {
    this.cache.destroy();
    if (this.rerenderTimer !== null) window.clearTimeout(this.rerenderTimer);
  }

  private indexFor(text: string): CitationIndex {
    if (this.lastIndex?.text !== text) this.lastIndex = { text, index: indexCitations(text) };
    return this.lastIndex.index;
  }

  private postProcess(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
    // Not part of the public API, but present: the element the section is rendered into.
    const container = (ctx as unknown as { containerEl?: HTMLElement }).containerEl ?? el;
    // The export renders the note itself and needs the links left in place. Embedded notes and
    // hover previews keep their readable links too: their numbers would clash with the host note's.
    const skip = `.${EXPORT_CLASS}, .markdown-embed, .hover-popover`;
    if (el.closest(skip) || container.closest(skip)) return;
    const sourcePath = ctx.sourcePath;
    const info = ctx.getSectionInfo(el);
    const hasCitations = el.querySelector('a[href^="zotero://select/"]') !== null;
    if (!info) return;
    const index = this.indexFor(info.text);
    const order = index.items.map(itemId).join(",");
    const previous = this.readingOrder.get(sourcePath);
    this.readingOrder.set(sourcePath, order);
    if (previous !== undefined && previous !== order) this.scheduleReadingRerender();
    if (hasCitations) processReadingSection(el, index, this.cache);

    if (index.items.length && isLastSection(info)) {
      this.cache.request(index.items);
      el.appendChild(renderBibliography(index, this.cache, this.settings.bibliographyHeading));
    }
  }

  private scheduleReadingRerender(): void {
    if (this.rerenderTimer !== null) return;
    this.rerenderTimer = window.setTimeout(() => {
      this.rerenderTimer = null;
      this.forEachCitingView(new Set(["*"]), (view) => {
        if (view.getMode() === "preview") view.previewMode.rerender(true);
      });
    }, 50);
  }

  /** Calls fn for open notes that cite any of ids ("*" for any citation). */
  private forEachCitingView(ids: Set<string>, fn: (view: MarkdownView) => void): void {
    const keys = ids.has("*") ? null : [...ids].map((id) => id.split("/")[1]);
    this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      const text = view.getViewData();
      if (!text.includes("zotero://select/")) return;
      if (keys && !keys.some((k) => text.includes(`/items/${k}`))) return;
      fn(view);
    });
  }

  private refreshViews(ids: Set<string>): void {
    this.forEachCitingView(ids, (view) => {
      if (view.getMode() === "preview") view.previewMode.rerender(true);
      else (view.editor as unknown as { cm?: EditorView }).cm?.dispatch({ effects: refreshCitations.of(null) });
    });
  }

  private async exportGoogleDocs(file: TFile): Promise<void> {
    const notice = new Notice("Exporting for Google Docs…", 0);
    try {
      const result = await exportToGoogleDocs(this.app, file, this.cache, {
        styleId: this.settings.style,
        bibliographyHeading: this.settings.bibliographyHeading,
        zoteroVersion: () => this.client.zoteroVersion,
      });
      notice.hide();
      let msg =
        `Saved ${result.path}. Upload it to Google Drive, open it with Google Docs, ` +
        `then choose Zotero → Refresh.`;
      if (result.missing.length) msg += `\n\nNot found in Zotero, left out: ${result.missing.join("; ")}`;
      new Notice(msg, 15000);
      const showInFolder = (this.app as unknown as { showInFolder?: (p: string) => void }).showInFolder;
      showInFolder?.call(this.app, result.path);
    } catch (e) {
      notice.hide();
      new Notice(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async setStyle(style: string): Promise<void> {
    if (style === this.settings.style) return;
    this.settings.style = style;
    await this.saveData(this.settings);
    this.cache.clear();
  }

  async setBibliographyHeading(heading: string): Promise<void> {
    this.settings.bibliographyHeading = heading;
    await this.saveData(this.settings);
    this.cache.refresh();
  }
}

function isLastSection(info: { text: string; lineEnd: number }): boolean {
  const lines = info.text.split("\n");
  return lines.slice(info.lineEnd + 1).every((l) => l.trim() === "");
}

class ZotsidianSettingTab extends PluginSettingTab {
  private styleTimer: number | null = null;
  private commitStyle: (() => void) | null = null;

  constructor(
    app: App,
    private plugin: ZotsidianPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Citation style")
      .setDesc(
        "Zotero style ID used for the bibliography and for Google Docs export, such as nature, apa or cell. Find IDs at zotero.org/styles.",
      )
      .addText((text) => {
        text.setValue(this.plugin.settings.style);
        // Apply once typing pauses or the field loses focus, so partial IDs are never fetched.
        const commit = () => {
          if (this.styleTimer !== null) window.clearTimeout(this.styleTimer);
          this.styleTimer = null;
          void this.plugin.setStyle(text.getValue().trim() || DEFAULT_SETTINGS.style);
        };
        text.onChange(() => {
          if (this.styleTimer !== null) window.clearTimeout(this.styleTimer);
          this.styleTimer = window.setTimeout(commit, 1000);
        });
        text.inputEl.addEventListener("blur", commit);
        this.commitStyle = commit;
      });
    new Setting(containerEl).setName("Bibliography heading").addText((text) =>
      text
        .setValue(this.plugin.settings.bibliographyHeading)
        .onChange((value) => void this.plugin.setBibliographyHeading(value)),
    );
  }

  hide(): void {
    if (this.styleTimer !== null) this.commitStyle?.();
  }
}
