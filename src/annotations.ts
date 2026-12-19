/** Zotero annotations (PDF highlights, notes and image crops). Pure helpers with no Obsidian or DOM APIs. */
import type { ItemRef } from "./citations.ts";

export interface AnnotationInfo {
  /** The annotation itself: its library and key */
  ref: ItemRef;
  /** highlight, underline, note, text, image or ink */
  type: string;
  /** The highlighted or underlined text; empty for other types */
  text: string;
  comment: string;
  /** The page label printed on the page, such as "12", "xii" or "e1234"; may be empty */
  pageLabel: string;
  /** The file (PDF, EPUB or snapshot) the annotation is on */
  attachmentKey: string;
  /** The item that file belongs to, or null for a standalone file */
  parentKey: string | null;
}

/** The fields of an annotation item as Zotero's API returns them under data */
export interface AnnotationData {
  itemType: string;
  parentItem?: string;
  annotationType?: string;
  annotationText?: string;
  annotationComment?: string;
  annotationPageLabel?: string;
}

/**
 * Turns annotation items into AnnotationInfo, given each attachment's parent (null for a
 * standalone file). Items that are not annotations are skipped.
 */
export function toAnnotations(
  groupId: string | null,
  items: { key: string; data: AnnotationData }[],
  attachmentParents: Map<string, string | null>,
): AnnotationInfo[] {
  const out: AnnotationInfo[] = [];
  for (const { key, data } of items) {
    if (data.itemType !== "annotation" || !data.parentItem) continue;
    out.push({
      ref: { groupId, key },
      type: data.annotationType ?? "",
      text: (data.annotationText ?? "").trim(),
      comment: (data.annotationComment ?? "").trim(),
      pageLabel: (data.annotationPageLabel ?? "").trim(),
      attachmentKey: data.parentItem,
      parentKey: attachmentParents.get(data.parentItem) ?? null,
    });
  }
  return out;
}

/** True for annotations Zotero keeps as an image: rectangle selections and drawings. */
export function hasImage(a: AnnotationInfo): boolean {
  return a.type === "image" || a.type === "ink";
}

/**
 * Where Zotero keeps an image annotation's rendered crop, relative to its data directory
 * (Zotero.Annotations.getCacheImagePath). The local API does not serve these.
 */
export function cacheImagePath(groupId: string | null, key: string): string[] {
  return groupId ? ["cache", "groups", groupId, `${key}.png`] : ["cache", "library", `${key}.png`];
}

/** One line for lists: the quote, else the comment, else what kind of annotation it is. */
export function annotationSummary(a: AnnotationInfo): string {
  if (a.text) return `“${a.text}”`;
  if (a.comment) return a.comment;
  return hasImage(a) ? "Image" : "Note";
}

/** "p. 3" or "pp. 3, 7"; repeats are dropped, order is kept. Empty labels are ignored. */
export function pagesText(pages: (string | undefined)[]): string {
  const unique = [...new Set(pages.filter((p): p is string => !!p))];
  if (!unique.length) return "";
  return `${unique.length === 1 ? "p." : "pp."} ${unique.join(", ")}`;
}

/** The annotation a citation link points into, as a ref for the annotation cache. */
export function annotationRef(link: { item: ItemRef; annotation?: string }): ItemRef | null {
  return link.annotation ? { groupId: link.item.groupId, key: link.annotation } : null;
}

/**
 * The page to cite for a link: its annotation's page label, if the annotation is known and still
 * belongs to the cited item. An annotation whose file moved to another item gives no page.
 */
export function linkPage(
  link: { item: ItemRef; annotation?: string },
  get: (ref: ItemRef) => AnnotationInfo | undefined,
): string | undefined {
  const ref = annotationRef(link);
  const a = ref ? get(ref) : undefined;
  return a && a.parentKey === link.item.key && a.pageLabel ? a.pageLabel : undefined;
}
