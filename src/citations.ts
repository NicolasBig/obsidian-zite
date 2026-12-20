export interface ItemRef {
  /** null for the personal library */
  groupId: string | null;
  key: string;
}

export interface CitationLink {
  item: ItemRef;
  /** Key of the Zotero annotation (a PDF highlight or image) the link points into, if any */
  annotation?: string;
  text: string;
  from: number;
  to: number;
}

export interface CitationGroup {
  links: CitationLink[];
  from: number;
  to: number;
}

/**
 * A citation link. The path names the cited item (the paper), so numbering, the bibliography and
 * exports never need the annotation. An annotation citation adds ?annotation=KEY, which Zotero's
 * zotero://select handler ignores, so the link still opens the paper without Zite.
 */
const LINK_RE =
  /\[((?:\\[^\n]|[^[\]\\\n])*)\]\((zotero:\/\/select\/(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8})(?:\?annotation=([A-Z0-9]{8}))?)\)/g;

export function itemUri(item: ItemRef, annotation?: string): string {
  const base = item.groupId
    ? `zotero://select/groups/${item.groupId}/items/${item.key}`
    : `zotero://select/library/items/${item.key}`;
  return annotation ? `${base}?annotation=${annotation}` : base;
}

/** Opens the annotation's file in Zotero's reader, scrolled to the annotation. */
export function annotationOpenUri(groupId: string | null, attachmentKey: string, annotation: string): string {
  const library = groupId ? `groups/${groupId}` : "library";
  return `zotero://open-pdf/${library}/items/${attachmentKey}?annotation=${annotation}`;
}

export function itemId(item: ItemRef): string {
  return `${item.groupId ?? "user"}/${item.key}`;
}

export function parseItemUri(uri: string): ItemRef | null {
  return parseCitationUri(uri)?.item ?? null;
}

/** The cited item and, for an annotation citation, the annotation key. */
export function parseCitationUri(uri: string): { item: ItemRef; annotation?: string } | null {
  const m = /^zotero:\/\/select\/(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8})(?:\?annotation=([A-Z0-9]{8}))?$/.exec(uri);
  if (!m) return null;
  const item = { groupId: m[1] ?? null, key: m[2] };
  return m[3] ? { item, annotation: m[3] } : { item };
}

export function unescapeLinkText(text: string): string {
  return text.replace(/\\([[\]\\])/g, "$1");
}

export function escapeLinkText(text: string): string {
  return text.replace(/([[\]\\])/g, "\\$1");
}

export function findCitationLinks(text: string): CitationLink[] {
  const links: CitationLink[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const linkText = unescapeLinkText(m[1]);
    links.push({
      item: { groupId: m[3] ?? null, key: m[4] },
      ...(m[5] ? { annotation: m[5] } : {}),
      text: linkText,
      from: m.index,
      to: m.index + m[0].length,
    });
  }
  return links;
}

/** Links separated only by spaces or tabs belong to one citation. */
export function groupCitationLinks(links: CitationLink[], text: string): CitationGroup[] {
  const groups: CitationGroup[] = [];
  let current: CitationGroup | null = null;
  for (const link of links) {
    if (current && /^[ \t]*$/.test(text.slice(current.to, link.from))) {
      current.links.push(link);
      current.to = link.to;
    } else {
      current = { links: [link], from: link.from, to: link.to };
      groups.push(current);
    }
  }
  return groups;
}

/**
 * Ranges that never hold citations: frontmatter, fenced and inline code, and Obsidian (%% %%) and
 * HTML comments. Export strips the same frontmatter, so numbering matches the views.
 */
export function excludedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  const inside = (pos: number) => ranges.some(([a, b]) => pos >= a && pos < b);
  const front = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/.exec(text);
  if (front) ranges.push([0, front[0].length]);
  // CommonMark lets the closing fence be indented 0–3 spaces, whatever the opening indent was.
  // An unclosed fence runs to the end of the note; `$` would end it at the next line under the m flag.
  const fence = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\n|$)|(?![\s\S]))/gm;
  for (const m of text.matchAll(fence)) if (!inside(m.index)) ranges.push([m.index, m.index + m[0].length]);
  const other = /(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\1(?!`)|%%[\s\S]*?(?:%%|$)|<!--[\s\S]*?(?:-->|$)/g;
  // Inline code cannot cross a blank line, so a lone backtick stays literal.
  for (const m of text.matchAll(other)) {
    if (!inside(m.index)) ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

export interface CitationIndex {
  groups: CitationGroup[];
  /** Item id (see itemId) to citation number, in order of first appearance */
  numbers: Map<string, number>;
  /** Items in citation-number order */
  items: ItemRef[];
}

export function indexCitations(text: string): CitationIndex {
  const excluded = excludedRanges(text);
  const links = findCitationLinks(text).filter(
    (l) => !excluded.some(([a, b]) => l.from >= a && l.from < b),
  );
  const groups = groupCitationLinks(links, text);
  const numbers = new Map<string, number>();
  const items: ItemRef[] = [];
  for (const link of links) {
    const id = itemId(link.item);
    if (!numbers.has(id)) {
      numbers.set(id, items.length + 1);
      items.push(link.item);
    }
  }
  return { groups, numbers, items };
}

/**
 * The citation link at a text offset, ends included so a cursor just after a citation counts. Where
 * two links touch, the one starting at the offset wins.
 */
export function citationLinkAt(index: CitationIndex, offset: number): CitationLink | null {
  let touching: CitationLink | null = null;
  for (const group of index.groups) {
    if (offset < group.from || offset > group.to) continue;
    for (const link of group.links) {
      if (offset >= link.from && offset < link.to) return link;
      if (offset === link.to) touching = link;
    }
  }
  return touching;
}

/** Formats numbers as "1", "1, 3" or "1–3" (runs of three or more collapse). */
export function formatNumbers(nums: number[]): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const out: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    if (j - i >= 2) out.push(`${sorted[i]}–${sorted[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(sorted[k]));
    i = j + 1;
  }
  return out.join(", ");
}

/**
 * The 0-based number of the last line with any text, or -1 for a blank note. Reading view puts
 * the bibliography in the section that ends there, so when this changes another section holds it.
 */
export function lastContentLine(text: string): number {
  const trimmed = text.trimEnd();
  return trimmed ? trimmed.split("\n").length - 1 : -1;
}

/**
 * The 0-based line of the last Markdown heading that reads `heading` (case ignored), outside code
 * fences, or -1. When the note has one, the bibliography goes right under it.
 */
export function bibliographyHeadingLine(text: string, heading: string): number {
  const want = heading.trim().toLowerCase();
  if (!want) return -1;
  let found = -1;
  let fence = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*(?:```|~~~)/.test(line)) fence = !fence;
    else if (!fence && /^#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line)?.[1].toLowerCase() === want) found = i;
  });
  return found;
}
