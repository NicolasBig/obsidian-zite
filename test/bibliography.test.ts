import assert from "node:assert/strict";
import { test } from "node:test";
import { bibliographyHeadingLine } from "../src/citations.ts";

test("finds the note's own References heading, last one, outside code", () => {
  const text = "# Title\n\n## references\n\n```\n## References\n```\nText\n### References ##\n";
  assert.equal(bibliographyHeadingLine(text, "References"), 8);
  assert.equal(bibliographyHeadingLine("Text\nReferences\n", "References"), -1);
  assert.equal(bibliographyHeadingLine("## References\n", ""), -1);
});
