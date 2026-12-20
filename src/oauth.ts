/**
 * "Sign in with Zotero": the OAuth 1.0a exchange that gets a read-only API key from zotero.org.
 * Pure helpers with no Obsidian APIs; main.ts sends the requests and handles the callback.
 *
 * The client secret ships in the plugin, as the Zotero Connector's does. It isn't a security
 * boundary here: zotero.org honors any callback a request names, and anyone can register an app
 * with the same name, so keeping it private would stop no one. The key Zotero grants is the user's
 * own, sent back to Obsidian on their device through obsidian://zite-auth.
 */

export const OAUTH_CLIENT_KEY = "ae001e233b69974cb3d2";
export const OAUTH_CLIENT_SECRET = "3e37ef0addabec30f9c7";
const OAUTH_BASE = "https://www.zotero.org/oauth";
export const REQUEST_URL = `${OAUTH_BASE}/request`;
export const ACCESS_URL = `${OAUTH_BASE}/access`;
/** The obsidian:// action zotero.org sends the browser back to */
export const CALLBACK_ACTION = "zite-auth";

/** RFC 3986 percent-encoding, as OAuth 1.0a requires (encodeURIComponent leaves !'()* alone) */
export function pct(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** The string OAuth 1.0a signs: method, URL and the sorted, encoded parameters (RFC 5849 3.4.1) */
export function signatureBase(method: string, url: string, params: Record<string, string>): string {
  const pairs = Object.entries(params)
    .map(([k, v]) => [pct(k), pct(v)])
    .sort(([ak, av], [bk, bv]) => (ak === bk ? cmp(av, bv) : cmp(ak, bk)))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  return [method.toUpperCase(), pct(url), pct(pairs)].join("&");
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** HMAC-SHA1 in base64, with Web Crypto so it also runs on mobile */
export async function hmacSha1(key: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * The Authorization header for a signed POST with no body. `extra` holds oauth_callback, or
 * oauth_token and oauth_verifier; `tokenSecret` is the request token's secret, once there is one.
 */
export async function authHeader(
  url: string,
  extra: Record<string, string>,
  tokenSecret = "",
  nonce = randomNonce(),
  timestamp = Math.floor(Date.now() / 1000).toString(),
): Promise<string> {
  const params: Record<string, string> = {
    oauth_consumer_key: OAUTH_CLIENT_KEY,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_version: "1.0",
    ...extra,
  };
  const key = `${pct(OAUTH_CLIENT_SECRET)}&${pct(tokenSecret)}`;
  params.oauth_signature = await hmacSha1(key, signatureBase("POST", url, params));
  return "OAuth " + Object.entries(params).map(([k, v]) => `${pct(k)}="${pct(v)}"`).join(", ");
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A form-encoded answer from zotero.org's OAuth endpoints, as a map */
export function parseForm(body: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(body));
}

/** The approval page for a request token, with read-only access preset (Zite never writes) */
export function authorizeUrl(token: string): string {
  const q = new URLSearchParams({
    oauth_token: token,
    name: "Zite (Obsidian)",
    library_access: "1",
    notes_access: "0",
    write_access: "0",
    all_groups: "read",
  });
  return `${OAUTH_BASE}/authorize?${q.toString()}`;
}
