import { test } from "node:test";
import assert from "node:assert/strict";
import { LibraryIndex, type LibrarySource } from "../src/library.ts";
import { ZoteroError } from "../src/csl.ts";
import type { LibraryItem } from "../src/zotero.ts";

interface FakeItem {
  title: string;
  version: number;
  /** Ticks of a clock that every change advances, for dateModified */
  modified: number;
}

/** An in-memory Zotero with a personal library ("") and groups, counting calls by kind. */
class FakeZotero implements LibrarySource {
  libs = new Map<string, { name: string | null; version: number; items: Map<string, FakeItem> }>();
  calls: string[] = [];
  down = false;
  brokenGroups = new Set<string>();
  /** Leaves out Last-Modified-Version, as a Zotero that does not send it would */
  noVersionHeader = false;
  /** Deletes the oldest item just before the second page is read, shifting it */
  dropDuringLoad = false;
  /** Swaps two items across the first page boundary on the second page, as tied sort keys can, without a version change */
  shuffleDuringLoad = false;
  groupsDown = false;
  /** Acts like Zotero 7–9: versions are synced ones, so local changes leave them alone */
  legacy = false;
  serverId: string | null = "server-1";
  private clock = 0;

  constructor() {
    this.libs.set("", { name: null, version: 0, items: new Map() });
  }

  put(lib: string, key: string, title: string): void {
    const l = this.libs.get(lib)!;
    const modified = ++this.clock;
    if (this.legacy) {
      l.items.set(key, { title, version: l.items.get(key)?.version ?? 0, modified });
      return;
    }
    l.version++;
    l.items.set(key, { title, version: l.version, modified });
  }

  remove(lib: string, key: string): void {
    const l = this.libs.get(lib)!;
    if (!this.legacy) l.version++;
    l.items.delete(key);
  }

  server() {
    return { id: this.serverId, localVersions: !this.legacy };
  }

  async recentItems(groupId: string | null, limit: number) {
    this.calls.push(`recent ${groupId ?? ""}`);
    const all = [...this.lib(groupId).items].sort((a, b) => b[1].modified - a[1].modified);
    return all.slice(0, limit).map(([k, it]) => this.toItem(groupId, k, it));
  }

  private lib(groupId: string | null) {
    if (this.down) throw new ZoteroError("Could not reach Zotero.");
    if (groupId && this.brokenGroups.has(groupId)) throw new ZoteroError("Zotero returned 500");
    return this.libs.get(groupId ?? "")!;
  }

  private toItem(groupId: string | null, key: string, it: FakeItem): LibraryItem {
    return {
      item: { ref: { groupId, key }, libraryPath: "users/1", csl: { id: key, title: it.title }, bibHtml: "", itemType: "book" },
      dateModified: `2026-01-01T00:00:${String(it.modified).padStart(6, "0")}Z`,
    };
  }

  async groups() {
    this.calls.push("groups");
    if (this.groupsDown) throw new ZoteroError("Zotero returned 500");
    if (this.down) throw new ZoteroError("Could not reach Zotero.");
    return [...this.libs].filter(([id]) => id).map(([id, l]) => ({ id, name: l.name! }));
  }

  async versions(groupId: string | null, since: number | null) {
    this.calls.push(`versions ${groupId ?? ""}`);
    const l = this.lib(groupId);
    if (since !== null && l.version <= since) return null;
    return { version: this.noVersionHeader ? null : l.version, versions: Object.fromEntries([...l.items].map(([k, it]) => [k, it.version])) };
  }

  async topItems(groupId: string | null, start: number, limit: number): Promise<{ items: LibraryItem[]; keys: string[] }> {
    this.calls.push(`page ${groupId ?? ""} ${start}`);
    const all = [...this.lib(groupId).items];
    const page = all.slice(start, start + limit);
    if (this.shuffleDuringLoad && start > 0) {
      this.shuffleDuringLoad = false;
      const shuffled = [...all];
      [shuffled[start - 1], shuffled[start]] = [shuffled[start], shuffled[start - 1]];
      const p = shuffled.slice(start, start + limit);
      return { items: p.map(([k, it]) => this.toItem(groupId, k, it)), keys: p.map(([k]) => k) };
    }
    if (this.dropDuringLoad && start > 0) {
      const victim = all[0][0];
      this.dropDuringLoad = false;
      this.remove(groupId ?? "", victim);
      return this.topItems(groupId, start, limit);
    }
    return { items: page.map(([k, it]) => this.toItem(groupId, k, it)), keys: page.map(([k]) => k) };
  }

  async items(groupId: string | null, keys: string[]) {
    this.calls.push(`items ${groupId ?? ""} ${keys.join(",")}`);
    const l = this.lib(groupId);
    return keys.filter((k) => l.items.has(k)).map((k) => this.toItem(groupId, k, l.items.get(k)!));
  }
}

