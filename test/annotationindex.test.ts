import { test } from "node:test";
import assert from "node:assert/strict";
import { AnnotationIndex, type AnnotationIndexSource, type RawAnnotation, matchAnnotations } from "../src/annotationindex.ts";

function ann(key: string, text: string, comment = "", dateModified = "2026-01-01T00:00:00Z"): RawAnnotation {
  return {
    key,
    data: { itemType: "annotation", parentItem: "FILE", annotationText: text, annotationComment: comment, dateModified },
  };
}

/** A library of annotations behind the web API, counting requests */
class FakeWeb implements AnnotationIndexSource {
  version = 1;
  items = new Map<string, { a: RawAnnotation; version: number }>();
  calls: string[] = [];

  put(a: RawAnnotation): void {
    const version = ++this.version;
    this.items.set(a.key, { a: { ...a, version }, version });
  }
  remove(key: string): void {
    this.items.delete(key);
    this.version++;
  }
  async annotationVersions(_groupId: string | null, since: number | null) {
    this.calls.push(`versions:${since}`);
    if (since !== null && since === this.version) return null;
    return { version: this.version, versions: Object.fromEntries([...this.items].map(([k, v]) => [k, v.version])) };
  }
  async annotationPage(_groupId: string | null, start: number, limit: number) {
    this.calls.push(`page:${start}`);
    return [...this.items.values()].slice(start, start + limit).map((v) => v.a);
  }
  async annotationItems(_groupId: string | null, keys: string[]) {
    this.calls.push(`items:${keys.join(",")}`);
    return keys.flatMap((k) => (this.items.has(k) ? [this.items.get(k)!.a] : []));
  }
}

test("matchAnnotations needs every word in the text or comment, newest first", () => {
  const items = [
    ann("A", "Macrophages engulf bacteria", "", "2026-01-01"),
    ann("B", "T cells", "macrophage crosstalk", "2026-02-01"),
    ann("C", "Nothing here"),
  ];
  assert.deepEqual(matchAnnotations(items, "macrophage", 10).map((a) => a.key), ["B", "A"]);
  assert.deepEqual(matchAnnotations(items, "MACROPHAGES bacteria", 10).map((a) => a.key), ["A"]);
  assert.deepEqual(matchAnnotations(items, "macrophage", 1).map((a) => a.key), ["B"]);
  assert.deepEqual(matchAnnotations(items, "   ", 10), []);
});

test("AnnotationIndex loads once, then fetches only what changed", async () => {
  const web = new FakeWeb();
  for (let i = 0; i < 150; i++) web.put(ann(`K${i}`, `quote ${i}`));
  const index = new AnnotationIndex(web);

  assert.equal((await index.search(null, "quote", 500)).length, 150);
  assert.deepEqual(web.calls, ["versions:null", "page:0", "page:100", "page:200", "page:300"]);

  web.calls = [];
  assert.equal((await index.search(null, "quote", 500)).length, 150);
  assert.deepEqual(web.calls, [`versions:${web.version}`]);

  web.put(ann("K3", "changed words"));
  web.put(ann("NEW", "brand new quote"));
  web.remove("K4");
  web.calls = [];
  const found = await index.search(null, "quote", 500);
  assert.equal(found.length, 149);
  assert.deepEqual(web.calls.slice(1), ["items:K3,NEW"]);
  assert.deepEqual((await index.search(null, "changed", 10)).map((a) => a.key), ["K3"]);
});

test("AnnotationIndex shares a refresh and clear() drops an answer still under way", async () => {
  const web = new FakeWeb();
  web.put(ann("A", "alpha"));
  const index = new AnnotationIndex(web);
  await Promise.all([index.search(null, "alpha", 5), index.search(null, "alpha", 5)]);
  assert.equal(web.calls.filter((c) => c.startsWith("versions")).length, 1);

  const run = index.refresh("7");
  index.clear();
  await run;
  web.calls = [];
  await index.search("7", "alpha", 5);
  assert.equal(web.calls[0], "versions:null");
});

test("An annotation missing from a changed fetch is fetched again next time", async () => {
  const web = new FakeWeb();
  web.put(ann("A", "alpha"));
  const index = new AnnotationIndex(web);
  await index.search(null, "alpha", 5);
  web.put(ann("B", "beta"));
  // B is listed in versions but gone by the time it is fetched, then comes back.
  const real = web.annotationItems.bind(web);
  web.annotationItems = async (g, keys) => (await real(g, keys)).filter((a) => a.key !== "B");
  assert.deepEqual(await index.search(null, "beta", 5), []);
  web.annotationItems = real;
  web.calls = [];
  assert.deepEqual((await index.search(null, "beta", 5)).map((a) => a.key), ["B"]);
  assert.equal(web.calls[0], "versions:null");
});

test("A page that fails is filled in by key; a load that fails whole resumes from the pages read", async () => {
  const web = new FakeWeb();
  for (let i = 0; i < 250; i++) web.put(ann(`K${i}`, `quote ${i}`));
  const index = new AnnotationIndex(web);
  const real = web.annotationPage.bind(web);
  web.annotationPage = async (g, start, limit) => {
    if (start === 200) throw new Error("busy");
    return real(g, start, limit);
  };
  assert.equal((await index.search(null, "quote", 500)).length, 250);

  const web2 = new FakeWeb();
  for (let i = 0; i < 650; i++) web2.put(ann(`K${i}`, `quote ${i}`));
  const index2 = new AnnotationIndex(web2);
  const real2 = web2.annotationPage.bind(web2);
  web2.annotationPage = async (g, start, limit) => {
    if (start >= 400) throw new Error("busy");
    return real2(g, start, limit);
  };
  // A failed first load says so rather than answer from part of the library.
  await assert.rejects(index2.search(null, "quote", 1000));
  web2.annotationPage = real2;
  web2.calls = [];
  assert.equal((await index2.search(null, "quote", 1000)).length, 650);
  assert.deepEqual(web2.calls, ["versions:null", "page:400", "page:500", "page:600", "page:700"]);
});

test("loading() says how far a first load has got", async () => {
  const web = new FakeWeb();
  for (let i = 0; i < 300; i++) web.put(ann(`K${i}`, `quote ${i}`));
  const index = new AnnotationIndex(web);
  const real = web.annotationPage.bind(web);
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let progress = 0;
  index.onProgress(() => progress++);
  web.annotationPage = async (g, start, limit) => {
    if (start >= 100) await gate;
    return real(g, start, limit);
  };
  const search = index.search(null, "quote", 500);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(index.loading(), { loaded: 100, total: 300 });
  assert.equal(progress, 3, "at the start, for the total, and for the first page");
  release();
  assert.equal((await search).length, 300);
  assert.equal(index.loading(), null);
});
