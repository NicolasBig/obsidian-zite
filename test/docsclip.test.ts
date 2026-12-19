import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSlice, encodeRangeNames } from "../src/docsclip.ts";

const FIELD_URL = "https://www.zotero.org/google-docs/?";

/**
 * The Zotero Connector's paste handler (zotero-google-docs-integration src/connector/ui.jsx,
 * interceptPaste), ported as is: what it would relink from a slice.
 */
function connectorLinks(wrapped: string): Record<string, { text: string; codes: string[] }> {
  const docSlices = [JSON.parse(JSON.parse(wrapped).data).resolved];
  const keysToCodes: Record<string, string> = {};
  const ignoreKeys = new Set<string>();
  for (const data of docSlices) {
    for (const k in data.dsl_entitymap) {
      const rangeName = data.dsl_entitymap[k].nre_n;
      if (!rangeName) continue;
      if (rangeName.indexOf("Z_D") === 0 || rangeName.indexOf("Z_B") === 0) ignoreKeys.add(k);
      else keysToCodes[k] = rangeName;
    }
  }
  let links: any[] = [];
  let ranges: any[] = [];
  let text = "";
  for (const data of docSlices) {
    for (const obj of data.dsl_styleslices) {
      if (obj.stsl_type == "named_range") ranges = ranges.concat(obj.stsl_styles);
      else if (obj.stsl_type == "link") links = links.concat(obj.stsl_styles);
    }
    text = text + data.dsl_spacers;
  }
  const linksToRanges: Record<string, { text: string; codes: string[] }> = {};
  for (let i = 0; i < links.length; i++) {
    if (links[i] && links[i].lnks_link && links[i].lnks_link.ulnk_url.startsWith(FIELD_URL)) {
      const linkStart = i;
      let linkEnd = i + 1;
      for (; i < links.length; i++) {
        if (links[i] && links[i].lnks_link === null) {
          linkEnd = i;
          break;
        }
      }
      const linkText = text.substring(linkStart, linkEnd);
      const link = links[linkStart].lnks_link.ulnk_url;
      const linkRanges = ranges[linkStart].nrs_ei.cv.opValue
        .filter((key: string) => !ignoreKeys.has(key) && key in keysToCodes)
        .map((key: string) => keysToCodes[key]);
      if (linkRanges.some((code: string) => code.includes("CSL_BIBLIOGRAPHY"))) continue;
      linksToRanges[link] = { text: linkText, codes: linkRanges };
    }
  }
  return linksToRanges;
}

/** Zotero's decodeRanges: sort the names, check the chunk numbers, join. */
function decode(names: string[], prefix: string): string {
  return [...names]
    .sort()
    .map((n, i) => {
      assert.equal(Number(n.slice(prefix.length, prefix.length + 3)), i);
      return n.slice(prefix.length + 3);
    })
    .join("");
}

const longCode = `ITEM CSL_CITATION ${JSON.stringify({ citationID: "abc", note: "x".repeat(700), q: '"<&>' })}`;

test("range names split a code into 255-character names that decode back", () => {
  const names = encodeRangeNames("Z_FAbC123", longCode);
  assert.ok(names.length > 2);
  for (const n of names) assert.ok(n.length <= 255, String(n.length));
  assert.equal(decode(names, "Z_FAbC123"), longCode);
});

test("the Connector finds each citation with its text and full code", () => {
  const { text, json } = buildSlice([
    ["Peptides form fibrils ", { label: "(Lee, 2019)", code: longCode }, "."],
    ["Second paragraph ", { label: "(A; B)", code: "ITEM CSL_CITATION {}" }, { label: "(C)", code: "ITEM CSL_CITATION {\"c\":1}" }],
  ]);
  assert.equal(text, "Peptides form fibrils (Lee, 2019).\nSecond paragraph (A; B) (C)\n");
  const found = Object.entries(connectorLinks(json));
  assert.equal(found.length, 3);
  const byText = Object.fromEntries(found.map(([url, v]) => [v.text, { url, ...v }]));
  for (const [label, code] of [["(Lee, 2019)", longCode], ["(A; B)", "ITEM CSL_CITATION {}"], ["(C)", 'ITEM CSL_CITATION {"c":1}']]) {
    const f = byText[label];
    assert.ok(f, label);
    const key = f.url.slice(FIELD_URL.length);
    assert.match(key, /^[A-Za-z0-9]{6}$/);
    assert.equal(decode(f.codes, `Z_F${key}`), code);
  }
});

