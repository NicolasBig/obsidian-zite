import { Menu, Notice } from "obsidian";
import { type ItemRef, itemId } from "./citations.ts";

/**
 * Copies a Zotero item key. Zotero's citation dialog (Add/Edit Citation in Google Docs or Word)
 * matches an exact item key, so pasting it finds the item without Better BibTeX citation keys.
 */
export async function copyItemKey(ref: ItemRef): Promise<void> {
  try {
    await navigator.clipboard.writeText(ref.key);
    new Notice(`Copied Zotero item key ${ref.key}. Paste it into Zotero's citation search, such as Zotero → Add/Edit Citation in Google Docs.`);
  } catch {
    new Notice(`Could not copy to the clipboard. The Zotero item key is ${ref.key}.`, 10000);
  }
}

/** Adds one "copy key" item per distinct item: a plain title for one item, the link text for several. */
export function addCopyKeyItems(menu: Menu, refs: ItemRef[], texts: string[]): void {
  const seen = new Set<string>();
  const entries: { ref: ItemRef; text: string }[] = [];
  refs.forEach((ref, i) => {
    if (seen.has(itemId(ref))) return;
    seen.add(itemId(ref));
    entries.push({ ref, text: texts[i] ?? ref.key });
  });
  for (const { ref, text } of entries) {
    menu.addItem((item) =>
      item
        .setTitle(entries.length === 1 ? "Copy Zotero item key" : `Copy Zotero item key: ${text}`)
        .setIcon("copy")
        .onClick(() => void copyItemKey(ref)),
    );
  }
}
