import { type RequestUrlResponse, requestUrl } from "obsidian";
import { type ItemRef, itemId } from "./citations.ts";
import { TimeoutError, withTimeout } from "./timeout.ts";
import { type CslItem, ZoteroError, type ZoteroItem } from "./csl.ts";
import type { StyleCitation } from "./display.ts";
import { type AnnotationData, type AnnotationInfo, toAnnotations } from "./annotations.ts";

interface ApiItem {
  key: string;
  library: { type: "user" | "group"; id: number };
  data: AnnotationData & { dateModified?: string };
  csljson?: string | CslItem | CslItem[];
  bib?: string;
  citation?: string;
}

/** An item from a library listing, with the time Zotero last changed it */
export interface LibraryItem {
  item: ZoteroItem;
  dateModified: string;
}

const BASE = "http://localhost:23119/api";
/**
 * Zotero answers in milliseconds when it is ready, but the first formatted-bibliography request
 * after it starts can hang with no answer at all. Give up after this long and treat it like
 * Zotero being away, so the status ping and retry recover it. Slow requests get longer: 50
 * formatted entries in a style Zotero must first download, or a 1,000-item library page, can take
 * a while without being stuck.
 */
const REQUEST_TIMEOUT_MS = 15000;
const SLOW_TIMEOUT_MS = 30000;
const SKIP_TYPES = new Set(["attachment", "note", "annotation"]);

export class ZoteroClient {
  zoteroVersion = "";
  /** Identifies the Zotero instance (Zotero 10+), so cached versions from another profile are not trusted */
  serverId: string | null = null;

  constructor(private getStyle: () => string) {}

  private async get(path: string, params: Record<string, string>, slow = false): Promise<ApiItem[]> {
    const res = await this.request(path, params, {}, slow);
    return res.json as ApiItem[];
  }

  /**
   * Sends a GET and turns failures into ZoteroErrors, including no answer within the timeout
   * (longer for slow requests: formatted entries and 1,000-item library pages). A 304 is
   * returned, not thrown.
   */
  private async request(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string> = {},
    slow = false,
  ): Promise<RequestUrlResponse> {
    const url = `${BASE}${path}?${new URLSearchParams(params)}`;
    const send = () => requestUrl({ url, headers: { "Zotero-Allowed-Request": "1", ...headers }, throw: false });
    const timeoutMs = slow ? SLOW_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    let res;
    try {
      // A timed-out request cannot be cancelled (requestUrl takes no AbortSignal); its late answer
      // is dropped. Retries follow the backoff, so at most one copy goes out per step.
      res = await withTimeout(send(), timeoutMs);
    } catch (e) {
      if (e instanceof TimeoutError) {
        throw new ZoteroError(`Zotero did not answer within ${timeoutMs / 1000} s. It may still be starting up.`, "unreachable");
      }
      throw new ZoteroError(
        "Could not reach Zotero. Make sure Zotero is running and its local API is on (Settings → Advanced → Allow other applications on this computer to communicate with Zotero).",
        "unreachable",
      );
    }
    // The local API answers 403 to everything when it is turned off; it has no per-library permissions.
    if (res.status === 403) {
      throw new ZoteroError(
        "Zotero's local API is off. Turn it on in Zotero: Settings → Advanced → Allow other applications on this computer to communicate with Zotero.",
        "api-off",
      );
    }
    if (res.status === 501) {
      throw new ZoteroError(
        "This version of Zotero does not support the local API Simple Zotero needs. Update to Zotero 7 or later.",
        "unsupported",
      );
    }
    if (res.status !== 200 && res.status !== 304) {
      throw new ZoteroError(
        `Zotero returned ${res.status}: ${res.text.slice(0, 200)}. Run “Reload citations from Zotero” to try again.`,
      );
    }
    this.zoteroVersion = header(res, "X-Zotero-Version") ?? this.zoteroVersion;
    this.serverId = header(res, "Zotero-Server-ID") ?? this.serverId;
    return res;
  }

