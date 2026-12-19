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

test("a failed fetch is labelled failed, not missing, and held until retryFailed()", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  let updates = 0;
  cache.onUpdate(() => updates++);
  cache.request([ref("AAAAAAAA"), ref("BBBBBBBB")]);
  mock.timers.tick(30);
  src.calls[0].reject(new ZoteroError("Could not reach Zotero.", "unreachable"));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "failed");
  assert.equal(cache.error(ref("AAAAAAAA")), "Could not reach Zotero.");
  assert.equal(updates, 1);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(60000);
  assert.equal(src.calls.length, 1, "no request and no timer while failed");
  assert.equal(updates, 1, "nothing re-renders while waiting");
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2);
  assert.deepEqual(src.calls[1].refs.map((r) => r.key), ["AAAAAAAA", "BBBBBBBB"]);
  assert.equal(updates, 1, "no re-render until the answer arrives");
  src.calls[1].resolve(answer(["AAAAAAAA", "BBBBBBBB"]));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.error(ref("AAAAAAAA")), undefined);
  assert.equal(updates, 2);
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "nothing left to retry");
});

test("a refused request is retried once, not again; outcomes are reported after they are recorded", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const seen: [unknown, string][] = [];
  cache.onFetchOutcome((e) => seen.push([e, cache.state(ref("AAAAAAAA"))]));
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  const err = new ZoteroError("Zotero returned 400: unknown style", "http");
  src.calls[0].reject(err);
  await flushMicrotasks();
  assert.deepEqual(seen, [[err, "failed"]], "the listener sees the item already marked failed");
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "one retry, in case the refusal was passing");
  src.calls[1].reject(err);
  await flushMicrotasks();
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "a lasting refusal, such as a bad style, is not retried again");
  assert.equal(cache.state(ref("AAAAAAAA")), "failed");
  cache.clear();
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  src.calls[2].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.deepEqual(seen[2], [null, "loaded"]);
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
  assert.equal(cache.error(ref("AAAAAAAA")), undefined);
});

test("each library is fetched separately, so one failing library does not fail the others", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const group: ItemRef = { groupId: "42", key: "GGGGGGGG" };
  cache.request([ref("AAAAAAAA"), group]);
  const outcomes: unknown[] = [];
  cache.onFetchOutcome((e) => outcomes.push(e));
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1);
  src.calls[0].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.equal(src.calls.length, 2);
  const err = new ZoteroError("Zotero returned 404", "http");
  src.calls[1].reject(err);
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.state(group), "failed");
  assert.deepEqual(outcomes, [err], "one outcome for the whole flush");
});

test("clear() during a multi-library flush stops the rest of it", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA"), { groupId: "42", key: "GGGGGGGG" }]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1);
  cache.clear();
  src.calls[0].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.equal(src.calls.length, 1, "the group library is not fetched after clear()");
  assert.equal(cache.state({ groupId: "42", key: "GGGGGGGG" }), "loading");
});

test("retryFailed(true) leaves refused items, and their one retry, alone", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  src.calls[0].reject(new ZoteroError("Zotero returned 500", "http"));
  await flushMicrotasks();
  assert.deepEqual(cache.retryFailed(true), []);
  assert.equal(cache.retryFailed().length, 1, "the one retry is still there");
});
