/** Zotero's web API (api.zotero.org): pure helpers with no Obsidian APIs. */
import { ZoteroError } from "./csl.ts";

export const WEB_BASE = "https://api.zotero.org";
/** Where Zotero's style repository serves each style's CSL file */
export const STYLES_BASE = "https://www.zotero.org/styles/";

/**
 * The CSL file for a style ID, or for a URL of a style in Zotero's repository (always over https).
 * Null for a URL anywhere else, which Zite doesn't contact.
 */
export function styleUrl(style: string): string | null {
  const m = /^https?:\/\/www\.zotero\.org\/styles\/([^/?#]+)$/.exec(style);
  if (m) return `${STYLES_BASE}${m[1]}`;
  if (/^[a-z]+:/i.test(style)) return null;
  return `${STYLES_BASE}${encodeURIComponent(style)}`;
}

/**
 * Whether a CSL style is a note style, from its citation-format category (independent and dependent
 * styles both have it). Null if the file names none. The web API, unlike the local one, doesn't
 * mark note-style citations, so Zite reads the style itself.
 */
export function cslIsNote(xml: string): boolean | null {
  const m = /<category\b[^>]*\bcitation-format\s*=\s*["']([^"']+)["']/.exec(xml);
  return m ? m[1] === "note" : null;
}

/**
 * Where Zite reads Zotero from. auto: the Zotero app's local API, and the web API while the app
 * can't be reached (and an API key is set). local: the app only. web: the web API only.
 */
export type ZoteroSource = "auto" | "local" | "web";

export const ZOTERO_SOURCES: Record<ZoteroSource, string> = {
  auto: "Zotero app, else the web",
  local: "Zotero app only",
  web: "Zotero web only",
};

export function isZoteroSource(value: unknown): value is ZoteroSource {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ZOTERO_SOURCES, value);
}

/** What an API key can read, from GET /keys/current */
export interface KeyAccess {
  userId: number;
  /** Whether the key reads the personal library */
  userLibrary: boolean;
  /** Whether the key reads every group the user is in */
  allGroups: boolean;
  /** Groups the key reads one by one, by ID */
  groups: Set<string>;
}

interface KeyResponse {
  userID?: unknown;
  access?: {
    user?: { library?: unknown };
    groups?: Record<string, { library?: unknown }>;
  };
}

export function parseKeyAccess(json: unknown): KeyAccess {
  const res = (json ?? {}) as KeyResponse;
  const userId = Number(res.userID);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new ZoteroError("Zotero's web API did not say whose API key this is. Check the key in Zite's settings.", "api-off");
  }
  const groups = new Set<string>();
  let allGroups = false;
  for (const [id, access] of Object.entries(res.access?.groups ?? {})) {
    if (access?.library !== true) continue;
    if (id === "all") allGroups = true;
    else groups.add(id);
  }
  if (res.access?.user?.library !== true) {
    // Zite always reads the personal library, so a key for groups alone can't be used.
    throw new ZoteroError(
      "Your Zotero API key can't read your personal library. Edit it at zotero.org/settings/keys and turn on “Allow library access”.",
      "api-off",
    );
  }
  return { userId, userLibrary: true, allGroups, groups };
}

export function canReadGroup(access: KeyAccess, groupId: string): boolean {
  return access.allGroups || access.groups.has(groupId);
}

/** The local API's /users/0 is the personal library; the web API names the user. */
export function webPath(path: string, userId: number): string {
  return path.replace(/^\/users\/0(?=\/|$)/, `/users/${userId}`);
}

/**
 * The error for a web API answer that isn't 200 or 304. A refused key is "api-off" (Zite can't use
 * the web API until it changes); being asked to slow down or the API being down is "unreachable",
 * so the status backoff waits it out. A refused group is an ordinary error: other libraries still work.
 */
export function webError(status: number, body: string, path: string): ZoteroError {
  if (status === 403 || status === 401) {
    if (path.startsWith("/groups/")) {
      return new ZoteroError("Your Zotero API key can't read this group library. Give it group access at zotero.org/settings/keys.");
    }
    return new ZoteroError(
      "Zotero's web API refused the API key. Check the key in Zite's settings, or create one with library access at zotero.org/settings/keys.",
      "api-off",
    );
  }
  if (status === 429 || status === 503) {
    return new ZoteroError("Zotero's web API is busy or asked Zite to slow down. Zite will try again shortly.", "unreachable");
  }
  if (status >= 500) {
    return new ZoteroError(`Zotero's web API had a problem (${status}). Zite will try again shortly.`, "unreachable");
  }
  return new ZoteroError(`Zotero's web API returned ${status}: ${body.slice(0, 200)}. Run “Reload citations from Zotero” to try again.`);
}