const keys = (index: LibraryIndex, q: string) => index.search(q).map((e) => `${e.ref.groupId ?? ""}/${e.ref.key}`).sort();

test("loads every library, then refreshes with one cheap call when nothing changed", async () => {
  const z = new FakeZotero();
  z.libs.set("42", { name: "Lab", version: 0, items: new Map() });
  z.put("", "AAAAAAAA", "Gut macrophages");
  z.put("42", "BBBBBBBB", "Lung macrophages");
  const index = new LibraryIndex(z);
  let changes = 0;
  index.onChange(() => changes++);
  assert.equal(index.ready, false);
  await index.refresh();
  assert.equal(index.ready, true);
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA", "42/BBBBBBBB"]);
  assert.equal(index.search("lung")[0].libraryName, "Lab");
  assert.equal(changes, 1);

  z.calls = [];
  await index.refresh();
  assert.deepEqual(z.calls.sort(), ["groups", "versions ", "versions 42"]);
  assert.equal(changes, 1, "no change, no notification");
});

test("picks up added, edited and removed items by fetching only those that changed", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  z.put("", "BBBBBBBB", "Lung macrophages");
  z.put("", "CCCCCCCC", "Skin macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();

  z.put("", "DDDDDDDD", "Brain macrophages");
  z.put("", "AAAAAAAA", "Colon macrophages");
  z.remove("", "BBBBBBBB");
  z.calls = [];
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA", "/CCCCCCCC", "/DDDDDDDD"]);
  assert.deepEqual(keys(index, "colon"), ["/AAAAAAAA"]);
  assert.deepEqual(keys(index, "gut"), []);
  assert.ok(z.calls.includes("items  AAAAAAAA,DDDDDDDD") || z.calls.includes("items  DDDDDDDD,AAAAAAAA"), z.calls.join("; "));
  assert.ok(!z.calls.some((c) => c.startsWith("page")), "no full reload");
});

test("pages through large libraries", async () => {
  const z = new FakeZotero();
  for (let i = 0; i < 2500; i++) z.put("", `K${String(i).padStart(7, "0")}`, `Paper ${i}`);
  const index = new LibraryIndex(z);
  await index.refresh();
  assert.equal(index.size, 2500);
  assert.deepEqual(z.calls.filter((c) => c.startsWith("page")), ["page  0", "page  1000", "page  2000", "page  2500"]);
});

test("without a library version, refreshes still diff item versions", async () => {
  const z = new FakeZotero();
  z.noVersionHeader = true;
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();
  z.put("", "BBBBBBBB", "Lung macrophages");
  z.calls = [];
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA", "/BBBBBBBB"]);
  assert.ok(!z.calls.some((c) => c.startsWith("page")), "no full reload");
});

test("a group that leaves drops its items; a renamed group relabels them", async () => {
  const z = new FakeZotero();
  z.libs.set("42", { name: "Lab", version: 0, items: new Map() });
  z.libs.set("7", { name: "Old", version: 0, items: new Map() });
  z.put("42", "AAAAAAAA", "Gut macrophages");
  z.put("7", "BBBBBBBB", "Lung macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();
  z.libs.delete("7");
  z.libs.get("42")!.name = "Lab 2";
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["42/AAAAAAAA"]);
  assert.equal(index.search("gut")[0].libraryName, "Lab 2");
});

test("Zotero closed: rejects and keeps the items it had", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  z.down = true;
  await assert.rejects(index.refresh(), ZoteroError);
  assert.equal(index.ready, false);
  assert.match(index.lastError ?? "", /Could not reach/);
  z.down = false;
  await index.refresh();
  assert.equal(index.lastError, null);
  z.down = true;
  await assert.rejects(index.refresh());
  assert.deepEqual(keys(index, "gut"), ["/AAAAAAAA"]);
});

test("one unreadable group does not block the others", async () => {
  const z = new FakeZotero();
  z.libs.set("42", { name: "Lab", version: 0, items: new Map() });
  z.put("", "AAAAAAAA", "Gut macrophages");
  z.put("42", "BBBBBBBB", "Lung macrophages");
  z.brokenGroups.add("42");
  const index = new LibraryIndex(z);
  await index.refresh();
  assert.equal(index.ready, true);
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA"]);
  assert.match(index.lastError ?? "", /500/);
  z.brokenGroups.clear();
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA", "42/BBBBBBBB"]);
});

test("calls during a refresh share it", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  const a = index.refresh();
  const b = index.refresh();
  assert.equal(a, b);
  await a;
  assert.equal(z.calls.filter((c) => c === "groups").length, 1);
});

