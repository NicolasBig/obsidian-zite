/**
 * Google Docs' own clipboard format ("document slice"). Docs writes it when you copy inside a
 * Doc, and the Zotero Connector reads it on paste to relink citations: each citation is a link
 * to https://www.zotero.org/google-docs/?<key> carrying named ranges whose names hold the
 * Zotero field code in 255-character chunks (zotero-google-docs-integration, src/connector/ui.jsx
 * interceptPaste and document.js addPastedRanges). Writing it lets a note paste anywhere in a
 * Doc with live citations. The format is undocumented; this mirrors a capture from Docs in
 * December 2026 (Chrome and Safari carried the same JSON).
 */

export const SLICE_MIME = "application/x-vnd.google-docs-document-slice-clip+wrapped";

const FIELD_URL = "https://www.zotero.org/google-docs/?";
const FIELD_PREFIX = "Z_F";
const KEY_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ENTITY_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

export interface ClipCitation {
  /** Text shown in the Doc until Zotero → Refresh */
  label: string;
  /** Zotero field code, "ITEM CSL_CITATION {…}" */
  code: string;
}

/** A run of text with inline formatting. */
export interface ClipRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  /** Inline code, set in Courier New */
  mono?: boolean;
  /** http(s) URL */
  link?: string;
}

export type ClipInline = string | ClipRun | ClipCitation;

export interface ClipList {
  /** Items with the same group share one Docs list (and its numbering) */
  group: number;
  /** This item's own list is numbered (each nesting level keeps its own kind) */
  ordered: boolean;
  /** 0 for a top-level item */
  nest: number;
  /** First number of a numbered list, when not 1 */
  start?: number;
  /** Bullets (false) or numbers (true) for each level of this item's Docs list, shared by
   *  the items of that list; worked out from the items when absent */
  kinds?: (boolean | undefined)[];
  /** The top-level list this item is in, when it differs from group (a nested list of the
   *  other kind); items of one top-level list sit close together */
  top?: number;
}

export interface ClipBlock {
  runs: ClipInline[];
  /** 1–6 */
  heading?: number;
  list?: ClipList;
  /** Inside a blockquote */
  quote?: boolean;
  /** Indent in list levels, for a list item's later paragraphs */
  indent?: number;
  /** A line of a code block */
  codeLine?: boolean;
}

/** A paragraph: a block, or just its runs. */
export type ClipParagraph = ClipBlock | ClipInline[];

const isCitation = (run: ClipInline): run is ClipCitation =>
  typeof run !== "string" && typeof (run as ClipCitation).code === "string";

function random(chars: string, n: number, rnd: () => number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += chars[Math.floor(rnd() * chars.length)];
  return s;
}

/** Splits a field code into named-range names, as Zotero's encodeRange does. */
export function encodeRangeNames(prefix: string, code: string): string[] {
  const names: string[] = [];
  const size = 255 - prefix.length - 3;
  for (let i = 0; i * size < code.length; i++) {
    names.push(prefix + String(i).padStart(3, "0") + code.slice(i * size, (i + 1) * size));
  }
  return names;
}

const set = (opValue: string[]) => ({ cv: { op: "set", opValue } });

const TEXT_STYLE = {
  ts_bd: false, ts_fs: 11, ts_ff: "Arial", ts_it: false, ts_sc: false, ts_st: false, ts_tw: 400, ts_un: false,
  ts_va: "nor", ts_bgc2: { clr_type: 0, hclr_color: null }, ts_fgc2: { clr_type: 0, hclr_color: "#000000" },
  ts_lsp: { lsp_type: 0, lspp_points: 0 }, ts_bd_i: false, ts_fs_i: false, ts_ff_i: false, ts_it_i: false,
  ts_sc_i: false, ts_st_i: false, ts_un_i: false, ts_va_i: false, ts_bgc2_i: false, ts_fgc2_i: false, ts_lsp_i: false,
};

