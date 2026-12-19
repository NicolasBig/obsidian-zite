import { App, Component, MarkdownRenderer, TFile, normalizePath } from "obsidian";
import { indexCitations } from "./citations.ts";
import { ItemCache } from "./cache.ts";
import { replaceTokens, stripFrontmatter, tokenizeCitations, transferDocument } from "./transfer.ts";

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
      if (!(el.tagName === "A" && attr.name === "href") && !(el.tagName === "IMG" && attr.name === "src")) {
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

/** Renders the note into Zotero's transfer format, for the file export and the clipboard copy. */
export async function buildTransferDocument(
  app: App,
  file: TFile,
  cache: ItemCache,
  options: ExportOptions,
): Promise<TransferResult> {
  const text = stripFrontmatter(await app.vault.read(file));
  const index = indexCitations(text);
  await cache.load(index.items);
  const { markdown, fields, missing } = tokenizeCitations(text, index, (ref) => cache.get(ref));

  const container = createDiv({ cls: EXPORT_CLASS });
  const component = new Component();
  component.load();
  try {
    await MarkdownRenderer.render(app, markdown, container, file.path, component);
  } finally {
    component.unload();
  }
  simplify(container);

  const html = transferDocument({
    title: file.basename,
    bodyHtml: replaceTokens(container.innerHTML, fields),
    hasCitations: index.items.length > 0,
    includeBibliography: options.includeBibliography,
    bibliographyHeading: options.bibliographyHeading,
    styleId: options.styleId,
    zoteroVersion: options.zoteroVersion(),
  });
  return { html, text, citations: index.groups.length, missing };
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
