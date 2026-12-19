import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { ZoteroError } from "../src/csl.ts";
import { ZoteroStatus, type ZoteroState } from "../src/status.ts";

mock.timers.enable({ apis: ["setTimeout", "Date"] });

const flushMicrotasks = () => new Promise<void>((r) => setImmediate(r));

/** A ping whose outcome the test sets, counting calls. */
function fakePing() {
  const ping = {
    up: false,
    calls: 0,
    fn: async () => {
      ping.calls++;
      if (!ping.up) throw new ZoteroError("Could not reach Zotero.", "unreachable");
    },
  };
  return ping;
}

test("backs off 5 s, 10 s, 20 s… while offline, capped", async () => {
  const ping = fakePing();
  const status = new ZoteroStatus(ping.fn, { minDelayMs: 5000, maxDelayMs: 20000 });
  assert.equal(await status.check(), false);
  assert.equal(status.state, "offline");
  assert.equal(ping.calls, 1);
  const at = (ms: number) => {
    mock.timers.tick(ms);
    return flushMicrotasks();
  };
  await at(4999);
  assert.equal(ping.calls, 1);
  await at(1);
  assert.equal(ping.calls, 2, "after 5 s");
  await at(10000);
  assert.equal(ping.calls, 3, "after 10 s more");
  await at(20000);
  assert.equal(ping.calls, 4, "after 20 s more");
  await at(20000);
  assert.equal(ping.calls, 5, "capped at 20 s");
  status.destroy();
});

test("recovery notifies once and stops pinging; the backoff starts over only after a quiet spell", async () => {
  const ping = fakePing();
  const status = new ZoteroStatus(ping.fn, { minDelayMs: 5000 });
  const changes: [ZoteroState, ZoteroState][] = [];
  status.onChange((s, p) => changes.push([s, p]));
  const offline = () => status.reportFailure(new ZoteroError("Could not reach Zotero.", "unreachable"));
  await status.check();
  mock.timers.tick(5000);
  await flushMicrotasks();
  assert.equal(ping.calls, 2);
  ping.up = true;
  assert.equal(await status.check(), true, "an immediate check, as on focus");
  assert.deepEqual(changes, [
    ["offline", "unknown"],
    ["online", "offline"],
  ]);
  assert.equal(status.message, null);
  mock.timers.tick(60000);
  await flushMicrotasks();
  assert.equal(ping.calls, 3, "no background pings while online");

  // A fetch fails again soon after recovering: the backoff carries on (20 s), so an item that
  // keeps failing while pings succeed cannot make the indicator flap every 5 s.
  offline();
  mock.timers.tick(19999);
  await flushMicrotasks();
  assert.equal(ping.calls, 3);
  mock.timers.tick(1);
  await flushMicrotasks();
  assert.equal(ping.calls, 4);

  status.reportSuccess();
  mock.timers.tick(10 * 60 * 1000 + 1);
  offline();
  mock.timers.tick(5000);
  await flushMicrotasks();
  assert.equal(ping.calls, 5, "after ten quiet minutes, the backoff starts over at 5 s");
  status.destroy();
});

test("a failure reported while a retry is pending keeps its schedule", async () => {
  const ping = fakePing();
  const status = new ZoteroStatus(ping.fn, { minDelayMs: 5000 });
  await status.check();
  mock.timers.tick(3000);
  status.reportFailure(new ZoteroError("Could not reach Zotero.", "unreachable"));
  mock.timers.tick(2000);
  await flushMicrotasks();
  assert.equal(ping.calls, 2, "still pinged at 5 s");
  status.destroy();
});

test("concurrent checks share one ping, and an HTTP error still counts as online", async () => {
  let calls = 0;
  const status = new ZoteroStatus(async () => {
    calls++;
    throw new ZoteroError("Zotero returned 400", "http");
  });
  const [a, b] = await Promise.all([status.check(), status.check()]);
  assert.equal(calls, 1);
  assert.equal(a && b, true);
  assert.equal(status.state, "online");
  status.destroy();
});

test("a ping that finishes after destroy() starts no new retries", async () => {
  let reject!: (e: Error) => void;
  let calls = 0;
  const status = new ZoteroStatus(() => {
    calls++;
    return new Promise<void>((_, r) => (reject = r));
  });
  const pending = status.check();
  status.destroy();
  reject(new ZoteroError("Could not reach Zotero.", "unreachable"));
  await pending;
  mock.timers.tick(600000);
  await flushMicrotasks();
  assert.equal(calls, 1);
});

test("wiring: an unreachable fetch only pings; going online retries failed items", async () => {
  const { ItemCache } = await import("../src/cache.ts");
  const { connectCacheToStatus } = await import("../src/status.ts");
  const fetches: { reject: (e: Error) => void; resolve: (m: Map<string, never>) => void }[] = [];
  const cache = new ItemCache(
    { fetch: () => new Promise((resolve, reject) => fetches.push({ resolve, reject })) },
    30,
  );
  const ping = fakePing();
  ping.up = true;
  const status = new ZoteroStatus(ping.fn, { minDelayMs: 5000 });
  connectCacheToStatus(cache, status);
  await status.check();
  const r = { groupId: null, key: "AAAAAAAA" };

  cache.request([r]);
  mock.timers.tick(30);
  fetches[0].reject(new ZoteroError("Could not reach Zotero.", "unreachable"));
  await flushMicrotasks();
  assert.equal(ping.calls, 2, "the failure asked for a ping");
  assert.equal(status.state, "online", "the ping, not the fetch, decides");
  mock.timers.tick(60000);
  await flushMicrotasks();
  assert.equal(fetches.length, 1, "no retry while the state did not change, so no loop");

  ping.up = false;
  await status.check();
  assert.equal(status.state, "offline");
  ping.up = true;
  await status.check();
  mock.timers.tick(30);
  assert.equal(fetches.length, 2, "coming back online retried the failed item");
  status.destroy();
  cache.destroy();
});
