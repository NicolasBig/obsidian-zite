import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCESS_URL, authHeader, authorizeUrl, parseForm, pct, signatureBase } from "../src/oauth.ts";

test("pct encodes the characters encodeURIComponent leaves alone", () => {
  assert.equal(pct("a b!*'()~-._"), "a%20b%21%2A%27%28%29~-._");
});

test("authHeader signs like a reference OAuth 1.0a signer", async () => {
  // Expected values come from Python's hmac/urllib on the same input, which signed real requests to zotero.org.
  const params = { oauth_token: "tok", oauth_verifier: "ver!*" };
  const header = await authHeader(ACCESS_URL, params, "sec", "abc", "1700000000");
  assert.match(header, /^OAuth /);
  assert.match(header, /oauth_signature="TEGld0FaBl2OBsdZZbN1z4X1IJo%3D"/);
  assert.match(header, /oauth_verifier="ver%21%2A"/);
  assert.equal(
    signatureBase("post", ACCESS_URL, {
      oauth_consumer_key: "ae001e233b69974cb3d2",
      oauth_nonce: "abc",
      oauth_signature_method: "HMAC-SHA1",
      oauth_timestamp: "1700000000",
      oauth_version: "1.0",
      ...params,
    }),
    "POST&https%3A%2F%2Fwww.zotero.org%2Foauth%2Faccess&oauth_consumer_key%3Dae001e233b69974cb3d2%26oauth_nonce%3Dabc%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D1700000000%26oauth_token%3Dtok%26oauth_verifier%3Dver%2521%252A%26oauth_version%3D1.0",
  );
});

test("parseForm reads zotero.org's access answer", () => {
  assert.deepEqual(parseForm("oauth_token=K&oauth_token_secret=K&userID=4972881&username=jo+chen"), {
    oauth_token: "K",
    oauth_token_secret: "K",
    userID: "4972881",
    username: "jo chen",
  });
});

test("authorizeUrl presets a read-only key", () => {
  const u = new URL(authorizeUrl("abc"));
  assert.equal(u.origin + u.pathname, "https://www.zotero.org/oauth/authorize");
  assert.equal(u.searchParams.get("oauth_token"), "abc");
  assert.equal(u.searchParams.get("write_access"), "0");
  assert.equal(u.searchParams.get("library_access"), "1");
  assert.equal(u.searchParams.get("all_groups"), "read");
});