  private convert(api: ApiItem, groupId: string | null): ZoteroItem | null {
    if (SKIP_TYPES.has(api.data.itemType)) return null;
    let csl = api.csljson;
    if (typeof csl === "string") {
      try {
        csl = JSON.parse(csl) as CslItem | CslItem[];
      } catch {
        return null;
      }
    }
    if (Array.isArray(csl)) csl = csl[0];
    if (!csl) return null;
    return {
      ref: { groupId, key: api.key },
      libraryPath: `${api.library.type === "group" ? "groups" : "users"}/${api.library.id}`,
      csl,
      bibHtml: api.bib ? cleanBib(api.bib) : "",
      citation: api.citation ? cleanCitation(api.citation) : undefined,
      itemType: api.data.itemType,
    };
  }

  private libraryPath(groupId: string | null): string {
    return groupId ? `/groups/${groupId}` : "/users/0";
  }

  /** One tiny request through the local API: resolves if Zotero is usable, throws ZoteroError if not. */
  async ping(): Promise<void> {
    await this.get("/users/0/items/top", { limit: "1" });
  }

  /**
   * The version of every top-level item in a library, keyed by item key, with the library's version.
   * Returns null when nothing changed since sinceVersion.
   */
  async versions(
    groupId: string | null,
    sinceVersion: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null> {
    const res = await this.request(
      `${this.libraryPath(groupId)}/items/top`,
      { format: "versions" },
      sinceVersion === null ? {} : { "If-Modified-Since-Version": String(sinceVersion) },
    );
    if (res.status === 304) return null;
    const version = Number(header(res, "Last-Modified-Version"));
    return { version: Number.isFinite(version) ? version : null, versions: res.json as Record<string, number> };
  }

  /** One page of a library's top-level items, with CSL-JSON, oldest first so pages stay stable as items are added. */
  /** keys lists every item Zotero sent, including standalone notes and attachments left out of items. */
  async topItems(
    groupId: string | null,
    start: number,
    limit: number,
  ): Promise<{ items: LibraryItem[]; keys: string[] }> {
    const res = await this.request(
      `${this.libraryPath(groupId)}/items/top`,
      {
        include: "data,csljson",
        sort: "dateAdded",
        direction: "asc",
        start: String(start),
        limit: String(limit),
      },
      {},
      true,
    );
    const api = res.json as ApiItem[];
    return { items: this.convertAll(api, groupId), keys: api.map((a) => a.key) };
  }

  /**
   * Whether item versions change on local edits. From Zotero 10 they do; before that they are
   * synced versions that only move when Zotero syncs.
   */
  server(): { id: string | null; localVersions: boolean } {
    return { id: this.serverId, localVersions: parseInt(this.zoteroVersion, 10) >= 10 };
  }

  /** The most recently modified top-level items, newest first. */
  async recentItems(groupId: string | null, limit: number): Promise<LibraryItem[]> {
    const res = await this.request(`${this.libraryPath(groupId)}/items/top`, {
      include: "data,csljson",
      sort: "dateModified",
      direction: "desc",
      limit: String(limit),
    });
    return this.convertAll(res.json as ApiItem[], groupId);
  }

  /** Items by key with CSL-JSON but no formatted entry, which is cheaper than fetch(). */
  async items(groupId: string | null, keys: string[]): Promise<LibraryItem[]> {
    const out: LibraryItem[] = [];
    for (let i = 0; i < keys.length; i += 50) {
      const chunk = keys.slice(i, i + 50);
      const res = await this.request(`${this.libraryPath(groupId)}/items`, {
        itemKey: chunk.join(","),
        include: "data,csljson",
        limit: String(chunk.length),
      });
      out.push(...this.convertAll(res.json as ApiItem[], groupId));
    }
    return out;
  }

  private convertAll(api: ApiItem[], groupId: string | null): LibraryItem[] {
    const out: LibraryItem[] = [];
    for (const a of api) {
      const item = this.convert(a, groupId);
      if (item) out.push({ item, dateModified: a.data.dateModified ?? "" });
    }
    return out;
  }

  async groups(): Promise<{ id: string; name: string }[]> {
    const res = (await this.get("/users/0/groups", {})) as unknown as {
      id: number;
      data: { name: string };
    }[];
    return res.map((g) => ({ id: String(g.id), name: g.data.name }));
  }

  /**
   * Annotations by key, with the item each one's file belongs to. Keys Zotero does not return
   * (deleted, trashed, or not annotations) are left out.
   */
  async annotations(refs: ItemRef[]): Promise<Map<string, AnnotationInfo>> {
    const out = new Map<string, AnnotationInfo>();
    for (const [groupId, keys] of byLibrary(refs)) {
      for (let i = 0; i < keys.length; i += 50) {
        const chunk = keys.slice(i, i + 50);
        const api = await this.get(`${this.libraryPath(groupId)}/items`, {
          itemKey: chunk.join(","),
          include: "data",
          limit: String(chunk.length),
        });
        for (const a of await this.withParents(groupId, api)) out.set(itemId(a.ref), a);
      }
    }
    return out;
  }

  /** Annotations whose text or comment contains every word of the query, in one library. */
  async searchAnnotations(groupId: string | null, query: string, limit: number): Promise<AnnotationInfo[]> {
    const api = await this.get(`${this.libraryPath(groupId)}/items`, {
      itemType: "annotation",
      q: query,
      // Searches fields, tags, notes and annotation text and comments, but not full text.
      qmode: "fields",
      include: "data",
      limit: String(limit),
    });
    return this.withParents(groupId, api);
  }

  /** An annotation's parentItem is its file; that file's parentItem is the item it belongs to. */
  private async withParents(groupId: string | null, api: ApiItem[]): Promise<AnnotationInfo[]> {
    const annotations = api.filter((a) => a.data.itemType === "annotation" && a.data.parentItem);
    const files = [...new Set(annotations.map((a) => a.data.parentItem!))];
    const parents = new Map<string, string | null>();
    for (let i = 0; i < files.length; i += 50) {
      const chunk = files.slice(i, i + 50);
      const res = await this.get(`${this.libraryPath(groupId)}/items`, {
        itemKey: chunk.join(","),
        // An attachment's key also brings back its annotations (the search includes children), which
        // would crowd the attachment out of the limit.
        itemType: "attachment",
        include: "data",
        limit: String(chunk.length),
      });
      for (const f of res) parents.set(f.key, f.data.parentItem ?? null);
    }
    return toAnnotations(groupId, annotations, parents);
  }

  /** Fetches items with CSL-JSON and a formatted entry, batched by library. */
  async fetch(refs: ItemRef[]): Promise<Map<string, ZoteroItem>> {
    const out = new Map<string, ZoteroItem>();
    const byLibrary = new Map<string | null, string[]>();
    for (const ref of refs) {
      const keys = byLibrary.get(ref.groupId) ?? [];
      keys.push(ref.key);
      byLibrary.set(ref.groupId, keys);
    }
    for (const [groupId, keys] of byLibrary) {
      for (let i = 0; i < keys.length; i += 50) {
        const chunk = keys.slice(i, i + 50);
        const items = await this.get(`${this.libraryPath(groupId)}/items`, {
          itemKey: chunk.join(","),
          // The in-text citation comes along so switching citation display needs no refetch.
          include: "data,csljson,bib,citation",
          style: this.getStyle(),
        }, true);
        const wanted = new Set(chunk);
        for (const api of items) {
          if (!wanted.has(api.key)) continue;
          const item = this.convert(api, groupId);
          if (item) out.set(itemId(item.ref), item);
        }
      }
    }
    return out;
  }
}

function byLibrary(refs: ItemRef[]): Map<string | null, string[]> {
  const out = new Map<string | null, string[]>();
  for (const ref of refs) {
    const keys = out.get(ref.groupId) ?? [];
    keys.push(ref.key);
    out.set(ref.groupId, keys);
  }
  return out;
}

function header(res: RequestUrlResponse, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(res.headers)) if (k.toLowerCase() === lower) return v;
  return undefined;
}

/** Keeps the entry text and drops the style's own number, which assumes a one-item bibliography. */
function cleanBib(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(".csl-left-margin, .Z3988").forEach((el) => el.remove());
  const entry = doc.querySelector(".csl-right-inline") ?? doc.querySelector(".csl-entry");
  return (entry?.innerHTML ?? "").trim();
}

/** A one-item citation as plain text. Note styles wrap it in a list, which textContent drops. */
function cleanCitation(html: string): StyleCitation | undefined {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const text = (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  // For a note-class style, Zotero.Cite.makeFormattedBibliographyOrCitationList wraps citations
  // in <ol><li>, even a single one; other styles get the bare citation.
  return { text, superscript: doc.querySelector("sup") !== null, note: doc.querySelector("ol") !== null };
}

export function plainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}
