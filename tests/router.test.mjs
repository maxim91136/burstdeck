// HTTP layer: Access is checked by the panel itself (fail-closed), writes need the panel header,
// and only the two OIDC documents and the health check are public.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handle, invoke, ALLOWED, panelOrigins } from "../src/worker/router.js";
import { checkAccess, resetAccessCache } from "../src/worker/access.js";
import { b64url } from "../src/worker/oidc.js";
import { DeckError } from "../src/worker/deck.js";
import { template } from "../infra/template.mjs";

const TEAM = "team";
const AUD = "aud-123";
const ENV = { ACCESS_TEAM: TEAM, ACCESS_AUD: AUD, PANEL_URL: "https://deck.example.com" };
const enc = new TextEncoder();

// A real RS256 key pair plays Cloudflare Access.
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"]);
const pub = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
const certs = async (url) => {
  assert.equal(url, `https://${TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`);
  return new Response(JSON.stringify({ keys: [pub] }));
};
async function accessToken(claims = {}, head = {}) {
  const h = b64url(enc.encode(JSON.stringify({ alg: "RS256", kid: "k1", ...head })));
  const p = b64url(enc.encode(JSON.stringify({ iss: `https://${TEAM}.cloudflareaccess.com`, aud: [AUD], exp: Math.floor(Date.now() / 1000) + 60, ...claims })));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}

const calls = [];
const deck = {
  invoke: async (name, ...args) => {
    calls.push([name, ...args]);
    if (name === "approve" && args[1] !== "ok") return { ok: false, status: 409, message: "terms differ", extra: { requote: true } };
    return { ok: true, value: { name } };
  },
};
const req = (path, { method = "GET", token, headers = {}, body } = {}) =>
  new Request(`https://deck.example.com${path}`, { method, body, headers: { ...(token && { "cf-access-jwt-assertion": token }), ...headers } });
const run = (r, env = ENV) => handle(r, env, { deck, accessOpts: { fetch: certs } });
const write = { "x-burstdeck": "1", "content-type": "application/json" };

test("access: closed without configuration, refuses missing, forged, foreign and expired tokens", async () => {
  resetAccessCache();
  const good = await accessToken();
  assert.equal(await checkAccess(req("/", { token: good }), ENV, { fetch: certs }), null);
  assert.match(await checkAccess(req("/", { token: good }), {}, { fetch: certs }), /not configured/);
  assert.match(await checkAccess(req("/"), ENV, { fetch: certs }), /No Access token/);
  assert.match(await checkAccess(req("/", { token: "a.b" }), ENV, { fetch: certs }), /Malformed/);
  assert.match(await checkAccess(req("/", { token: "!!.!!.!!" }), ENV, { fetch: certs }), /Malformed/);
  assert.match(await checkAccess(req("/", { token: await accessToken({}, { alg: "HS256" }) }), ENV, { fetch: certs }), /algorithm/);
  assert.match(await checkAccess(req("/", { token: await accessToken({}, { kid: "zz" }) }), ENV, { fetch: certs }), /unknown key/);
  const [h, p] = good.split(".");
  const forged = `${h}.${b64url(enc.encode(JSON.stringify({ iss: `https://${TEAM}.cloudflareaccess.com`, aud: [AUD], exp: 9e9 })))}.${good.split(".")[2]}`;
  assert.match(await checkAccess(req("/", { token: forged }), ENV, { fetch: certs }), /bad signature/);
  void p;
  assert.match(await checkAccess(req("/", { token: await accessToken({ iss: "https://evil.cloudflareaccess.com" }) }), ENV, { fetch: certs }), /issuer/);
  assert.match(await checkAccess(req("/", { token: await accessToken({ aud: "other" }) }), ENV, { fetch: certs }), /audience/);
  assert.match(await checkAccess(req("/", { token: await accessToken({ exp: 1 }) }), ENV, { fetch: certs }), /expired/);
  resetAccessCache();
  assert.match(await checkAccess(req("/", { token: good }), ENV, { fetch: async () => new Response("", { status: 500 }) }), /unavailable/);
});

