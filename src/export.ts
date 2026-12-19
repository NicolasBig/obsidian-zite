import { App, Component, MarkdownRenderer, TFile, normalizePath } from "obsidian";
import { indexCitations } from "./citations.ts";
import { ItemCache } from "./cache.ts";
import { buildSlice } from "./docsclip.ts";
import { noteBlocks } from "./docsblocks.ts";
import {
  TOKEN_RE,
  type Tokenized,
  escapeHtml,
  wordField,
  replaceTokens,
  stripFrontmatter,
  tokenizeCitations,
  transferDocument,
} from "./transfer.ts";

/** Class on the export render container; Zotsidian's reading-view post-processor leaves it alone. */
export const EXPORT_CLASS = "zotsidian-export";

/** Leaves plain HTML that Google Docs imports cleanly. */
function simplify(root: HTMLElement): void {
  root
    .querySelectorAll("button, .copy-code-button, .frontmatter, .metadata-container, .collapse-indicator, .list-collapse-indicator")
    .forEach((el) => el.remove());
  root.querySelectorAll("a.internal-link").forEach((a) => a.replaceWith(document.createTextNode(a.textContent ?? "")));
  root.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const keep =
        (el.tagName === "A" && attr.name === "href") ||
        (el.tagName === "IMG" && attr.name === "src") ||
        (el.tagName === "OL" && attr.name === "start");
      if (!keep) {
        el.removeAttribute(attr.name);
      }
    }
  });
}

export interface ExportOptions {
  styleId: string;
  includeBibliography: boolean;
  bibliographyHeading: string;
  zoteroVersion: () => string;
}

export interface TransferResult {
  /** The Zotero transfer document */
  html: string;
  /** The note without frontmatter, for a plain-text clipboard fallback */
  text: string;
  citations: number;
  missing: string[];
}

export interface ExportResult {
  path: string;
  citations: number;
  missing: string[];
}

interface RenderedNote {
  text: string;
  container: HTMLElement;
  tokens: Tokenized;
  citations: number;
  hasItems: boolean;
}

/** Renders the note with each citation swapped for a token, as plain HTML. */
async function renderNote(app: App, file: TFile, cache: ItemCache): Promise<RenderedNote> {
  const text = stripFrontmatter(await app.vault.read(file));
  const index = indexCitations(text);
  await cache.load(index.items);
  const tokens = tokenizeCitations(text, index, (ref) => cache.get(ref));

  const container = createDiv({ cls: EXPORT_CLASS });
  const component = new Component();
  component.load();
  try {
    await MarkdownRenderer.render(app, tokens.markdown, container, file.path, component);
  } finally {
    component.unload();
  }
  simplify(container);
  return { text, container, tokens, citations: index.groups.length, hasItems: index.items.length > 0 };
}

/** Renders the note into Zotero's transfer format, for the file export and the clipboard copy. */
export async function buildTransferDocument(
  app: App,
  file: TFile,
  cache: ItemCache,
  options: ExportOptions,
): Promise<TransferResult> {
  const note = await renderNote(app, file, cache);
  const html = transferDocument({
    title: file.basename,
    bodyHtml: replaceTokens(note.container.innerHTML, note.tokens.fields),
    hasCitations: note.hasItems,
    includeBibliography: options.includeBibliography,
    bibliographyHeading: options.bibliographyHeading,
    styleId: options.styleId,
    zoteroVersion: options.zoteroVersion(),
  });
  return { html, text: note.text, citations: note.citations, missing: note.tokens.missing };
}

export interface DocsClipResult {
  /** Google Docs' slice JSON, for SLICE_MIME */
  slice: string;
  /** Plain text of what Docs inserts */
  text: string;
  /** The note as HTML, each citation a Word field showing its label; Word reads this, Docs reads the slice */
  html: string;
  citations: number;
  missing: string[];
}

/** Builds Docs' own clipboard format, so the note pastes anywhere with citations the Zotero Connector relinks. */
export async function buildDocsClip(app: App, file: TFile, cache: ItemCache): Promise<DocsClipResult> {
  const note = await renderNote(app, file, cache);
  const { codes, labels } = note.tokens;
  const cites = codes.map((code, i) => (code ? { code, label: labels[i] } : undefined));
  const slice = buildSlice(noteBlocks(note.container, cites));
  const html = note.container.innerHTML.replace(TOKEN_RE, (_, n) => {
    const i = Number(n);
    return codes[i] ? wordField(codes[i], labels[i] ?? "") : escapeHtml(labels[i] ?? "");
  });
  return { slice: slice.json, text: slice.text, html, citations: note.citations, missing: note.tokens.missing };
}

export async function exportToGoogleDocs(
  app: App,
  file: TFile,
  cache: ItemCache,
  options: ExportOptions,
): Promise<ExportResult> {
  const { html, citations, missing } = await buildTransferDocument(app, file, cache, options);
  const dir = file.parent && file.parent.path !== "/" ? `${file.parent.path}/` : "";
  const path = normalizePath(`${dir}${file.basename} (Google Docs).html`);
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) await app.vault.modify(existing, html);
  else await app.vault.create(path, html);

  return { path, citations, missing };
}
