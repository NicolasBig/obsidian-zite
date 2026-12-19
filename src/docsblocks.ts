import { TOKEN_RE } from "./transfer.ts";
import type { ClipBlock, ClipCitation, ClipInline, ClipList, ClipRun } from "./docsclip.ts";

/** The parts of a DOM node the walker reads, so tests can pass plain objects. */
export interface DomNode {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
  getAttribute?(name: string): string | null;
}

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const SOFT_BREAK = "\u000b";

/** Elements that start and end a paragraph. */
const BLOCK = new Set([
  "P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "UL", "OL", "BLOCKQUOTE", "PRE", "TABLE", "THEAD",
  "TBODY", "TR", "TD", "TH", "SECTION", "ARTICLE", "HR", "DL", "DT", "DD", "FIGURE", "FIGCAPTION", "DETAILS", "SUMMARY",
]);
const SKIP = new Set(["BUTTON", "INPUT", "SVG", "svg", "STYLE", "SCRIPT", "IMG", "TEMPLATE"]);

interface Format {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  mono?: boolean;
  link?: string;
}

interface Context {
  heading?: number;
  list?: ClipList;
  quote?: boolean;
  /** The list item being read; only its first paragraph is the item, later ones are indented */
  item?: { started: boolean };
}

/**
 * Turns a rendered note into Docs paragraphs: headings, list items (nested), quotes and code
 * lines, each with runs of formatted text and the citations that tokens stand for.
 */
