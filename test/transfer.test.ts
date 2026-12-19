import { test } from "node:test";
import assert from "node:assert/strict";
import { indexCitations, itemId, type ItemRef } from "../src/citations.ts";
import type { ZoteroItem } from "../src/csl.ts";
import {
  citationField,
  replaceTokens,
  stripFrontmatter,
  tokenizeCitations,
  transferDocument,
  wordField,
} from "../src/transfer.ts";

function item(key: string, groupId: string | null = null): ZoteroItem {
  return {
    ref: { groupId, key },
    libraryPath: groupId ? `groups/${groupId}` : "users/42",
    csl: { id: key, title: `Title <${key}> & "q"` },
    bibHtml: "",
    itemType: "journalArticle",
  };
}

const A = "[Lee, Nat Commun, 2019](zotero://select/library/items/AAAAAAAA)";
const B = "[Smith, Cell, 2020](zotero://select/groups/7/items/BBBBBBBB)";
const X = "[Nobody, X, 2000](zotero://select/library/items/ZZZZZZZZ)";
const known = new Map([item("AAAAAAAA"), item("BBBBBBBB", "7")].map((i) => [itemId(i.ref), i]));
const lookup = (ref: ItemRef) => known.get(itemId(ref));

function decode(field: string) {
  const m = /^<a href="https:\/\/www\.zotero\.org\/google-docs\/\?">ITEM CSL_CITATION (.*)<\/a>$/.exec(field);
  assert.ok(m, field);
  const json = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return JSON.parse(json);
}

test("citation field carries zotero.org URIs and CSL data, HTML-escaped", () => {
  const field = citationField([item("AAAAAAAA"), item("BBBBBBBB", "7")], "abcdefgh");
  assert.ok(!field.slice(field.indexOf(">") + 1, -4).includes("<"), "no raw < inside the link text");
  const json = decode(field);
  assert.equal(json.citationID, "abcdefgh");
  assert.deepEqual(json.properties, { formattedCitation: "", plainCitation: "", noteIndex: 0 });
  assert.deepEqual(
    json.citationItems.map((c: { id: string; uris: string[] }) => [c.id, c.uris[0]]),
    [
      ["AAAAAAAA", "http://zotero.org/users/42/items/AAAAAAAA"],
      ["BBBBBBBB", "http://zotero.org/groups/7/items/BBBBBBBB"],
    ],
  );
  assert.equal(json.citationItems[0].itemData.title, 'Title <AAAAAAAA> & "q"');
});

test("groups become one field each; unknown items drop with the space before them", () => {
  const text = `One ${A} ${B}. Two ${X}. Three ${A}, ${X} ${B}.`;
  const { markdown, fields, missing } = tokenizeCitations(text, indexCitations(text), lookup);
  assert.equal(markdown, "One SIMPLEZOTEROCITE0X. Two. Three SIMPLEZOTEROCITE2X, SIMPLEZOTEROCITE3X.");
  assert.equal(fields[1], "");
  assert.deepEqual(decode(fields[0]).citationItems.map((c: { id: string }) => c.id), ["AAAAAAAA", "BBBBBBBB"]);
  assert.deepEqual(decode(fields[3]).citationItems.map((c: { id: string }) => c.id), ["BBBBBBBB"]);
  assert.deepEqual(missing, ["Nobody, X, 2000"]);
  assert.equal(replaceTokens("<p>x SIMPLEZOTEROCITE2X y</p>", fields), `<p>x ${fields[2]} y</p>`);
});

test("strips frontmatter only at the start", () => {
  assert.equal(stripFrontmatter("---\na: 1\n---\nBody\n---\nmore"), "Body\n---\nmore");
  assert.equal(stripFrontmatter("Body\n---\na\n---\n"), "Body\n---\na\n---\n");
});

test("document has the four-paragraph header, bibliography and preferences", () => {
  const html = transferDocument({
    title: "N <1>",
    bodyHtml: "<p>Body</p>",
    hasCitations: true,
    includeBibliography: true,
    bibliographyHeading: "Works cited",
    styleId: "apa",
    zoteroVersion: "10.0.11",
  });
  const paras = [...html.matchAll(/<p>(.*?)<\/p>/g)].map((m) => m[1]);
  assert.equal(paras[0], "ZOTERO_TRANSFER_DOCUMENT");
  assert.equal(paras[1], " ");
  assert.match(paras[2], /Zotero → Refresh/);
  assert.equal(paras[3], " ");
  assert.equal(paras[4], "Body");
  assert.match(html, /<title>N &lt;1&gt;<\/title>/);
  assert.match(html, /<h2>Works cited<\/h2><p><a href="https:\/\/www\.zotero\.org\/google-docs\/\?">BIBL \{&quot;uncited&quot;:\[\],&quot;omitted&quot;:\[\],&quot;custom&quot;:\[\]\} CSL_BIBLIOGRAPHY<\/a><\/p>/);
  assert.match(html, /DOCUMENT_PREFERENCES &lt;data data-version=&quot;3&quot; zotero-version=&quot;10\.0\.11&quot;&gt;/);
  assert.match(html, /style id=&quot;http:\/\/www\.zotero\.org\/styles\/apa&quot; hasBibliography=&quot;1&quot;/);
  assert.ok(html.endsWith("</a></p></body></html>"));
});

