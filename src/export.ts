import { App, Component, MarkdownRenderer, TFile, normalizePath } from "obsidian";
import { type AnnotationInfo, annotationRef, linkPage } from "./annotations.ts";
import { type ItemRef, bibliographyHeadingLine, indexCitations } from "./citations.ts";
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

/** Class on the export render container; Zite's reading-view post-processor leaves it alone. */
export const EXPORT_CLASS = "zite-export";

/** Leaves plain HTML that Google Docs imports cleanly. */
function simplify(root: HTMLElement): void {
  root
    .querySelectorAll("button, .copy-code-button, .frontmatter, .metadata-container, .collapse-indicator, .list-collapse-indicator")
    .forEach((el) => el.remove());
  root.querySelectorAll("a.internal-link").forEach((a) => a.replaceWith(root.ownerDocument.createTextNode(a.textContent ?? "")));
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
  /** Set when page numbers from annotations are on */
  annotations: ItemCache<AnnotationInfo> | null;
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
  /** With page numbers on: citations of highlights that went out without their page */
  withoutPage: number;
}

export interface ExportResult {
  path: string;
  citations: number;
  missing: string[];
  /** With page numbers on: citations of highlights that went out without their page */
  withoutPage: number;
}

interface RenderedNote {
  text: string;
  container: HTMLElement;
  tokens: Tokenized;
  citations: number;
  hasItems: boolean;
  withoutPage: number;
}

/**
 * Renders the note with each citation swapped for a token, as plain HTML. With annotations given,
 * citations of annotations carry their page.
 */
async function renderNote(
  app: App,
  file: TFile,
  cache: ItemCache,
  annotations: ItemCache<AnnotationInfo> | null,
): Promise<RenderedNote> {
  const text = stripFrontmatter(await app.vault.read(file));
  const index = indexCitations(text);
  await cache.load(index.items);
  if (annotations) {
    // Annotations Zotero already said are gone are not asked for again on every copy.
    const refs = index.groups
      .flatMap((g) => g.links.map(annotationRef))
      .filter((r): r is ItemRef => r !== null && annotations.state(r) !== "missing");
    // Pages are extra: without the annotations, the citations still go out, just without pages.
    await annotations.load(refs).catch(() => {});
  }
  // Highlights whose page is unknown (not found in Zotero, moved, or no page label) are counted,
  // so the copy can say so rather than drop the page unnoticed.
  let withoutPage = 0;
  const tokens = tokenizeCitations(
    text,
    index,
    (ref) => cache.get(ref),
    annotations
      ? (link) => {
          const page = linkPage(link, (ref) => annotations.get(ref));
          if (link.annotation && !page && cache.get(link.item)) withoutPage++;
          return page;
        }
      : undefined,
  );

  const container = createDiv({ cls: EXPORT_CLASS });
  const component = new Component();
  component.load();
  try {
    await MarkdownRenderer.render(app, tokens.markdown, container, file.path, component);
  } finally {
    component.unload();
  }
  simplify(container);
  return { text, container, tokens, citations: index.groups.length, hasItems: index.items.length > 0, withoutPage };
}

/** Renders the note into Zotero's transfer format, for the file export and the clipboard copy. */
export async function buildTransferDocument(
  app: App,
  file: TFile,
  cache: ItemCache,
  options: ExportOptions,
): Promise<TransferResult> {
  const note = await renderNote(app, file, cache, options.annotations);
  const html = transferDocument({
    title: file.basename,
    bodyHtml: replaceTokens(note.container.innerHTML, note.tokens.fields),
    hasCitations: note.hasItems,
    includeBibliography: options.includeBibliography,
    // A note with its own References heading already exports it.
    bibliographyHeading:
      bibliographyHeadingLine(note.text, options.bibliographyHeading) >= 0 ? "" : options.bibliographyHeading,
    styleId: options.styleId,
    zoteroVersion: options.zoteroVersion(),
  });
  return { html, text: note.text, citations: note.citations, missing: note.tokens.missing, withoutPage: note.withoutPage };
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
  /** With page numbers on: citations of highlights that went out without their page */
  withoutPage: number;
}

/** Builds Docs' own clipboard format, so the note pastes anywhere with citations the Zotero Connector relinks. */
export async function buildDocsClip(
  app: App,
  file: TFile,
  cache: ItemCache,
  annotations: ItemCache<AnnotationInfo> | null,
): Promise<DocsClipResult> {
  const note = await renderNote(app, file, cache, annotations);
  const { codes, labels } = note.tokens;
  const cites = codes.map((code, i) => (code ? { code, label: labels[i] } : undefined));
  const slice = buildSlice(noteBlocks(note.container, cites));
  const html = note.container.innerHTML.replace(TOKEN_RE, (_, n) => {
    const i = Number(n);
    return codes[i] ? wordField(codes[i], labels[i] ?? "") : escapeHtml(labels[i] ?? "");
  });
  return {
    slice: slice.json,
    text: slice.text,
    html,
    citations: note.citations,
    missing: note.tokens.missing,
    withoutPage: note.withoutPage,
  };
}

export async function exportToGoogleDocs(
  app: App,
  file: TFile,
  cache: ItemCache,
  options: ExportOptions,
): Promise<ExportResult> {
  const { html, citations, missing, withoutPage } = await buildTransferDocument(app, file, cache, options);
  const dir = file.parent && file.parent.path !== "/" ? `${file.parent.path}/` : "";
  const path = normalizePath(`${dir}${file.basename} (Google Docs).html`);
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) await app.vault.process(existing, () => html);
  else await app.vault.create(path, html);

  return { path, citations, missing, withoutPage };
}
