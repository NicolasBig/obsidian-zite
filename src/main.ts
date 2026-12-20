import {
  App,
  type Editor,
  type MarkdownPostProcessorContext,
  MarkdownView,
  Notice,
  Platform,
  Plugin,
  PluginSettingTab,
  Setting,
  type SettingDefinitionItem,
  TFile,
  type TextComponent,
  requestUrl,
  setTooltip,
} from "obsidian";
import type { EditorView } from "@codemirror/view";
import {
  type CitationIndex,
  bibliographyHeadingLine,
  citationLinkAt,
  indexCitations,
  itemId,
  lastContentLine,
  parseItemUri,
} from "./citations.ts";
import { ItemCache } from "./cache.ts";
import type { AnnotationInfo } from "./annotations.ts";
import { readCrop, zoteroDataDir } from "./images.ts";
import { copyItemKey } from "./copy.ts";
import { CITATION_FORMATS, type CitationFormat, isCitationFormat } from "./display.ts";
import { DOCS_ORIGIN, WEBKIT_CUSTOM_TYPE, addMacPasteboardType, encodeWebKitCustomData } from "./webkitclip.ts";
import { CopyRefusedError, copyTypes, writeHtml } from "./clipboard.ts";
import { SLICE_MIME } from "./docsclip.ts";
import { type DocsClipResult, EXPORT_CLASS, type ExportOptions, buildDocsClip, buildTransferDocument, exportToGoogleDocs } from "./export.ts";
import { ZoteroCache } from "./zoterocache.ts";
import { idbStore } from "./idbstore.ts";
import { CitationModal } from "./modal.ts";
import {
  type AnnotationView,
  closeHoverCards,
  livePreviewExtension,
  processReadingSection,
  refreshCitations,
  referencesCitations,
  referencesText,
  renderBibliography,
} from "./render.ts";
import { type TextChange, freezeChanges, hasFrozenCitations, thawChanges } from "./freeze.ts";
import { ZoteroStatus, connectCacheToStatus } from "./status.ts";
import { ZoteroClient } from "./zotero.ts";
import { WEB_BASE, ZOTERO_SOURCES, type ZoteroSource, isZoteroSource } from "./webapi.ts";
import { ACCESS_URL, CALLBACK_ACTION, REQUEST_URL, authHeader, authorizeUrl, parseForm } from "./oauth.ts";

interface ZiteSettings {
  style: string;
  bibliographyHeading: string;
  citationFormat: CitationFormat;
  /** Whether Export to Google Docs adds the bibliography */
  exportBibliography: boolean;
  /** Whether citations of annotations show and export the annotation's page */
  annotationPages: boolean;
  /** Whether hover cards of image annotations show the picture, read from Zotero's cache folder */
  imagePreviews: boolean;
  /** Zotero's data directory, where it keeps image-annotation crops; empty for ~/Zotero */
  zoteroDataDir: string;
  /** Where Zite reads Zotero from: the app's local API, the web API, or the app with the web as fallback */
  source: ZoteroSource;
  /** The name of the Zotero API key in Obsidian's secret storage, not the key itself; empty for none */
  apiKeySecret: string;
}

const DEFAULT_SETTINGS: ZiteSettings = {
  style: "nature",
  bibliographyHeading: "References",
  citationFormat: "brackets",
  exportBibliography: true,
  annotationPages: false,
  imagePreviews: true,
  zoteroDataDir: "",
  source: "auto",
  apiKeySecret: "",
};

/** Where Sign in with Zotero keeps the key in Obsidian's secret storage */
const SIGN_IN_SECRET = "zite-zotero-key";

/** How often auto mode looks for the Zotero app while it reads from the web, or retries warming it up */
const LOCAL_PROBE_MS = 15 * 1000;

export default class ZitePlugin extends Plugin {
  /**
   * For other plugins, such as Sciences slide deck: the CSL-JSON of cited items, keyed by the
   * zotero://select URI they are cited with. Items Zotero can't give are left out.
   */
  api = {
    csl: async (uris: string[]): Promise<Map<string, unknown>> => {
      const refs = uris.map(parseItemUri).filter((r): r is NonNullable<typeof r> => r !== null);
      await this.cache.load(refs).catch(() => {});
      const out = new Map<string, unknown>();
      for (const uri of uris) {
        const ref = parseItemUri(uri);
        const item = ref && this.cache.get(ref);
        if (item) out.set(uri, item.csl);
      }
      return out;
    },
  };