test("no bibliography without citations", () => {
  const html = transferDocument({
    title: "N",
    bodyHtml: "",
    hasCitations: false,
    includeBibliography: true,
    bibliographyHeading: "References",
    styleId: "http://www.zotero.org/styles/nature",
    zoteroVersion: "",
  });
  assert.ok(!html.includes("CSL_BIBLIOGRAPHY"));
  assert.match(html, /zotero-version=&quot;7\.0&quot;/);
  assert.match(html, /styles\/nature&quot;/);
});

test("bibliography setting off leaves out the heading and field but keeps citations and preferences", () => {
  const field = citationField([item("AAAAAAAA")], "abcdefgh");
  const html = transferDocument({
    title: "N",
    bodyHtml: `<p>Body ${field}</p>`,
    hasCitations: true,
    includeBibliography: false,
    bibliographyHeading: "Works cited",
    styleId: "apa",
    zoteroVersion: "10.0.11",
  });
  assert.ok(!html.includes("CSL_BIBLIOGRAPHY"));
  assert.ok(!html.includes("Works cited"));
  assert.ok(html.includes(field));
  assert.match(html, /<p><a href="https:\/\/www\.zotero\.org\/google-docs\/\?">DOCUMENT_PREFERENCES /);
  assert.ok(html.startsWith('<!DOCTYPE html><html><head><meta charset="utf-8"><title>N</title></head><body><p>ZOTERO_TRANSFER_DOCUMENT</p>'));
});

function unescapeHtml(s: string): string {
  return s
    .replace(/&#45;/g, "-")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

test("wordField writes a Word ADDIN field whose code Word decodes back to Zotero's", () => {
  const code = 'ITEM CSL_CITATION {"title":"a -- b <c> & \\"d\\" ---"}';
  const html = wordField(code, "Lee & Smith, 2019");
  const m =
    /^<!--\[if supportFields\]><span style='mso-element:field-begin'><\/span> (.*) <span style='mso-element:field-separator'><\/span><!\[endif\]-->(.*)<!--\[if supportFields\]><span style='mso-element:field-end'><\/span><!\[endif\]-->$/.exec(
      html,
    );
  assert.ok(m, html);
  assert.equal(unescapeHtml(m[1]), `ADDIN ZOTERO_${code}`);
  assert.equal(m[2], "Lee &amp; Smith, 2019");
});

test("wordField leaves no -- inside the conditional comments", () => {
  const html = wordField("ITEM CSL_CITATION {\"t\":\"x--y---z\"}", "L");
  const comments = html.match(/<!--([\s\S]*?)-->/g) ?? [];
  assert.equal(comments.length, 2);
  for (const c of comments) assert.ok(!c.slice(4, -3).includes("--"), c);
});

test("highlights cite their item, with the page as a locator when given", () => {
  const H1 = "[Lee, Nat Commun, 2019](zotero://select/library/items/AAAAAAAA?annotation=HHHHHHH1)";
  const H2 = "[Lee, Nat Commun, 2019](zotero://select/library/items/AAAAAAAA?annotation=HHHHHHH2)";
  const text = `One ${H1} ${H2}. Two ${A} ${H1}. Three ${H1} ${B}.`;
  const pages: Record<string, string> = { HHHHHHH1: "3", HHHHHHH2: "7" };
  const entries = (field: string) =>
    decode(field).citationItems.map((c: { id: string; locator?: string; label?: string; uris: string[] }) => [
      c.id,
      c.locator,
      c.label,
      c.uris[0],
    ]);
  const uri = "http://zotero.org/users/42/items/AAAAAAAA";
  // Without pages, an item cites once per citation, and always as the item, never the annotation.
  const plain = tokenizeCitations(text, indexCitations(text), lookup);
  assert.deepEqual(entries(plain.fields[0]), [["AAAAAAAA", undefined, undefined, uri]]);
  assert.equal(plain.labels[0], "(Lee, Nat Commun, 2019)");
  const withPages = tokenizeCitations(text, indexCitations(text), lookup, (l) => (l.annotation ? pages[l.annotation] : undefined));
  assert.deepEqual(entries(withPages.fields[0]), [["AAAAAAAA", "3, 7", "page", uri]]);
  // A plain citation beside a highlight of the same item: just the page.
  assert.deepEqual(entries(withPages.fields[1]), [["AAAAAAAA", "3", "page", uri]]);
  assert.deepEqual(entries(withPages.fields[2]).map((e: string[]) => [e[0], e[1]]), [
    ["AAAAAAAA", "3"],
    ["BBBBBBBB", undefined],
  ]);
});