test("public: OIDC documents and health, nothing else", async () => {
  assert.equal((await run(req("/.well-known/openid-configuration"))).status, 200);
  assert.equal((await run(req("/.well-known/jwks.json"))).status, 200);
  const h = await (await run(req("/api/health"), {})).json();
  assert.deepEqual(h, { ok: false, missing: ["PANEL_URL", "ACCESS_TEAM", "ACCESS_AUD"] });
  assert.equal(await run(req("/index.html")), null, "static files go to the asset server");
  assert.equal((await run(req("/api/state"))).status, 403);
  assert.equal((await run(req("/api/state", { token: await accessToken() }), {})).status, 403, "fail-closed without Access settings");
});

test("private: reads with a valid token, writes need header, same origin and JSON", async () => {
  resetAccessCache();
  const token = await accessToken();
  assert.deepEqual(await (await run(req("/api/state", { token }))).json(), { name: "state" });
  const post = (path, headers, body = "{}") => run(req(path, { method: "POST", token, headers, body }));
  assert.equal((await post("/api/runs", { "content-type": "application/json" })).status, 403, "no panel header");
  assert.equal((await post("/api/runs", { ...write, origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/api/runs", { "x-burstdeck": "1", "content-type": "text/plain" })).status, 415);
  assert.equal((await post("/api/runs", write, "{nope")).status, 400);
  assert.equal((await post("/api/runs", write, "[1]")).status, 400);
  assert.equal((await post("/api/runs", write, JSON.stringify({ x: "y".repeat(70_000) }))).status, 413);
  assert.equal((await post("/api/nothing", write)).status, 404);

  calls.length = 0;
  assert.equal((await post("/api/runs", { ...write, origin: "https://deck.example.com" }, JSON.stringify({ recipeId: "hello" }))).status, 200);
  await post("/api/runs/abc123/approve", write, JSON.stringify({ terms: "ok" }));
  const refused = await post("/api/runs/abc123/approve", write, JSON.stringify({ terms: "old" }));
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "terms differ", requote: true });
  await post("/api/recipes/hello/delete", write);
  await post("/api/runs/abc123/remove", write);
  await post("/api/runs/clear", write);
  await post("/api/spend", write, JSON.stringify({ force: "yes" }));
  assert.deepEqual(calls, [["request", "hello", undefined], ["approve", "abc123", "ok", undefined], ["approve", "abc123", "old", undefined], ["deleteRecipe", "hello"], ["removeRun", "abc123"], ["clearRuns"], ["spend", { force: false }]]);
});

test("invoke: only known actions, errors become plain answers without internals", async () => {
  const fake = {
    state: async () => ({ ok: 1 }),
    approve: async () => { throw new DeckError(409, "nope", { requote: true }); },
    reconcile: async () => { throw new Error("socket hang up at 10.0.0.1"); },
  };
  assert.deepEqual(await invoke(fake, "state", []), { ok: true, value: { ok: 1 } });
  assert.deepEqual(await invoke(fake, "approve", []), { ok: false, status: 409, message: "nope", extra: { requote: true } });
  assert.deepEqual(await invoke(fake, "constructor", []), { ok: false, status: 404, message: "Unknown action." });
  const orig = console.error; console.error = () => {};
  const r = await invoke(fake, "reconcile", []);
  console.error = orig;
  assert.equal(r.status, 502);
  assert.match(r.message, /Nothing new was started/);
  assert.ok(!ALLOWED.has("key") && !ALLOWED.has("credsFor") && !ALLOWED.has("load"), "internals are not callable");
});

test("the checked-in CloudFormation template is exactly what the catalog generates", () => {
  const onDisk = readFileSync(new URL("../infra/burstdeck.json", import.meta.url), "utf8");
  assert.equal(onDisk, JSON.stringify(template(), null, 2) + "\n");
});

test("a second address for the panel: allowed only when listed, the issuer address stays allowed", async () => {
  resetAccessCache();
  const token = await accessToken();
  const env = { ...ENV, PANEL_ORIGINS: "https://pult.example.com, javascript:alert(1), http://plain.example.com, https://x.example.com/" };
  const post = (origin, e = env) => run(req("/api/runs", { method: "POST", token, headers: { ...write, origin }, body: JSON.stringify({ recipeId: "hello" }) }), e);
  assert.equal((await post("https://pult.example.com")).status, 200);
  assert.equal((await post("https://deck.example.com")).status, 200);
  assert.equal((await post("https://x.example.com")).status, 200);
  assert.equal((await post("http://plain.example.com")).status, 403, "only https");
  assert.equal((await post("https://evil.example")).status, 403);
  assert.equal((await post("https://pult.example.com", ENV)).status, 403, "not listed, not allowed");
  assert.deepEqual(panelOrigins(env), ["https://deck.example.com", "https://pult.example.com", "https://x.example.com"]);
  assert.deepEqual(panelOrigins({}), []);
});

test("input files: raw bytes with a size, through to the deck; names are checked for shape; delete by name", async () => {
  resetAccessCache();
  const token = await accessToken();
  calls.length = 0;
  const put = (path, headers, body = "abc") => run(req(path, { method: "PUT", token, headers: { "x-burstdeck": "1", "content-length": String(body.length), ...headers }, body }));
  assert.equal((await put("/api/runs/abc123/inputs/data.csv", { "content-type": "application/json" })).status, 415);
  assert.equal((await run(req("/api/runs/abc123/inputs/data.csv", { method: "PUT", token, headers: { "content-type": "application/octet-stream" }, body: "x" }))).status, 403, "panel header needed");
  assert.equal((await put("/api/runs/abc123/inputs/data.csv", { "content-type": "application/octet-stream" })).status, 200);
  assert.equal((await put("/api/runs/abc123/inputs/%E0%A4%A", { "content-type": "application/octet-stream" })).status, 400);
  assert.equal((await put("/api/runs/abc123/inputs/a%2Fb", { "content-type": "application/octet-stream" })).status, 200, "the deck rejects the name; the router only decodes");
  assert.equal((await run(req("/api/runs/abc123/inputs/data.csv", { method: "DELETE", token, headers: { "x-burstdeck": "1" } }))).status, 200);
  assert.deepEqual(calls.map((c) => [c[0], c[1], c[2], typeof c[3]]), [["uploadInput", "abc123", "data.csv", "number"], ["uploadInput", "abc123", "a/b", "number"], ["removeInput", "abc123", "data.csv", "undefined"]]);
  assert.equal(calls[0][3], 3, "the size from content-length");
  assert.equal((await run(req("/api/runs/abc123/inputs/x.bin", { method: "PUT", token, headers: { "x-burstdeck": "1", "content-type": "application/octet-stream" }, body: "abc" }))).status, 411, "no size, no upload");
});

test("access: a rotated Cloudflare key is picked up at once, but unknown keys cannot make the panel ask without end", async () => {
  resetAccessCache();
  let served = [{ ...pub, kid: "old" }], asked = 0, t = Date.now();
  const opts = { fetch: async () => { asked++; return new Response(JSON.stringify({ keys: served })); }, now: () => new Date(t) };
  const token = await accessToken({ exp: Math.floor(t / 1000) + 3600 });
  assert.match(await checkAccess(req("/", { token }), ENV, opts), /unknown key/);
  served = [pub];
  assert.match(await checkAccess(req("/", { token }), ENV, opts), /unknown key/);
  assert.equal(asked, 1, "within a minute the list is not fetched again");
  t += 60_000;
  assert.equal(await checkAccess(req("/", { token }), ENV, opts), null, "no lockout until the hour is over");
  t += 1800_000;
  await checkAccess(req("/", { token }), ENV, opts);
  assert.equal(asked, 2, "a known key stays cached");
});

test("access: the team may be pasted as a whole address; a broken signature is refused, not a crash", async () => {
  resetAccessCache();
  const token = await accessToken();
  for (const team of ["team.cloudflareaccess.com", "https://team.cloudflareaccess.com/", " Team "]) assert.equal(await checkAccess(req("/", { token }), { ...ENV, ACCESS_TEAM: team, ACCESS_AUD: ` ${AUD} ` }, { fetch: certs }), null, team);
  assert.match(await checkAccess(req("/", { token: token.replace(/[^.]+$/, "%%%") }), ENV, { fetch: certs }), /Malformed/);
});

test("health: names settings that are filled in but malformed, never their values", async () => {
  const good = { PANEL_URL: "https://deck.example.com", ACCESS_TEAM: "my-team", ACCESS_AUD: "a1".repeat(32) };
  const health = async (env) => (await run(req("/api/health"), env)).json();
  assert.deepEqual(await health(good), { ok: true, missing: [] });
  assert.deepEqual(await health({ ...good, PANEL_URL: "deck.example.com", ACCESS_AUD: "my app" }), { ok: false, missing: [], wrong: ["PANEL_URL", "ACCESS_AUD"] });
});
