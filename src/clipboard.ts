/** Clipboard helpers kept free of Obsidian imports so they can be tested. */

type ClipboardItemCtor = new (items: Record<string, Blob>) => ClipboardItem;

/**
 * Puts HTML on the clipboard, with plain text for apps that take only text. Throws when the
 * platform can't write HTML, since a text-only copy would lose the links that carry the citations.
 */
export async function writeHtml(
  html: string,
  text: string,
  clipboard: Pick<Clipboard, "write"> | undefined = globalThis.navigator?.clipboard,
  Item: ClipboardItemCtor | undefined = globalThis.ClipboardItem,
): Promise<void> {
  if (!clipboard?.write || !Item) throw new Error("This device can't copy formatted text.");
  await clipboard.write([
    new Item({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([text], { type: "text/plain" }),
    }),
  ]);
}
