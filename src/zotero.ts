import { requestUrl } from "obsidian";
import { type ItemRef, itemId } from "./citations.ts";
import { type CslItem, ZoteroError, type ZoteroItem } from "./csl.ts";

interface ApiItem {
  key: string;
  library: { type: "user" | "group"; id: number };
  data: { itemType: string; parentItem?: string };
  csljson?: string | CslItem | CslItem[];
  bib?: string;
}

const BASE = "http://localhost:23119/api";
const SKIP_TYPES = new Set(["attachment", "note", "annotation"]);

export class ZoteroClient {
  zoteroVersion = "";

  constructor(private getStyle: () => string) {}

  private async get(path: string, params: Record<string, string>): Promise<ApiItem[]> {
    const url = `${BASE}${path}?${new URLSearchParams(params)}`;
    let res;
    try {
      res = await requestUrl({
        url,
        headers: { "Zotero-Allowed-Request": "1" },
        throw: false,
      });
    } catch (e) {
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
        "This version of Zotero does not support the local API Zotsidian needs. Update to Zotero 7 or later.",
        "unsupported",
      );
    }
    if (res.status !== 200) {
      throw new ZoteroError(
        `Zotero returned ${res.status}: ${res.text.slice(0, 200)}. Run “Reload citations from Zotero” to try again.`,
      );
    }
    this.zoteroVersion = res.headers["x-zotero-version"] ?? res.headers["X-Zotero-Version"] ?? this.zoteroVersion;
    return res.json as ApiItem[];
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

  async search(query: string, groupId: string | null = null, limit = 25): Promise<ZoteroItem[]> {
    const items = await this.get(`${this.libraryPath(groupId)}/items/top`, {
      q: query,
      qmode: "titleCreatorYear",
      limit: String(limit),
      include: "data,csljson",
    });
    return items.map((i) => this.convert(i, groupId)).filter((i): i is ZoteroItem => i !== null);
  }

  async groups(): Promise<{ id: string; name: string }[]> {
    const res = (await this.get("/users/0/groups", {})) as unknown as {
      id: number;
      data: { name: string };
    }[];
    return res.map((g) => ({ id: String(g.id), name: g.data.name }));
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
          include: "data,csljson,bib",
          style: this.getStyle(),
        });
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

/** Keeps the entry text and drops the style's own number, which assumes a one-item bibliography. */
function cleanBib(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(".csl-left-margin, .Z3988").forEach((el) => el.remove());
  const entry = doc.querySelector(".csl-right-inline") ?? doc.querySelector(".csl-entry");
  return (entry?.innerHTML ?? "").trim();
}


export function plainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}
