/** In-memory matching for the citation picker. Pure: no Obsidian or DOM APIs, so it runs in tests. */
import type { ItemRef } from "./citations.ts";
import { type ZoteroItem, linkText, year } from "./csl.ts";
import { type Segment, parseRichText, plainRichText } from "./richtext.ts";

export interface PickerEntry {
  ref: ItemRef;
  /** Group name, or null for the personal library */
  libraryName: string | null;
  /** Title as plain text, without Zotero's rich-text markup: what matching and highlights use */
  title: string;
  /** The title's formatted parts (italics, sub- and superscripts), whose text joins to title */
  titleSegments: Segment[];
  /** Authors · journal · year, as shown under the title */
  meta: string;
  /** Text of the citation link the picker inserts */
  linkText: string;
  /** Folded words of title, authors, editors, journal and year, padded with spaces */
  haystack: string;
  /** ISO time from Zotero, used to break ties so recently edited items come first */
  dateModified: string;
}

/** Lowercases, strips accents and turns punctuation into spaces, so "Müller-Lee" matches "muller lee". */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function tokens(query: string): string[] {
  const folded = fold(query);
  return folded ? [...new Set(folded.split(" "))] : [];
}

export function toEntry(item: Pick<ZoteroItem, "ref" | "csl">, libraryName: string | null, dateModified = ""): PickerEntry {
  const { csl } = item;
  const titleSegments = parseRichText(csl.title ?? "");
  const title = titleSegments.map((seg) => seg.text).join("") || "Untitled";
  if (!titleSegments.length) titleSegments.push({ text: title, marks: [] });
  const authors = csl.author ?? [];
  const names = authors
    .slice(0, 3)
    .map((a) => a.family ?? a.literal ?? "")
    .filter(Boolean);
  const more = authors.length > 3 ? " et al." : "";
  const container = plainRichText(csl["container-title"] ?? "");
  const meta = [names.join(", ") + more, container, year(csl)].filter(Boolean).join(" · ");
  const people = [...authors, ...(csl.editor ?? [])].map((n) => [n.family, n.given, n.literal].filter(Boolean).join(" "));
  const fields = [
    title,
    ...people,
    container,
    plainRichText(csl["container-title-short"] ?? ""),
    plainRichText(csl.journalAbbreviation ?? ""),
    year(csl),
  ];
  return {
    ref: item.ref,
    libraryName,
    title,
    titleSegments,
    meta,
    linkText: linkText(csl),
    haystack: ` ${fold(fields.join(" "))} `,
    dateModified,
  };
}

/**
 * Returns entries that contain every word of the query, in any order and any field.
 * A word that is a whole word of the item scores 2, one that starts a word scores 1, and one inside
 * a word scores 0, so "li" finds Li before "cell line". Ties go to the most recently modified item.
 */
export function search(entries: Iterable<PickerEntry>, query: string, limit = 50): PickerEntry[] {
  const words = tokens(query);
  if (!words.length) return [];
  const hits: { entry: PickerEntry; score: number }[] = [];
  outer: for (const entry of entries) {
    let score = 0;
    for (const w of words) {
      if (entry.haystack.includes(` ${w} `)) score += 2;
      else if (entry.haystack.includes(` ${w}`)) score += 1;
      else if (!entry.haystack.includes(w)) continue outer;
    }
    hits.push({ entry, score });
  }
  hits.sort(
    (a, b) =>
      b.score - a.score ||
      (a.entry.dateModified < b.entry.dateModified ? 1 : a.entry.dateModified > b.entry.dateModified ? -1 : 0),
  );
  return hits.slice(0, limit).map((h) => h.entry);
}

/** Character ranges of text that match the query's words, merged and in order, for highlighting. */
export function matchRanges(text: string, query: string): [number, number][] {
  const words = tokens(query);
  if (!words.length) return [];
  // Fold character by character, remembering where each folded character came from.
  let folded = "";
  const origin: number[] = [];
  let i = 0;
  for (const ch of text) {
    const piece = ch
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, " ");
    for (let k = 0; k < piece.length; k++) origin.push(i);
    folded += piece;
    i += ch.length;
  }
  origin.push(text.length);
  const ranges: [number, number][] = [];
  for (const w of words) {
    for (let at = folded.indexOf(w); at !== -1; at = folded.indexOf(w, at + 1)) {
      const end = at + w.length;
      // The end is just past the original character that holds the last folded one.
      const last = origin[end - 1];
      const lastLen = text.codePointAt(last)! > 0xffff ? 2 : 1;
      ranges.push([origin[at], last + lastLen]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && r[0] <= prev[1]) prev[1] = Math.max(prev[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}
