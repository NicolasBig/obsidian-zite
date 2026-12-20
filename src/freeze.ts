import { type CitationIndex, bibliographyHeadingLine, indexCitations, itemId } from "./citations.ts";
import type { ItemCache } from "./cache.ts";
import { articleLink } from "./csl.ts";
import { type CitationFormat, type StyleCitation, bibliographyMarker, displayCitation } from "./display.ts";

/**
 * Turns a note's citations into plain text that any export (PDF, Pandoc, another app) shows as
 * is, and back. Each citation becomes its number, followed by an HTML comment that keeps the
 * original links; the References list is written out as Markdown between two comments. HTML
 * comments are hidden in Obsidian's reading view and PDF export, and Pandoc drops them.
 */
const OPEN = "<!--zite ";
const CLOSE = "<!--/zite-->";
const REFS_OPEN = "<!--zite-refs-->";
const REFS_CLOSE = "<!--/zite-refs-->";

/** encodeURIComponent leaves "-", and "--" may not appear inside an HTML comment. */
const encode = (s: string) => encodeURIComponent(s).replace(/-/g, "%2D");

/** A URL as a Markdown link target: parentheses and spaces would end it early. */
const TARGET_ESCAPES: Record<string, string> = { " ": "%20", "(": "%28", ")": "%29" };
export const linkTarget = (url: string) => url.replace(/[ ()]/g, (c) => TARGET_ESCAPES[c]);

export interface TextChange {
  from: number;
  to: number;
  text: string;
}

export function hasFrozenCitations(text: string): boolean {
  return text.includes(OPEN) || text.includes(REFS_OPEN);
}

/** A formatted bibliography entry (Zotero's HTML) as Markdown: italics, bold, sub- and superscript. */
export function bibMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/([\\*_[\]`<>])/g, "\\$1");
    const inner = Array.from(node.childNodes).map(walk).join("");
    const tag = node.nodeName.toLowerCase();
    if (tag === "i" || tag === "em") return inner.trim() ? `*${inner}*` : inner;
    if (tag === "b" || tag === "strong") return inner.trim() ? `**${inner}**` : inner;
    if (tag === "sup" || tag === "sub") return `<${tag}>${inner}</${tag}>`;
    return inner;
  };
  return walk(doc.body).replace(/\s+/g, " ").trim();
}

/** The changes that freeze every citation of `text` and write out its References list. */
export function freezeChanges(text: string, cache: ItemCache, format: CitationFormat, heading: string): TextChange[] {
  const index: CitationIndex = indexCitations(text);
  if (!index.items.length) return [];
  const styled = index.items.map((r) => cache.get(r)?.citation).filter((c): c is StyleCitation => c !== undefined);
  const changes: TextChange[] = index.groups.map((group) => {
    const refs = group.links.map((l) => l.item);
    // ponytail: pages of highlight citations are left out; add them here if the frozen text must show them.
    const shown = displayCitation(
      format,
      refs.map((r) => index.numbers.get(itemId(r)) ?? 0),
      refs.map((r) => cache.get(r)?.citation),
      group.links.map((l) => l.text),
      styled[0],
    );
    const label = shown.superscript ? `<sup>${shown.text}</sup>` : shown.text;
    return { from: group.from, to: group.to, text: `${OPEN}${encode(text.slice(group.from, group.to))}-->${label}${CLOSE}` };
  });

  const marker = bibliographyMarker(format, styled);
  const entries = index.items.map((ref, i) => {
    const item = cache.get(ref);
    const body = item?.bibHtml ? bibMarkdown(item.bibHtml) : (index.groups.flatMap((g) => g.links).find((l) => itemId(l.item) === itemId(ref))?.text ?? ref.key);
    // The same Article link as the drawn list, written out so it works without Zite or Zotero.
    const article = item ? articleLink(item.csl) : null;
    const line = article ? `${body} [Article](${linkTarget(article.href)})` : body;
    return marker ? `${i + 1}. ${line}` : line;
  });
  if (!marker) entries.sort((a, b) => a.localeCompare(b));
  const list = `${REFS_OPEN}\n\n${entries.join(marker ? "\n" : "\n\n")}\n\n${REFS_CLOSE}`;
  const own = bibliographyHeadingLine(text, heading);
  if (own >= 0) {
    const lines = text.split("\n");
    const end = lines.slice(0, own + 1).join("\n").length;
    changes.push({ from: end, to: end, text: `\n\n${list}` });
  } else {
    const end = text.length;
    const gap = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    changes.push({ from: end, to: end, text: `${gap}${heading ? `## ${heading}\n\n` : ""}${list}\n` });
  }
  return changes;
}

/** The changes that bring frozen citations back as links and remove the written-out list. */
export function thawChanges(text: string): TextChange[] {
  const changes: TextChange[] = [];
  const cite = /<!--zite ([^-]*)-->[\s\S]*?<!--\/zite-->/g;
  for (const m of text.matchAll(cite)) {
    changes.push({ from: m.index, to: m.index + m[0].length, text: decodeURIComponent(m[1]) });
  }
  // The list and the blank lines Freeze put before it.
  const refs = /\n*<!--zite-refs-->[\s\S]*?<!--\/zite-refs-->/g;
  for (const m of text.matchAll(refs)) changes.push({ from: m.index, to: m.index + m[0].length, text: "" });
  return changes;
}