  settings: ZiteSettings = DEFAULT_SETTINGS;
  client!: ZoteroClient;
  cache!: ItemCache;
  /** Annotations cited in notes: their text, page and file, loaded apart from the items they cite */
  annotations!: ItemCache<AnnotationInfo>;
  private annotationView!: AnnotationView;
  status!: ZoteroStatus;
  private statusEl!: HTMLElement;
  library!: ZoteroCache;
  private libraryStore!: ReturnType<typeof idbStore>;
  /** Citation order last used in reading view, per file, to spot sections numbered with a stale order */
  private readingOrder = new Map<string, string>();
  /** Per note, the last line with text when reading view last drew the bibliography */
  private bibliographyEnd = new Map<string, number>();
  private rerenderTimer: number | null = null;
  /** Reading view calls the post-processor once per section with the same note text */
  private lastIndex: { text: string; index: CitationIndex } | null = null;
  /** The request token of a Sign in with Zotero waiting on the browser */
  private pendingSignIn: { token: string; secret: string } | null = null;
  private settingTab!: ZiteSettingTab;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.client = new ZoteroClient({
      getStyle: () => this.settings.style,
      getSource: () => this.settings.source,
      getApiKey: () => this.apiKey(),
    });
    this.status = new ZoteroStatus(() => this.client.ping());
    this.cache = new ItemCache(this.client);
    this.annotations = new ItemCache<AnnotationInfo>({ fetch: (refs) => this.client.annotations(refs) });
    this.annotationView = {
      cache: this.annotations,
      showPages: () => this.settings.annotationPages,
      showImages: () => this.settings.imagePreviews,
      readCrop: (a) => readCrop(zoteroDataDir(this.settings.zoteroDataDir), a),
    };
    // What the pickers search, kept per device and per vault. The app's own vault ID keeps vaults apart.
    const vaultId = (this.app as unknown as { appId?: string }).appId ?? this.app.vault.getName();
    this.libraryStore = idbStore(`zite-cache-${vaultId}`);
    this.library = new ZoteroCache(() => this.client.cacheServer(), this.libraryStore);
    // Read the saved copy and bring it up to date once Obsidian has started, off its startup path.
    this.app.workspace.onLayoutReady(() => void this.library.refresh().catch(() => {}));

    this.registerEditorExtension(
      livePreviewExtension(
        this.cache,
        () => this.settings.bibliographyHeading,
        () => this.settings.citationFormat,
        this.annotationView,
      ),
    );
    this.registerMarkdownPostProcessor((el, ctx) => this.postProcess(el, ctx));
    this.register(this.cache.onUpdate((ids) => this.refreshViews(ids)));
    this.register(this.annotations.onUpdate((ids) => this.refreshViews(ids)));
    this.setUpStatus();