const PARAGRAPH_STYLE = {
  ps_al: 0, ps_awao: true, ps_sd: null, ps_bbtw: null, ps_bb: null, ps_bl: null, ps_br: null, ps_bt: null,
  ps_hd: 0, ps_hdid: "", ps_ifl: 0, ps_il: 0, ps_ir: 0, ps_klt: false, ps_kwn: false, ps_ltr: true, ps_ls: 1.15,
  ps_lslm: 1, ps_pbb: false, ps_sm: 0, ps_sa: 0, ps_sb: 0, ps_al_i: false, ps_awao_i: false, ps_sd_i: false,
  ps_bbtw_i: false, ps_bb_i: false, ps_bl_i: false, ps_br_i: false, ps_bt_i: false, ps_ifl_i: false,
  ps_il_i: false, ps_ir_i: false, ps_klt_i: false, ps_kwn_i: false, ps_ls_i: false, ps_lslm_i: false,
  ps_pbb_i: false, ps_rd: "", ps_sm_i: false, ps_sa_i: false, ps_sb_i: false, ps_shd: false, ps_ts: set([]),
};

const LIST_STYLE = { ls_nest: 0, ls_id: null, ls_c: null, ls_ts: TEXT_STYLE };

const COLUMN_SECTOR = {
  css_cols: set([]), css_ln: null, css_lb: false, css_ltr: true, css_st: "continuous", css_mb: null, css_mh: null,
  css_mf: null, css_ml: null, css_mr: null, css_mt: null, css_fi: null, css_hi: null, css_epfi: null,
  css_ephi: null, css_fpfi: null, css_fphi: null, css_ufphf: null, css_pnsi: null, css_fpo: null,
};

const DOCUMENT_STYLE = {
  ds_b: { bg_c2: { clr_type: 0, hclr_color: null } }, ds_df: { df_dm: 0 }, ds_ln: { ln_lne: false, ln_lnm: 0 },
  ds_ci: null, ds_fi: null, ds_hi: null, ds_epfi: null, ds_ephi: null, ds_uephf: false, ds_fpfi: null,
  ds_fphi: null, ds_ufphf: false, ds_pnsi: 1, ds_mb: 72, ds_ml: 72, ds_mr: 72, ds_mt: 72, ds_ph: 792, ds_pw: 612,
  ds_rtd: "", ds_mh: 36, ds_mf: 36, ds_ulhfl: true, ds_js: 0, ds_esr: false, ds_lbs: 0, ds_lhs: 0, ds_fpo: false,
};

const META_STYLE_SLICES = [
  { stsl_type: "agent_content", stsl_styles: [{ agc_id: "", agc_sid: "", agc_cit: 0, agc_usr: false }] },
  { stsl_type: "ai_suggestion", stsl_styles: [{ aiss_sm: null }] },
  { stsl_type: "autocorrect", stsl_styles: [{ ac_ot: null, ac_ct: null, ac_type: null, ac_sm: { asm_s: 0, asm_rl: 0, asm_l: "" }, ac_id: "" }] },
  { stsl_type: "collapsed_content", stsl_styles: [{ colc_icc: false }] },
  { stsl_type: "composing_decoration", stsl_styles: [{ cd_u: false, cd_bgc: { clr_type: 0, hclr_color: null } }] },
  { stsl_type: "composing_region", stsl_styles: [{ cr_c: false }] },
  { stsl_type: "draft_comment", stsl_styles: [{ dcs_cids: set([]) }] },
  { stsl_type: "ignore_word", stsl_styles: [{ iwos_i: false }] },
  { stsl_type: "on_canvas_nudges", stsl_styles: [{ ocn_sttc: 0, ocn_tdsm: null, ocn_tfsm: null }] },
  { stsl_type: "preview_diff", stsl_styles: [{ aiprev_dt: 0 }] },
  { stsl_type: "revision_diff", stsl_styles: [{ revdiff_dt: 0, revdiff_a: "", revdiff_aid: "" }] },
  { stsl_type: "spellcheck", stsl_styles: [{ sc_id: "", sc_ow: null, sc_sl: null, sc_sugg: set([]), sc_sm: set([]) }] },
  { stsl_type: "voice_corrections", stsl_styles: [{ vcs_c: set([]), vcs_id: "" }] },
  { stsl_type: "voice_dotted_span", stsl_styles: [{ vdss_p: null, vdss_id: "" }] },
];

