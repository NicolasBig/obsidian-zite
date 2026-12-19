/** Zotero item types and the pure helpers that need no Obsidian or DOM APIs. */
import type { ItemRef } from "./citations.ts";
import type { StyleCitation } from "./display.ts";
import { plainRichText } from "./richtext.ts";

export interface CslName {
  family?: string;
  given?: string;
  literal?: string;
}

export interface CslItem {
  id: string;
  type?: string;
  title?: string;
  author?: CslName[];
  editor?: CslName[];
  "container-title"?: string;
  "container-title-short"?: string;
  journalAbbreviation?: string;
  issued?: { "date-parts"?: (string | number)[][]; literal?: string };
  DOI?: string;
  URL?: string;
  [field: string]: unknown;
}

export interface ZoteroItem {
  ref: ItemRef;
  /** Owner of the library: users/<id> or groups/<id>, as zotero.org URIs need it */
  libraryPath: string;
  csl: CslItem;
  /** Bibliography entry as HTML, without the style's own number */
  bibHtml: string;
  /** The style's in-text citation for this item alone, when Zotero formatted one */
  citation?: StyleCitation;
  itemType: string;
}

/**
 * What went wrong: Zotero not running ("unreachable"), its local API turned off ("api-off"), a
 * Zotero too old for the API ("unsupported"), or a request Zotero refused, such as an unknown style
 * ("http"). Only the first three say anything about Zotero as a whole.
 */
export type ZoteroErrorKind = "unreachable" | "api-off" | "unsupported" | "http";

export class ZoteroError extends Error {
  kind: ZoteroErrorKind;
  constructor(message: string, kind: ZoteroErrorKind = "http") {
    super(message);
    this.kind = kind;
  }
}

/** True when the error means Zotero cannot be used right now, rather than one bad request. */
export function isUnavailable(e: unknown): e is ZoteroError {
  return e instanceof ZoteroError && e.kind !== "http";
}

function firstAuthor(csl: CslItem): string {
  const name = csl.author?.[0] ?? csl.editor?.[0];
  if (!name) return "";
  return name.family ?? name.literal ?? name.given ?? "";
}

export function year(csl: CslItem): string {
  const parts = csl.issued?.["date-parts"]?.[0];
  if (parts?.[0]) return String(parts[0]);
  const m = /\d{4}/.exec(csl.issued?.literal ?? "");
  return m ? m[0] : "";
}

function journal(csl: CslItem): string {
  return plainRichText(csl.journalAbbreviation ?? csl["container-title-short"] ?? csl["container-title"] ?? "");
}

/**
 * "Lee, Nat Immunol, 2019": first author, journal abbreviation, year; empty parts are left out.
 * Never holds markup: Zotero's rich-text tags are stripped from the journal and the title.
 */
export function linkText(csl: CslItem): string {
  const parts = [plainRichText(firstAuthor(csl)), journal(csl), year(csl)].filter(Boolean);
  if (parts.length === 0) return plainRichText(csl.title ?? "") || "Untitled";
  return parts.join(", ");
}

/**
 * Where the bibliography's "Article" link goes: the DOI resolver when the item has a DOI, else its
 * URL if that is http(s), else nowhere. The title is the full DOI or URL, shown on hover.
 */
export function articleLink(csl: CslItem): { href: string; title: string } | null {
  const doi = csl.DOI?.trim().replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, "");
  if (doi) return { href: `https://doi.org/${encodeURI(doi)}`, title: `doi:${doi}` };
  const url = csl.URL?.trim();
  if (url && /^https?:\/\//i.test(url)) return { href: url, title: url };
  return null;
}
