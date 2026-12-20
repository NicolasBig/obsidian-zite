import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { ZoteroError } from "../src/csl.ts";
import {
  CACHE_FORMAT,
  type CacheServer,
  type CacheStore,
  type Kind,
  type LibraryRecord,
  type RawItem,
  ZoteroCache,
} from "../src/zoterocache.ts";

interface FakeItem extends RawItem {
  kind: Kind;
}

/** A Zotero with one personal library and optional groups, logging what it is asked. */
class FakeServer implements CacheServer {
  web = false;
  appFirst = true;
  batch = 2;
  pageSize = 1000;
  serverId: string | null = "app-1";
  local = true;
  libraryVersion = 10;
  libraries = new Map<string, FakeItem[]>([["", []]]);
  groupNames = new Map<string, string>();
  log: string[] = [];
  /** Keys left out of item answers, as if deleted between listing and fetching */
  hide = new Set<string>();
  fail: ZoteroError | null = null;

  id(): string | null {
    return this.serverId;
  }
  inUse(): boolean {
    return this.serverInUse;
  }
  serverInUse = true;
  localVersions(): boolean {
    return this.local;
  }
  groups(): Promise<{ id: string; name: string }[]> {
    this.log.push("groups");
    if (this.fail) return Promise.reject(this.fail);
    return Promise.resolve([...this.groupNames].map(([id, name]) => ({ id, name })));
  }
  versions(
    groupId: string | null,
    kind: Kind,
    since: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null> {
    this.log.push(`versions ${groupId ?? ""} ${kind} ${since ?? "-"}`);
    if (this.fail) return Promise.reject(this.fail);
    if (since !== null && since >= this.libraryVersion) return Promise.resolve(null);
    const items = this.list(groupId).filter((i) => i.kind === kind);
    return Promise.resolve({ version: this.libraryVersion, versions: Object.fromEntries(items.map((i) => [i.key, i.version])) });
  }
  items(groupId: string | null, kind: Kind, keys: string[]): Promise<RawItem[]> {
    this.log.push(`items ${groupId ?? ""} ${kind} ${keys.join(",")}`);
    return Promise.resolve(this.list(groupId).filter((i) => i.kind === kind && keys.includes(i.key) && !this.hide.has(i.key)));
  }
  page(groupId: string | null, kind: Kind, start: number, limit: number): Promise<RawItem[]> {
    this.log.push(`page ${groupId ?? ""} ${kind} ${start}`);
    const items = this.list(groupId).filter((i) => i.kind === kind && !this.hide.has(i.key));
    items.sort((a, b) => (b.data.dateModified ?? "").localeCompare(a.data.dateModified ?? ""));
    return Promise.resolve(items.slice(start, start + limit));
  }
  recent(groupId: string | null, kind: Kind, limit: number): Promise<RawItem[]> {
    this.log.push(`recent ${groupId ?? ""} ${kind}`);
    const items = this.list(groupId).filter((i) => i.kind === kind);
    items.sort((a, b) => (b.data.dateModified ?? "").localeCompare(a.data.dateModified ?? ""));
    return Promise.resolve(items.slice(0, limit));
  }
  private list(groupId: string | null): FakeItem[] {
    return this.libraries.get(groupId ?? "") ?? [];
  }

  add(item: FakeItem, library = ""): void {
    this.libraries.get(library)!.push(item);
    this.libraryVersion = Math.max(this.libraryVersion, item.version);
  }
  /** Replaces an item's data as a save would: it and the library get a new version. */
  edit(key: string, change: (item: FakeItem) => void, library = ""): void {
    const item = this.libraries.get(library)!.find((i) => i.key === key)!;
    change(item);
    item.version = ++this.libraryVersion;
  }
  remove(key: string, library = ""): void {
    this.libraries.set(library, this.libraries.get(library)!.filter((i) => i.key !== key));
    this.libraryVersion++;
  }
  fetched(): string[] {
    return this.log.filter((l) => l.startsWith("items"));
  }
}

function paper(key: string, title: string, family: string, version = 1, dateModified = "2024-01-01T00:00:00Z"): FakeItem {
  return {
    kind: "papers",
    key,
    version,
    data: { itemType: "journalArticle", dateModified },
    csljson: {
      id: key,
      title,
      author: [{ family, given: "A." }],
      "container-title": "Nature",
      issued: { "date-parts": [[2021, 7, 15]] },
      abstract: "Long text the cache leaves out",
      DOI: "10.1/x",
    },
  };
}

function file(key: string, parent: string | null, version = 1): FakeItem {
  return { kind: "files", key, version, data: { itemType: "attachment", ...(parent ? { parentItem: parent } : {}) } };
}

function highlight(key: string, fileKey: string, text: string, version = 1, dateModified = "2024-01-01T00:00:00Z", comment = ""): FakeItem {
  return {
    kind: "highlights",
    key,
    version,
    data: {
      itemType: "annotation",
      parentItem: fileKey,
      annotationType: "highlight",
      annotationText: text,
      annotationComment: comment,
      annotationPageLabel: "3",
      dateModified,
    },
  };
}

class MemoryStore implements CacheStore {
  records = new Map<string, LibraryRecord>();
  saves = 0;
  load(): Promise<LibraryRecord[]> {
    return Promise.resolve([...this.records.values()].map((r) => structuredClone(r)));
  }
  save(record: LibraryRecord): Promise<void> {
    this.saves++;
    this.records.set(record.id, structuredClone(record));
    return Promise.resolve();
  }
  remove(id: string): Promise<void> {
    this.records.delete(id);
    return Promise.resolve();
  }
}

/** A library with two papers, one with a PDF holding two highlights, plus a standalone note. */
function library(): FakeServer {
  const server = new FakeServer();
  server.add(paper("JUMPER21", "Highly accurate protein structure prediction with AlphaFold", "Jumper", 3));
  server.add(paper("VASWANI7", "Attention is all you need", "Vaswani", 4));
  server.add({ kind: "papers", key: "NOTE0001", version: 5, data: { itemType: "note" } });
  server.add(file("PDF00001", "JUMPER21", 6));
  server.add(highlight("HL000001", "PDF00001", "the Evoformer block exchanges information", 7, "2024-02-01T00:00:00Z"));
  server.add(highlight("HL000002", "PDF00001", "recycling the structure module", 8, "2024-03-01T00:00:00Z", "key idea"));
  return server;
}

function make(server: FakeServer, store = new MemoryStore()): { cache: ZoteroCache; store: MemoryStore } {
  return { cache: new ZoteroCache(() => server, store), store };
}

describe("ZoteroCache", () => {
  it("fills every list from nothing, newest first, and saves it", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    assert.equal(cache.ready, true);
    assert.deepEqual(
      cache.search("alphafold").map((e) => e.ref.key),
      ["JUMPER21"],
    );
    const hits = cache.searchHighlights("evoformer", 10);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].annotation.parentKey, "JUMPER21");
    assert.equal(hits[0].annotation.attachmentKey, "PDF00001");
    assert.equal(hits[0].annotation.pageLabel, "3");
    assert.equal(hits[0].entry.ref.key, "JUMPER21");
    // Few enough to fetch by key, newest first within a kind, in batches of server.batch. Files
    // last, and only those holding highlights.
    assert.deepEqual(server.fetched(), [
      "items  papers NOTE0001,VASWANI7",
      "items  papers JUMPER21",
      "items  highlights HL000002,HL000001",
      "items  files PDF00001",
    ]);
    const saved = store.records.get("")!;
    assert.equal(saved.format, CACHE_FORMAT);
    assert.equal(saved.version, server.libraryVersion);
    assert.equal(saved.authority, "app-1");
    // Only the fields the picker uses are kept.
    assert.equal(saved.papers.records.get("JUMPER21")!.csl.abstract, undefined);
    assert.equal(saved.papers.records.get("JUMPER21")!.csl.DOI, undefined);
    assert.deepEqual(saved.papers.records.get("JUMPER21")!.csl.issued, { "date-parts": [[2021]] });
    // The note's version is kept, so it isn't fetched again, but it's no paper.
    assert.equal(saved.papers.versions.get("NOTE0001"), 5);
    assert.equal(saved.papers.records.has("NOTE0001"), false);
  });

  it("asks only for the library version when nothing changed", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.log, ["groups", `versions  papers ${server.libraryVersion}`]);
  });

  it("fetches only what changed, and drops what was deleted", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    server.edit("HL000001", (i) => (i.data.annotationText = "the Evoformer trunk"));
    server.remove("VASWANI7");
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.fetched(), ["items  highlights HL000001"]);
    assert.equal(cache.searchHighlights("trunk", 10).length, 1);
    assert.equal(cache.searchHighlights("exchanges", 10).length, 0);
    assert.deepEqual(cache.search("attention"), []);
  });

  it("searches a saved copy at once after a restart, before Zotero answers", async () => {
    const server = library();
    const store = new MemoryStore();
    await make(server, store).cache.refresh();
    server.fail = new ZoteroError("Could not reach Zotero.", "unreachable");
    const { cache } = make(server, store);
    await assert.rejects(cache.refresh());
    assert.equal(cache.ready, true);
    assert.equal(cache.search("alphafold").length, 1);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
  });

  it("refetches everything when the web takes over, searching the app's copy meanwhile", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    // Set to the web alone.
    server.web = true;
    server.appFirst = false;
    server.serverId = "web:1";
    server.log = [];
    let seenDuringFill = -1;
    cache.onChange(() => {
      if (seenDuringFill < 0) seenDuringFill = cache.search("attention").length;
    });
    await cache.refresh();
    assert.equal(server.fetched().length, 4);
    assert.equal(seenDuringFill, 1);
    assert.equal(store.records.get("")!.authority, "web:1");
  });

  it("starts empty for another web user, even if their library can't be read", async () => {
    const server = library();
    server.web = true;
    server.serverId = "web:1";
    const { cache, store } = make(server);
    await cache.refresh();
    server.serverId = "web:2";
    const versions = server.versions.bind(server);
    server.versions = () => Promise.reject(new ZoteroError("Your Zotero API key can't read your personal library.", "http"));
    await assert.rejects(cache.refresh());
    assert.deepEqual(cache.search("attention"), []);
    assert.equal(store.records.get("")!.papers.records.size, 0);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 0);
    server.versions = versions;
    await cache.refresh();
    assert.equal(store.records.get("")!.authority, "web:2");
  });

  it("keeps what the app filled while the app is away, rather than refill from the web", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    server.web = true;
    server.serverId = "web:1";
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.log, ["groups"]);
    // Set to the web alone, the web takes over.
    server.appFirst = false;
    await cache.refresh();
    assert.equal(server.fetched().length, 4);
  });

  it("fills from the web when the app never has, and hands over to the app when it answers", async () => {
    const server = library();
    server.web = true;
    server.serverId = "web:1";
    const { cache, store } = make(server);
    await cache.refresh();
    assert.equal(store.records.get("")!.authority, "web:1");
    server.web = false;
    server.serverId = "app-1";
    server.log = [];
    await cache.refresh();
    assert.equal(server.fetched().length, 4);
    assert.equal(store.records.get("")!.authority, "app-1");
  });

  it("syncs groups, and drops a group the user left", async () => {
    const server = library();
    server.groupNames.set("4711", "Lab group");
    server.libraries.set("4711", [paper("GROUP001", "Group paper", "Lee")]);
    const { cache, store } = make(server);
    await cache.refresh();
    const [hit] = cache.search("group paper");
    assert.equal(hit.libraryName, "Lab group");
    assert.equal(hit.ref.groupId, "4711");
    server.groupNames.clear();
    await cache.refresh();
    assert.deepEqual(cache.search("group paper"), []);
    assert.equal(store.records.has("4711"), false);
  });

  it("an item listed but gone by the time it's fetched is looked for again next time", async () => {
    const server = library();
    server.hide.add("HL000001");
    const { cache, store } = make(server);
    await cache.refresh();
    assert.equal(store.records.get("")!.version, null);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 0);
    server.hide.clear();
    server.log = [];
    await cache.refresh();
    // No library version saved: the lists are read in full, and the missing one is fetched.
    assert.equal(server.log[1], "versions  papers -");
    assert.deepEqual(server.fetched(), ["items  highlights HL000001"]);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
  });

  it("before Zotero 10, rechecks recently modified items, as edits don't move versions", async () => {
    const server = library();
    server.local = false;
    const { cache } = make(server);
    await cache.refresh();
    // An edit in Zotero 9: the date moves, the version doesn't.
    const item = server.libraries.get("")!.find((i) => i.key === "HL000002")!;
    item.data = { ...item.data, annotationComment: "renamed note", dateModified: "2024-04-01T00:00:00Z" };
    server.log = [];
    await cache.refresh();
    assert.equal(server.log[1], "versions  papers -");
    assert.equal(cache.searchHighlights("renamed", 10).length, 1);
  });

  it("ignores a saved copy in an older format", async () => {
    const server = library();
    const store = new MemoryStore();
    await make(server, store).cache.refresh();
    store.records.get("")!.format = CACHE_FORMAT - 1;
    store.records.set("old", { ...store.records.get("")!, id: "old" });
    const { cache } = make(server, store);
    server.log = [];
    await cache.refresh();
    assert.equal(server.fetched().length, 4);
    assert.equal(store.records.get("")!.format, CACHE_FORMAT);
    assert.equal(store.records.has("old"), false);
  });

  it("reload keeps the saved copy while Zotero can't be reached", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    server.fail = new ZoteroError("Could not reach Zotero.", "unreachable");
    await assert.rejects(cache.reload());
    assert.equal(cache.search("alphafold").length, 1);
    assert.equal(store.records.get("")!.papers.records.size, 2);
  });

  it("while the app is away, the web fills what the app didn't finish, and leaves the rest", async () => {
    const server = library();
    server.groupNames.set("4711", "Lab group");
    server.libraries.set("4711", [paper("GROUP001", "Group paper", "Lee")]);
    const items = server.items.bind(server);
    // The app quits during the group's fill.
    server.items = (groupId, kind, keys) =>
      groupId === "4711" ? Promise.reject(new ZoteroError("Could not reach Zotero.", "unreachable")) : items(groupId, kind, keys);
    const { cache } = make(server);
    await cache.refresh();
    assert.equal(cache.search("group paper").length, 0);
    server.items = items;
    server.web = true;
    server.serverId = "web:1";
    server.log = [];
    await cache.refresh();
    assert.equal(cache.search("group paper").length, 1);
    // The personal library, which the app filled, is left alone.
    assert.ok(server.log.every((l) => l === "groups" || l.includes("4711")));
  });

  it("while standing in for a finished app copy, a web error isn't reported", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    server.web = true;
    server.serverId = "web:1";
    server.fail = new ZoteroError("Zotero's web API did not answer within 15 s.", "unreachable");
    await cache.refresh();
    assert.equal(cache.lastError, null);
  });

  it("before Zotero 10, an unchanged sync saves nothing, even with a recent standalone note", async () => {
    const server = library();
    server.local = false;
    const item = server.libraries.get("")!.find((i) => i.key === "NOTE0001")!;
    item.data = { ...item.data, dateModified: "2025-01-01T00:00:00Z" };
    const { cache, store } = make(server);
    await cache.refresh();
    const saves = store.saves;
    await cache.refresh();
    assert.equal(store.saves, saves);
  });

  it("reload fetches everything again", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    server.log = [];
    await cache.reload();
    assert.equal(server.fetched().length, 4);
    assert.equal(store.records.size, 1);
  });

  it("matches highlights by their paper too, ranking their own text first", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    // Every highlight of Jumper's paper.
    assert.equal(cache.searchHighlights("jumper", 10).length, 2);
    // Both match: one has "structure" in its own text, the other only in its paper's title. Its
    // own text ranks the first one higher, though it is older.
    assert.deepEqual(
      cache.searchHighlights("structure jumper", 10).map((h) => h.annotation.ref.key),
      ["HL000002", "HL000001"],
    );
    // Comments count as the highlight's own text.
    assert.deepEqual(
      cache.searchHighlights("key idea", 10).map((h) => h.annotation.ref.key),
      ["HL000002"],
    );
  });

  it("fetches only files that hold highlights", async () => {
    const server = library();
    server.add(file("PDF00009", "VASWANI7", 30));
    const { cache, store } = make(server);
    await cache.refresh();
    assert.ok(!server.fetched().some((l) => l.includes("PDF00009")));
    // Once a highlight is made on it, it is fetched.
    server.add(highlight("HL000009", "PDF00009", "multi-head attention", 31));
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.fetched(), ["items  highlights HL000009", "items  files PDF00009"]);
    assert.equal(cache.searchHighlights("multi head", 10)[0].entry.ref.key, "VASWANI7");
    assert.equal(store.records.get("")!.files.records.size, 2);
  });

  it("matches a highlight's tags", async () => {
    const server = library();
    server.edit("HL000001", (i) => (i.data.tags = [{ tag: "methods" }]));
    const { cache } = make(server);
    await cache.refresh();
    assert.deepEqual(
      cache.searchHighlights("methods", 10).map((h) => h.annotation.ref.key),
      ["HL000001"],
    );
  });

  it("stops a sync when Zotero turns out to be another profile midway, and refills next time", async () => {
    const server = library();
    const items = server.items.bind(server);
    server.items = (groupId, kind, keys) => {
      server.serverId = "app-2";
      return items(groupId, kind, keys);
    };
    const { cache, store } = make(server);
    await assert.rejects(cache.refresh(), /Zotero changed/);
    server.items = items;
    server.log = [];
    await cache.refresh();
    assert.equal(store.records.get("")!.authority, "app-2");
    assert.equal(server.fetched().length, 4);
  });

  it("a sync under way when the key changes doesn't save the old user's library back", async () => {
    const server = library();
    server.web = true;
    server.serverId = "web:1";
    const { cache, store } = make(server);
    await cache.refresh();
    server.remove("VASWANI7");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const versions = server.versions.bind(server);
    server.versions = async (g, kind, since) => {
      const answer = await versions(g, kind, since);
      if (kind === "highlights") await gate;
      return answer;
    };
    const sync = cache.refresh();
    await new Promise((r) => setTimeout(r, 0));
    await cache.forgetWeb();
    release();
    await sync;
    assert.equal(store.records.size, 0);
  });

  it("stops a fill when auto mode moves to another source", async () => {
    const server = library();
    const items = server.items.bind(server);
    server.items = (groupId, kind, keys) => {
      server.serverInUse = false;
      return items(groupId, kind, keys);
    };
    const { cache } = make(server);
    await assert.rejects(cache.refresh(), /Zotero changed/);
    // One round of papers, then nothing more.
    assert.ok(server.fetched().every((l) => l.startsWith("items  papers")));
  });

  it("forgets what came from the web after a key change", async () => {
    const server = library();
    server.web = true;
    server.serverId = "web:1";
    const { cache, store } = make(server);
    await cache.refresh();
    await cache.forgetWeb();
    assert.deepEqual(cache.search("attention"), []);
    assert.equal(store.records.size, 0);
    assert.equal(cache.ready, false);
  });

  it("leaves out highlights on a standalone file, which have no paper to cite", async () => {
    const server = library();
    server.add(file("PDF00002", null, 20));
    server.add(highlight("HL000003", "PDF00002", "orphan evoformer", 21));
    const { cache } = make(server);
    await cache.refresh();
    assert.deepEqual(
      cache.searchHighlights("evoformer", 10).map((h) => h.annotation.ref.key),
      ["HL000001"],
    );
  });

  it("fills a big list by pages, then fetches by key what the pages missed", async () => {
    const server = library();
    server.pageSize = 1;
    // Pages that skip an item, as when one is deleted while they are read.
    const page = server.page.bind(server);
    server.page = async (groupId, kind, start, limit) => (await page(groupId, kind, start, limit)).filter((i) => i.key !== "HL000001");
    const { cache } = make(server);
    let readyDuringFill = false;
    cache.onChange(() => (readyDuringFill ||= cache.loading() !== null && cache.ready));
    await cache.refresh();
    assert.ok(server.log.some((l) => l.startsWith("page  highlights")));
    // The one file is too few for pages; of the highlights, only the one the pages missed.
    assert.deepEqual(server.fetched(), ["items  highlights HL000001", "items  files PDF00001"]);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
    assert.equal(cache.searchHighlights("recycling", 10).length, 1);
    assert.equal(cache.search("attention").length, 1);
    // Searchable as soon as the first page lands, not only at the end.
    assert.equal(readyDuringFill, true);
  });

  it("reports how far a first fill has got", async () => {
    const server = library();
    const { cache } = make(server);
    const seen: string[] = [];
    cache.onChange(() => {
      const l = cache.loading();
      if (l) seen.push(`${l.loaded}/${l.total}`);
    });
    await cache.refresh();
    assert.ok(seen.length > 0);
    assert.equal(cache.loading(), null);
  });
});