/** A sparse style array: entries at the given offsets, null elsewhere (JSON writes holes as null). */
function sparse(entries: Map<number, unknown>): unknown[] {
  const out: unknown[] = [];
  for (const [i, v] of [...entries].sort((a, b) => a[0] - b[0])) out[i] = v;
  return Array.from(out, (v) => (v === undefined ? null : v));
}

export interface SliceOptions {
  /** Random source, for tests */
  random?: () => number;
}

export interface Slice {
  /** The text Docs inserts: each paragraph ended by "\n" */
  text: string;
  /** The wrapped slice, ready for SLICE_MIME */
  json: string;
}

const LINK_COLOR = "#1155cc";
/** Points after a paragraph */
const PARAGRAPH_SPACE = 8;
/** Points per list level or quote */
const INDENT = 36;

/** A list's glyph text style: inherits everything from the item's text except underline. */
const GLYPH_STYLE = Object.fromEntries(
  Object.entries(TEXT_STYLE).map(([k, v]) => [k, k.endsWith("_i") ? k !== "ts_un_i" : v]),
);

const BULLETS = ["●", "○", "■"];
/** Docs' glyph types for 1., a., i. */
const NUMBERS = [10, 13, 15];

/** A list entity with Docs' default nine levels, as captured; `kinds[n]` says if level n is numbered. */
function listEntity(kinds: (boolean | undefined)[], start = 1): unknown {
  const levels: Record<string, unknown> = {};
  // Numbers run 1., a., i. down consecutive numbered levels and restart at 1. under a bullet.
  let depth = 0;
  for (let n = 0; n < 9; n++) {
    const ordered = kinds[n] ?? kinds[0] ?? false;
    depth = ordered ? depth + 1 : 0;
    levels[`nl_${n}`] = {
      b_a: ordered && depth % 3 === 0 ? 2 : 0,
      b_ifl: INDENT * (n + 1) - INDENT / 2,
      b_il: INDENT * (n + 1),
      b_gt: ordered ? NUMBERS[(depth - 1) % 3] : 9,
      b_sn: n === 0 ? start : 1,
      b_ts: GLYPH_STYLE,
      b_gf: ordered ? `%${n}.` : `%${n}`,
      b_gs: ordered ? "" : BULLETS[n % 3],
    };
  }
  return { le_nb: levels };
}

/** Heading sizes and spacing, from Docs' default named styles (H1, H2 as captured). */
const HEADINGS: Record<number, { size: number; before: number; after: number }> = {
  1: { size: 20, before: 20, after: 6 },
  2: { size: 16, before: 18, after: 6 },
  3: { size: 14, before: 16, after: 4 },
  4: { size: 12, before: 14, after: 4 },
  5: { size: 11, before: 12, after: 4 },
  6: { size: 11, before: 12, after: 4 },
};

function textStyle(run: ClipInline, heading: number | undefined): unknown {
  const r: ClipRun = typeof run === "string" || isCitation(run) ? { text: "" } : run;
  return {
    ...TEXT_STYLE,
    ts_bd: !!r.bold,
    ts_it: !!r.italic,
    ts_st: !!r.strike,
    ts_un: !!r.link,
    ts_ff: r.mono ? "Courier New" : "Arial",
    ts_fs: heading ? HEADINGS[heading].size : 11,
    ts_fgc2: { clr_type: 0, hclr_color: r.link ? LINK_COLOR : "#000000" },
  };
}

const runText = (run: ClipInline): string =>
  typeof run === "string" ? run : isCitation(run) ? run.label : run.text;

