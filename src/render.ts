import { type Range, Prec, StateEffect, StateField, EditorState, Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { Menu, Notice, editorLivePreviewField, sanitizeHTMLToDom, setTooltip } from "obsidian";
import {
  type CitationGroup,
  type CitationIndex,
  type ItemRef,
  annotationOpenUri,
  escapeLinkText,
  indexCitations,
  itemId,
  itemUri,
  parseCitationUri,
  parseItemUri,
  bibliographyHeadingLine,
} from "./citations.ts";
import { type AnnotationInfo, annotationRef, annotationSummary, hasImage, linkPage } from "./annotations.ts";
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

/** What citations of annotations need: the annotation cache and how to show them. */
export interface AnnotationView {
  cache: ItemCache<AnnotationInfo>;
  /** Whether citations show the annotation's page */
  showPages: () => boolean;
  /** Whether image annotations show their crop */
  showImages: () => boolean;
  /** The image annotation's crop as a data URL, or null if Zotero has not rendered it here */
  readCrop: (a: AnnotationInfo) => Promise<string | null>;
}

/** The links of one citation: each cited item, its link text, and the annotation it points into. */
export interface CitationLinks {
  refs: ItemRef[];
  texts: string[];
  annotations: (string | undefined)[];
}

const NO_IMAGE = "Image will load after opening the PDF in Zotero.";

const ANNOTATION_STATUS: Record<Exclude<ItemState, "loaded">, string> = {
  loading: "Loading the highlight from Zotero…",
  missing: "This highlight is no longer in Zotero.",
  failed: "Could not load the highlight from Zotero.",
};

export function renderCitation(
  group: CitationLinks,
  index: CitationIndex,
  cache: ItemCache,
  format: CitationFormat,
  annotations: AnnotationView,
): HTMLElement {
  const links = group.refs.map((item, i) => ({ item, annotation: group.annotations[i] }));
  const annotationRefs = links.map(annotationRef);
  annotations.cache.request(annotationRefs.filter((r): r is ItemRef => r !== null));
  const getAnnotation = (ref: ItemRef) => annotations.cache.get(ref);
  const nums = group.refs.map((r) => index.numbers.get(itemId(r)) ?? 0);
  const noteStyle = styleCitations(index, cache);
  const shown = displayCitation(
    format,
    nums,
    group.refs.map((r) => cache.get(r)?.citation),
    group.texts,
    noteStyle[0],
    annotations.showPages() ? links.map((l) => linkPage(l, getAnnotation)) : [],
  );
  const el = createSpan({ cls: "zite-cite" });
  // Author-date text can be long, so let it wrap like prose; numbers stay together.
  if (/\p{L}/u.test(shown.text)) el.addClass("zite-cite-text");
  if (shown.superscript) el.createEl("sup", { text: shown.text });
  else el.setText(shown.text);
  const marker = bibliographyMarker(format, noteStyle);
  const order = group.refs.map((_, i) => i).sort((a, b) => nums[a] - nums[b]);
  const entryText = (i: number) => tooltipText(group.refs[i], marker?.(nums[i]) ?? "", cache, group.texts[i]);
  {
    // The same card for every citation: image annotations show their crop, and a plain item looks
    // the same as one with a highlight rather than falling back to Obsidian's tooltip.
    const entries = new Map<string, { text: string; annotations: ItemRef[] }>();
    for (const i of order) {
      const text = entryText(i);
      const entry = entries.get(text) ?? { text, annotations: [] };
      const ref = annotationRefs[i];
      if (ref && !entry.annotations.some((r) => r.key === ref.key)) entry.annotations.push(ref);
      entries.set(text, entry);
    }
    // Not aria-label: Obsidian shows that as a tooltip too, on top of the card.
    el.setAttr("aria-description", [...entries.keys()].join("\n\n"));
    attachHoverCard(el, () => {
      const card = createDiv({ cls: "zite-hover-card" });
      for (const entry of entries.values()) {
        const block = card.createDiv({ cls: "zite-hover-entry" });
        block.createDiv({ cls: "zite-hover-reference", text: entry.text });
        for (const ref of entry.annotations) {
          renderAnnotation(block, ref, links.find((l) => l.annotation === ref.key)!.item, annotations);
        }
      }
      return card;
    });
  }
  el.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openExternal(citationTarget(links[0], getAnnotation));
  });
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menu = new Menu();
    const seen = new Set<string>();
    let firstHighlight: number | null = null;
    for (const i of order) {
      const ref = annotationRefs[i];
      const a = ref && getAnnotation(ref);
      if (!a || seen.has(a.ref.key)) continue;
      seen.add(a.ref.key);
      firstHighlight ??= i;
      const summary = annotationSummary(a);
      const short = summary.length > 60 ? `${summary.slice(0, 57)}…` : summary;
      menu.addItem((item) =>
        item
          .setTitle(`Open in Zotero: ${short}`)
          .setIcon("file-text")
          .onClick(() => openExternal(annotationOpenUri(a.ref.groupId, a.attachmentKey, a.ref.key))),
      );
    }
    // Zotero's reader opens only files on this computer; a highlight on a file that isn't downloaded
    // opens nothing, so offer the item as well.
    if (firstHighlight !== null) {
      const ref = group.refs[firstHighlight];
      menu.addItem((item) =>
        item.setTitle("Show item in Zotero").setIcon("book-open").onClick(() => openExternal(itemUri(ref))),
      );
    }
    addCopyKeyItems(menu, order.map((i) => group.refs[i]), order.map((i) => group.texts[i]));
    menu.showAtMouseEvent(e);
  });
  return el;
}

