import assert from "node:assert/strict";
import { test } from "node:test";
import { thawChanges, hasFrozenCitations, linkTarget } from "../src/freeze.ts";

const link = "[Zentout, Nat Rev Mol Cell Biol, 2026](zotero://select/library/items/G7SEAI2P) [Kar-Two, EMBO J., 2024](zotero://select/library/items/J36R2XGZ)";
const enc = encodeURIComponent(link).replace(/-/g, "%2D");

test("thaw restores the original links and drops the written-out list", () => {
  const text = `A <!--zite ${enc}-->(1, 2)<!--/zite--> b.\n\n## References\n\n<!--zite-refs-->\n\n1. X\n2. Y\n\n<!--/zite-refs-->\n\n## Annexes\n`;
  assert.ok(hasFrozenCitations(text));
  let out = text;
  for (const c of thawChanges(text).sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.text + out.slice(c.to);
  assert.equal(out, `A ${link} b.\n\n## References\n\n## Annexes\n`);
  assert.ok(!hasFrozenCitations(out));
});

test("link targets keep DOIs with parentheses whole", () => {
  assert.equal(linkTarget("https://doi.org/10.1016/0092-8674(93)90500-P"), "https://doi.org/10.1016/0092-8674%2893%2990500-P");
});
