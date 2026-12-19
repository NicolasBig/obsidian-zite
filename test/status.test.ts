import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { ZoteroError, type ZoteroItem } from "../src/csl.ts";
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

async function wiring() {
  const { ItemCache } = await import("../src/cache.ts");
  const { connectCacheToStatus } = await import("../src/status.ts");
  const fetches: { reject: (e: Error) => void; resolve: (m: Map<string, ZoteroItem>) => void }[] = [];
  const cache = new ItemCache<ZoteroItem>(
    { fetch: () => new Promise((resolve, reject) => fetches.push({ resolve, reject })) },
    30,
  );
  const ping = fakePing();
  ping.up = true;
  const status = new ZoteroStatus(ping.fn, { minDelayMs: 5000 });
  const disconnect = connectCacheToStatus(cache, status, { minDelayMs: 5000, maxDelayMs: 20000 });
  await status.check();
  const unreachable = () => new ZoteroError("Zotero did not answer within 15 s.", "unreachable");
  /** Advances time step by step, so timers set by other timers also fire. */
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += 10) {
      mock.timers.tick(10);
      await flushMicrotasks();
    }
  };
  return { cache, status, ping, fetches, disconnect, unreachable, advance };
}

test("wiring: going offline and back online retries failed items", async () => {
  const { cache, status, ping, fetches, disconnect, unreachable, advance } = await wiring();
  cache.request([{ groupId: null, key: "AAAAAAAA" }]);
  await advance(30);
  ping.up = false;
  fetches[0].reject(unreachable());
  await flushMicrotasks();
  assert.equal(status.state, "offline");
  ping.up = true;
  await status.check();
  await advance(30);
  assert.equal(fetches.length, 2, "coming back online retried the failed item");
  disconnect();
  status.destroy();
  cache.destroy();
});

test("wiring: a fetch that times out while the ping succeeds is retried on a backoff, not a loop", async () => {
  const { cache, status, ping, fetches, disconnect, unreachable, advance } = await wiring();
  const r = { groupId: null, key: "AAAAAAAA" };
  cache.request([r]);
  await advance(30);
  fetches[0].reject(unreachable());
  await flushMicrotasks();
  assert.equal(ping.calls, 2, "the failure asked for a ping");
  assert.equal(status.state, "online", "the ping, not the fetch, decides");
  await advance(4900);
  assert.equal(fetches.length, 1);
  await advance(200);
  assert.equal(fetches.length, 2, "retried after 5 s, as after Zotero restarts");
  fetches[1].reject(unreachable());
  await advance(9900);
  assert.equal(fetches.length, 2);
  await advance(200);
  assert.equal(fetches.length, 3, "then after 10 s");
  fetches[2].resolve(new Map());
  await flushMicrotasks();
  assert.equal(cache.state(r), "missing", "recovered");
  await advance(60000);
  assert.equal(fetches.length, 3, "nothing more to retry");
  disconnect();
  status.destroy();
  cache.destroy();
});

test("wiring: disconnect stops a pending retry", async () => {
  const { cache, status, fetches, disconnect, unreachable, advance } = await wiring();
  cache.request([{ groupId: null, key: "AAAAAAAA" }]);
  await advance(30);
  fetches[0].reject(unreachable());
  await flushMicrotasks();
  disconnect();
  await advance(10000);
  assert.equal(fetches.length, 1);
  status.destroy();
  cache.destroy();
});

test("wiring: another note's success does not reset the backoff while a retry is out", async () => {
  const { cache, status, fetches, disconnect, unreachable, advance } = await wiring();
  cache.request([{ groupId: "42", key: "GGGGGGGG" }]);
  await advance(30);
  fetches[0].reject(unreachable());
  await advance(5100);
  assert.equal(fetches.length, 2, "first retry after 5 s");
  cache.request([{ groupId: null, key: "BBBBBBBB" }]);
  await advance(30);
  fetches[2].resolve(new Map());
  await flushMicrotasks();
  fetches[1].reject(unreachable());
  await advance(9900);
  assert.equal(fetches.length, 3, "the next retry still waits 10 s, not 5 s");
  await advance(200);
  assert.equal(fetches.length, 4);
  disconnect();
  status.destroy();
  cache.destroy();
});