/** Where a click goes: the annotation in Zotero's reader once known, else the item in Zotero. */
function citationTarget(
  link: { item: ItemRef; annotation?: string },
  get: (ref: ItemRef) => AnnotationInfo | undefined,
): string {
  const ref = annotationRef(link);
  const a = ref ? get(ref) : undefined;
  return a ? annotationOpenUri(a.ref.groupId, a.attachmentKey, a.ref.key) : itemUri(link.item);
}

/** One annotation in the hover card: its quote, comment and page, or its image. */
function renderAnnotation(parent: HTMLElement, ref: ItemRef, item: ItemRef, view: AnnotationView): void {
  const box = parent.createDiv({ cls: "zite-hover-annotation" });
  const a = view.cache.get(ref);
  if (!a) {
    const state = view.cache.state(ref);
    box.createDiv({ cls: "zite-hover-status", text: ANNOTATION_STATUS[state === "loaded" ? "loading" : state] });
    return;
  }
  if (a.parentKey === null) {
    // The file lookup found nothing: trashed, deleted, or no longer attached to an item.
    box.createDiv({ cls: "zite-hover-status", text: "This highlight's file is not in Zotero." });
  } else if (a.parentKey !== item.key) {
    box.createDiv({
      cls: "zite-hover-status",
      text: "This highlight's file now belongs to a different Zotero item.",
    });
  }
  if (hasImage(a) && view.showImages()) {
    const holder = box.createDiv({ cls: "zite-hover-image" });
    void view.readCrop(a).then((url) => {
      if (url) holder.createEl("img", { attr: { src: url, alt: a.comment || "Image annotation" } });
      else holder.createDiv({ cls: "zite-hover-status", text: NO_IMAGE });
    });
  }
  if (a.text) box.createDiv({ cls: "zite-hover-quote", text: `“${a.text}”` });
  if (a.comment) box.createDiv({ cls: "zite-hover-comment", text: a.comment });
  if (a.pageLabel) box.createDiv({ cls: "zite-hover-page", text: `Page ${a.pageLabel}` });
}

/** Hide functions of the hover cards showing now, so the plugin can close them when it unloads. */
const openCards = new Set<() => void>();

/** Closes any hover card left open, and its document listeners and timer. */
export function closeHoverCards(): void {
  for (const hide of [...openCards]) hide();
}

