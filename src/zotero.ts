import { type RequestUrlResponse, requestUrl } from "obsidian";
import { type ItemRef, itemId } from "./citations.ts";
import { TimeoutError, withTimeout } from "./timeout.ts";
import { type CslItem, ZoteroError, type ZoteroItem } from "./csl.ts";
import type { StyleCitation } from "./display.ts";
import { type AnnotationData, type AnnotationInfo, toAnnotations } from "./annotations.ts";
import type { CacheServer, Kind, RawItem } from "./zoterocache.ts";
import { LocalTimeout, Router, type Target, WebPacer } from "./router.ts";
import {
  type KeyAccess,
  WEB_BASE,
  type ZoteroSource,
  canReadGroup,
  cslIsNote,
  parseKeyAccess,
  styleUrl,
  webError,
  webPath,
} from "./webapi.ts";

interface ApiItem {
  key: string;
  version?: number;
  library: { type: "user" | "group"; id: number };
  data: AnnotationData & { dateModified?: string };
  csljson?: string | CslItem | CslItem[];
  bib?: string;
  citation?: string;
}

const BASE = "http://localhost:23119/api";
/** Which API a request goes to */
export type { Target } from "./router.ts";

export interface ClientOptions {
  getStyle: () => string;
  getSource: () => ZoteroSource;
  /** The web API key, or null if none is set */
  getApiKey: () => string | null;
}
/**
 * Zotero answers in milliseconds when it is ready, but the first formatted-bibliography request
 * after it starts can hang with no answer at all. Give up after this long and treat it like
 * Zotero being away, so the status ping and retry recover it. Slow requests get longer: 50
 * formatted entries in a style Zotero must first download, or a 1,000-item library page, can take
 * a while without being stuck.
 */
const REQUEST_TIMEOUT_MS = 15000;
const SLOW_TIMEOUT_MS = 30000;
/** How long formatting from the web waits for the style's CSL file */
const STYLE_TIMEOUT_MS = 5000;
const SKIP_TYPES = new Set(["attachment", "note", "annotation"]);

/** Seconds the web API asked clients to wait, from Backoff or, on 429 and 503, Retry-After. */
function waitSeconds(res: RequestUrlResponse): number {
  const backoff = Number(header(res, "Backoff"));
  const retry = res.status === 429 || res.status === 503 ? Number(header(res, "Retry-After")) : NaN;
  return Math.max(Number.isFinite(backoff) ? backoff : 0, Number.isFinite(retry) ? retry : 0);
}

/** How long to wait after a 429 or 503 that didn't say */
const DEFAULT_WAIT_MS = 5000;

export class ZoteroClient {
  zoteroVersion = "";
  /** Identifies the Zotero instance (Zotero 10+), so cached versions from another profile are not trusted */
  serverId: string | null = null;

  /** Picks the app or the web for each request (see Router) */
  private router: Router;
  /** Honors the web API's Backoff and Retry-After */
  private pacer = new WebPacer();
  /** What the current API key can read, looked up once per key */
  private keyAccess: { key: string; access: Promise<KeyAccess> } | null = null;
  private keyListeners = new Set<() => void>();
  /** The key the last web request used, to notice a new value */
  private lastKey: string | null = null;
  /** The user the current API key belongs to, once looked up */
  private webUserId: number | null = null;
  /** Answers that came from the web API */
  private webResponses = new WeakSet<RequestUrlResponse>();
  /** Whether each style is a note style, read from its CSL file, by style ID */
  private noteStyles = new Map<string, Promise<boolean | null>>();

  constructor(private options: ClientOptions) {
    const ping = { limit: "1" };
    this.router = new Router({
      getSource: () => options.getSource(),
      hasKey: () => !!options.getApiKey(),
      pingLocal: () => this.sendLocal("/users/0/items/top", ping, {}, false),
      pingWeb: () => this.sendWeb("/users/0/items/top", ping, {}, false),
    });
  }

  private getStyle(): string {
    return this.options.getStyle();
  }

  /** Where requests go now: always local or web, or in auto mode the one that answered last. */
  target(): Target {
    return this.router.target();
  }

  /** Hears when auto mode moves between the Zotero app and the web API. */
  onSwitch(listener: (target: Target) => void): () => void {
    return this.router.onSwitch(listener);
  }

  /**
   * Hears when the API key's value changes (under the same secret name, say), so what was read with
   * the old one can be dropped.
   */
  onKeyChange(listener: () => void): () => void {
    this.keyListeners.add(listener);
    return () => this.keyListeners.delete(listener);
  }

