import { Prec, RangeSetBuilder, StateEffect, StateField, EditorState, Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { Menu, editorLivePreviewField, sanitizeHTMLToDom, setTooltip } from "obsidian";
import {
  type CitationGroup,
  type CitationIndex,
  type ItemRef,
  indexCitations,
  itemId,
  itemUri,
  parseItemUri,
} from "./citations.ts";
import { ItemCache, type ItemState } from "./cache.ts";
import { addCopyKeyItems, copyItemKey } from "./copy.ts";
import { articleLink } from "./csl.ts";
import { type CitationFormat, type StyleCitation, bibliographyMarker, displayCitation } from "./display.ts";
import { plainText } from "./zotero.ts";

/** Text of the first link that cites each item, shown when Zotero cannot supply an entry. */
function fallbackTexts(index: CitationIndex): Map<string, string> {
  const texts = new Map<string, string>();
  for (const g of index.groups) for (const l of g.links) {
    const id = itemId(l.item);
    if (!texts.has(id)) texts.set(id, l.text);
  }
  return texts;
}

function openExternal(url: string): void {
  window.open(url);
}

const STATUS: Record<ItemState, string> = {
  loaded: "",
  loading: " (loading…)",
  missing: " (not found in Zotero)",
  failed: " (could not load from Zotero)",
};

function tooltipText(ref: ItemRef, marker: string, cache: ItemCache, fallback: string): string {
  const prefix = marker ? `${marker} ` : "";
  const item = cache.get(ref);
  if (item?.bibHtml) return prefix + plainText(item.bibHtml);
  return `${prefix}${fallback}${STATUS[cache.state(ref)]}`;
}

/** Citations Zotero has returned so far for the note's items. */
function styleCitations(index: CitationIndex, cache: ItemCache): StyleCitation[] {
  return index.items.map((r) => cache.get(r)?.citation).filter((c): c is StyleCitation => c !== undefined);
}

export function renderCitation(
  group: { refs: ItemRef[]; texts: string[] },
  index: CitationIndex,
  cache: ItemCache,
  format: CitationFormat,
): HTMLElement {
  const nums = group.refs.map((r) => index.numbers.get(itemId(r)) ?? 0);
  const noteStyle = styleCitations(index, cache);
  const shown = displayCitation(
    format,
    nums,
    group.refs.map((r) => cache.get(r)?.citation),
    group.texts,
    noteStyle[0],
  );
  const el = createSpan({ cls: "zotsidian-cite" });
  // Author-date text can be long, so let it wrap like prose; numbers stay together.
  if (/\p{L}/u.test(shown.text)) el.addClass("zotsidian-cite-text");
  if (shown.superscript) el.createEl("sup", { text: shown.text });
  else el.setText(shown.text);
  const marker = bibliographyMarker(format, noteStyle);
  const order = group.refs.map((_, i) => i).sort((a, b) => nums[a] - nums[b]);
  const unique = [
    ...new Set(order.map((i) => tooltipText(group.refs[i], marker?.(nums[i]) ?? "", cache, group.texts[i]))),
  ];
  setTooltip(el, unique.join("\n\n"), { placement: "top" });
  el.setAttr("aria-label", unique.join("\n\n"));
  el.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openExternal(itemUri(group.refs[0]));
  });
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menu = new Menu();
    addCopyKeyItems(menu, order.map((i) => group.refs[i]), order.map((i) => group.texts[i]));
    menu.showAtMouseEvent(e);
  });
  return el;
}

export function renderBibliography(
  index: CitationIndex,
  cache: ItemCache,
  heading: string,
  format: CitationFormat,
): HTMLElement {
  const root = createDiv({ cls: "zotsidian-bibliography" });
  root.createDiv({ cls: "zotsidian-bibliography-heading", text: heading });
  const errors = new Set(index.items.map((r) => cache.error(r)).filter((e): e is string => e !== undefined));
  errors.forEach((text) => root.createDiv({ cls: "zotsidian-bibliography-error", text }));
  const fallback = fallbackTexts(index);
  const marker = bibliographyMarker(format, styleCitations(index, cache));
  const list = root.createEl("ol", { cls: "zotsidian-bibliography-list" });
  // A style that cites by author or note lists entries without numbers, alphabetically.
  let entries = index.items.map((ref, i) => ({ ref, n: i + 1 }));
  if (!marker) {
    const sortText = (ref: ItemRef) => {
      const html = cache.get(ref)?.bibHtml;
      return html ? plainText(html) : (fallback.get(itemId(ref)) ?? ref.key);
    };
    const keyed = entries.map((e) => ({ ...e, text: sortText(e.ref) }));
    keyed.sort((a, b) => a.text.localeCompare(b.text));
    entries = keyed;
    list.addClass("zotsidian-bibliography-unnumbered");
  }
  entries.forEach(({ ref, n }) => {
    const li = list.createEl("li", { cls: "zotsidian-bibliography-entry" });
    if (marker) {
      // Only on the number, so the entry's text and links keep their usual menu.
      const number = li.createSpan({ cls: "zotsidian-bibliography-number", text: marker(n) });
      number.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const menu = new Menu();
        addCopyKeyItems(menu, [ref], [ref.key]);
        menu.showAtMouseEvent(e);
      });
    }
    const body = li.createSpan({ cls: "zotsidian-bibliography-text" });
    const item = cache.get(ref);
    if (item?.bibHtml) {
      body.appendChild(sanitizeHTMLToDom(item.bibHtml));
    } else {
      body.setText(fallback.get(itemId(ref)) ?? ref.key);
      body.createSpan({ cls: "zotsidian-bibliography-status", text: STATUS[cache.state(ref)] });
    }
    const links = li.createSpan({ cls: "zotsidian-bibliography-links" });
    const article = item ? articleLink(item.csl) : null;
    if (article) {
      links.createEl("a", { text: "Article", href: article.href, title: article.title, cls: "external-link" });
    }
    links.createEl("a", { text: "Zotero", href: itemUri(ref), cls: "external-link zotsidian-zotero-link" });
    // A button, not a link, so the click handler below that opens hrefs leaves it alone.
    const copy = links.createEl("button", {
      text: "Copy key",
      cls: "zotsidian-copy-key",
      attr: { type: "button", "aria-label": `Copy Zotero item key ${ref.key}` },
    });
    copy.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void copyItemKey(ref);
    });
  });
  root.querySelectorAll("a").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openExternal(a.getAttr("href") ?? "");
    }),
  );
  return root;
}