/** Shows a card above el while the pointer is over it. */
function attachHoverCard(el: HTMLElement, build: () => HTMLElement): void {
  let card: HTMLElement | null = null;
  let resize: ResizeObserver | null = null;
  let watch: number | null = null;
  let doc = el.ownerDocument;
  // A re-render can replace the citation under the pointer, so it never sees mouseleave; the
  // document's own events take the card down then, and on scroll or a keypress.
  const onMove = (e: Event) => {
    const target = e.target as Node | null;
    if (!el.isConnected || !target || !el.contains(target)) hide();
  };
  const hide = () => {
    openCards.delete(hide);
    resize?.disconnect();
    resize = null;
    if (watch !== null) doc.defaultView?.clearInterval(watch);
    watch = null;
    card?.remove();
    card = null;
    doc.removeEventListener("mousemove", onMove, true);
    doc.removeEventListener("wheel", hide, true);
    doc.removeEventListener("scroll", hide, true);
    doc.removeEventListener("keydown", hide, true);
  };
  /** Above the citation when it fits, else below. Runs again as an image loads and the card grows. */
  const place = () => {
    if (!card) return;
    const rect = el.getBoundingClientRect();
    const view = doc.documentElement;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    card.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, view.clientWidth - width - 8))}px`;
    const top = rect.top - height - 8 >= 8 ? rect.top - height - 8 : rect.bottom + 8;
    card.style.top = `${Math.max(8, top)}px`;
  };
  el.addEventListener("mouseenter", () => {
    hide();
    // The note may sit in a pop-out window, with its own document.
    doc = el.ownerDocument;
    doc.addEventListener("mousemove", onMove, true);
    doc.addEventListener("wheel", hide, true);
    doc.addEventListener("scroll", hide, true);
    doc.addEventListener("keydown", hide, true);
    // A re-render or a closed tab can remove the citation while the pointer stays still.
    watch = doc.defaultView?.setInterval(() => {
      if (!el.isConnected) hide();
    }, 250) ?? null;
    card = build();
    doc.body.appendChild(card);
    openCards.add(hide);
    place();
    resize = new ResizeObserver(place);
    resize.observe(card);
  });
  el.addEventListener("mouseleave", hide);
  el.addEventListener("click", hide);
  el.addEventListener("contextmenu", hide);
}

/** The note's references as plain text, numbered as the list shows them, one per line. */
export function referencesText(index: CitationIndex, cache: ItemCache, format: CitationFormat): string {
  const fallback = fallbackTexts(index);
  const marker = bibliographyMarker(format, styleCitations(index, cache));
  const lines = index.items.map((ref, i) => {
    const html = cache.get(ref)?.bibHtml;
    const text = html ? plainText(html) : (fallback.get(itemId(ref)) ?? ref.key);
    return marker ? `${marker(i + 1)} ${text}` : text;
  });
  if (!marker) lines.sort((a, b) => a.localeCompare(b));
  return lines.join("\n");
}

/** The note's cited items as one citation: pasted in another note, Zite draws the same list there. */
export function referencesCitations(index: CitationIndex): string {
  const fallback = fallbackTexts(index);
  return index.items.map((ref) => `[${escapeLinkText(fallback.get(itemId(ref)) ?? ref.key)}](${itemUri(ref)})`).join(" ");
}

async function copyText(text: string, done: string): Promise<void> {
  await navigator.clipboard.writeText(text);
  new Notice(done);
}

/** Right-click menu items that copy the whole list. */
export function addCopyReferencesItems(menu: Menu, index: CitationIndex, cache: ItemCache, format: CitationFormat): void {
  menu.addItem((item) =>
    item
      .setTitle("Copy references as text")
      .setIcon("copy")
      .onClick(() => void copyText(referencesText(index, cache, format), "References copied as text.")),
  );
  menu.addItem((item) =>
    item
      .setTitle("Copy references as citations")
      .setIcon("quote")
      .onClick(
        () =>
          void copyText(
            referencesCitations(index),
            "Citations copied. Paste them in another note to get the same References list there.",
          ),
      ),
  );
}

export function renderBibliography(
  index: CitationIndex,
  cache: ItemCache,
  heading: string,
  format: CitationFormat,
): HTMLElement {
  const root = createDiv({ cls: "zite-bibliography" });
  // Empty when the note has its own heading for the list, which then sits right under it.
  if (heading) root.createDiv({ cls: "zite-bibliography-heading", text: heading });
  const errors = new Set(index.items.map((r) => cache.error(r)).filter((e): e is string => e !== undefined));
  errors.forEach((text) => root.createDiv({ cls: "zite-bibliography-error", text }));
  const fallback = fallbackTexts(index);
  const marker = bibliographyMarker(format, styleCitations(index, cache));
  const list = root.createEl("ol", { cls: "zite-bibliography-list" });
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
    list.addClass("zite-bibliography-unnumbered");
  }
  entries.forEach(({ ref, n }) => {
    const li = list.createEl("li", { cls: "zite-bibliography-entry" });
    if (marker) {
      // Only on the number, so the entry's text and links keep their usual menu.
      const number = li.createSpan({ cls: "zite-bibliography-number", text: marker(n) });
      number.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const menu = new Menu();
        addCopyKeyItems(menu, [ref], [ref.key]);
        menu.addSeparator();
        addCopyReferencesItems(menu, index, cache, format);
        menu.showAtMouseEvent(e);
      });
    }
    const body = li.createSpan({ cls: "zite-bibliography-text" });
    const item = cache.get(ref);
    if (item?.bibHtml) {
      body.appendChild(sanitizeHTMLToDom(item.bibHtml));
    } else {
      body.setText(fallback.get(itemId(ref)) ?? ref.key);
      body.createSpan({ cls: "zite-bibliography-status", text: STATUS[cache.state(ref)] });
    }
    const links = li.createSpan({ cls: "zite-bibliography-links" });
    const article = item ? articleLink(item.csl) : null;
    if (article) {
      links.createEl("a", { text: "Article", href: article.href, title: article.title, cls: "external-link" });
    }
    links.createEl("a", { text: "Zotero", href: itemUri(ref), cls: "external-link zite-zotero-link" });
    // A button, not a link, so the click handler below that opens hrefs leaves it alone.
    const copy = links.createEl("button", {
      text: "Copy key",
      cls: "zite-copy-key",
      attr: { type: "button", "aria-label": `Copy Zotero item key ${ref.key}` },
    });
    copy.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void copyItemKey(ref);
    });
  });
  root.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menu = new Menu();
    addCopyReferencesItems(menu, index, cache, format);
    menu.showAtMouseEvent(e);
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
  // instanceOf, not instanceof: before Obsidian 1.16 (minAppVersion is 1.15), instanceof fails on a
  // node from a pop-out window. The typings mark instanceOf deprecated since 1.16; that warning stays
  // until minAppVersion reaches 1.16.
  return !!node?.instanceOf(HTMLAnchorElement) && parseItemUri(node.getAttr("href") ?? "") !== null;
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
  annotations: AnnotationView,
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
    const parsed = members.map((a) => parseCitationUri(a.getAttr("href") ?? "")!);
    const refs = parsed.map((p) => p.item);
    // Links the note-level index does not know (such as reference-style links) stay as links.
    if (refs.some((r) => !index.numbers.has(itemId(r)))) continue;
    cache.request(refs);
    first.replaceWith(
      renderCitation(
        { refs, texts: members.map((a) => a.textContent ?? ""), annotations: parsed.map((p) => p.annotation) },
        index,
        cache,
        format,
        annotations,
      ),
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
    private annotations: AnnotationView,
    private key: string,
  ) {
    super();
  }
  eq(other: CitationWidget): boolean {
    return other.key === this.key;
  }
  toDOM(): HTMLElement {
    return renderCitation(
      {
        refs: this.group.links.map((l) => l.item),
        texts: this.group.links.map((l) => l.text),
        annotations: this.group.links.map((l) => l.annotation),
      },
      this.index,
      this.cache,
      this.format,
      this.annotations,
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

const FROZEN_MARK = /<!--zite [^-]*-->|<!--\/zite-->|<!--zite-refs-->|<!--\/zite-refs-->/g;

export function livePreviewExtension(
  cache: ItemCache,
  heading: () => string,
  format: () => CitationFormat,
  annotations: AnnotationView,
) {
  const decorate = (state: EditorState, index: CitationIndex | null): DecorationSet => {
    if (!index) return Decoration.none;
    const sel = state.selection.ranges;
    const ranges: Range<Decoration>[] = [];
    // Citations converted to text keep their links in HTML comments, which live preview would show
    // as long encoded strings: hide them, unless the cursor is on one.
    for (const m of state.doc.toString().matchAll(FROZEN_MARK)) {
      const from = m.index;
      const to = from + m[0].length;
      if (!sel.some((r) => r.from <= to && r.to >= from)) ranges.push(Decoration.replace({}).range(from, to));
    }
    if (!index.items.length) return Decoration.set(ranges, true);
    cache.request(index.items);
    const fmt = format();
    const order = index.items.map(itemId).join(",");
    for (const group of index.groups) {
      const touched = sel.some((r) => r.from <= group.to && r.to >= group.from);
      if (touched) continue;
      const links = group.links.map((l) => `${itemId(l.item)}|${l.annotation ?? ""}|${l.text}`).join(";");
      const key = `${links}#${order}#${cache.version}#${annotations.cache.version}#${annotations.showPages()}#${fmt}`;
      ranges.push(
        Decoration.replace({ widget: new CitationWidget(group, index, cache, fmt, annotations, key) }).range(
          group.from,
          group.to,
        ),
      );
    }
    const own = bibliographyHeadingLine(state.doc.toString(), heading());
    // The note's References heading holds the list: delete it and the list goes too. Only with no
    // heading set at all does the list go at the end of the note.
    if (own < 0 && heading().trim()) return Decoration.set(ranges, true);
    const end = own >= 0 ? state.doc.line(own + 1).to : state.doc.length;
    const shown = "";
    // The list may sit under a heading above later citations, so let Decoration.set sort them.
    ranges.push(
      Decoration.widget({
        widget: new BibliographyWidget(index, cache, shown, fmt, `${order}#${cache.version}#${shown}#${fmt}`),
        block: true,
        side: 1,
      }).range(end),
    );
    return Decoration.set(ranges, true);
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