test("reload starts over with a full load", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();
  z.calls = [];
  await index.reload();
  assert.deepEqual(z.calls.sort(), ["groups", "page  0", "page  1", "versions "]);
  assert.deepEqual(keys(index, "gut"), ["/AAAAAAAA"]);
});

test("an item skipped because pages shifted mid-load is fetched on the next refresh", async () => {
  const z = new FakeZotero();
  for (let i = 0; i < 1500; i++) z.put("", `K${String(i).padStart(7, "0")}`, `Paper ${i}`);
  z.dropDuringLoad = true;
  const index = new LibraryIndex(z);
  await index.refresh();
  // Item 1000 slid onto page 1 after it was read, so the first load missed it.
  assert.equal(index.search("1000").length, 0);
  await index.refresh();
  assert.equal(index.search("1000").length, 1);
  assert.equal(index.size, 1499);
});

test("reload is not ready until it loads again", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();
  z.down = true;
  await assert.rejects(index.reload());
  assert.equal(index.ready, false);
});

test("an item skipped by a reshuffle with no library change is still fetched next time", async () => {
  const z = new FakeZotero();
  for (let i = 0; i < 1500; i++) z.put("", `K${String(i).padStart(7, "0")}`, `Paper ${i}`);
  z.shuffleDuringLoad = true;
  const index = new LibraryIndex(z);
  await index.refresh();
  assert.equal(index.search("1000").length, 0, "item 1000 was on neither page");
  await index.refresh();
  assert.equal(index.search("1000").length, 1);
  z.calls = [];
  await index.refresh();
  assert.ok(!z.calls.some((c) => c.startsWith("items")), "once complete, back to the cheap check");
});

test("when the groups list fails, the personal library and known groups still refresh", async () => {
  const z = new FakeZotero();
  z.libs.set("42", { name: "Lab", version: 0, items: new Map() });
  z.put("", "AAAAAAAA", "Gut macrophages");
  z.put("42", "BBBBBBBB", "Lung macrophages");
  z.groupsDown = true;
  const first = new LibraryIndex(z);
  await first.refresh();
  assert.deepEqual(keys(first, "macrophages"), ["/AAAAAAAA"]);
  assert.match(first.lastError ?? "", /500/);

  z.groupsDown = false;
  const index = new LibraryIndex(z);
  await index.refresh();
  z.groupsDown = true;
  z.put("42", "CCCCCCCC", "Skin macrophages");
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA", "42/BBBBBBBB", "42/CCCCCCCC"]);
});

test("a failed fetch of changed items leaves the index as it was", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  z.put("", "BBBBBBBB", "Lung macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();
  z.remove("", "AAAAAAAA");
  z.put("", "BBBBBBBB", "Colon macrophages");
  const items = z.items.bind(z);
  z.items = async () => {
    throw new ZoteroError("Zotero returned 500");
  };
  await assert.rejects(index.refresh());
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA", "/BBBBBBBB"]);
  z.items = items;
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/BBBBBBBB"]);
  assert.deepEqual(keys(index, "colon"), ["/BBBBBBBB"]);
});

test("Zotero 7–9: new, edited and removed items show up although versions only move on sync", async () => {
  const z = new FakeZotero();
  z.legacy = true;
  z.put("", "AAAAAAAA", "Gut macrophages");
  z.put("", "BBBBBBBB", "Lung macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();
  z.put("", "CCCCCCCC", "Skin macrophages");
  z.put("", "AAAAAAAA", "Colon macrophages");
  z.remove("", "BBBBBBBB");
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA", "/CCCCCCCC"]);
  assert.deepEqual(keys(index, "colon"), ["/AAAAAAAA"]);
  z.calls = [];
  await index.refresh();
  assert.deepEqual(z.calls.sort(), ["groups", "recent ", "versions "], "no item fetches when nothing changed");
});

test("a different Zotero profile starts the index over", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  await index.refresh();
  // The other profile has a lower library version, which would otherwise answer "not modified".
  const other = new FakeZotero();
  other.serverId = "server-2";
  other.put("", "BBBBBBBB", "Lung macrophages");
  Object.assign(z, { libs: other.libs, serverId: "server-2" });
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/BBBBBBBB"]);
});

test("a refresh still running at destroy() changes nothing afterwards", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  let changes = 0;
  index.onChange(() => changes++);
  const run = index.refresh();
  index.destroy();
  await run;
  assert.equal(index.size, 0);
  assert.equal(changes, 0);
});

test("listeners see the index ready when the first load lands", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  let readyInListener: boolean | null = null;
  index.onChange(() => (readyInListener = index.ready));
  await index.refresh();
  assert.equal(readyInListener, true);
});

