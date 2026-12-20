import assert from "node:assert/strict";
import { test } from "node:test";
import { ZoteroError } from "../src/csl.ts";
import { LocalTimeout, Router, WebPacer } from "../src/router.ts";
import type { ZoteroSource } from "../src/webapi.ts";

/** A fake app and web: each is up or not, and the app can be stuck on requests while answering pings. */
class Fake {
  source: ZoteroSource = "auto";
  key = true;
  app: "up" | "closed" | "stuck" = "up";
  web: "up" | "down" | "refuses" = "up";
  calls: string[] = [];
  router = new Router({
    getSource: () => this.source,
    hasKey: () => this.key,
    pingLocal: () => this.local("ping"),
    pingWeb: () => this.remote("ping"),
  });

  async local(what: string): Promise<string> {
    this.calls.push(`local:${what}`);
    if (this.app === "closed") throw new ZoteroError("Could not reach Zotero.", "unreachable");
    if (this.app === "stuck" && what !== "ping") throw new LocalTimeout("Zotero did not answer.");
    return `local:${what}`;
  }

  async remote(what: string): Promise<string> {
    this.calls.push(`web:${what}`);
    if (this.web === "down") throw new ZoteroError("Could not reach Zotero's web API.", "unreachable");
    if (this.web === "refuses") throw new ZoteroError("zotero.org refused.", "http");
    return `web:${what}`;
  }

  get(what: string, standIn = false): Promise<string> {
    return this.router.route(
      () => this.local(what),
      () => this.remote(what),
      standIn,
    );
  }
}

test("With the app closed, requests go to the web, and come back once a probe finds the app", async () => {
  const f = new Fake();
  const moves: string[] = [];
  f.router.onSwitch((t) => moves.push(t));
  f.app = "closed";
  assert.equal(await f.get("items"), "web:items");
  assert.equal(f.router.target(), "web");
  f.calls = [];
  assert.equal(await f.get("more"), "web:more");
  assert.deepEqual(f.calls, ["web:more"], "on the web, the app isn't asked first");

  assert.equal(await f.router.probeLocal(), false, "still closed");
  f.app = "up";
  assert.equal(await f.router.probeLocal(), true);
  assert.equal(f.router.target(), "local");
  assert.equal(await f.get("items"), "local:items");
  assert.deepEqual(moves, ["web", "local"]);
  assert.equal(f.router.switches, 2);
});

test("A ping picks the target: the app if it answers, else the web", async () => {
  const f = new Fake();
  f.app = "closed";
  await f.router.ping();
  assert.equal(f.router.target(), "web");
  f.app = "up";
  await f.router.ping();
  assert.equal(f.router.target(), "local");
});

test("An app stuck on a request but answering pings stays in use", async () => {
  const f = new Fake();
  f.app = "stuck";
  // A picker page: no stand-in, so the error shows and Zite stays on the app.
  await assert.rejects(f.get("page"), LocalTimeout);
  assert.equal(f.router.target(), "local");
  // A formatted entry: the web answers this one, and Zite still stays on the app.
  assert.equal(await f.get("formatted", true), "web:formatted");
  assert.equal(f.router.target(), "local");
  assert.deepEqual(f.calls, ["local:page", "local:ping", "local:formatted", "local:ping", "web:formatted"]);
});

test("Both failing counts as Zotero unavailable, even when the web refuses", async () => {
  const f = new Fake();
  f.app = "closed";
  f.web = "refuses";
  await assert.rejects(f.get("items"), (e: unknown) => e instanceof ZoteroError && e.kind === "unreachable" && /zotero\.org/.test(e.message));
  assert.equal(f.router.target(), "local", "nothing answered, so nothing moved");
  f.web = "down";
  await assert.rejects(f.router.ping(), (e: unknown) => e instanceof ZoteroError && e.kind === "unreachable");
  assert.equal(f.router.target(), "local");
});

test("App-only mode, or no key, never sends anything to zotero.org", async () => {
  for (const setup of [(f: Fake) => (f.source = "local"), (f: Fake) => (f.key = false)]) {
    const f = new Fake();
    setup(f);
    f.app = "closed";
    await assert.rejects(f.get("items"));
    await assert.rejects(f.router.ping());
    assert.equal(await f.router.probeLocal(), false);
    assert.ok(!f.calls.some((c) => c.startsWith("web:")), f.calls.join(","));
  }
});

test("Web-only mode never asks the app", async () => {
  const f = new Fake();
  f.source = "web";
  assert.equal(await f.get("items"), "web:items");
  await f.router.ping();
  assert.ok(!f.calls.some((c) => c.startsWith("local:")), f.calls.join(","));
});

test("Errors that aren't the app being away don't fall back", async () => {
  const f = new Fake();
  const router = new Router({
    getSource: () => "auto",
    hasKey: () => true,
    pingLocal: async () => {},
    pingWeb: async () => {},
  });
  await assert.rejects(
    router.route(
      async () => {
        throw new ZoteroError("Zotero's local API is off.", "api-off");
      },
      async () => "web",
    ),
    /local API is off/,
  );
  assert.equal(router.target(), "local");
  assert.equal(f.router.target(), "local");
});

test("WebPacer waits out a short pause and fails fast during a long one", async () => {
  let now = 1000;
  const slept: number[] = [];
  const pacer = new WebPacer(
    () => now,
    async (ms) => {
      slept.push(ms);
      now += ms;
    },
  );
  await pacer.wait();
  assert.deepEqual(slept, [], "no pause, no wait");
  pacer.note(5);
  assert.equal(pacer.paused(), true);
  await pacer.wait();
  assert.deepEqual(slept, [5000]);
  assert.equal(pacer.paused(), false);
  pacer.note(120);
  pacer.note(3);
  await assert.rejects(pacer.wait(), (e: unknown) => e instanceof ZoteroError && e.kind === "unreachable");
  assert.deepEqual(slept, [5000], "a long pause fails without waiting, and a short note doesn't shorten it");
  pacer.reset();
  await pacer.wait();
  assert.deepEqual(slept, [5000]);
});
