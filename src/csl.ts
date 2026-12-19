/** Zotero item types and the pure helpers that need no Obsidian or DOM APIs. */
import type { ItemRef } from "./citations.ts";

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
  [field: string]: unknown;
}

export interface ZoteroItem {
  ref: ItemRef;
  /** Owner of the library: users/<id> or groups/<id>, as zotero.org URIs need it */
  libraryPath: string;
  csl: CslItem;
  /** Bibliography entry as HTML, without the style's own number */
  bibHtml: string;
  itemType: string;
}

export class ZoteroError extends Error {}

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
  return (
    csl.journalAbbreviation ??
    csl["container-title-short"] ??
    csl["container-title"] ??
    ""
  ).trim();
}

/** "Lee, Nat Immunol, 2019": first author, journal abbreviation, year; empty parts are left out. */
export function linkText(csl: CslItem): string {
  const parts = [firstAuthor(csl), journal(csl), year(csl)].filter(Boolean);
  if (parts.length === 0) return csl.title ?? "Untitled";
  return parts.join(", ");
}
