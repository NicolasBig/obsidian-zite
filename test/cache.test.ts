import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { itemId, type ItemRef } from "../src/citations.ts";
import { ItemCache, type ItemSource } from "../src/cache.ts";
import { ZoteroError, type ZoteroItem } from "../src/csl.ts";

mock.timers.enable({ apis: ["setTimeout"] });

function item(key: string, style = "s1"): ZoteroItem {
  return { ref: { groupId: null, key }, libraryPath: "users/1", csl: { id: key }, bibHtml: `${style}:${key}`, itemType: "book" };
}

const ref = (key: string): ItemRef => ({ groupId: null, key });

/** A fake Zotero whose answers the test releases by hand. */
class FakeSource implements ItemSource {
  calls: { refs: ItemRef[]; resolve: (m: Map<string, ZoteroItem>) => void; reject: (e: Error) => void }[] = [];
  fetch(refs: ItemRef[]): Promise<Map<string, ZoteroItem>> {
    return new Promise((resolve, reject) => this.calls.push({ refs, resolve, reject }));
  }
}

function answer(keys: string[], style = "s1"): Map<string, ZoteroItem> {
  return new Map(keys.map((k) => [itemId(ref(k)), item(k, style)]));
}

const flushMicrotasks = () => new Promise<void>((r) => setImmediate(r));

test("batches requests, then marks unreturned items missing", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  let updates = 0;
  cache.onUpdate(() => updates++);
  cache.request([ref("AAAAAAAA"), ref("BBBBBBBB")]);
  cache.request([ref("AAAAAAAA")]);
  assert.equal(src.calls.length, 0);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1);
  assert.deepEqual(src.calls[0].refs.map((r) => r.key), ["AAAAAAAA", "BBBBBBBB"]);
  assert.equal(cache.state(ref("AAAAAAAA")), "loading");
  src.calls[0].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.state(ref("BBBBBBBB")), "missing");
  assert.equal(updates, 1);
  cache.request([ref("AAAAAAAA"), ref("BBBBBBBB")]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1, "loaded and missing items are not refetched");
});

test("a failed fetch is labelled failed, not missing, and retried later", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  src.calls[0].reject(new ZoteroError("Could not reach Zotero."));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "failed");
  assert.equal(cache.lastError, "Could not reach Zotero.");
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1, "held back while failed");
  mock.timers.tick(15000);
  assert.equal(cache.state(ref("AAAAAAAA")), "loading");
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2);
  src.calls[1].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.lastError, null);
});

test("clear() drops answers to requests made before it", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  cache.clear();
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "the item is requested again after clear");
  src.calls[1].resolve(answer(["AAAAAAAA"], "new"));
  src.calls[0].resolve(answer(["AAAAAAAA"], "old"));
  await flushMicrotasks();
  assert.equal(cache.get(ref("AAAAAAAA"))?.bibHtml, "new:AAAAAAAA");
});

test("clear() also discards a stale failure", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  cache.clear();
  src.calls[0].reject(new Error("400 unknown style"));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loading");
  assert.equal(cache.lastError, null);
});
