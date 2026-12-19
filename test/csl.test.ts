import { test } from "node:test";
import assert from "node:assert/strict";
import { articleLink, linkText, year } from "../src/csl.ts";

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

test("article link goes to the DOI resolver and keeps the full DOI as its title", () => {
  assert.deepEqual(articleLink({ id: "x", DOI: "10.1073/pnas.2112226119", URL: "https://www.pnas.org/x" }), {
    href: "https://doi.org/10.1073/pnas.2112226119",
    title: "doi:10.1073/pnas.2112226119",
  });
  assert.deepEqual(articleLink({ id: "x", DOI: "10.1002/(SICI)1097-0258<1::AID>3.0.CO;2-8" }), {
    href: "https://doi.org/10.1002/(SICI)1097-0258%3C1::AID%3E3.0.CO;2-8",
    title: "doi:10.1002/(SICI)1097-0258<1::AID>3.0.CO;2-8",
  });
});

test("article link strips a doi: or resolver prefix that was stored in the DOI field", () => {
  for (const DOI of ["doi:10.1/abc", " https://doi.org/10.1/abc ", "http://dx.doi.org/10.1/abc"]) {
    assert.deepEqual(articleLink({ id: "x", DOI }), { href: "https://doi.org/10.1/abc", title: "doi:10.1/abc" });
  }
});

test("article link falls back to an http(s) URL, and is absent otherwise", () => {
  assert.deepEqual(articleLink({ id: "x", DOI: " ", URL: "https://example.org/paper" }), {
    href: "https://example.org/paper",
    title: "https://example.org/paper",
  });
  assert.equal(articleLink({ id: "x", URL: "javascript:alert(1)" }), null);
  assert.equal(articleLink({ id: "x", URL: "file:///etc/passwd" }), null);
  assert.equal(articleLink({ id: "x" }), null);
});
