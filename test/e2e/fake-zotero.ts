/**
 * A stand-in for Zotero's local API (http://localhost:23119/api), serving the fixture library in
 * the shapes Zotero 10 sends. It runs in the WebdriverIO worker, so specs can read its request log
 * and switch it off and on directly.
 *
 * Covered: the endpoints src/zotero.ts calls (items and items/top, by type, with format=versions
 * and If-Modified-Since-Version; items by key; annotation search; groups) and the include= parts it
 * asks for (data, csljson, bib, citation) in two styles, Nature (numeric) and APA (author-date).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { type Creator, type FixtureItem, GROUP, buildLibrary } from "./fixtures.ts";

export interface LoggedRequest {
  path: string;
  params: Record<string, string>;
  status: number;
}

export const PORT = 23119;

export class FakeZotero {
  private server: Server | null = null;
  private items: FixtureItem[] = buildLibrary();
  private libraryVersion = Math.max(...this.items.map((i) => i.version));
  /** Every request answered or dropped, in order. */
  requests: LoggedRequest[] = [];
  /** While false, connections are dropped, as when Zotero is closed. */
  online = true;
  /** Added to every answer, to hold states such as "loading" long enough to see. */
  delayMs = 0;

  async start(port = PORT): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", () => resolve());
    });
  }

  get port(): number {
    return (this.server?.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Back to the fixture library, online, with an empty log. */
  reset(): void {
    this.items = buildLibrary();
    this.libraryVersion = Math.max(...this.items.map((i) => i.version));
    this.requests = [];
    this.online = true;
    this.delayMs = 0;
  }

  /** Edits an item's title as a Zotero 10 save would: the item and library versions move on. */
  editTitle(key: string, title: string): void {
    const item = this.items.find((i) => i.key === key);
    if (!item?.csl) throw new Error(`No item ${key}`);
    item.csl = { ...item.csl, title };
    item.version = ++this.libraryVersion;
    item.dateModified = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  }

  /** How many logged requests pass filter (all of them by default). */
  count(filter: (r: LoggedRequest) => boolean = () => true): number {
    return this.requests.filter(filter).length;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const params = Object.fromEntries(url.searchParams);
    const entry: LoggedRequest = { path: url.pathname, params, status: 0 };
    this.requests.push(entry);
    if (!this.online) {
      req.socket.destroy();
      return;
    }
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const answer = this.route(url.pathname, params, req.headers);
    entry.status = answer.status;
    res.writeHead(answer.status, {
      "Content-Type": "application/json",
      "X-Zotero-Version": "10.0.11",
      "Zotero-Server-ID": "fake-zotero",
      "Zotero-API-Version": "3",
      "Last-Modified-Version": String(this.libraryVersion),
      ...answer.headers,
    });
    res.end(answer.body === undefined ? "" : JSON.stringify(answer.body));
  }

  private route(
    path: string,
    params: Record<string, string>,
    headers: IncomingMessage["headers"],
  ): { status: number; body?: unknown; headers?: Record<string, string> } {
    if (path === "/api/users/0/groups") {
      return { status: 200, body: [{ id: Number(GROUP.id), version: 1, data: { id: Number(GROUP.id), name: GROUP.name } }] };
    }
    const m = /^\/api\/(?:users\/0|groups\/(\d+))\/items(\/top)?$/.exec(path);
    if (!m) return { status: 404, body: `No endpoint ${path}` };
    const groupId = m[1] ?? null;
    if (groupId !== null && groupId !== GROUP.id) return { status: 404, body: "No such group" };
    let list = this.items.filter((i) => i.groupId === groupId);
    if (m[2]) list = list.filter((i) => !i.parentItem);

    if (params.itemType) list = list.filter((i) => i.itemType === params.itemType);
    if (params.format === "versions") {
      const since = Number(headers["if-modified-since-version"]);
      if (Number.isFinite(since) && since >= this.libraryVersion) return { status: 304 };
      return { status: 200, body: Object.fromEntries(list.map((i) => [i.key, i.version])) };
    }

    if (params.itemKey) {
      const keys = new Set(params.itemKey.split(","));
      // Like Zotero, asking for an attachment by key also brings back its children.
      list = list.filter((i) => keys.has(i.key) || (i.parentItem !== undefined && keys.has(i.parentItem)));
    }
    if (params.q) {
      const words = params.q.toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter((i) => {
        const text = this.searchText(i).toLowerCase();
        return words.every((w) => text.includes(w));
      });
    }
    if (params.sort === "dateModified" || params.sort === "dateAdded") {
      const field = params.sort;
      list = [...list].sort((a, b) => a[field].localeCompare(b[field]));
      if (params.direction === "desc") list.reverse();
    }
    const total = list.length;
    const start = Number(params.start ?? 0);
    // The local API, unlike the web API, has no default limit.
    const limit = params.limit ? Number(params.limit) : Infinity;
    list = list.slice(start, start + limit);
    const include = new Set((params.include ?? "data").split(","));
    const style = params.style ?? "chicago-note-bibliography";
    return {
      status: 200,
      body: list.map((i) => this.toApi(i, include, style)),
      headers: { "Total-Results": String(total) },
    };
  }

  private searchText(i: FixtureItem): string {
    if (i.annotation) {
      // Zotero 10 also matches an annotation by its paper's title and authors.
      const file = this.items.find((f) => f.key === i.parentItem);
      const paper = this.items.find((p) => p.key === file?.parentItem);
      return `${i.annotation.annotationText} ${i.annotation.annotationComment} ${paper ? cslText(paper) : ""}`;
    }
    return i.csl ? cslText(i) : "";
  }

  private toApi(i: FixtureItem, include: Set<string>, style: string): Record<string, unknown> {
    const out: Record<string, unknown> = {
      key: i.key,
      version: i.version,
      library: i.groupId
        ? { type: "group", id: Number(i.groupId), name: GROUP.name }
        : { type: "user", id: 0, name: "My Library" },
      meta: {},
    };
    if (include.has("data")) {
      out.data = {
        key: i.key,
        version: i.version,
        itemType: i.itemType,
        dateAdded: i.dateAdded,
        dateModified: i.dateModified,
        ...(i.parentItem ? { parentItem: i.parentItem } : {}),
        ...(i.csl ? { title: i.csl.title } : {}),
        ...(i.annotation ?? {}),
      };
    }
    // Zotero only formats regular items; attachments, notes and annotations get no csljson/bib.
    if (i.csl) {
      if (include.has("csljson")) out.csljson = i.csl;
      if (include.has("bib")) out.bib = formatBib(i.csl, style);
      if (include.has("citation")) out.citation = formatCitation(i.csl, style);
    }
    return out;
  }
}

function cslText(i: FixtureItem): string {
  const csl = i.csl!;
  const authors = (csl.author as Creator[]).map((a) => `${a.given} ${a.family}`).join(" ");
  return `${csl.title as string} ${authors}`;
}

function escape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function year(csl: Record<string, unknown>): number {
  return (csl.issued as { "date-parts": number[][] })["date-parts"][0][0];
}

function isAuthorDate(style: string): boolean {
  return style === "apa";
}

/** One entry as Zotero's include=bib sends it: a csl-bib-body holding one csl-entry. */
function formatBib(csl: Record<string, unknown>, style: string): string {
  const authors = csl.author as Creator[];
  const pages = csl.page ? escape(String(csl.page).replace("-", "–")) : "";
  if (isAuthorDate(style)) {
    const names = authors.map((a) => `${escape(a.family)}, ${escape(a.given)}`).join(", ");
    const doi = csl.DOI ? ` https://doi.org/${escape(String(csl.DOI))}` : "";
    return (
      `<div class="csl-bib-body" style="line-height: 2; padding-left: 1em; text-indent:-1em;">\n` +
      `  <div class="csl-entry">${names} (${year(csl)}). ${escape(String(csl.title))}. ` +
      `<i>${escape(String(csl["container-title"]))}</i>, <i>${escape(String(csl.volume ?? ""))}</i>, ${pages}.${doi}</div>\n</div>`
    );
  }
  const names = authors.map((a) => `${escape(a.family)}, ${escape(a.given)}`).join(" &amp; ");
  return (
    `<div class="csl-bib-body" style="line-height: 1.35; ">\n` +
    `  <div class="csl-entry">\n    <div class="csl-left-margin">1.</div>` +
    `<div class="csl-right-inline">${names} ${escape(String(csl.title))}. ` +
    `<i>${escape(String(csl["container-title"]))}</i> <b>${escape(String(csl.volume ?? ""))}</b>, ${pages} (${year(csl)}).</div>\n` +
    `  </div>\n</div>`
  );
}

/** A one-item citation, as include=citation sends it (always "1" for a numeric style). */
function formatCitation(csl: Record<string, unknown>, style: string): string {
  if (!isAuthorDate(style)) return `<sup>1</sup>`;
  const authors = csl.author as Creator[];
  const who =
    authors.length === 1
      ? authors[0].family
      : authors.length === 2
        ? `${authors[0].family} & ${authors[1].family}`
        : `${authors[0].family} et al.`;
  return `<span>(${escape(who)}, ${year(csl)})</span>`;
}

/** One server per worker process, shared by the config's hooks and the specs. */
export function fakeZotero(): FakeZotero {
  const g = globalThis as { __fakeZotero?: FakeZotero };
  g.__fakeZotero ??= new FakeZotero();
  return g.__fakeZotero;
}