test("slice layout matches Docs: styles at offsets, paragraph style on each newline", () => {
  const { json } = buildSlice([["Hi ", { label: "(X)", code: "ITEM CSL_CITATION {}" }, " there"], ["Next"]], {
    random: () => 0.5,
  });
  const wrapped = JSON.parse(json);
  assert.equal(wrapped.dct, "kix");
  const resolved = JSON.parse(wrapped.data).resolved;
  const slice = (t: string) => resolved.dsl_styleslices.find((s: { stsl_type: string }) => s.stsl_type === t);
  const links = slice("link").stsl_styles;
  assert.deepEqual(links[0], { lnks_link: null });
  assert.equal(links[3].lnks_link.ulnk_url.startsWith(FIELD_URL), true);
  assert.deepEqual(links.slice(4, 6), [null, null]);
  assert.deepEqual(links[6], { lnks_link: null });
  const para = slice("paragraph").stsl_styles;
  assert.equal(para.length, 18);
  assert.ok(para[12] && para[17]);
  assert.equal(slice("paragraph").stsl_trailing, undefined);
  const ids = slice("named_range").stsl_styles[3].nrs_ei.cv.opValue;
  for (const id of ids) assert.equal(resolved.dsl_entitytypemap[id], "named-range");
});

test("a citation at the very end keeps its whole text, and no style sits past the text", () => {
  const { text, json } = buildSlice([["See ", { label: "(X)", code: "ITEM CSL_CITATION {}" }]]);
  assert.equal(text, "See (X)\n");
  assert.deepEqual(Object.values(connectorLinks(json)).map((v) => v.text), ["(X)"]);
  // Docs crashes on a paste whose style entries reach past the end of the text.
  for (const s of resolvedOf(json).resolved.dsl_styleslices) assert.ok(s.stsl_styles.length <= text.length, s.stsl_type);
});

function resolvedOf(json: string) {
  const resolved = JSON.parse(JSON.parse(json).data).resolved;
  const slice = (t: string) => resolved.dsl_styleslices.find((s: { stsl_type: string }) => s.stsl_type === t);
  return { resolved, slice };
}

test("headings, bold, italic, code and links carry Docs text and paragraph styles", () => {
  const { text, json } = buildSlice([
    { runs: [{ text: "Title" }], heading: 1 },
    { runs: [{ text: "a " }, { text: "bold", bold: true }, { text: " " }, { text: "it", italic: true }, { text: " " }, { text: "x()", mono: true }] },
    { runs: [{ text: "site", link: "https://example.org/" }, { label: "(X)", code: "ITEM CSL_CITATION {}" }] },
  ]);
  assert.equal(text, "Title\na bold it x()\nsite(X)\n");
  const { slice } = resolvedOf(json);
  const ts = slice("text").stsl_styles;
  assert.equal(ts[0].ts_fs, 20);
  assert.equal(ts[6].ts_fs, 11);
  assert.equal(ts[8].ts_bd, true);
  assert.equal(ts[12].ts_bd, false);
  assert.equal(ts[13].ts_it, true);
  assert.equal(ts[16].ts_ff, "Courier New");
  assert.equal(ts[20].ts_un, true);
  assert.equal(ts[24].ts_un, false);
  const para = slice("paragraph").stsl_styles;
  assert.equal(para[5].ps_hd, 1);
  assert.match(para[5].ps_hdid, /^h\.[a-z0-9]{12}$/);
  assert.equal(para[5].ps_sb, 20);
  assert.equal(para[19].ps_hd, 0);
  const links = slice("link").stsl_styles;
  assert.equal(links[20].lnks_link.ulnk_url, "https://example.org/");
  // The citation's link replaces the web link's break where they touch.
  assert.equal(links[24].lnks_link.ulnk_url.startsWith(FIELD_URL), true);
  assert.deepEqual(Object.values(connectorLinks(json)).map((v) => v.text), ["(X)"]);
});

test("list items share a list entity per list and nest with indents", () => {
  const { json } = buildSlice([
    { runs: ["one"], list: { group: 0, ordered: false, nest: 0 } },
    { runs: ["two"], list: { group: 0, ordered: false, nest: 1 } },
    { runs: ["first"], list: { group: 1, ordered: true, nest: 0 } },
    { runs: ["quoted"], quote: true },
  ]);
  const { resolved, slice } = resolvedOf(json);
  const lists = slice("list").stsl_styles;
  const para = slice("paragraph").stsl_styles;
  assert.equal(lists[3].ls_nest, 0);
  assert.equal(lists[7].ls_nest, 1);
  assert.equal(lists[3].ls_id, lists[7].ls_id);
  assert.notEqual(lists[13].ls_id, lists[3].ls_id);
  assert.deepEqual([para[3].ps_il, para[3].ps_ifl, para[7].ps_il, para[7].ps_ifl], [36, 18, 72, 54]);
  const bullet = resolved.dsl_entitymap[lists[3].ls_id].le_nb;
  const numbered = resolved.dsl_entitymap[lists[13].ls_id].le_nb;
  assert.equal(resolved.dsl_entitytypemap[lists[3].ls_id], "list");
  assert.deepEqual([bullet.nl_1.b_gt, bullet.nl_1.b_gs, bullet.nl_1.b_gf], [9, "○", "%1"]);
  assert.deepEqual([numbered.nl_2.b_gt, numbered.nl_2.b_a, numbered.nl_2.b_gf], [15, 2, "%2."]);
  assert.equal(numbered.nl_0.b_ts.ts_un_i, false);
  assert.equal(numbered.nl_0.b_ts.ts_bd_i, true);
  assert.deepEqual([para[20].ps_il, para[20].ps_ifl], [36, 36]);
  assert.equal(lists[20].ls_id, null);
});