export function buildSlice(paragraphs: ClipParagraph[], options: SliceOptions = {}): Slice {
  const rnd = options.random ?? Math.random;
  let text = "";
  const links = new Map<number, unknown>([[0, { lnks_link: null }]]);
  const ranges = new Map<number, unknown>([[0, { nrs_ei: set([]) }]]);
  const textStyles = new Map<number, unknown>();
  const paragraphStyles = new Map<number, unknown>();
  const listStyles = new Map<number, unknown>();
  const entities: Record<string, unknown> = {};
  const entityTypes: Record<string, string> = {};
  const usedKeys = new Set<string>();
  const lists = new Map<number, string>();
  const blocks: ClipBlock[] = paragraphs.map((p) => (Array.isArray(p) ? { runs: p } : p));
  // Each nesting level of a list keeps the kind (bullets or numbers) of its first item.
  const kinds = new Map<number, (boolean | undefined)[]>();
  for (const { list } of blocks) {
    if (!list) continue;
    const k = kinds.get(list.group) ?? [];
    k[Math.min(list.nest, 8)] ??= list.ordered;
    kinds.set(list.group, k);
  }
  const newEntity = (): string => {
    let id: string;
    do id = `kix.${random(ENTITY_CHARS, 12, rnd)}`;
    while (id in entities);
    return id;
  };

  const paragraphStyle = (block: ClipBlock, next: ClipBlock | undefined): unknown => {
    // Space after each paragraph, as between paragraphs in the note, but not between the
    // items of one list or the lines of one quote.
    const together =
      next &&
      ((block.list && next.list && (next.list.top ?? next.list.group) === (block.list.top ?? block.list.group)) ||
        (block.codeLine && next.codeLine) ||
        (block.quote && next.quote && !block.list && !next.list && !next.heading));
    const style: Record<string, unknown> = { ...PARAGRAPH_STYLE, ps_sa: together ? 0 : PARAGRAPH_SPACE };
    const h = block.heading && HEADINGS[block.heading] ? block.heading : 0;
    if (h) {
      Object.assign(style, {
        ps_hd: h, ps_hdid: `h.${random(ENTITY_CHARS, 12, rnd)}`, ps_klt: true, ps_kwn: true,
        ps_sb: HEADINGS[h].before, ps_sa: HEADINGS[h].after,
      });
    }
    let indent = (block.quote ? INDENT : 0) + INDENT * (block.indent ?? 0);
    let first = indent;
    if (block.list) {
      indent += INDENT * (block.list.nest + 1);
      first = indent - INDENT / 2;
    }
    style.ps_il = indent;
    style.ps_ifl = first;
    return style;
  };

  const listStyle = (block: ClipBlock): unknown => {
    if (!block.list) return LIST_STYLE;
    let id = lists.get(block.list.group);
    if (!id) {
      id = newEntity();
      lists.set(block.list.group, id);
      entities[id] = listEntity(block.list.kinds ?? kinds.get(block.list.group) ?? [], block.list.start);
      entityTypes[id] = "list";
    }
    return { ...LIST_STYLE, ls_id: id, ls_nest: Math.min(block.list.nest, 8) };
  };

  let lastParagraph: unknown = PARAGRAPH_STYLE;
  let lastList: unknown = LIST_STYLE;
  // Docs keeps a paragraph's style on the newline that ends it.
  const endParagraph = () => {
    paragraphStyles.set(text.length, lastParagraph);
    listStyles.set(text.length, lastList);
    text += "\n";
  };
  // An empty slice would still carry style entries at offset 0, past its (empty) text.
  if (!blocks.length) blocks.push({ runs: [] });
  blocks.forEach((block, p) => {
    if (p > 0) endParagraph();
    lastParagraph = paragraphStyle(block, blocks[p + 1]);
    lastList = listStyle(block);
    textStyles.set(text.length, textStyle("", block.heading));
    // The Connector reads a citation up to the next link break, so a link that starts right
    // where a citation ends would be swallowed into it. A space keeps them apart. Other links
    // can touch: a new link at an offset replaces the break there, and runs of one web link
    // with different formatting join back into one link.
    let citationEnd = -1;
    const startLink = () => {
      if (text.length === citationEnd) text += " ";
    };
    for (const run of block.runs) {
      if (!runText(run)) continue;
      if (!isCitation(run)) {
        const link = typeof run !== "string" ? run.link : undefined;
        if (link) startLink();
        textStyles.set(text.length, textStyle(run, block.heading));
        if (link) links.set(text.length, { lnks_link: { lnk_type: 0, ulnk_url: link } });
        text += runText(run);
        if (link) {
          links.set(text.length, { lnks_link: null });
        }
        continue;
      }
      startLink();
      textStyles.set(text.length, textStyle(run, block.heading));
      let key: string;
      do key = random(KEY_CHARS, 6, rnd);
      while (usedKeys.has(key));
      usedKeys.add(key);
      const ids = encodeRangeNames(FIELD_PREFIX + key, run.code).map((name) => {
        const id = newEntity();
        entities[id] = { nre_n: name };
        entityTypes[id] = "named-range";
        return id;
      });
      const start = text.length;
      text += run.label;
      links.set(start, { lnks_link: { lnk_type: 0, ulnk_url: FIELD_URL + key } });
      ranges.set(start, { nrs_ei: set(ids) });
      links.set(text.length, { lnks_link: null });
      ranges.set(text.length, { nrs_ei: set([]) });
      citationEnd = text.length;
    }
  });
  // A slice copied from Docs ends with a newline. That also keeps every style entry
  // inside the text: a citation that ends the note closes its link on this newline, and an
  // entry past the end of the text crashes Docs on paste.
  endParagraph();
  const resolved = {
    dsl_spacers: text,
    dsl_styleslices: [
      { stsl_type: "autogen", stsl_styles: [] },
      { stsl_type: "bookmark_range", stsl_styles: [{ brs_id: set([]) }] },
      { stsl_type: "cell", stsl_styles: [] },
      { stsl_type: "code_snippet", stsl_styles: [] },
      { stsl_type: "collapsed_heading", stsl_styles: [] },
      {
        stsl_type: "column_sector", stsl_leading: COLUMN_SECTOR, stsl_leadingType: "column_sector",
        stsl_trailing: COLUMN_SECTOR, stsl_trailingType: "column_sector", stsl_styles: [],
      },
      { stsl_type: "comment", stsl_styles: [{ cs_cids: set([]) }] },
      { stsl_type: "doco_anchor", stsl_styles: [{ das_a: set([]) }] },
      { stsl_type: "document", stsl_leading: DOCUMENT_STYLE, stsl_leadingType: "document", stsl_styles: [] },
      { stsl_type: "equation", stsl_styles: [] },
      { stsl_type: "equation_function", stsl_styles: [] },
      { stsl_type: "esignature_signers", stsl_trailing: { esgs_s: set([]) }, stsl_trailingType: "esignature_signers", stsl_styles: [] },
      { stsl_type: "field", stsl_styles: [] },
      { stsl_type: "footnote", stsl_styles: [] },
      { stsl_type: "headings", stsl_styles: [] },
      { stsl_type: "horizontal_rule", stsl_styles: [] },
      { stsl_type: "ignore_spellcheck", stsl_styles: [{ isc_osh: null, isc_smer: true }] },
      { stsl_type: "import_warnings", stsl_styles: [{ iws_iwids: set([]) }] },
      { stsl_type: "language", stsl_styles: [] },
      { stsl_type: "link", stsl_styles: sparse(links) },
      { stsl_type: "list", stsl_styles: sparse(listStyles) },
      { stsl_type: "markup", stsl_styles: [{ ms_id: set([]) }] },
      { stsl_type: "named_range", stsl_styles: sparse(ranges) },
      { stsl_type: "paragraph", stsl_styles: sparse(paragraphStyles) },
      { stsl_type: "row", stsl_styles: [] },
      { stsl_type: "suppress_feature", stsl_styles: [{ sfs_sst: false }] },
      { stsl_type: "tbl", stsl_styles: [] },
      { stsl_type: "text", stsl_styles: sparse(textStyles) },
    ],
    dsl_metastyleslices: META_STYLE_SLICES,
    dsl_suggestedinsertions: { sgsl_sugg: [] },
    dsl_suggesteddeletions: { sgsl_sugg: [] },
    dsl_entitypositionmap: {},
    dsl_entitymap: entities,
    dsl_entitytypemap: entityTypes,
    dsl_drawingrevisionaccesstokenmap: {},
    dsl_relateddocslices: {},
    dsl_nestedmodelmap: {},
  };
  const wrapped = {
    dih: Math.floor(rnd() * 2 ** 32),
    data: JSON.stringify({ resolved, autotext_content: {} }),
    edi: "",
    edrk: "",
    dct: "kix",
    ds: false,
    cses: false,
    sm: "other",
    si: "",
  };
  return { text, json: JSON.stringify(wrapped) };
}