test("moving between two servers keeps each one's libraries, fetching only what changed", async () => {
  const app = new FakeZotero();
  app.put("", "AAAAAAAA", "Gut macrophages");
  const web = new FakeZotero();
  web.serverId = "web:1";
  web.put("", "AAAAAAAA", "Gut macrophages");
  const source: LibrarySource = {} as LibrarySource;
  let current = app;
  for (const m of ["groups", "versions", "topItems", "items", "recentItems", "server"] as const) {
    (source as unknown as Record<string, unknown>)[m] = (...args: unknown[]) =>
      (current[m] as (...a: unknown[]) => unknown).apply(current, args);
  }
  const index = new LibraryIndex(source);
  await index.refresh();
  current = web;
  await index.refresh();
  current = app;
  app.calls = [];
  await index.refresh();
  assert.ok(!app.calls.some((c) => c.startsWith("topItems")), "the app's libraries come back without a full load");
  current = web;
  web.put("", "BBBBBBBB", "Lung macrophages");
  web.calls = [];
  await index.refresh();
  assert.ok(!web.calls.some((c) => c.startsWith("topItems")), "the web's libraries come back without a full load");
  assert.deepEqual(keys(index, "macrophages").sort(), ["/AAAAAAAA", "/BBBBBBBB"]);
});

test("a switch of server mid-refresh starts the refresh over on the new server", async () => {
  const app = new FakeZotero();
  app.put("", "AAAAAAAA", "Gut macrophages");
  const web = new FakeZotero();
  web.serverId = "web:1";
  web.put("", "BBBBBBBB", "Lung macrophages");
  let current = app;
  const source = {
    groups: () => current.groups(),
    versions: async (g: string | null, since: number | null) => {
      const answer = await current.versions(g, since);
      // The app goes away during this request, and the client answers from the web instead.
      if (current === app && switchNow) {
        current = web;
        return web.versions(g, null);
      }
      return answer;
    },
    topItems: (g: string | null, s: number, l: number) => current.topItems(g, s, l),
    items: (g: string | null, k: string[]) => current.items(g, k),
    recentItems: (g: string | null, l: number) => current.recentItems(g, l),
    server: () => current.server(),
  } satisfies LibrarySource;
  let switchNow = false;
  const index = new LibraryIndex(source);
  await index.refresh();
  switchNow = true;
  await index.refresh();
  assert.deepEqual(keys(index, "macrophages"), ["/BBBBBBBB"]);
});

test("sourceChanged() during a refresh runs another one after it", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  const first = index.refresh();
  const second = index.sourceChanged();
  await Promise.all([first, second]);
  assert.equal(z.calls.filter((c) => c === "groups").length, 2);
});

test("the first switch to a new server keeps searching the old entries while it loads", async () => {
  const app = new FakeZotero();
  app.put("", "AAAAAAAA", "Gut macrophages");
  const web = new FakeZotero();
  web.serverId = "web:1";
  web.put("", "AAAAAAAA", "Gut macrophages");
  let current = app;
  let seenDuringLoad: string[] | null = null;
  const index = new LibraryIndex({
    groups: () => current.groups(),
    versions: (g, s) => current.versions(g, s),
    topItems: async (g, s, l) => {
      if (current === web) seenDuringLoad ??= keys(index, "macrophages");
      return current.topItems(g, s, l);
    },
    items: (g, k) => current.items(g, k),
    recentItems: (g, l) => current.recentItems(g, l),
    server: () => current.server(),
  });
  await index.refresh();
  current = web;
  await index.refresh();
  assert.deepEqual(seenDuringLoad, ["/AAAAAAAA"]);
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA"]);
});

test("a refresh asked for by sourceChanged() runs even when the one under way fails", async () => {
  const z = new FakeZotero();
  z.put("", "AAAAAAAA", "Gut macrophages");
  const index = new LibraryIndex(z);
  z.down = true;
  const first = index.refresh();
  const second = index.sourceChanged();
  z.down = false;
  await Promise.all([first, second]);
  assert.deepEqual(keys(index, "macrophages"), ["/AAAAAAAA"]);
});

test("onLibraryChange hears each library as it loads, before the refresh ends", async () => {
  const z = new FakeZotero();
  z.libs.set("42", { name: "Lab", version: 0, items: new Map() });
  z.put("", "AAAAAAAA", "Gut macrophages");
  z.put("42", "BBBBBBBB", "Lung macrophages");
  const index = new LibraryIndex(z);
  const seen: number[] = [];
  let changes = 0;
  index.onChange(() => changes++);
  index.onLibraryChange(() => seen.push(index.size));
  await index.refresh();
  assert.equal(seen.length, 2, "once per library");
  assert.equal(changes, 1, "onChange still once per refresh");
  await index.refresh();
  assert.equal(seen.length, 2, "no change, no notification");
});