test("paragraphs get space after, except between items of one list or lines of one quote", () => {
  const { json } = buildSlice([
    ["a"],
    { runs: ["b"], list: { group: 0, ordered: false, nest: 0 } },
    { runs: ["c"], list: { group: 0, ordered: false, nest: 1 } },
    { runs: ["d"], quote: true },
    { runs: ["e"], quote: true },
    ["f"],
  ]);
  const para = resolvedOf(json).slice("paragraph").stsl_styles;
  assert.deepEqual([1, 3, 5, 7, 9, 11].map((i) => para[i].ps_sa), [8, 0, 8, 0, 8, 8]);
});

test("each nesting level keeps its own list kind, and an empty note still ends inside its text", () => {
  const { json } = buildSlice([
    { runs: ["item"], list: { group: 0, ordered: false, nest: 0 } },
    { runs: ["step"], list: { group: 0, ordered: true, nest: 1 } },
  ]);
  const { resolved, slice } = resolvedOf(json);
  const levels = resolved.dsl_entitymap[slice("list").stsl_styles[4].ls_id].le_nb;
  assert.deepEqual([levels.nl_0.b_gt, levels.nl_1.b_gt, levels.nl_1.b_gf, levels.nl_2.b_gt], [9, 10, "%1.", 9]);

  const empty = buildSlice([]);
  assert.equal(empty.text, "\n");
  for (const s of resolvedOf(empty.json).resolved.dsl_styleslices) assert.ok(s.stsl_styles.length <= 1, s.stsl_type);
});

test("a link right after a citation gets a space; runs of one web link stay one link", () => {
  const cite = { label: "(X)", code: "ITEM CSL_CITATION {}" };
  const { text, json } = buildSlice([
    [cite, { text: "site", link: "https://a.org" }, " and ", { text: "Bo", bold: true, link: "https://b.org" }, { text: "ld", link: "https://b.org" }],
  ]);
  assert.equal(text, "(X) site and Bold\n");
  assert.deepEqual(Object.values(connectorLinks(json)).map((v) => v.text), ["(X)"]);
  const links = resolvedOf(json).slice("link").stsl_styles;
  assert.deepEqual(links[3], { lnks_link: null });
  assert.equal(links[13].lnks_link.ulnk_url, "https://b.org");
  assert.equal(links[15].lnks_link.ulnk_url, "https://b.org");
  assert.deepEqual(links[17], { lnks_link: null });
});

test("code block lines stay together; indented item paragraphs keep their indent", () => {
  const { json } = buildSlice([
    { runs: ["a"], codeLine: true },
    { runs: ["b"], codeLine: true },
    { runs: ["c"], indent: 1 },
  ]);
  const para = resolvedOf(json).slice("paragraph").stsl_styles;
  assert.deepEqual([para[1].ps_sa, para[3].ps_sa], [0, 8]);
  assert.deepEqual([para[5].ps_il, para[5].ps_ifl], [36, 36]);
});

test("a numbered list keeps its start number", () => {
  const { json } = buildSlice([{ runs: ["b"], list: { group: 0, ordered: true, nest: 0, start: 2 } }]);
  const { resolved, slice } = resolvedOf(json);
  const levels = resolved.dsl_entitymap[slice("list").stsl_styles[1].ls_id].le_nb;
  assert.deepEqual([levels.nl_0.b_sn, levels.nl_1.b_sn], [2, 1]);
});

test("a list's own level kinds, when given, set its glyphs", () => {
  const kinds = [false, true, true];
  const { json } = buildSlice([
    { runs: ["y"], list: { group: 1, ordered: false, nest: 1, kinds: [false, false, true] } },
    { runs: ["q"], list: { group: 1, ordered: true, nest: 2, kinds: [false, false, true] } },
    { runs: ["a"], list: { group: 0, ordered: false, nest: 0, kinds } },
  ]);
  const { resolved, slice } = resolvedOf(json);
  const lists = slice("list").stsl_styles;
  assert.equal(lists[1].ls_id, lists[3].ls_id);
  assert.notEqual(lists[1].ls_id, lists[5].ls_id);
  const own = resolved.dsl_entitymap[lists[1].ls_id].le_nb;
  assert.deepEqual([own.nl_1.b_gt, own.nl_2.b_gt, own.nl_2.b_gf], [9, 10, "%2."]);
  assert.equal(resolved.dsl_entitymap[lists[5].ls_id].le_nb.nl_1.b_gt, 10);
});

test("items of one top-level list stay tight across a nested list of its own", () => {
  const { json } = buildSlice([
    { runs: ["b"], list: { group: 0, ordered: false, nest: 0 } },
    { runs: ["y"], list: { group: 1, ordered: false, nest: 1, top: 0 } },
    { runs: ["c"], list: { group: 0, ordered: false, nest: 0 } },
    ["after"],
  ]);
  const para = resolvedOf(json).slice("paragraph").stsl_styles;
  assert.deepEqual([1, 3, 5].map((i) => para[i].ps_sa), [0, 0, 8]);
});
