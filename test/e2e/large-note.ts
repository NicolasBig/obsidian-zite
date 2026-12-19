import { GENERATED_COUNT } from "./fixtures.ts";

/** Keys of the fixture library's generated items, as fixtures.ts makes them. */
export function generatedKey(n: number): string {
  if (n >= GENERATED_COUNT) throw new Error(`Only ${GENERATED_COUNT} generated items`);
  return `GEN${n.toString(36).toUpperCase().padStart(5, "0")}`;
}

/**
 * A long draft: `paragraphs` paragraphs, each citing two items, one of them a group of two, drawn
 * from `distinct` items so that most are cited more than once.
 */
export function largeNote(paragraphs: number, distinct: number): string {
  const link = (n: number) => `[Synthetic ${n}](zotero://select/library/items/${generatedKey(n)})`;
  const lines = ["# A long draft", ""];
  for (let p = 0; p < paragraphs; p++) {
    const a = (p * 7) % distinct;
    const b = (p * 13 + 1) % distinct;
    const c = (p * 17 + 2) % distinct;
    lines.push(
      `Paragraph ${p} makes a claim ${link(a)} and then a second, longer claim that runs on for a while ` +
        `so the line wraps like real prose does ${link(b)} ${link(c)}.`,
      "",
    );
  }
  lines.push("The end.");
  return lines.join("\n");
}
