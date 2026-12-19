import { test } from "node:test";
import assert from "node:assert/strict";
import { highlightRuns, parseRichText, plainRichText } from "../src/richtext.ts";
import { linkText } from "../src/csl.ts";
import { matchRanges, search, toEntry } from "../src/search.ts";

// As Zotero stores it after a Crossref import: one tag per line, indented.
const BARNACLE =
  "An α\n                  <sub>2</sub>\n                  -macroglobulin-like protein is the cue to gregarious settlement of the barnacle\n                  <i>Balanus amphitrite</i>";

test("parses Zotero's rich-text tags into marked segments", () => {
  assert.deepEqual(parseRichText("H<sub>2</sub>O and <i>E. coli</i> in <b>bold <i>both</i></b>"), [
    { text: "H", marks: [] },
    { text: "2", marks: ["sub"] },
    { text: "O and ", marks: [] },
    { text: "E. coli", marks: ["i"] },
    { text: " in ", marks: [] },
    { text: "bold ", marks: ["b"] },
    { text: "both", marks: ["b", "i"] },
  ]);
});

test("small caps and nocase spans", () => {
  assert.deepEqual(parseRichText('<span style="font-variant:small-caps;">dna</span> of <span class="nocase">iPhone</span>'), [
    { text: "dna", marks: ["sc"] },
    { text: " of iPhone", marks: [] },
  ]);
  // A nocase span inside small caps closes only itself.
  assert.deepEqual(parseRichText('<span style="font-variant: small-caps">a <span class="nocase">B</span> c</span>'), [
    { text: "a B c", marks: ["sc"] },
  ]);
});

test("drops layout whitespace next to sub and superscripts, and collapses the rest", () => {
  assert.equal(
    plainRichText(BARNACLE),
    "An α2-macroglobulin-like protein is the cue to gregarious settlement of the barnacle Balanus amphitrite",
  );
  assert.equal(plainRichText("  a \t b  "), "a b");
  // Layout next to a tag never glues words together.
  const lay = (s: string) => s.replace(/\|/g, "\n                  ");
  assert.equal(plainRichText(lay("Elevated CO|<sub>2</sub>|alters growth")), "Elevated CO2 alters growth");
  // Superscripts are ambiguous (Ca²⁺ vs ¹³C), so they keep a space rather than risk gluing words.
  assert.equal(plainRichText(lay("Tracing By|<sup>13</sup>|C NMR")), "Tracing By 13 C NMR");
  assert.equal(plainRichText(lay("Ca|<sup>2+</sup>|-dependent")), "Ca 2+-dependent");
  assert.deepEqual(parseRichText(lay("Constants <i>K</i>|<sub>d</sub>| of")), [
    { text: "Constants ", marks: [] },
    { text: "K", marks: ["i"] },
    { text: "d", marks: ["sub"] },
    { text: " of", marks: [] },
  ]);
  assert.equal(plainRichText(lay("Effects of H|<sub>2</sub>|<i>in vivo</i>")), "Effects of H2 in vivo");
  assert.equal(plainRichText(lay("Elevated CO|<sub>2</sub>|(700 ppm)")), "Elevated CO2 (700 ppm)");
  assert.equal(plainRichText(lay("Growth of <i>E. coli</i>|<sup>13</sup>|C labelling")), "Growth of E. coli 13 C labelling");
  assert.equal(plainRichText(lay("the|<i>E. coli</i>|genome")), "the E. coli genome");
  // Spaces on one line are the author's, and stay.
  assert.equal(plainRichText("Ca <sup>2+</sup> signals"), "Ca 2+ signals");
});

test("anything but Zotero's tags stays literal text; nothing runs as markup", () => {
  assert.deepEqual(parseRichText('<script>alert(1)</script> <a href="z">link</a>'), [
    { text: '<script>alert(1)</script> <a href="z">link</a>', marks: [] },
  ]);
  assert.equal(plainRichText("Role of <T> cells"), "Role of <T> cells");
  assert.equal(plainRichText("Typing Optional<T> and List<String> in <i>Java</i>"), "Typing Optional<T> and List<String> in Java");
  // Tags without a partner are literal, and don't format the rest of the title.
  assert.equal(plainRichText("Effects of <b> quark tagging"), "Effects of <b> quark tagging");
  assert.deepEqual(parseRichText("stray</i> close"), [{ text: "stray</i> close", marks: [] }]);
  assert.deepEqual(parseRichText("<i>a <b>b</i> c"), [
    { text: "a <b>b", marks: ["i"] },
    { text: " c", marks: [] },
  ]);
});

test("text that only looks like a tag stays", () => {
  assert.equal(plainRichText("p < 0.05 when a<b and c>d"), "p < 0.05 when a<b and c>d");
  assert.equal(plainRichText("x <> y"), "x <> y");
});

test("highlight runs split across formatted parts", () => {
  const segs = parseRichText("An α<sub>2</sub>-macro <i>Balanus amphitrite</i>");
  // "α2" spans plain text and a subscript.
  const runs = highlightRuns(segs, [[3, 5], [21, 23]]);
  assert.deepEqual(runs, [
    { text: "An ", marks: [], highlight: false },
    { text: "α", marks: [], highlight: true },
    { text: "2", marks: ["sub"], highlight: true },
    { text: "-macro ", marks: [], highlight: false },
    { text: "Balanus a", marks: ["i"], highlight: false },
    { text: "mp", marks: ["i"], highlight: true },
    { text: "hitrite", marks: ["i"], highlight: false },
  ]);
  assert.equal(runs.map((r) => r.text).join(""), plainRichText("An α<sub>2</sub>-macro <i>Balanus amphitrite</i>"));
});

function entryFor(csl: Record<string, unknown>) {
  return toEntry(
    { ref: { groupId: null, key: "AAAAAAAA" }, libraryPath: "users/1", csl: { id: "A", ...csl }, bibHtml: "", itemType: "journalArticle" },
    null,
  );
}

test("picker entries match and highlight the tag-free title", () => {
  const e = entryFor({ title: BARNACLE, author: [{ family: "Dreanno" }], "container-title": "<i>PNAS</i>" });
  assert.equal(e.title.includes("<"), false);
  assert.equal(e.meta, "Dreanno · PNAS");
  assert.equal(e.titleSegments.map((s) => s.text).join(""), e.title);
  // Tag names are not searchable words.
  assert.equal(search([e], "sub").length, 0);
  assert.equal(search([e], "α2 macroglobulin").length, 1);
  // "hi" lands in amphitrite, not in a tag.
  const [[a, b]] = matchRanges(e.title, "hi");
  assert.equal(e.title.slice(a, b), "hi");
  assert.equal(e.title.slice(a - 3, b), "amphi");
});

test("an empty or tag-only title reads Untitled", () => {
  assert.equal(entryFor({}).title, "Untitled");
  assert.deepEqual(entryFor({ title: "<i></i>" }).titleSegments, [{ text: "Untitled", marks: [] }]);
});

test("inserted link text never holds tags, but keeps literal angle brackets", () => {
  assert.equal(linkText({ id: "x", title: "Role of <T> cells" }), "Role of <T> cells");
  assert.equal(linkText({ id: "x", title: "<i>Balanus</i> settlement" }), "Balanus settlement");
  assert.equal(
    linkText({ id: "x", author: [{ family: "Lee" }], "container-title": "<i>Nature</i>", issued: { "date-parts": [[2019]] } }),
    "Lee, Nature, 2019",
  );
});