export function noteBlocks(root: DomNode, citations: (ClipCitation | undefined)[]): ClipBlock[] {
  const out: ClipBlock[] = [];
  let runs: ClipInline[] = [];
  let groups = 0;

  const flush = (ctx: Context) => {
    const cleaned = tidy(runs);
    runs = [];
    if (!cleaned.length) return;
    const block: ClipBlock = { runs: cleaned };
    if (ctx.heading) block.heading = ctx.heading;
    if (ctx.list && ctx.item?.started) block.indent = ctx.list.nest + 1;
    else if (ctx.list) block.list = ctx.list;
    if (ctx.item) ctx.item.started = true;
    if (ctx.quote) block.quote = true;
    out.push(block);
  };

  const pushText = (text: string, format: Format) => {
    let last = 0;
    for (const m of text.matchAll(TOKEN_RE)) {
      if (m.index > last) runs.push({ text: text.slice(last, m.index), ...format });
      const c = citations[Number(m[1])];
      if (c) runs.push(c);
      last = m.index + m[0].length;
    }
    if (last < text.length) runs.push({ text: text.slice(last), ...format });
  };

  const inline = (node: DomNode, format: Format, ctx: Context): void => {
    if (node.nodeType === TEXT_NODE) {
      pushText((node.textContent ?? "").replace(/\s+/g, " "), format);
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const tag = node.nodeName.toUpperCase();
    if (SKIP.has(node.nodeName) || SKIP.has(tag)) return;
    if (BLOCK.has(tag)) {
      block(node, ctx);
      return;
    }
    if (tag === "BR") {
      runs.push({ text: SOFT_BREAK, ...format });
      return;
    }
    const f = { ...format };
    if (tag === "STRONG" || tag === "B") f.bold = true;
    else if (tag === "EM" || tag === "I") f.italic = true;
    else if (tag === "DEL" || tag === "S" || tag === "STRIKE") f.strike = true;
    else if (tag === "CODE" || tag === "KBD" || tag === "SAMP") f.mono = true;
    else if (tag === "A") {
      const href = node.getAttribute?.("href") ?? "";
      if (/^https?:\/\//i.test(href)) f.link = href;
    }
    children(node, f, ctx);
  };

  const children = (node: DomNode, format: Format, ctx: Context) => {
    for (let i = 0; i < node.childNodes.length; i++) inline(node.childNodes[i], format, ctx);
  };

  const block = (node: DomNode, outer: Context): void => {
    const tag = node.nodeName.toUpperCase();
    flush(outer);
    if (tag === "HR") return;
    if (tag === "PRE") {
      for (const line of (node.textContent ?? "").replace(/\n$/, "").split("\n")) {
        const b: ClipBlock = { runs: line ? [{ text: line, mono: true }] : [], codeLine: true };
        if (outer.quote) b.quote = true;
        if (outer.list) b.indent = outer.list.nest + 1;
        out.push(b);
      }
      if (outer.item) outer.item.started = true;
      return;
    }
    const ctx: Context = { ...outer };
    if (/^H[1-6]$/.test(tag)) ctx.heading = Number(tag[1]);
    else if (tag === "BLOCKQUOTE") ctx.quote = true;
    else if (tag === "UL" || tag === "OL") {
      // A nested list continues its parent's Docs list one level deeper. A Docs list sets one
      // kind (bullets or numbers) per level, so a nested list of the other kind than that level
      // already has starts a Docs list of its own, keeping its ancestors' kinds above it.
      const nest = outer.list ? outer.list.nest + 1 : 0;
      const ordered = tag === "OL";
      const parent = outer.list;
      if (parent && (parent.kinds![Math.min(nest, 8)] ?? ordered) === ordered) {
        parent.kinds![Math.min(nest, 8)] = ordered;
        ctx.list = { group: parent.group, ordered, nest, kinds: parent.kinds };
        if (parent.top !== undefined) ctx.list.top = parent.top;
      } else {
        const kinds = parent ? parent.kinds!.slice(0, Math.min(nest, 8)) : [];
        kinds[Math.min(nest, 8)] = ordered;
        ctx.list = { group: groups++, ordered, nest, kinds };
        if (parent) ctx.list.top = parent.top ?? parent.group;
      }
      const start = Number(node.getAttribute?.("start") ?? 1);
      if (!outer.list && tag === "OL" && Number.isInteger(start) && start > 1) ctx.list.start = start;
      ctx.item = undefined;
      // Text directly in the list (not in an item) isn't a list item.
      for (let i = 0; i < node.childNodes.length; i++) {
        const child = node.childNodes[i];
        if (child.nodeType === ELEMENT_NODE) inline(child, {}, ctx);
      }
      flush(ctx);
      return;
    }
    if (tag === "LI") {
      if (!outer.list) ctx.list = { group: groups++, ordered: false, nest: 0, kinds: [false] };
      ctx.item = { started: false };
    }
    children(node, {}, ctx);
    flush(ctx);
  };

  block(root, {});
  return out;
}

/** Runs here are never bare strings; citations are the only inlines with a label. */
const isRun = (r: ClipInline): r is ClipRun => typeof r !== "string" && !("label" in r);

const same = (a: ClipRun, b: ClipRun) =>
  !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.strike === !!b.strike && !!a.mono === !!b.mono && a.link === b.link;

/** Merges runs with the same format and trims spaces as a browser would. */
function tidy(input: ClipInline[]): ClipInline[] {
  const out: ClipInline[] = [];
  let prevEndsSpace = true; // drops leading spaces
  for (const r of input) {
    if (!isRun(r)) {
      out.push(r);
      prevEndsSpace = false;
      continue;
    }
    let text = r.text;
    if (prevEndsSpace || text.startsWith(SOFT_BREAK)) text = text.replace(/^ +/, "");
    text = text.replace(/ *\u000b */g, SOFT_BREAK);
    if (text.startsWith(SOFT_BREAK)) {
      const prev = out[out.length - 1];
      if (prev && isRun(prev)) prev.text = prev.text.replace(/ +$/, "");
    }
    if (!text) continue;
    prevEndsSpace = text.endsWith(" ") || text.endsWith(SOFT_BREAK);
    const prev = out[out.length - 1];
    if (prev && isRun(prev) && same(prev, r)) prev.text += text;
    else out.push({ ...r, text });
  }
  // Trailing spaces and breaks
  while (out.length) {
    const last = out[out.length - 1];
    if (!isRun(last)) break;
    last.text = last.text.replace(/[ \u000b]+$/, "");
    if (last.text) break;
    out.pop();
  }
  // Leading breaks
  while (out.length) {
    const first = out[0];
    if (!isRun(first)) break;
    first.text = first.text.replace(/^[ \u000b]+/, "");
    if (first.text) break;
    out.shift();
  }
  return out;
}