// ---------- Reading view ----------

function citationAnchor(node: Node | null): node is HTMLAnchorElement {
  return node instanceof HTMLAnchorElement && parseItemUri(node.getAttr("href") ?? "") !== null;
}

function blankText(node: Node | null): boolean {
  return node?.nodeType === Node.TEXT_NODE && /^[ \t]*$/.test(node.textContent ?? "");
}

/** Replaces zotero:// links in a rendered section with numbers, using the numbering of the whole note. */
export function processReadingSection(
  el: HTMLElement,
  index: CitationIndex,
  cache: ItemCache,
  format: CitationFormat,
): void {
  const anchors = Array.from(el.querySelectorAll("a")).filter(citationAnchor);
  const done = new Set<HTMLAnchorElement>();
  for (const first of anchors) {
    if (done.has(first)) continue;
    const members: HTMLAnchorElement[] = [first];
    const between: Node[] = [];
    let node = first.nextSibling;
    const gap: Node[] = [];
    while (node && (blankText(node) || citationAnchor(node))) {
      if (citationAnchor(node)) {
        members.push(node);
        between.push(...gap);
        gap.length = 0;
      } else gap.push(node);
      node = node.nextSibling;
    }
    members.forEach((a) => done.add(a));
    const refs = members.map((a) => parseItemUri(a.getAttr("href") ?? "")!);
    // Links the note-level index does not know (such as reference-style links) stay as links.
    if (refs.some((r) => !index.numbers.has(itemId(r)))) continue;
    cache.request(refs);
    first.replaceWith(
      renderCitation({ refs, texts: members.map((a) => a.textContent ?? "") }, index, cache, format),
    );
    for (const a of members.slice(1)) a.remove();
    for (const n of between) n.parentNode?.removeChild(n);
  }
}

// ---------- Live preview ----------

export const refreshCitations = StateEffect.define<null>();

class CitationWidget extends WidgetType {
  constructor(
    private group: CitationGroup,
    private index: CitationIndex,
    private cache: ItemCache,
    private format: CitationFormat,
    private key: string,
  ) {
    super();
  }
  eq(other: CitationWidget): boolean {
    return other.key === this.key;
  }
  toDOM(): HTMLElement {
    return renderCitation(
      { refs: this.group.links.map((l) => l.item), texts: this.group.links.map((l) => l.text) },
      this.index,
      this.cache,
      this.format,
    );
  }
}

class BibliographyWidget extends WidgetType {
  constructor(
    private index: CitationIndex,
    private cache: ItemCache,
    private heading: string,
    private format: CitationFormat,
    private key: string,
  ) {
    super();
  }
  eq(other: BibliographyWidget): boolean {
    return other.key === this.key;
  }
  toDOM(): HTMLElement {
    return renderBibliography(this.index, this.cache, this.heading, this.format);
  }
}

interface LiveState {
  index: CitationIndex | null;
  decorations: DecorationSet;
}

export function livePreviewExtension(cache: ItemCache, heading: () => string, format: () => CitationFormat) {
  const decorate = (state: EditorState, index: CitationIndex | null): DecorationSet => {
    if (!index || !index.items.length) return Decoration.none;
    cache.request(index.items);
    const fmt = format();
    const order = index.items.map(itemId).join(",");
    const builder = new RangeSetBuilder<Decoration>();
    const sel = state.selection.ranges;
    for (const group of index.groups) {
      const touched = sel.some((r) => r.from <= group.to && r.to >= group.from);
      if (touched) continue;
      const key = `${group.links.map((l) => `${itemId(l.item)}|${l.text}`).join(";")}#${order}#${cache.version}#${fmt}`;
      builder.add(
        group.from,
        group.to,
        Decoration.replace({ widget: new CitationWidget(group, index, cache, fmt, key) }),
      );
    }
    const end = state.doc.length;
    builder.add(
      end,
      end,
      Decoration.widget({
        widget: new BibliographyWidget(index, cache, heading(), fmt, `${order}#${cache.version}#${heading()}#${fmt}`),
        block: true,
        side: 1,
      }),
    );
    return builder.finish();
  };

  const indexFor = (state: EditorState): CitationIndex | null =>
    state.field(editorLivePreviewField, false) ? indexCitations(state.doc.toString()) : null;

  // Highest precedence so these widgets win over Obsidian's own link decorations on the same range.
  const field = StateField.define<LiveState>({
    create(state) {
      const index = indexFor(state);
      return { index, decorations: decorate(state, index) };
    },
    update(value: LiveState, tr: Transaction) {
      const modeChanged =
        tr.startState.field(editorLivePreviewField, false) !== tr.state.field(editorLivePreviewField, false);
      if (tr.docChanged || modeChanged) {
        const index = indexFor(tr.state);
        return { index, decorations: decorate(tr.state, index) };
      }
      if (tr.selection || tr.effects.some((e) => e.is(refreshCitations))) {
        return { index: value.index, decorations: decorate(tr.state, value.index) };
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });
  return Prec.highest(field);
}