    this.addCommand({
      id: "insert-citation",
      name: "Cite (insert citation)",
      editorCallback: (editor) =>
        new CitationModal(this.app, this.library, editor, "items", () => this.addBibliographyHeading(editor)).open(),
    });
    this.addCommand({
      id: "insert-annotation-citation",
      name: "Cite highlight (insert citation of a Zotero annotation)",
      editorCallback: (editor) =>
        new CitationModal(this.app, this.library, editor, "annotations", () =>
          this.addBibliographyHeading(editor),
        ).open(),
    });
    this.addCommand({
      id: "freeze-citations",
      name: "Convert citations to text (for PDF or other exports)",
      editorCheckCallback: (checking, editor) => {
        const index = indexCitations(editor.getValue());
        if (!index.items.length) return false;
        if (!checking) void this.freeze(editor, index);
        return true;
      },
    });
    this.addCommand({
      id: "thaw-citations",
      name: "Convert text back to citations",
      editorCheckCallback: (checking, editor) => {
        if (!hasFrozenCitations(editor.getValue())) return false;
        if (!checking) applyChanges(editor, thawChanges(editor.getValue()));
        return true;
      },
    });
    for (const [id, name, copy] of [
      ["copy-references-text", "Copy references as text", (i: CitationIndex) => referencesText(i, this.cache, this.settings.citationFormat)],
      ["copy-references-citations", "Copy references as citations", referencesCitations],
    ] as const) {
      this.addCommand({
        id,
        name,
        editorCheckCallback: (checking, editor) => {
          const index = indexCitations(editor.getValue());
          if (!index.items.length) return false;
          if (!checking) {
            this.cache.request(index.items);
            void navigator.clipboard.writeText(copy(index)).then(() => new Notice("References copied."));
          }
          return true;
        },
      });
    }
    this.addCommand({
      id: "copy-google-docs",
      name: "Copy with citations",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.copyDocsClip(file);
        return true;
      },
    });
    this.addCommand({
      id: "export-google-docs",
      name: "Export to Google Docs (file for a new Doc)",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportGoogleDocs(file);
        return true;
      },
    });
    this.addCommand({
      id: "copy-google-docs-new-doc",
      name: "Copy for a new Google Doc (Zotero transfer format)",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.copyGoogleDocs(file);
        return true;
      },
    });
    this.addCommand({
      id: "copy-item-key",
      name: "Copy Zotero item key",
      editorCheckCallback: (checking, editor) => {
        const link = citationLinkAt(indexCitations(editor.getValue()), editor.posToOffset(editor.getCursor()));
        if (!link) return false;
        if (!checking) void copyItemKey(link.item);
        return true;
      },
    });
    this.addCommand({
      id: "refresh-citations",
      name: "Reload citations from Zotero",
      // Also looks the API key up again, in case its access changed on zotero.org.
      callback: () => this.reconnect(),
    });

    this.settingTab = new ZiteSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);
    this.registerObsidianProtocolHandler(CALLBACK_ACTION, (params) => void this.finishSignIn(params));
  }

  /** The Zotero API key from Obsidian's secret storage, or null if none is set. */
  apiKey(): string | null {
    const name = this.settings.apiKeySecret;
    return name ? this.app.secretStorage.getSecret(name)?.trim() || null : null;
  }

  /** Sign in with Zotero, step 1: get a request token and open zotero.org's approval page. */
  async signIn(): Promise<void> {
    try {
      const res = await requestUrl({
        url: REQUEST_URL,
        method: "POST",
        headers: { Authorization: await authHeader(REQUEST_URL, { oauth_callback: `obsidian://${CALLBACK_ACTION}` }) },
        throw: false,
      });
      const form = parseForm(res.text);
      if (res.status !== 200 || !form.oauth_token || !form.oauth_token_secret) {
        throw new Error(`zotero.org answered ${res.status}: ${res.text.slice(0, 200)}`);
      }
      this.pendingSignIn = { token: form.oauth_token, secret: form.oauth_token_secret };
      window.open(authorizeUrl(form.oauth_token));
    } catch (e) {
      new Notice(`Couldn't start signing in to Zotero: ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  /** Sign in with Zotero, step 2: zotero.org sent the browser back; trade the verifier for a key. */
  private async finishSignIn(params: Record<string, string>): Promise<void> {
    const pending = this.pendingSignIn;
    if (!pending || params.oauth_token !== pending.token || !params.oauth_verifier) {
      new Notice("This Zotero sign-in has expired. Start again from Zite's settings.", 10000);
      return;
    }
    this.pendingSignIn = null;
    try {
      const auth = await authHeader(
        ACCESS_URL,
        { oauth_token: pending.token, oauth_verifier: params.oauth_verifier },
        pending.secret,
      );
      const res = await requestUrl({ url: ACCESS_URL, method: "POST", headers: { Authorization: auth }, throw: false });
      const form = parseForm(res.text);
      // zotero.org returns the new API key as the token secret.
      const key = form.oauth_token_secret;
      if (res.status !== 200 || !key) throw new Error(`zotero.org answered ${res.status}: ${res.text.slice(0, 200)}`);
      const previous = this.app.secretStorage.getSecret(SIGN_IN_SECRET)?.trim();
      this.app.secretStorage.setSecret(SIGN_IN_SECRET, key);
      // A key from an earlier sign-in would otherwise stay valid on zotero.org, unseen. Keys the user
      // pasted live under other names and are left alone.
      if (previous && previous !== key) {
        requestUrl({
          url: `${WEB_BASE}/keys/current`,
          method: "DELETE",
          headers: { "Zotero-API-Key": previous, "Zotero-API-Version": "3" },
          throw: false,
        }).catch(() => {});
      }
      this.settings.apiKeySecret = SIGN_IN_SECRET;
      await this.saveData(this.settings);
      this.reconnect(true);
      this.settingTab.update();
      new Notice(form.username ? `Signed in to Zotero as ${form.username}.` : "Signed in to Zotero.");
    } catch (e) {
      new Notice(`Couldn't finish signing in to Zotero: ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  /** Set while reconnect() resets the client, whose switch back to the app needs no refresh of its own */
  private reconnecting = false;

  /**
   * After the source or the API key changes: forget what came from the old one and load again.
   * newKey: the key changed, so what was read with the old one (another user's, maybe) is dropped.
   */
  reconnect(newKey = false): void {

    this.reconnecting = true;
    try {
      this.client.reset();
    } finally {
      this.reconnecting = false;
    }
    this.cache.clear();
    this.annotations.clear();
    // After a new key, drop what the old one read before anything syncs.
    void (newKey ? this.library.forgetWeb() : Promise.resolve())
      .then(() => this.library.reload())
      .catch(() => {});
    void this.checkZotero();
  }

  onunload(): void {
    this.client.destroy();
    closeHoverCards();
    this.status.destroy();
    this.cache.destroy();
    this.annotations.destroy();
    this.library.destroy();
    this.libraryStore.close();
    if (this.rerenderTimer !== null) window.clearTimeout(this.rerenderTimer);
    // Reading view would otherwise keep what this copy drew, and an update or reload then adds
    // a second bibliography next to the old one. Wait a tick: Obsidian unregisters the
    // post-processor only after onunload returns, and a rerender before that would redraw it all.
    const views: MarkdownView[] = [];
    this.forEachCitingView(new Set(["*"]), (view) => views.push(view));
    window.setTimeout(() => views.forEach((view) => view.previewMode.rerender(true)), 0);
  }

  /** A status-bar item that appears only while Zotero is offline, and pings on focus or note open. */
  private setUpStatus(): void {
    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("zite-status", "mod-clickable");
    this.statusEl.setText("Zotero offline");
    this.updateStatusBar();
    this.registerDomEvent(this.statusEl, "click", async () => {
      if (!(await this.checkZotero()) && this.status.message) new Notice(this.status.message, 8000);
    });
    this.register(connectCacheToStatus(this.cache, this.status));
    this.register(connectCacheToStatus(this.annotations, this.status));
    this.register(this.status.onChange(() => this.updateStatusBar()));
    // The key's value changed under the same secret name (another account, other rights): start over
    // as for a settings change.
    this.register(this.client.onKeyChange(() => this.reconnect(true)));
    this.register(
      this.client.onSwitch(() => {
        this.updateStatusBar();
        // The app came back (it takes over the search cache) or went away. Cited items stay: the
        // request that switched is still filling their cache, and the web has the same synced items.
        if (!this.reconnecting) this.library.sourceChanged().catch(() => {});
      }),
    );
    // While auto mode reads from the web, look for the Zotero app now and then, and go back to it.
    // Entries the web formatted stay: the app was closed meanwhile, so it has nothing newer.
    // Asks the app only.
    this.registerInterval(
      window.setInterval(() => {
        if (this.client.target() !== "web") return;
        // Back on the app: let the status and failed items know too.
        void this.client.probeLocal().then((answered) => {
          if (answered) void this.checkZotero();
        });
      }, LOCAL_PROBE_MS),
    );
    this.registerDomEvent(window, "focus", () => void this.checkZotero());
    this.registerEvent(this.app.workspace.on("file-open", () => void this.checkZotero()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.checkReadingBibliography()));
    this.registerEvent(this.app.vault.on("modify", () => this.checkReadingBibliography()));
    this.app.workspace.onLayoutReady(() => void this.checkZotero());
  }

  /** Pings Zotero now and, if it is usable, retries failed items (see ItemCache.retryFailed). */
  private async checkZotero(): Promise<boolean> {
    const ok = await this.status.check();
    if (ok) {
      this.cache.retryFailed();
      this.annotations.retryFailed();
    }
    // Zotero came up after Obsidian: load the picker's index now rather than on the first search.
    if (ok && !this.library.ready) this.library.refresh().catch(() => {});
    return ok;
  }

  private updateStatusBar(): void {
    const offline = this.status.state === "offline";
    // In auto mode, say so while reading from the web: changes made in Zotero show only once it syncs.
    const fallback = !offline && this.settings.source === "auto" && this.client.target() === "web";
    this.statusEl.toggle(offline || fallback);
    if (offline) {
      this.statusEl.setText("Zotero offline");
      setTooltip(this.statusEl, `${this.status.message ?? "Zotero is not reachable."} Click to retry.`, { placement: "top" });
    } else if (fallback) {
      this.statusEl.setText("Zotero web");
      setTooltip(
        this.statusEl,
        "The Zotero app isn't reachable, so Zite reads your library from zotero.org. Changes show up once Zotero syncs. Click to look for the app again.",
        { placement: "top" },
      );
    }
  }

  /** Writes the citations and the References list out as text, once Zotero has formatted them. */
  private async freeze(editor: Editor, index: CitationIndex): Promise<void> {
    await this.cache.load(index.items).catch(() => {});
    const missing = index.items.filter((r) => !this.cache.get(r)).length;
    applyChanges(
      editor,
      freezeChanges(editor.getValue(), this.cache, this.settings.citationFormat, this.settings.bibliographyHeading.trim()),
    );
    new Notice(
      missing
        ? `Citations converted to text, but ${missing} reference(s) could not be read from Zotero and show their link text.`
        : "Citations converted to text. “Convert text back to citations” brings the links back.",
    );
  }

  /** Ends the note with a real heading for the References list, unless it already has one. */
  private addBibliographyHeading(editor: Editor): void {
    const heading = this.settings.bibliographyHeading.trim();
    const text = editor.getValue();
    if (!heading || bibliographyHeadingLine(text, heading) >= 0) return;
    const gap = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    const last = editor.lastLine();
    editor.replaceRange(`${gap}## ${heading}\n`, { line: last, ch: editor.getLine(last).length });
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
    if (hasCitations) processReadingSection(el, index, this.cache, this.settings.citationFormat, this.annotationView);

    // A heading of the note that reads like the setting holds the list; otherwise it goes last.
    const own = bibliographyHeadingLine(info.text, this.settings.bibliographyHeading);
    // As in live preview: no References heading in the note, no list, unless no heading is set.
    const holds =
      own >= 0
        ? info.lineStart <= own && own <= info.lineEnd
        : !this.settings.bibliographyHeading.trim() && isLastSection(info);
    if (index.items.length && holds) {
      this.cache.request(index.items);
      const bibliography = renderBibliography(
        index,
        this.cache,
        "",
        this.settings.citationFormat,
      );
      el.appendChild(bibliography);
      this.bibliographyEnd.set(sourcePath, lastContentLine(info.text));
      // Reading view keeps unchanged sections from its last render. One that was the last section
      // then, or that was drawn before a display change or plugin reload, still holds its
      // bibliography: drop it.
      container.querySelectorAll(".zite-bibliography").forEach((b) => {
        if (b !== bibliography) b.remove();
      });
    }
  }

  /**
   * Reading view reuses sections whose text didn't change, without running the post-processor on
   * them. So when paragraphs are added or removed after the citing one, no section that's drawn
   * again is the last one, and the bibliography stays where it was, or is lost. Redraw the note.
   */
  private checkReadingBibliography(): void {
    this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== "preview") return;
      const drawn = this.bibliographyEnd.get(view.file.path);
      if (drawn === undefined || drawn === lastContentLine(view.getViewData())) return;
      this.bibliographyEnd.delete(view.file.path);
      view.previewMode.rerender(true);
    });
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
      // Keys of cited items, or of annotations cited by ?annotation=KEY.
      if (keys && !keys.some((k) => text.includes(`/items/${k}`) || text.includes(`annotation=${k}`))) return;
      fn(view);
    });
  }

  private refreshViews(ids: Set<string>): void {
    this.forEachCitingView(ids, (view) => {
      // Rerender reading view even when it's hidden: switching back to it shows what it last drew,
      // which would keep an old bibliography or "(loading…)".
      // Refresh live preview even while reading view shows, for the same reason: switching to it
      // dispatches no transaction, so it would keep showing "(loading…)" for items that arrived.
      view.previewMode.rerender(true);
      (view.editor as unknown as { cm?: EditorView }).cm?.dispatch({ effects: refreshCitations.of(null) });
    });
  }

  private async exportGoogleDocs(file: TFile): Promise<void> {
    const notice = new Notice("Exporting for Google Docs…", 0);
    try {
      const result = await exportToGoogleDocs(this.app, file, this.cache, this.exportOptions());
      notice.hide();
      let msg =
        `Saved ${result.path}. Upload it to Google Drive, open it with Google Docs, ` +
        `then choose Zotero → Refresh.`;
      if (result.missing.length) msg += `\n\nNot found in Zotero, left out: ${result.missing.join("; ")}`;
      msg += withoutPageNote(result.withoutPage);
      new Notice(msg, 15000);
      const showInFolder = (this.app as unknown as { showInFolder?: (p: string) => void }).showInFolder;
      showInFolder?.call(this.app, result.path);
    } catch (e) {
      notice.hide();
      new Notice(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  private exportOptions(): ExportOptions {
    return {
      annotations: this.settings.annotationPages ? this.annotations : null,
      styleId: this.settings.style,
      includeBibliography: this.settings.exportBibliography,
      bibliographyHeading: this.settings.bibliographyHeading,
      zoteroVersion: () => this.client.zoteroVersion,
    };
  }

  private async copyGoogleDocs(file: TFile): Promise<void> {
    const notice = new Notice("Copying for Google Docs…", 0);
    try {
      const result = await buildTransferDocument(this.app, file, this.cache, this.exportOptions());
      await writeHtml(result.html, result.text);
      notice.hide();
      // Zotero converts the transfer format only when it opens the Doc: anywhere else it stays raw text.
      let msg =
        `Copied. Paste it into a new, empty Google Doc, then choose Zotero → Refresh. ` +
        `To use it in another Doc, copy the converted text from there; Zotero keeps the citations live.`;
      if (result.missing.length) msg += `\n\nNot found in Zotero, left out: ${result.missing.join("; ")}`;
      msg += withoutPageNote(result.withoutPage);
      new Notice(msg, 15000);
    } catch (e) {
      notice.hide();
      new Notice(`Copy failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  private async copyDocsClip(file: TFile): Promise<void> {
    let result: DocsClipResult;
    try {
      result = await buildDocsClip(this.app, file, this.cache, this.settings.annotationPages ? this.annotations : null);
    } catch (e) {
      new Notice(`Copy failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
      return;
    }
    if (!result.text.trim()) {
      new Notice("Nothing to copy: the note has no text.");
      return;
    }
    // Google Docs reads the slice; Word reads the HTML, whose citations are Word fields.
    // Docs' soft line break is a vertical tab; other apps get a plain newline.
    const plain = result.text.replace(/\v/g, "\n");
    const data = { "text/plain": plain, "text/html": result.html, [SLICE_MIME]: result.slice };
    let msg =
      `Copied. Paste it anywhere in a Google Doc or Word document, ` +
      `then choose Zotero → Refresh to format and number the citations.`;
    if (result.missing.length) msg += `\n\nNot found in Zotero, left out: ${result.missing.join("; ")}`;
    msg += withoutPageNote(result.withoutPage);
    // Chromium's copy is invisible to Safari, so on macOS add the entry Safari reads. The
    // clipboard is rewritten while that runs, so say "Copied" only once it's done.
    const addForSafari = async (): Promise<boolean> => {
      if (!Platform.isMacOS) return true;
      const bytes = encodeWebKitCustomData(DOCS_ORIGIN, [
        ["text/plain", null],
        [SLICE_MIME, result.slice],
        ["text/html", result.html],
      ]);
      try {
        return await addMacPasteboardType(WEBKIT_CUSTOM_TYPE, bytes, plain);
      } catch (err) {
        console.warn("Zite: couldn't add Safari's clipboard data", err);
        return false;
      }
    };
    const finish = async () => {
      // The Safari step usually takes well under a second, but can take longer on a busy Mac.
      const working = Platform.isMacOS ? new Notice("Copying…", 0) : null;
      const safari = await addForSafari();
      working?.hide();
      new Notice(
        safari ? msg : `${msg}\n\nIn Safari the citations won't link: the copy for Safari couldn't be added.`,
        15000,
      );
    };
    try {
      copyTypes(data);
      await finish();
    } catch (e) {
      if (!(e instanceof CopyRefusedError)) {
        new Notice(`Copy failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
        return;
      }
      // The browser only lets a page write the clipboard right after a keypress or click, and
      // waiting on Zotero can outlast that. A click on this button is a fresh one.
      const fragment = createFragment((f) => {
        f.createDiv({ text: "Your note is ready to paste." });
        const button = f.createEl("button", { text: "Copy", cls: "mod-cta" });
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          try {
            copyTypes(data);
          } catch (err) {
            new Notice(`Copy failed: ${err instanceof Error ? err.message : String(err)}`, 10000);
            return;
          }
          notice.hide();
          void finish();
        });
      });
      const notice = new Notice(fragment, 0);
    }
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<ZiteSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
    if (!isCitationFormat(this.settings.citationFormat)) this.settings.citationFormat = DEFAULT_SETTINGS.citationFormat;
    if (typeof this.settings.exportBibliography !== "boolean") this.settings.exportBibliography = DEFAULT_SETTINGS.exportBibliography;
    if (typeof this.settings.annotationPages !== "boolean") this.settings.annotationPages = DEFAULT_SETTINGS.annotationPages;
    if (typeof this.settings.imagePreviews !== "boolean") this.settings.imagePreviews = DEFAULT_SETTINGS.imagePreviews;
    if (typeof this.settings.zoteroDataDir !== "string") this.settings.zoteroDataDir = DEFAULT_SETTINGS.zoteroDataDir;
    if (!isZoteroSource(this.settings.source)) this.settings.source = DEFAULT_SETTINGS.source;
    if (typeof this.settings.apiKeySecret !== "string") this.settings.apiKeySecret = DEFAULT_SETTINGS.apiKeySecret;
  }

  async setCitationFormat(format: CitationFormat): Promise<void> {
    if (format === this.settings.citationFormat) return;
    this.settings.citationFormat = format;
    await this.saveData(this.settings);
    // Display only: every item already carries its in-text citation, so nothing is refetched.
    this.cache.refresh();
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

/** Says how many citations of highlights went out without their page, if any. */
function withoutPageNote(n: number): string {
  if (!n) return "";
  return n === 1
    ? "\n\n1 citation of a highlight went out without its page (highlight not found in Zotero, or it has no page)."
    : `\n\n${n} citations of highlights went out without their page (highlight not found in Zotero, or it has no page).`;
}

/** Applies text changes as one edit, so a single undo reverts them. */
function applyChanges(editor: Editor, changes: TextChange[]): void {
  if (!changes.length) return;
  editor.transaction({
    changes: changes.map((c) => ({ from: editor.offsetToPos(c.from), to: editor.offsetToPos(c.to), text: c.text })),
  });
}

function isLastSection(info: { text: string; lineEnd: number }): boolean {
  const lines = info.text.split("\n");
  return lines.slice(info.lineEnd + 1).every((l) => l.trim() === "");
}

/**
 * Common styles for the style dropdown. Zotero's local API cannot list the styles installed in
 * Zotero, so this is a fixed list, with "Custom…" for any other ID from zotero.org/styles.
 */
const COMMON_STYLES: Record<string, string> = {
  nature: "Nature",
  science: "Science",
  cell: "Cell",
  "the-lancet": "The Lancet",
  pnas: "PNAS",
  plos: "PLOS",
  elife: "eLife",
  "american-chemical-society": "American Chemical Society (ACS)",
  "american-medical-association": "American Medical Association (AMA)",
  "nlm-citation-sequence": "Vancouver (NLM)",
  ieee: "IEEE",
  apa: "APA 7th edition",
  "chicago-author-date": "Chicago author-date",
  "chicago-shortened-notes-bibliography": "Chicago notes",
  "harvard-cite-them-right": "Harvard (Cite Them Right)",
  "modern-language-association": "MLA 9th edition",
};
const CUSTOM_STYLE = "custom";

/** The API key setting's description, with a link to Zotero's new-key page. */
function apiKeyDesc(): DocumentFragment {
  const frag = createFragment();
  frag.appendText("A read-only key, used only to read your library from zotero.org. ");
  frag.createEl("a", {
    text: "Create one",
    href: "https://www.zotero.org/settings/keys/new",
  });
  frag.appendText(
    " with “Allow library access” on (needed), and read access to the groups you cite from. It's kept in Obsidian's secret storage on this device, not in Zite's settings file.",
  );
  return frag;
}

class ZiteSettingTab extends PluginSettingTab {
  private styleTimer: number | null = null;
  private commitStyle: (() => void) | null = null;
  /** The user picked "Custom…" in the style dropdown */
  private customStyle = false;
  /** The custom style ID field, while it is rendered */
  private styleText: TextComponent | null = null;

  constructor(
    app: App,
    private plugin: ZitePlugin,
  ) {
    super(app, plugin);
  }

  /** Show the style ID field: the user picked "Custom…", or the saved style is not in the list */
  private showCustomStyle(): boolean {
    return this.customStyle || !Object.prototype.hasOwnProperty.call(COMMON_STYLES, this.plugin.settings.style);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: "group",
        items: [
          {
            name: "Citation display",
            desc: "How citations appear in reading view and live preview. Export to Google Docs uses the citation style.",
            control: { type: "dropdown", key: "citationFormat", options: CITATION_FORMATS },
          },
          {
            name: "Citation style",
            desc: "Used for the bibliography, the citation-style display and Google Docs export.",
            aliases: ["CSL"],
            control: { type: "dropdown", key: "style", options: { ...COMMON_STYLES, [CUSTOM_STYLE]: "Custom…" } },
          },
          {
            name: "Custom style ID",
            desc: "A Zotero style ID, such as cell-reports. Find IDs at zotero.org/styles; Zotero downloads the style on first use.",
            visible: () => this.showCustomStyle(),
            // Rendered by hand so the style is applied only once typing pauses or the field loses focus.
            render: (setting) => this.renderCustomStyle(setting),
          },
          {
            name: "Bibliography heading",
            control: { type: "text", key: "bibliographyHeading" },
          },
          {
            name: "Include bibliography in export",
            desc: "When off, Export to Google Docs leaves out the bibliography and its heading, so Zotero → Refresh adds none.",
            control: { type: "toggle", key: "exportBibliography" },
          },
        ],
      },
      {
        type: "group",
        heading: "Zotero connection",
        items: [
          {
            name: "Read Zotero from",
            desc: "The Zotero app on this computer, or your synced library on zotero.org. With the app first, Zite uses the web only while the app isn't running, and needs an API key for it.",
            aliases: ["web", "API", "sync", "offline"],
            control: { type: "dropdown", key: "source", options: ZOTERO_SOURCES },
          },
          {
            name: "Sign in with Zotero",
            desc: "Opens zotero.org to create a read-only key for Zite and saves it below. Or paste a key of your own.",
            aliases: ["web", "API", "key", "login", "OAuth"],
            visible: () => this.plugin.settings.source !== "local",
            render: (setting) => {
              setting.addButton((b) =>
                b
                  .setButtonText(
                    this.plugin.settings.apiKeySecret === SIGN_IN_SECRET && this.app.secretStorage.getSecret(SIGN_IN_SECRET) ? "Sign in again" : "Sign in",
                  )
                  .setCta()
                  .onClick(() => void this.plugin.signIn()),
              );
            },
          },
          {
            name: "Zotero API key",
            desc: apiKeyDesc(),
            aliases: ["web", "API", "key", "token"],
            visible: () => this.plugin.settings.source !== "local",
            control: { type: "secret", key: "apiKeySecret" },
          },
        ],
      },
      {
        type: "group",
        heading: "Zotero highlights",
        items: [
          {
            name: "Page numbers from highlights",
            desc: "Citations of a highlight show its page, such as [1, p. 12], and Copy with citations and the export pass the page to Zotero, which formats it in your citation style.",
            aliases: ["annotations", "page"],
            control: { type: "toggle", key: "annotationPages" },
          },
          {
            name: "Show image highlights",
            desc: "Hovering a citation of an image highlight shows the picture, read from Zotero's cache folder, the one place outside your vault the plugin reads. Turn off to read nothing there.",
            aliases: ["images", "annotations", "cache"],
            control: { type: "toggle", key: "imagePreviews" },
          },
          {
            name: "Zotero data directory",
            desc: "Where Zotero keeps its data (Zotero → Settings → Advanced → Files and Folders). Image highlights are read from its cache folder. Leave empty for ~/Zotero.",
            visible: () => this.plugin.settings.imagePreviews,
            control: { type: "text", key: "zoteroDataDir", placeholder: "~/Zotero" },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    if (key === "style") return this.showCustomStyle() ? CUSTOM_STYLE : this.plugin.settings.style;
    return this.plugin.settings[key as keyof ZiteSettings];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const settings = this.plugin.settings;
    switch (key) {
      case "citationFormat":
        if (typeof value === "string" && isCitationFormat(value)) await this.plugin.setCitationFormat(value);
        return;
      case "style":
        if (typeof value === "string") await this.pickStyle(value);
        return;
      case "bibliographyHeading":
        if (typeof value === "string") await this.plugin.setBibliographyHeading(value);
        return;
      case "exportBibliography":
        if (typeof value !== "boolean") return;
        settings.exportBibliography = value;
        await this.plugin.saveData(settings);
        return;
      case "annotationPages":
        if (typeof value !== "boolean") return;
        settings.annotationPages = value;
        await this.plugin.saveData(settings);
        this.plugin.cache.refresh();
        return;
      case "imagePreviews":
        if (typeof value !== "boolean") return;
        settings.imagePreviews = value;
        this.refreshDomState();
        await this.plugin.saveData(settings);
        return;
      case "source":
        if (!isZoteroSource(value) || value === settings.source) return;
        settings.source = value;
        this.refreshDomState();
        await this.plugin.saveData(settings);
        this.plugin.reconnect();
        return;
      case "apiKeySecret": {
        // Clearing the field gives null.
        const name = typeof value === "string" ? value : "";
        if (value !== null && typeof value !== "string") return;
        if (name === settings.apiKeySecret) return;
        settings.apiKeySecret = name;
        await this.plugin.saveData(settings);
        this.plugin.reconnect(true);
        return;
      }
      case "zoteroDataDir":
        if (typeof value !== "string") return;
        // Saved as typed, so the field never loses a space mid-path; zoteroDataDir() trims on read.
        settings.zoteroDataDir = value;
        await this.plugin.saveData(settings);
        return;
    }
  }

  /** Handles a pick in the style dropdown: a listed style, or "Custom…", which shows the ID field. */
  private async pickStyle(value: string): Promise<void> {
    this.flushStyle();
    this.customStyle = value === CUSTOM_STYLE;
    // The field keeps its text while hidden; show the saved style when it comes back.
    if (this.customStyle) this.styleText?.setValue(this.plugin.settings.style);
    // setStyle saves the new style before it awaits, so hiding the field sees it and a blur
    // from the hidden field doesn't apply its stale ID.
    const saving = this.customStyle ? null : this.plugin.setStyle(value);
    this.refreshDomState();
    // If the hidden row was never built, rebuild the tab so the field appears.
    if (this.customStyle && !this.styleText) this.update();
    await saving;
  }

  private renderCustomStyle(setting: Setting): () => void {
    setting.addText((text) => {
      this.styleText = text;
      text.setValue(this.plugin.settings.style);
      const commit = () => {
        if (this.styleTimer !== null) window.clearTimeout(this.styleTimer);
        this.styleTimer = null;
        // The field can lose focus as it is hidden, after a list style was picked instead.
        if (!this.showCustomStyle()) return;
        // The field is in use, so keep it on screen even once the ID matches a listed style.
        this.customStyle = true;
        void this.plugin.setStyle(text.getValue().trim() || DEFAULT_SETTINGS.style);
      };
      text.onChange(() => {
        if (this.styleTimer !== null) window.clearTimeout(this.styleTimer);
        this.styleTimer = window.setTimeout(commit, 1000);
      });
      text.inputEl.addEventListener("blur", commit);
      this.commitStyle = commit;
    });
    return () => {
      this.flushStyle();
      this.commitStyle = null;
      this.styleText = null;
    };
  }

  /** Applies a custom style ID still waiting on its typing pause. */
  private flushStyle(): void {
    if (this.styleTimer !== null) this.commitStyle?.();
  }

  hide(): void {
    this.flushStyle();
    // Next time, show the field only if the saved style needs it.
    this.customStyle = false;
    super.hide();
  }
}
