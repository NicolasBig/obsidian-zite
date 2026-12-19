import { test } from "node:test";
import assert from "node:assert/strict";
import { bibliographyMarker, displayCitation, joinStyleCitations, numericWrapper } from "../src/display.ts";

const plain = (text: string) => ({ text, superscript: false });
const sup = (text: string) => ({ text, superscript: true });

test("number formats wrap the group's numbers", () => {
  assert.deepEqual(displayCitation("brackets", [3, 1, 2, 5], []), { text: "[1–3, 5]", superscript: false });
  assert.deepEqual(displayCitation("parentheses", [2, 4], []), { text: "(2, 4)", superscript: false });
  assert.deepEqual(displayCitation("superscript", [2, 4], []), { text: "2,4", superscript: true });
});

test("numeric styles keep the style's wrapper around the note's numbers", () => {
  assert.deepEqual(numericWrapper(plain("[1]")), { prefix: "[", suffix: "]", superscript: false });
  assert.equal(numericWrapper(plain("(Lee et al., 2019)")), null);
  assert.equal(numericWrapper(plain("Lee 2011")), null);
  assert.deepEqual(numericWrapper(plain("[12]")), { prefix: "[", suffix: "]", superscript: false });
  assert.deepEqual(displayCitation("style", [4, 2], [plain("[1]"), plain("[1]")]), { text: "[2, 4]", superscript: false });
  assert.deepEqual(displayCitation("style", [3], [sup("1")]), { text: "3", superscript: true });
  assert.deepEqual(displayCitation("style", [3], [plain("(1)")]), { text: "(3)", superscript: false });
});

test("author-date citations join into one", () => {
  assert.equal(joinStyleCitations(["(Lee et al., 2019)", "(Kim, 2020)"]), "(Lee et al., 2019; Kim, 2020)");
  assert.equal(joinStyleCitations(["[Lee 2019]", "[Kim 2020]"]), "[Lee 2019; Kim 2020]");
  assert.equal(joinStyleCitations(["Lee, “Title.”", "Kim, “Other.”"]), "Lee, “Title.”; Kim, “Other.”");
  // Two works by Lee from 2019 are both kept; Zotero formats each alone, so neither gets 2019a.
  assert.equal(joinStyleCitations(["(Lee, 2019)", "(Lee, 2019)"]), "(Lee, 2019; Lee, 2019)");
  // The same item twice in one group shows once.
  assert.deepEqual(displayCitation("style", [1, 1], [plain("(Lee, 2019)"), plain("(Lee, 2019)")]), {
    text: "(Lee, 2019)",
    superscript: false,
  });
  assert.deepEqual(displayCitation("style", [1, 2], [plain("(Lee, 2019)"), plain("(Kim, 2020)")]), {
    text: "(Kim, 2020; Lee, 2019)",
    superscript: false,
  });
});

test("citation style uses brackets until the style's kind is known", () => {
  assert.deepEqual(displayCitation("style", [1, 2], [undefined, undefined], ["Lee, Nat Immunol, 2019", "Kim"]), {
    text: "[1, 2]",
    superscript: false,
  });
});

test("an author style shows an unformatted item by its link text, not a number", () => {
  // The bibliography is unnumbered once any item shows the style is author-date, so no [2] here.
  assert.deepEqual(
    displayCitation("style", [1, 2], [plain("(Lee, 2019)"), undefined], ["Lee, Nat Immunol, 2019", "Kim, Cell, 2020"]),
    { text: "(Kim, Cell, 2020; Lee, 2019)", superscript: false },
  );
  assert.deepEqual(
    displayCitation("style", [3], [undefined], ["Kim, Cell, 2020"], plain("(Lee, 2019)")),
    { text: "(Kim, Cell, 2020)", superscript: false },
  );
  // A numeric style numbers every item, loaded or not.
  assert.deepEqual(displayCitation("style", [3], [undefined], ["Kim"], plain("[1]")), { text: "[3]", superscript: false });
});

test("note styles show superscript numbers, like footnote markers", () => {
  const note = { text: "Lee, “Title,” Cell 3 (2019): 12.", superscript: false, note: true };
  assert.deepEqual(displayCitation("style", [2, 3], [note, note]), { text: "2,3", superscript: true });
  assert.equal(bibliographyMarker("style", [note])?.(2), "2.");
});

test("numeric styles that name the author number each item", () => {
  assert.deepEqual(displayCitation("style", [1, 2], [plain("Lee [1]"), plain("Kim [1]")]), {
    text: "Lee [1]; Kim [2]",
    superscript: false,
  });
  assert.equal(bibliographyMarker("style", [plain("Lee [1]")])?.(2), "[2]");
  assert.equal(bibliographyMarker("style", [plain("(Lee, 2011)")]), null);
});

test("bibliography markers follow the display, and author styles are unnumbered", () => {
  assert.equal(bibliographyMarker("brackets", [])?.(2), "[2]");
  assert.equal(bibliographyMarker("parentheses", [])?.(2), "(2)");
  assert.equal(bibliographyMarker("superscript", [])?.(2), "2.");
  assert.equal(bibliographyMarker("style", [])?.(2), "[2]");
  assert.equal(bibliographyMarker("style", [sup("1")])?.(2), "2.");
  assert.equal(bibliographyMarker("style", [plain("[1]")])?.(2), "[2]");
  assert.equal(bibliographyMarker("style", [plain("(1)")])?.(2), "(2)");
  assert.equal(bibliographyMarker("style", [{ text: "Lee, Title, 1.", superscript: false, note: true }])?.(2), "2.");
  assert.equal(bibliographyMarker("style", [plain("(Lee, 2019)")]), null);
});

test("pages from highlights join each number, and author-date citations take them inside", () => {
  assert.deepEqual(displayCitation("brackets", [1], [], [], undefined, ["12"]), { text: "[1, p. 12]", superscript: false });
  // Two highlights of item 1 and a plain citation of item 2.
  assert.deepEqual(displayCitation("brackets", [1, 1, 2], [], [], undefined, ["3", "7", undefined]), {
    text: "[1, pp. 3, 7; 2]",
    superscript: false,
  });
  // A plain citation beside a highlight of the same item adds nothing.
  assert.deepEqual(displayCitation("parentheses", [1, 1], [], [], undefined, [undefined, "5"]), { text: "(1, p. 5)", superscript: false });
  assert.deepEqual(displayCitation("superscript", [1, 2], [], [], undefined, ["5", undefined]), { text: "1, p. 5; 2", superscript: true });
  assert.deepEqual(
    displayCitation("style", [1, 2], [plain("(Lee et al., 2019)"), plain("(Kim, 2020)")], [], undefined, ["12", undefined]),
    { text: "(Kim, 2020; Lee et al., 2019, p. 12)", superscript: false },
  );
  assert.deepEqual(displayCitation("style", [2], [plain("[1]")], [], undefined, ["xii"]), { text: "[2, p. xii]", superscript: false });
  // No pages: unchanged.
  assert.deepEqual(displayCitation("brackets", [1, 2, 3], [], [], undefined, [undefined, undefined, undefined]), { text: "[1–3]", superscript: false });
});
