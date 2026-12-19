import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import {
  type AnnotationInfo,
  annotationSummary,
  cacheImagePath,
  linkPage,
  pagesText,
  toAnnotations,
} from "../src/annotations.ts";
import {
  annotationOpenUri,
  findCitationLinks,
  indexCitations,
  itemUri,
  parseCitationUri,
  parseItemUri,
} from "../src/citations.ts";
import { readCrop, zoteroDataDir } from "../src/images.ts";

const PLAIN = "[Lee, Nat Immunol, 2019](zotero://select/library/items/PAPER001)";
const HL1 = "[Lee, Nat Immunol, 2019](zotero://select/library/items/PAPER001?annotation=ANNOT001)";
const HL2 = "[Lee, Nat Immunol, 2019](zotero://select/library/items/PAPER001?annotation=ANNOT002)";
const GROUP_HL = "[Kim, Cell, 2020](zotero://select/groups/7/items/PAPER002?annotation=ANNOT003)";

function annotation(over: Partial<AnnotationInfo> = {}): AnnotationInfo {
  return {
    ref: { groupId: null, key: "ANNOT001" },
    type: "highlight",
    text: "T cells expand",
    comment: "",
    pageLabel: "12",
    attachmentKey: "PDFFILE1",
    parentKey: "PAPER001",
    ...over,
  };
}

test("annotation links name the cited item, with the annotation as an extra", () => {
  const [link] = findCitationLinks(GROUP_HL);
  assert.deepEqual(link.item, { groupId: "7", key: "PAPER002" });
  assert.equal(link.annotation, "ANNOT003");
  assert.equal(findCitationLinks(PLAIN)[0].annotation, undefined);
  assert.deepEqual(parseCitationUri("zotero://select/library/items/PAPER001?annotation=ANNOT001"), {
    item: { groupId: null, key: "PAPER001" },
    annotation: "ANNOT001",
  });
  assert.deepEqual(parseItemUri("zotero://select/library/items/PAPER001?annotation=ANNOT001"), {
    groupId: null,
    key: "PAPER001",
  });
  assert.equal(parseCitationUri("zotero://select/library/items/PAPER001?annotation=bad"), null);
  assert.equal(itemUri({ groupId: "7", key: "PAPER002" }, "ANNOT003"), "zotero://select/groups/7/items/PAPER002?annotation=ANNOT003");
  assert.equal(annotationOpenUri(null, "PDFFILE1", "ANNOT001"), "zotero://open-pdf/library/items/PDFFILE1?annotation=ANNOT001");
  assert.equal(annotationOpenUri("7", "PDFFILE1", "ANNOT001"), "zotero://open-pdf/groups/7/items/PDFFILE1?annotation=ANNOT001");
});

test("highlights of one paper share its number, with or without a plain citation beside them", () => {
  const idx = indexCitations(`One ${HL1} ${HL2}. Two ${PLAIN} ${HL1}. Three ${GROUP_HL}.`);
  assert.deepEqual(idx.items.map((i) => i.key), ["PAPER001", "PAPER002"]);
  assert.equal(idx.groups.length, 3);
  assert.deepEqual(idx.groups[0].links.map((l) => l.annotation), ["ANNOT001", "ANNOT002"]);
  assert.deepEqual(idx.groups[1].links.map((l) => l.annotation), [undefined, "ANNOT001"]);
});

test("annotation items resolve through their file to the item it belongs to", () => {
  const out = toAnnotations(
    "7",
    [
      { key: "ANNOT001", data: { itemType: "annotation", parentItem: "PDFFILE1", annotationType: "highlight", annotationText: " quote ", annotationPageLabel: "3" } },
      { key: "ANNOT002", data: { itemType: "annotation", parentItem: "PDFFILE2", annotationType: "image", annotationComment: "Fig. 2" } },
      { key: "PDFFILE1", data: { itemType: "attachment" } },
    ],
    new Map([["PDFFILE1", "PAPER001"], ["PDFFILE2", null]]),
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    ref: { groupId: "7", key: "ANNOT001" },
    type: "highlight",
    text: "quote",
    comment: "",
    pageLabel: "3",
    attachmentKey: "PDFFILE1",
    parentKey: "PAPER001",
  });
  // A standalone file belongs to no item.
  assert.equal(out[1].parentKey, null);
});

test("pages read p. or pp., without repeats or blanks", () => {
  assert.equal(pagesText([]), "");
  assert.equal(pagesText([undefined, ""]), "");
  assert.equal(pagesText(["12"]), "p. 12");
  assert.equal(pagesText(["3", undefined, "7", "3"]), "pp. 3, 7");
});

test("a link's page comes from its annotation, only while it still belongs to the cited item", () => {
  const known = new Map([["ANNOT001", annotation()], ["ANNOT009", annotation({ ref: { groupId: null, key: "ANNOT009" }, parentKey: "OTHER001" })]]);
  const get = (ref: { key: string }) => known.get(ref.key);
  const paper = { groupId: null, key: "PAPER001" };
  assert.equal(linkPage({ item: paper, annotation: "ANNOT001" }, get), "12");
  assert.equal(linkPage({ item: paper }, get), undefined);
  assert.equal(linkPage({ item: paper, annotation: "ANNOT404" }, get), undefined);
  assert.equal(linkPage({ item: paper, annotation: "ANNOT009" }, get), undefined);
});

test("summaries prefer the quote, then the comment", () => {
  assert.equal(annotationSummary(annotation()), "“T cells expand”");
  assert.equal(annotationSummary(annotation({ text: "", comment: "Key result" })), "Key result");
  assert.equal(annotationSummary(annotation({ type: "image", text: "" })), "Image");
});

test("image crops are read from Zotero's cache folder, per library", async () => {
  assert.deepEqual(cacheImagePath(null, "ANNOT001"), ["cache", "library", "ANNOT001.png"]);
  assert.deepEqual(cacheImagePath("7", "ANNOT001"), ["cache", "groups", "7", "ANNOT001.png"]);
  assert.equal(zoteroDataDir(""), join(homedir(), "Zotero"));
  assert.equal(zoteroDataDir("~/Data/Zotero "), join(homedir(), "Data/Zotero"));
  assert.equal(zoteroDataDir("/Volumes/x/Zotero"), "/Volumes/x/Zotero");

  const dir = mkdtempSync(join(tmpdir(), "simple-zotero-"));
  mkdirSync(join(dir, "cache", "groups", "7"), { recursive: true });
  writeFileSync(join(dir, "cache", "groups", "7", "ANNOT001.png"), Buffer.from([1, 2, 3]));
  const image = annotation({ type: "image", ref: { groupId: "7", key: "ANNOT001" } });
  assert.equal(await readCrop(dir, image), "data:image/png;base64,AQID");
  // Not rendered on this computer yet.
  assert.equal(await readCrop(dir, annotation({ type: "image" })), null);
});
