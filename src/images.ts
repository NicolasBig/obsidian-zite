/** Reads image-annotation crops from Zotero's cache folder. Desktop only: it uses Node's file APIs. */
import { promises as fs } from "fs";
import { homedir } from "os";
import { join } from "path";
import { type AnnotationInfo, cacheImagePath } from "./annotations.ts";

/** Zotero's data directory: the setting, with ~ expanded, or Zotero's default ~/Zotero. */
export function zoteroDataDir(setting: string): string {
  const dir = setting.trim();
  if (!dir) return join(homedir(), "Zotero");
  return dir === "~" || dir.startsWith("~/") ? join(homedir(), dir.slice(1)) : dir;
}

/**
 * The annotation's rendered crop as a data URL, or null when Zotero has not rendered it on this
 * computer yet (it does when the file's annotations are shown in Zotero).
 */
export async function readCrop(dataDir: string, a: AnnotationInfo): Promise<string | null> {
  try {
    const bytes = await fs.readFile(join(dataDir, ...cacheImagePath(a.ref.groupId, a.ref.key)));
    return `data:image/png;base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}
