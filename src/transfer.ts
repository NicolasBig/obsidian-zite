/**
 * Zotero's transfer-document format, which the Zotero Google Docs integration turns into live
 * citations on Zotero → Refresh. Pure functions, so they can be tested without Obsidian.
 */
import { type CitationIndex, type ItemRef } from "./citations.ts";
import { type ZoteroItem } from "./csl.ts";

const DOCS_URL = "https://www.zotero.org/google-docs/?";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function randomId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/** Zotero's field code for a citation: "ITEM CSL_CITATION " plus CSL citation JSON. */
export function citationCode(items: ZoteroItem[], citationId = randomId()): string {
  const json = {
    citationID: citationId,
    properties: { formattedCitation: "", plainCitation: "", noteIndex: 0 },
    citationItems: items.map((item) => ({
      id: item.ref.key,
      uris: [`http://zotero.org/${item.libraryPath}/items/${item.ref.key}`],
      itemData: item.csl,
    })),
    schema: "https://github.com/citation-style-language/schema/raw/master/csl-citation.json",
  };
  return `ITEM CSL_CITATION ${JSON.stringify(json)}`;
}

export function citationField(items: ZoteroItem[], citationId = randomId()): string {
  return `<a href="${DOCS_URL}">${escapeHtml(citationCode(items, citationId))}</a>`;
}

/**
 * A citation as a Word field, in the HTML Word itself writes to the clipboard. Word turns it into
 * an ADDIN field on paste, and Zotero → Refresh in Word treats any field whose code starts with
 * "ADDIN ZOTERO_" as a citation (zotero-word-for-mac-integration, field.m). Browsers ignore the
 * conditional comments and show the label. "--" can't appear inside a comment, so the second
 * hyphen of each pair becomes an entity, which Word decodes.
 */
export function wordField(code: string, label: string): string {
  const fieldCode = escapeHtml(`ADDIN ZOTERO_${code}`).replace(/-(?=-)/g, "&#45;");
  return (
    `<!--[if supportFields]><span style='mso-element:field-begin'></span> ${fieldCode} ` +
    `<span style='mso-element:field-separator'></span><![endif]-->${escapeHtml(label)}` +
    `<!--[if supportFields]><span style='mso-element:field-end'></span><![endif]-->`
  );
}

export function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

export interface Tokenized {
  /** The note with each citation replaced by a plain-text token */
  markdown: string;
  /** Citation field HTML for each token */
  fields: string[];
  /** Zotero field code for each token */
  codes: string[];
  /** Display text for each token: the citation's link texts, in parentheses */
  labels: string[];
  /** Link text of citations Zotero did not return */
  missing: string[];
}

export const TOKEN_RE = /ZOTSIDIANCITE(\d+)X/g;

/** Swaps citations for tokens that survive Markdown rendering; citations with no items are dropped. */
export function tokenizeCitations(
  text: string,
  index: CitationIndex,
  getItem: (ref: ItemRef) => ZoteroItem | undefined,
): Tokenized {
  const missing: string[] = [];
  const fields: string[] = [];
  const codes: string[] = [];
  const labels: string[] = [];
  let md = text;
  for (let i = index.groups.length - 1; i >= 0; i--) {
    const group = index.groups[i];
    const items: ZoteroItem[] = [];
    for (const link of group.links) {
      const item = getItem(link.item);
      if (item) items.push(item);
      else missing.unshift(link.text);
    }
    const code = items.length ? citationCode(items) : "";
    codes[i] = code;
    fields[i] = code ? `<a href="${DOCS_URL}">${escapeHtml(code)}</a>` : "";
    labels[i] = `(${group.links.filter((l) => getItem(l.item)).map((l) => l.text).join("; ")})`;
    const token = items.length ? `ZOTSIDIANCITE${i}X` : "";
    // A citation with nothing left to cite also drops the space before it.
    const from = items.length ? group.from : group.from - /[ \t]*$/.exec(md.slice(0, group.from))![0].length;
    md = md.slice(0, from) + token + md.slice(group.to);
  }
  return { markdown: md, fields, codes, labels, missing: [...new Set(missing)] };
}

export function replaceTokens(html: string, fields: string[]): string {
  return html.replace(TOKEN_RE, (_, n) => fields[Number(n)] ?? "");
}

export interface DocumentOptions {
  title: string;
  bodyHtml: string;
  hasCitations: boolean;
  /** Whether to add the heading and bibliography field; with neither, Zotero inserts no bibliography */
  includeBibliography: boolean;
  bibliographyHeading: string;
  styleId: string;
  zoteroVersion: string;
}

export function transferDocument(o: DocumentOptions): string {
  const style = o.styleId.startsWith("http") ? o.styleId : `http://www.zotero.org/styles/${o.styleId}`;
  const prefs =
    `<data data-version="3" zotero-version="${escapeHtml(o.zoteroVersion || "7.0")}">` +
    `<session id="${randomId()}"/>` +
    `<style id="${escapeHtml(style)}" hasBibliography="1" bibliographyStyleHasBeenSet="0"/>` +
    `<prefs><pref name="fieldType" value="Http"/></prefs></data>`;
  // The importer removes exactly the first four paragraphs: marker, blank, instructions, blank.
  return (
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(o.title)}</title></head><body>` +
    `<p>ZOTERO_TRANSFER_DOCUMENT</p><p> </p>` +
    `<p>Exported from Obsidian by Zotsidian. In Google Docs, choose Zotero → Refresh to turn the citations into live Zotero citations.</p><p> </p>` +
    o.bodyHtml +
    (o.hasCitations && o.includeBibliography
      ? (o.bibliographyHeading ? `<h2>${escapeHtml(o.bibliographyHeading)}</h2>` : "") +
        `<p><a href="${DOCS_URL}">BIBL ${escapeHtml('{"uncited":[],"omitted":[],"custom":[]}')} CSL_BIBLIOGRAPHY</a></p>`
      : "") +
    `<p><a href="${DOCS_URL}">DOCUMENT_PREFERENCES ${escapeHtml(prefs)}</a></p>` +
    `</body></html>`
  );
}
