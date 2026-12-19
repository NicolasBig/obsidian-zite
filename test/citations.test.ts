import { test } from "node:test";
import assert from "node:assert/strict";
import { formatNumbers, indexCitations, parseItemUri } from "../src/citations.ts";

const A = "[Lee, Nat Commun, 2019](zotero://select/library/items/UJJS8NPL)";
const B = "[Lee, PNAS, 2016](zotero://select/library/items/L4XYR7PD)";
const G = "[Smith, Cell, 2020](zotero://select/groups/4473385/items/ABCD1234)";

test("numbers items by first appearance and reuses numbers", () => {
  const idx = indexCitations(`One ${B}. Two ${A} ${G}. Again ${B}.`);
  assert.deepEqual(
    idx.items.map((i) => i.key),
    ["L4XYR7PD", "UJJS8NPL", "ABCD1234"],
  );
  assert.equal(idx.items[2].groupId, "4473385");
  assert.equal(idx.groups.length, 3);
  assert.deepEqual(idx.groups[1].links.map((l) => l.item.key), ["UJJS8NPL", "ABCD1234"]);
  assert.equal(idx.numbers.get("user/L4XYR7PD"), 1);
});

test("links separated by text are separate citations", () => {
  const idx = indexCitations(`${A}, ${B}`);
  assert.equal(idx.groups.length, 2);
});

test("ignores links in code", () => {
  const idx = indexCitations("`" + A + "`\n\n```\n" + B + "\n```\n\n" + G);
  assert.deepEqual(idx.items.map((i) => i.key), ["ABCD1234"]);
});

test("keeps escaped brackets in link text", () => {
  const idx = indexCitations("[Lee \\[ed\\], X, 2019](zotero://select/library/items/UJJS8NPL)");
  assert.equal(idx.groups[0].links[0].text, "Lee [ed], X, 2019");
});

test("formats number groups", () => {
  assert.equal(formatNumbers([3, 1]), "1, 3");
  assert.equal(formatNumbers([1, 2, 3, 5]), "1–3, 5");
  assert.equal(formatNumbers([2, 2]), "2");
});

test("parses item URIs", () => {
  assert.deepEqual(parseItemUri("zotero://select/library/items/UJJS8NPL"), { groupId: null, key: "UJJS8NPL" });
  assert.deepEqual(parseItemUri("zotero://select/groups/12/items/ABCD1234"), { groupId: "12", key: "ABCD1234" });
  assert.equal(parseItemUri("https://example.com"), null);
});

test("link text never starts at an earlier unmatched bracket", () => {
  const text = "Values in [0, 1) were fit [Lee, 2019](zotero://select/library/items/ABCD1234).";
  const idx = indexCitations(text);
  assert.equal(idx.groups[0].links[0].text, "Lee, 2019");
  assert.equal(text.slice(idx.groups[0].from, idx.groups[0].to), "[Lee, 2019](zotero://select/library/items/ABCD1234)");
});

test("link text never spans lines", () => {
  const text = "Intro [draft\n\nLater [Lee](zotero://select/library/items/ABCD1234)";
  const idx = indexCitations(text);
  assert.equal(idx.groups[0].links[0].text, "Lee");
  assert.equal(idx.groups[0].from, text.indexOf("[Lee]"));
});

test("closing fence may be indented differently from the opening one", () => {
  const idx = indexCitations("  ```\n" + A + "\n```\n\n" + B);
  assert.deepEqual(idx.items.map((i) => i.key), ["L4XYR7PD"]);
});

test("ignores links in frontmatter and comments", () => {
  const text = `---\nsource: ${A}\n---\n%% ${A} %%\n<!-- ${G} -->\n${B}`;
  assert.deepEqual(indexCitations(text).items.map((i) => i.key), ["L4XYR7PD"]);
});

test("a multi-line code block ends at its closing fence", () => {
  const code = "```python\nimport x\n" + A + "\nfit(x)\n```\nThe method follows " + B + ".\n";
  assert.deepEqual(indexCitations(code).items.map((i) => i.key), ["L4XYR7PD"]);
});

test("an unclosed fence runs to the end of the note", () => {
  assert.deepEqual(indexCitations("```\none\ntwo " + A + "\n").items, []);
});

test("a lone backtick does not pair across paragraphs", () => {
  const text = "Press the ` key.\n\nAs shown " + A + ".\n\nUse `foo`.\n";
  assert.deepEqual(indexCitations(text).items.map((i) => i.key), ["UJJS8NPL"]);
});
