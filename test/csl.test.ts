import { test } from "node:test";
import assert from "node:assert/strict";
import { linkText, year } from "../src/csl.ts";

test("link text is first author, journal abbreviation, year", () => {
  assert.equal(
    linkText({
      id: "x",
      author: [{ family: "Lee", given: "E." }, { family: "Wong" }],
      "container-title": "Nature Communications",
      journalAbbreviation: "Nat Commun",
      issued: { "date-parts": [["2019", 3, 4]] },
    }),
    "Lee, Nat Commun, 2019",
  );
});

test("link text falls back to short or full container title and skips empty parts", () => {
  assert.equal(
    linkText({ id: "x", author: [{ literal: "WHO" }], "container-title-short": "Lancet", issued: { literal: "c. 1999" } }),
    "WHO, Lancet, 1999",
  );
  assert.equal(linkText({ id: "x", editor: [{ family: "Ng" }], "container-title": "Book" }), "Ng, Book");
  assert.equal(linkText({ id: "x", title: "Anonymous report" }), "Anonymous report");
});

test("year reads date-parts before literal dates", () => {
  assert.equal(year({ id: "x", issued: { "date-parts": [[2016, 11]] } }), "2016");
  assert.equal(year({ id: "x" }), "");
});
