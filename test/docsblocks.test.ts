import { test } from "node:test";
import assert from "node:assert/strict";
import { type DomNode, noteBlocks } from "../src/docsblocks.ts";

/** A tiny DOM: el("p", {href}, ...children) and plain strings for text. */
function el(name: string, attrs: Record<string, string> | null, ...kids: (DomNode | string)[]): DomNode {
  const childNodes = kids.map((k) =>
    typeof k === "string" ? { nodeType: 3, nodeName: "#text", textContent: k, childNodes: [] } : k,
  );
  const textContent = childNodes.map((c) => c.textContent).join("");
  return { nodeType: 1, nodeName: name.toUpperCase(), textContent, childNodes, getAttribute: (n) => attrs?.[n] ?? null };
}

/** A block's list without the shared per-level kinds, for comparing. */
const listOf = (b: { list?: { kinds?: unknown } }) => {
  if (!b.list) return undefined;
  const { kinds: _, ...rest } = b.list;
  return rest;
};

const cite = { label: "(Lee, 2019)", code: "ITEM CSL_CITATION {}" };

test("blocks keep headings, inline formatting, links and citations", () => {
  const root = el(
    "div", null,
    el("h2", null, "  Results "),
    el("p", null, "Peptides ", el("strong", null, "form"), " ", el("em", null, "fibrils"), " SIMPLEZOTEROCITE0X.\n  Then ",
      el("code", null, "x()"), " and ", el("a", { href: "https://example.org" }, "a site"), " and ",
      el("a", { href: "Note.md" }, "a note"), el("br", null), " next line "),
  );
  assert.deepEqual(noteBlocks(root, [cite]), [
    { runs: [{ text: "Results" }], heading: 2 },
    {
      runs: [
        { text: "Peptides " }, { text: "form", bold: true }, { text: " " }, { text: "fibrils", italic: true },
        { text: " " }, cite, { text: ". Then " }, { text: "x()", mono: true }, { text: " and " },
        { text: "a site", link: "https://example.org" }, { text: " and a note\u000bnext line" },
      ],
    },
  ]);
});

test("nested lists continue their top list one level down; each top list is its own group", () => {
  const root = el(
    "div", null,
    el("ul", null, "\n", el("li", null, "one", el("ul", null, el("li", null, "inner"))), el("li", null, el("p", null, "two"))),
    el("ol", null, el("li", null, "first")),
    el("blockquote", null, el("p", null, "quoted")),
    el("pre", null, el("code", null, "a  b\n\nc\n")),
  );
  const blocks = noteBlocks(root, []);
  assert.deepEqual(blocks.map((b) => [b.runs.map((r) => (r as { text: string }).text).join(""), listOf(b), b.quote]), [
    ["one", { group: 0, ordered: false, nest: 0 }, undefined],
    ["inner", { group: 0, ordered: false, nest: 1 }, undefined],
    ["two", { group: 0, ordered: false, nest: 0 }, undefined],
    ["first", { group: 1, ordered: true, nest: 0 }, undefined],
    ["quoted", undefined, true],
    ["a  b", undefined, undefined],
    ["", undefined, undefined],
    ["c", undefined, undefined],
  ]);
  assert.equal((blocks[5].runs[0] as { mono: boolean }).mono, true);
});

test("buttons, inputs and empty blocks leave nothing behind", () => {
  const root = el("div", null, el("p", null, " "), el("li", null, el("input", null), "task"), el("button", null, "Copy"));
  const blocks = noteBlocks(root, []);
  assert.deepEqual(blocks.map((b) => [b.runs, listOf(b)]), [[[{ text: "task" }], { group: 0, ordered: false, nest: 0 }]]);
});

test("a list item's later paragraphs are indented under it, not new items", () => {
  const root = el(
    "ol", null,
    el("li", null, el("p", null, "First item"), el("p", null, "More about it"), el("pre", null, "x = 1\n")),
    el("li", null, el("p", null, "Second")),
  );
  const blocks = noteBlocks(root, []);
  assert.deepEqual(
    blocks.map((b) => [b.list?.nest, b.indent, b.codeLine]),
    [[0, undefined, undefined], [undefined, 1, undefined], [undefined, 1, true], [0, undefined, undefined]],
  );
});

test("an ordered list's start attribute carries over", () => {
  const blocks = noteBlocks(el("ol", { start: "3" }, el("li", null, "c")), []);
  assert.deepEqual(listOf(blocks[0]), { group: 0, ordered: true, nest: 0, start: 3 });
});

test("a nested list of the other kind starts its own Docs list; deeper lists follow their parent", () => {
  // - a > 1. x ; - b > - y > 1. q1, 2. ... ; - c > 1. z
  const root = el(
    "ul", null,
    el("li", null, "a", el("ol", null, el("li", null, "x"))),
    el("li", null, "b", el("ul", null, el("li", null, "y", el("ol", null, el("li", null, "q"))))),
    el("li", null, "c", el("ol", null, el("li", null, "z"))),
  );
  const blocks = noteBlocks(root, []);
  const groups = Object.fromEntries(blocks.map((b) => [(b.runs[0] as { text: string }).text, b.list!.group]));
  assert.deepEqual(groups, { a: 0, x: 0, b: 0, y: 1, q: 1, c: 0, z: 0 });
  const y = blocks.find((b) => (b.runs[0] as { text: string }).text === "y")!;
  assert.deepEqual(y.list!.kinds, [false, false, true]);
  assert.equal(y.list!.top, 0);
});
