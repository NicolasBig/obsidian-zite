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

/**
 * Puts several types on the clipboard at once, custom ones included, through a copy event.
 * The async clipboard API only writes text, HTML and images; a copy event's DataTransfer takes
 * any type, which Chromium and WebKit hand to the page that receives the paste.
 */
/** The browser refused a copy because it didn't follow a keypress or click closely enough. */
export class CopyRefusedError extends Error {
  constructor() {
    super("The clipboard refused the copy.");
    this.name = "CopyRefusedError";
  }
}

export function copyTypes(data: Record<string, string>, doc: Document = document): void {
  let written = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    for (const [type, value] of Object.entries(data)) e.clipboardData.setData(type, value);
    e.preventDefault();
    written = true;
  };
  doc.addEventListener("copy", onCopy, true);
  try {
    doc.execCommand("copy");
  } finally {
    doc.removeEventListener("copy", onCopy, true);
  }
  if (!written) throw new CopyRefusedError();
}