  /** Forgets the key lookup and which API answered last, after a settings change. */
  reset(): void {
    this.keyAccess = null;
    this.lastKey = null;
    this.noteStyles.clear();
    this.webUserId = null;
    this.pacer.reset();
    this.router.moveTo("local");
  }

  private async get(path: string, params: Record<string, string>, slow = false): Promise<ApiItem[]> {
    const res = await this.request(path, params, {}, slow);
    return res.json as ApiItem[];
  }

  /**
   * Sends a GET and turns failures into ZoteroErrors, including no answer within the timeout
   * (longer for slow requests: formatted entries and 1,000-item library pages). A 304 is
   * returned, not thrown.
   */
  private request(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string> = {},
    slow = false,
  ): Promise<RequestUrlResponse> {
    // Only formatted entries may come from the web for an app that is up but stuck on them: the
    // picker's pages must match the app's versions.
    const formatted = params.include?.includes("bib") ?? false;
    return this.router.route(
      () => this.sendLocal(path, params, headers, slow),
      // The web's versions aren't the app's: never ask it for changes since an app version.
      () => this.sendWeb(path, params, this.target() === "web" ? headers : withoutVersion(headers), slow),
      formatted,
    );
  }

  private async sendLocal(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string>,
    slow: boolean,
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
        throw new LocalTimeout(`Zotero did not answer within ${timeoutMs / 1000} s. It may still be starting up.`);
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
        "This version of Zotero does not support the local API Zite needs. Update to Zotero 7 or later.",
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

  /** Sends a GET to the web API with the API key, turning failures into ZoteroErrors like sendLocal. */
  private async sendWeb(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string>,
    slow: boolean,
  ): Promise<RequestUrlResponse> {
    const key = this.options.getApiKey();
    if (!key) {
      throw new ZoteroError("Add a Zotero API key in Zite's settings to read your library from the web.", "api-off");
    }
    // Set to the app alone: nothing goes to zotero.org, not even a download started before.
    if (this.options.getSource() === "local") {
      throw new ZoteroError("Zite is set to read from the Zotero app only.", "api-off");
    }
    const access = await this.access(key);
    const send = async () => {
      await this.pacer.wait();
      const res = await this.sendWebRaw(webPath(path, access.userId), params, headers, key, slow);
      this.webResponses.add(res);
      this.pacer.note(waitSeconds(res));
      return res;
    };
    let res = await send();
    // Rate limited (several highlight pages at once, say): wait as asked (a few seconds if it didn't
    // say), if briefly, and try once more.
    if (res.status === 429 || res.status === 503) {
      if (!this.pacer.paused()) this.pacer.note(DEFAULT_WAIT_MS / 1000);
      res = await send();
    }
    if (res.status !== 200 && res.status !== 304) {
      // The key's access may have changed on zotero.org: look it up again next time.
      if (res.status === 403 && !path.startsWith("/groups/")) this.keyAccess = null;
      throw webError(res.status, res.text, path);
    }
    return res;
  }

  private async sendWebRaw(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string>,
    key: string,
    slow: boolean,
  ): Promise<RequestUrlResponse> {
    const query = new URLSearchParams(params).toString();
    const url = `${WEB_BASE}${path}${query ? `?${query}` : ""}`;
    const send = () =>
      requestUrl({ url, headers: { "Zotero-API-Key": key, "Zotero-API-Version": "3", ...headers }, throw: false });
    const timeoutMs = slow ? SLOW_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    try {
      return await withTimeout(send(), timeoutMs);
    } catch (e) {
      if (e instanceof TimeoutError) {
        throw new ZoteroError(`Zotero's web API did not answer within ${timeoutMs / 1000} s.`, "unreachable");
      }
      throw new ZoteroError("Could not reach Zotero's web API. Check your internet connection.", "unreachable");
    }
  }

  /** Who the API key belongs to and what it reads, asked once per key. */
  private access(key: string): Promise<KeyAccess> {
    if (this.lastKey !== null && this.lastKey !== key) {
      // The key changed under Zite (a new value for the same secret): tell listeners after this
      // request, which goes on with the new key.
      window.setTimeout(() => this.keyListeners.forEach((l) => l()), 0);
    }
    this.lastKey = key;
    if (this.keyAccess?.key !== key) {
      // Another key may be another user: what was read with the old one doesn't carry over.
      const access = this.pacer
        .wait()
        .then(() => this.sendWebRaw("/keys/current", {}, {}, key, false))
        .then((res) => {
        this.pacer.note(waitSeconds(res));
        if (res.status !== 200) throw webError(res.status, res.text, "/keys/current");
        const parsed = parseKeyAccess(res.json);
        // A lookup overtaken by reset() or a newer key changes nothing here.
        if (this.keyAccess?.access !== access) return parsed;
        this.webUserId = parsed.userId;
        return parsed;
      });
      // A failed lookup is asked again next time, rather than remembered.
      access.catch(() => {
        if (this.keyAccess?.access === access) this.keyAccess = null;
      });
      this.keyAccess = { key, access };
    }
    return this.keyAccess.access;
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

  /** In auto mode: asks the app alone (never the web) and moves back to it if it answers. Cheap enough to run often. */
  probeLocal(): Promise<boolean> {
    return this.router.probeLocal();
  }

  /**
   * One tiny request: resolves if Zotero is usable, throws ZoteroError if not. In auto mode it asks
   * the app first, then the web API, and moves later requests to whichever answered.
   */
  ping(): Promise<void> {
    return this.router.ping();
  }

  /**
   * Reads for the search cache (see ZoteroCache), all from where requests go now: the app or the
   * web, never both, so the versions it compares come from one Zotero.
   */
  cacheServer(): CacheServer {
    const web = this.target() === "web";
    const send = (path: string, params: Record<string, string>, headers: Record<string, string> = {}, slow = false) =>
      web
        ? this.sendWeb(path, params, headers, slow)
        : this.sendLocal(path, params, headers, slow).catch((e: unknown) => {
            // The app went away: let auto mode move to the web, whose switch syncs the cache again.
            if (e instanceof LocalTimeout || (e instanceof ZoteroError && e.kind === "unreachable")) {
              this.router.ping().catch(() => {});
            }
            throw e;
          });
    const query = (groupId: string | null, kind: Kind): [string, Record<string, string>] => {
      const lib = this.libraryPath(groupId);
      if (kind === "papers") return [`${lib}/items/top`, {}];
      // By type, as an attachment's key also brings back its annotations (the search includes children).
      return [`${lib}/items`, { itemType: kind === "highlights" ? "annotation" : "attachment" }];
    };
    const include = (kind: Kind) => (kind === "papers" ? "data,csljson" : "data");
    return {
      web,
      appFirst: this.options.getSource() === "auto",
      // The web API takes at most 50 keys a request.
      batch: web ? 50 : 200,
      pageSize: web ? 100 : 1000,
      // Zotero before 10 sends no ID; "local" still tells it apart from the web. Null until known.
      id: () => (web ? (this.webUserId === null ? null : `web:${this.webUserId}`) : (this.serverId ?? (this.zoteroVersion ? "local" : null))),
      inUse: () => (this.target() === "web") === web,
      localVersions: () => web || parseInt(this.zoteroVersion, 10) >= 10,
      groups: () => this.readGroups(web, async (path, params) => (await send(path, params)).json as unknown),
      versions: async (groupId, kind, since) => {
        const [path, params] = query(groupId, kind);
        const res = await send(
          path,
          { ...params, format: "versions" },
          since === null ? {} : { "If-Modified-Since-Version": String(since) },
        );
        if (res.status === 304) return null;
        const version = Number(header(res, "Last-Modified-Version"));
        return { version: Number.isFinite(version) ? version : null, versions: res.json as Record<string, number> };
      },
      items: async (groupId, kind, keys) => {
        const [path, params] = query(groupId, kind);
        const res = await send(path, { ...params, itemKey: keys.join(","), include: include(kind), limit: String(keys.length) }, {}, true);
        return (res.json as ApiItem[]).map(rawItem);
      },
      page: async (groupId, kind, start, limit) => {
        const [path, params] = query(groupId, kind);
        const res = await send(
          path,
          { ...params, include: include(kind), sort: "dateModified", direction: "desc", start: String(start), limit: String(limit) },
          {},
          true,
        );
        return (res.json as ApiItem[]).map(rawItem);
      },
      recent: async (groupId, kind, limit) => {
        const [path, params] = query(groupId, kind);
        const res = await send(path, { ...params, include: include(kind), sort: "dateModified", direction: "desc", limit: String(limit) });
        return (res.json as ApiItem[]).map(rawItem);
      },
    };
  }

  private async readGroups(
    web: boolean,
    get: (path: string, params: Record<string, string>) => Promise<unknown>,
  ): Promise<{ id: string; name: string }[]> {
    const groups: { id: string; name: string }[] = [];
    const seen = new Set<string>();
    // The web API sends at most 100 a page, so page until a page brings nothing new.
    for (let start = 0; ; ) {
      const page = (await get("/users/0/groups", { start: String(start), limit: "100" })) as {
        id: number;
        data: { name: string };
      }[];
      const before = seen.size;
      for (const g of page) {
        const id = String(g.id);
        if (seen.has(id)) continue;
        seen.add(id);
        groups.push({ id, name: g.data.name });
      }
      if (seen.size === before || page.length < 100) break;
      start += page.length;
    }
    // The web API lists every group the user is in, but a key may read only some of them.
    if (!web) return groups;
    const key = this.options.getApiKey();
    if (!key) return groups;
    const access = await this.access(key);
    return groups.filter((g) => canReadGroup(access, g.id));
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

  /** Drops listeners, when the plugin unloads. */
  destroy(): void {
    this.keyListeners.clear();
  }

  /** An annotation's parentItem is its file; that file's parentItem is the item it belongs to. */
  private async withParents(groupId: string | null, api: ApiItem[]): Promise<AnnotationInfo[]> {
    const annotations = api.filter((a) => a.data.itemType === "annotation" && a.data.parentItem);
    const parents = new Map<string, string | null>();
    const files = [...new Set(annotations.map((a) => a.data.parentItem!))];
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

  /** Whether a style is a note style, from its CSL file on zotero.org; null if unknown. Asked once per style. */
  private styleIsNote(style: string): Promise<boolean | null> {
    let answer = this.noteStyles.get(style);
    if (!answer) {
      const url = styleUrl(style);
      if (!url) return Promise.resolve(null);
      // Formatting waits on this, so it gets little time. A failed read is remembered until the next
      // reload or settings change: note styles read from the web then show as in-text citations.
      answer = withTimeout(requestUrl({ url, throw: false }), STYLE_TIMEOUT_MS)
        .then((res) => (res.status === 200 ? cslIsNote(res.text) : null))
        .catch(() => null);
      this.noteStyles.set(style, answer);
    }
    return answer;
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
        const style = this.getStyle();
        const res = await this.request(
          // Zotero's app also returns the children (files, highlights) of the keys asked for, which
          // can crowd a cited item out of the limit. Cited items are top-level, so ask for those only.
          `${this.libraryPath(groupId)}/items/top`,
          {
            itemKey: chunk.join(","),
            // The in-text citation comes along so switching citation display needs no refetch.
            include: "data,csljson,bib,citation",
            style,
            // The web API returns 25 items unless asked for more.
            limit: String(chunk.length),
          },
          {},
          true,
        );
        // The web API doesn't mark note-style citations as the app does, so ask the style itself.
        const note = this.webResponses.has(res) ? await this.styleIsNote(style) : null;
        const wanted = new Set(chunk);
        for (const api of res.json as ApiItem[]) {
          if (!wanted.has(api.key)) continue;
          const item = this.convert(api, groupId);
          if (!item) continue;
          if (note !== null && item.citation) item.citation = { ...item.citation, note };
          out.set(itemId(item.ref), item);
        }
      }
    }
    return out;
  }
}

/** An item for the search cache, with its CSL-JSON parsed. */
function rawItem(api: ApiItem): RawItem {
  let csl = api.csljson;
  if (typeof csl === "string") {
    try {
      csl = JSON.parse(csl) as CslItem | CslItem[];
    } catch {
      csl = undefined;
    }
  }
  if (Array.isArray(csl)) csl = csl[0];
  return { key: api.key, version: api.version ?? 0, data: api.data, csljson: csl };
}

/** The app's library versions mean nothing to the web API, so a request sent there asks unconditionally. */
function withoutVersion(headers: Record<string, string>): Record<string, string> {
  const { "If-Modified-Since-Version": _since, ...rest } = headers;
  return rest;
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
export function cleanBib(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(".csl-left-margin, .Z3988").forEach((el) => el.remove());
  const entry = doc.querySelector(".csl-right-inline") ?? doc.querySelector(".csl-entry");
  // Styles without second-field-align (Nucleic Acids Research, among others) put the number in
  // the entry text itself, so there is no left margin to drop. Each item is formatted on its own,
  // so that number is always 1.
  return (entry?.innerHTML ?? "").trim().replace(/^(?:1\.|\[1\]|\(1\))\s*/, "");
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

