/**
 * Zotero's rich-text markup in titles: <i>, <b>, <sub>, <sup>, <span style="font-variant:small-caps;">
 * and <span class="nocase">. Pure: parses to plain segments, so callers build DOM nodes from them
 * and never pass a title to innerHTML. Anything else in angle brackets is kept as literal text.
 */

export type Mark = "i" | "b" | "sub" | "sup" | "sc";

export interface Segment {
  text: string;
  /** Formatting that applies to the text, outermost first */
  marks: Mark[];
}

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s[^<>]*)?)\/?>/g;

/** What an opening tag turns on: a mark, null for a tag that formats nothing (nocase, unknown spans). */
function markOf(name: string, attrs: string): Mark | null {
  switch (name) {
    case "i":
    case "em":
      return "i";
    case "b":
    case "strong":
      return "b";
    case "sub":
      return "sub";
    case "sup":
      return "sup";
    case "span":
      return /font-variant\s*:\s*small-caps/i.test(attrs) ? "sc" : null;
    default:
      return null;
  }
}

const PAIRED = new Set(["i", "em", "b", "strong", "sub", "sup", "span"]);

/**
 * Whitespace that holds a line break and touches <sub> or <sup> is layout from the source: Crossref
 * titles arrive indented, one tag per line. It is dropped just inside the tag, after the closing tag
 * before joining punctuation ("α₂-macroglobulin"), and before a <sub> that follows a character or a
 * closing tag, since a subscript belongs to what precedes it ("α₂", "CO₂", "<i>K</i><sub>d</sub>").
 * Everywhere else it becomes one space, so a superscript may get a stray space ("Ca ²⁺") but words
 * are only joined to a subscript that directly follows them.
 */
const LAYOUT = String.raw`[ \t\r]*\n\s*`;

function tidy(raw: string): string {
  return raw
    .replace(new RegExp(`(<su[bp]\\b[^<>]*>)${LAYOUT}`, "gi"), "$1")
    .replace(new RegExp(`${LAYOUT}(</su[bp]>)`, "gi"), "$1")
    .replace(new RegExp(`(?<=[^\\s>]|</(?:i|b|em|strong|span)>)${LAYOUT}(?=<sub\\b)`, "gi"), "")
    .replace(new RegExp(`(</su[bp]>)${LAYOUT}(?=[-–—,.;:!?)\\]])`, "gi"), "$1");
}

export function parseRichText(raw: string): Segment[] {
  const src = tidy(raw);
  const segments: Segment[] = [];
  // Open paired tags, innermost last, each with the mark it added (null if none).
  const stack: { name: string; mark: Mark | null }[] = [];
  const push = (text: string) => {
    if (!text) return;
    const marks = stack.map((s) => s.mark).filter((m): m is Mark => m !== null);
    const uniq = [...new Set(marks)];
    const prev = segments[segments.length - 1];
    if (prev && prev.marks.join() === uniq.join()) prev.text += text;
    else segments.push({ text, marks: uniq });
  };
  // Only Zotero's own tags are markup; "Optional<T>" or "Role of <T> cells" stay text. <i>, <b>,
  // <sub> and <sup> never carry attributes, so "a<b and c>d" stays text too.
  const tags = [...src.matchAll(TAG_RE)]
    .map((m) => {
      const [whole, close, rawName, attrs] = m;
      const name = rawName.toLowerCase();
      if (!PAIRED.has(name) || (name !== "span" && attrs.trim()) || whole.endsWith("/>")) return null;
      const normal = name === "em" ? "i" : name === "strong" ? "b" : name;
      return { at: m.index!, end: m.index! + whole.length, close: !!close, name: normal, raw: name, attrs };
    })
    .filter((t) => t !== null);
  // A tag is markup only with its partner: a stray "<b>" or "</i>" is literal text.
  const paired = new Set<number>();
  const open: number[] = [];
  tags.forEach((t, k) => {
    if (!t.close) return void open.push(k);
    for (let j = open.length - 1; j >= 0; j--) {
      if (tags[open[j]].name === t.name) {
        paired.add(open[j]).add(k);
        open.length = j;
        return;
      }
    }
  });
  let at = 0;
  tags.forEach((t, k) => {
    if (!paired.has(k)) return;
    push(src.slice(at, t.at));
    at = t.end;
    if (t.close) stack.pop();
    else stack.push({ name: t.name, mark: markOf(t.raw, t.attrs) });
  });
  push(src.slice(at));
  // Collapse whitespace across segment boundaries, then drop the ends.
  let prevSpace = true;
  for (const s of segments) {
    s.text = s.text.replace(/\s+/g, " ");
    if (prevSpace) s.text = s.text.replace(/^ /, "");
    if (s.text) prevSpace = s.text.endsWith(" ");
  }
  const kept = segments.filter((s) => s.text);
  if (kept.length) {
    const last = kept[kept.length - 1];
    last.text = last.text.replace(/ $/, "");
    if (!last.text) kept.pop();
  }
  return kept;
}

/** The title as plain text, with markup removed: what search, highlights and link text use. */
export function plainRichText(raw: string): string {
  return parseRichText(raw)
    .map((s) => s.text)
    .join("");
}

export interface Run extends Segment {
  highlight: boolean;
}

/**
 * Splits segments at highlight ranges, which are offsets into the plain text, so a match can span
 * formatted parts and each piece keeps its own formatting.
 */
export function highlightRuns(segments: Segment[], ranges: [number, number][]): Run[] {
  const runs: Run[] = [];
  let offset = 0;
  for (const seg of segments) {
    const start = offset;
    const end = offset + seg.text.length;
    const cuts = new Set([start, end]);
    for (const [a, b] of ranges) {
      if (a > start && a < end) cuts.add(a);
      if (b > start && b < end) cuts.add(b);
    }
    const points = [...cuts].sort((x, y) => x - y);
    for (let k = 0; k + 1 < points.length; k++) {
      const [a, b] = [points[k], points[k + 1]];
      runs.push({
        text: seg.text.slice(a - start, b - start),
        marks: seg.marks,
        highlight: ranges.some(([ra, rb]) => ra <= a && b <= rb),
      });
    }
    offset = end;
  }
  return runs;
}
