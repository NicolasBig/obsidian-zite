/**
 * Safari keeps a page's custom clipboard types (such as Google Docs' slice) in one macOS
 * pasteboard entry, com.apple.WebKit.custom-pasteboard-data, and hands them only to pages of
 * the origin that wrote them. Obsidian runs on Chromium, which writes its own entry that Safari
 * ignores, so for Safari we add WebKit's entry ourselves, as written by Docs in Safari
 * (captured December 2026):
 *
 *   u32 version (1), string origin,
 *   u64 count, then count × (string type, string value or null),
 *   u64 count, then count × string type (the order types were set in).
 *
 * Integers are little-endian. A string is u32 length, a u8 flag (1: Latin-1 bytes follow,
 * 0: UTF-16LE), then the characters; a null string is length 0xFFFFFFFF alone.
 */

import { execFile } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

export const WEBKIT_CUSTOM_TYPE = "com.apple.WebKit.custom-pasteboard-data";
export const DOCS_ORIGIN = "https://docs.google.com";

/** Every character fits in one byte (U+0000 to U+00FF). */
function isLatin1(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xff) return false;
  return true;
}

export function encodeWebKitCustomData(origin: string, data: [string, string | null][]): Uint8Array {
  const parts: number[] = [];
  const u32 = (n: number) => parts.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  const u64 = (n: number) => {
    u32(n);
    u32(0);
  };
  const str = (s: string | null) => {
    if (s === null) return u32(0xffffffff);
    u32(s.length);
    const latin1 = isLatin1(s);
    parts.push(latin1 ? 1 : 0);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (latin1) parts.push(c);
      else parts.push(c & 0xff, c >>> 8);
    }
  };
  u32(1);
  str(origin);
  u64(data.length);
  for (const [type, value] of data) {
    str(type);
    str(value);
  }
  u64(data.length);
  for (const [type] of data) str(type);
  return Uint8Array.from(parts);
}

// A process can only add to a pasteboard it owns, and Chromium (Obsidian) wrote this one. So
// take ownership: save every type's data, clear, declare them plus the new type, and set them
// all again, byte for byte.
const ADD_TYPE_SCRIPT = `
ObjC.import("AppKit");
function run(argv) {
  const data = $.NSData.dataWithContentsOfFile(argv[0]);
  const board = $.NSPasteboard.generalPasteboard;
  const types = ObjC.deepUnwrap(board.types).filter((t) => t !== argv[1]);
  // Something else was copied since our copy: leave it alone.
  const expected = $.NSString.stringWithContentsOfFileEncodingError(argv[2], $.NSUTF8StringEncoding, $());
  const text = board.stringForType("public.utf8-plain-text");
  if (!types.includes("org.chromium.web-custom-data") || text.isNil() || !text.isEqualToString(expected)) return "changed";
  const saved = types.map((t) => [t, board.dataForType(t)]);
  board.clearContents;
  board.declareTypesOwner(types.concat([argv[1]]), $());
  for (const [t, d] of saved) if (!d.isNil()) board.setDataForType(d, t);
  return board.setDataForType(data, argv[1]) ? "ok" : "failed";
}`;

/**
 * Adds a type to the macOS clipboard, keeping what is there, through the system's JavaScript
 * for Automation, if the clipboard still holds our copy (its plain text is `text`). Resolves
 * false if it couldn't.
 */
export async function addMacPasteboardType(type: string, bytes: Uint8Array, text: string): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), "simple-zotero-"));
  const file = join(dir, "clip.bin");
  const textFile = join(dir, "text.txt");
  try {
    await writeFile(file, bytes);
    await writeFile(textFile, text, "utf8");
    const out = await new Promise<string>((resolve) =>
      execFile("osascript", ["-l", "JavaScript", "-e", ADD_TYPE_SCRIPT, file, type, textFile], { timeout: 20000 }, (err, stdout) =>
        resolve(err ? "" : String(stdout).trim()),
      ),
    );
    return out === "ok";
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
