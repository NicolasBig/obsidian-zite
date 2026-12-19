import { test } from "node:test";
import assert from "node:assert/strict";
import { CopyRefusedError, copyTypes, writeHtml } from "../src/clipboard.ts";

class FakeItem {
  items: Record<string, Blob>;
  constructor(items: Record<string, Blob>) {
    this.items = items;
  }
}

test("writes HTML with a plain-text fallback in one clipboard item", async () => {
  const written: FakeItem[][] = [];
  const clipboard = { write: async (items: FakeItem[]) => void written.push(items) };
  await writeHtml("<p>Hi <a href=\"x\">y</a></p>", "Hi y", clipboard as never, FakeItem as never);
  assert.equal(written.length, 1);
  assert.equal(written[0].length, 1);
  const { items } = written[0][0];
  assert.deepEqual(Object.keys(items).sort(), ["text/html", "text/plain"]);
  assert.equal(await items["text/html"].text(), "<p>Hi <a href=\"x\">y</a></p>");
  assert.equal(items["text/html"].type, "text/html");
  assert.equal(await items["text/plain"].text(), "Hi y");
});

test("refuses rather than copying text alone when HTML can't be written", async () => {
  const clipboard = { write: async () => assert.fail("should not write") };
  await assert.rejects(writeHtml("<p>x</p>", "x", clipboard as never, undefined), /can't copy formatted text/);
  await assert.rejects(writeHtml("<p>x</p>", "x", undefined, FakeItem as never), /can't copy formatted text/);
});

test("passes clipboard errors through", async () => {
  const clipboard = { write: async () => { throw new Error("Document is not focused."); } };
  await assert.rejects(writeHtml("<p>x</p>", "x", clipboard as never, FakeItem as never), /not focused/);
});

test("copyTypes sets every type in the copy event", () => {
  const set: Record<string, string> = {};
  let listener: ((e: unknown) => void) | undefined;
  const doc = {
    addEventListener: (_: string, l: (e: unknown) => void) => (listener = l),
    removeEventListener: () => (listener = undefined),
    execCommand: () => {
      listener?.({ clipboardData: { setData: (t: string, v: string) => (set[t] = v) }, preventDefault() {} });
      return true;
    },
  };
  copyTypes({ "text/plain": "a", "application/x-custom": "b" }, doc as never);
  assert.deepEqual(set, { "text/plain": "a", "application/x-custom": "b" });
  assert.equal(listener, undefined, "listener removed");
});

test("copyTypes throws when no copy event fired", () => {
  const doc = { addEventListener() {}, removeEventListener() {}, execCommand: () => false };
  assert.throws(() => copyTypes({ "text/plain": "a" }, doc as never), CopyRefusedError);
});
