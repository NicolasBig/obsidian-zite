import { test } from "node:test";
import assert from "node:assert/strict";
import { canReadGroup, cslIsNote, isZoteroSource, parseKeyAccess, styleUrl, webError, webPath } from "../src/webapi.ts";
import { ZoteroError, isUnavailable } from "../src/csl.ts";

test("webPath names the user in place of the local API's /users/0", () => {
  assert.equal(webPath("/users/0/items/top", 42), "/users/42/items/top");
  assert.equal(webPath("/users/0", 42), "/users/42");
  assert.equal(webPath("/users/01/items", 42), "/users/01/items");
  assert.equal(webPath("/groups/7/items", 42), "/groups/7/items");
});

test("parseKeyAccess reads the user and which groups the key reads", () => {
  const all = parseKeyAccess({ userID: 5, access: { user: { library: true }, groups: { all: { library: true } } } });
  assert.equal(all.userId, 5);
  assert.equal(all.userLibrary, true);
  assert.equal(canReadGroup(all, "123"), true);

  const some = parseKeyAccess({
    userID: 5,
    access: { user: { library: true }, groups: { "10": { library: true }, "11": { library: false } } },
  });
  assert.equal(canReadGroup(some, "10"), true);
  assert.equal(canReadGroup(some, "11"), false);
  assert.equal(canReadGroup(some, "12"), false);

  const none = parseKeyAccess({ userID: 5, access: { user: { library: true } } });
  assert.equal(canReadGroup(none, "10"), false);
});

test("parseKeyAccess refuses a key that can't read the personal library", () => {
  assert.throws(
    () => parseKeyAccess({ userID: 5, access: { groups: { all: { library: true } } } }),
    (e) => e instanceof ZoteroError && e.kind === "api-off" && /personal library/.test(e.message),
  );
});

test("parseKeyAccess refuses an answer with no user", () => {
  assert.throws(() => parseKeyAccess({}), (e) => e instanceof ZoteroError && e.kind === "api-off");
  assert.throws(() => parseKeyAccess(null), ZoteroError);
});

test("webError: a refused key stops the web API, a refused group does not, and busy waits", () => {
  assert.equal(webError(403, "Forbidden", "/users/0/items").kind, "api-off");
  const group = webError(403, "Forbidden", "/groups/7/items");
  assert.equal(group.kind, "http");
  assert.equal(isUnavailable(group), false);
  assert.equal(webError(429, "", "/users/0/items").kind, "unreachable");
  assert.equal(webError(503, "", "/users/0/items").kind, "unreachable");
  assert.equal(webError(500, "", "/users/0/items").kind, "unreachable");
  const bad = webError(400, "Invalid 'style' value", "/users/0/items");
  assert.equal(bad.kind, "http");
  assert.match(bad.message, /Invalid 'style'/);
});

test("isZoteroSource", () => {
  assert.equal(isZoteroSource("auto"), true);
  assert.equal(isZoteroSource("web"), true);
  assert.equal(isZoteroSource("toString"), false);
  assert.equal(isZoteroSource(3), false);
});

test("cslIsNote reads the style's citation format", () => {
  assert.equal(cslIsNote('<info><category citation-format="note"/><category field="history"/></info>'), true);
  assert.equal(cslIsNote("<info><category citation-format='author-date'/></info>"), false);
  assert.equal(cslIsNote('<info><category field="biology"/></info>'), null);
});

test("styleUrl takes a style ID or a URL", () => {
  assert.equal(styleUrl("apa"), "https://www.zotero.org/styles/apa");
  assert.equal(styleUrl("http://www.zotero.org/styles/apa"), "https://www.zotero.org/styles/apa");
  assert.equal(styleUrl("https://example.org/my.csl"), null);
});
