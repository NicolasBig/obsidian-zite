import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { TimeoutError, withTimeout } from "../src/timeout.ts";

mock.timers.enable({ apis: ["setTimeout"] });

test("rejects with TimeoutError when the work never answers", async () => {
  const p = withTimeout(new Promise<never>(() => {}), 15000);
  mock.timers.tick(15000);
  await assert.rejects(p, TimeoutError);
});

test("passes through an answer or an error that comes in time", async () => {
  assert.equal(await withTimeout(Promise.resolve(42), 15000), 42);
  await assert.rejects(withTimeout(Promise.reject(new Error("boom")), 15000), /boom/);
});

test("a late answer after the timeout is ignored", async () => {
  let resolve!: (v: number) => void;
  const p = withTimeout(new Promise<number>((r) => (resolve = r)), 1000);
  mock.timers.tick(1000);
  resolve(1);
  await assert.rejects(p, TimeoutError);
});
