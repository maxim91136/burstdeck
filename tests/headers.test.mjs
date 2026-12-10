// The panel's security headers: one strict policy for the static files (web/_headers) and for what the
// Worker answers itself (SECURITY_HEADERS in src/worker/index.js), and nothing in the page that the
// Content-Security-Policy would have to allow inline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

function staticHeaders() {
  const lines = read("web/_headers").split("\n");
  const out = {};
  let inAll = false;
  for (const line of lines) {
    if (/^\S/.test(line)) { inAll = line.trim() === "/*"; continue; }
    if (!inAll || !line.trim()) continue;
    const i = line.indexOf(":");
    out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

function workerHeaders() {
  const src = read("src/worker/index.js");
  const block = src.slice(src.indexOf("SECURITY_HEADERS = {"), src.indexOf("};", src.indexOf("SECURITY_HEADERS = {")));
  return Object.fromEntries([...block.matchAll(/"([a-z-]+)":\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

const csp = (h) => Object.fromEntries(h["content-security-policy"].split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

test("static files and Worker answers carry the same security headers", () => {
  const s = staticHeaders(), w = workerHeaders();
  assert.ok(Object.keys(w).length >= 7);
  for (const [k, v] of Object.entries(w)) assert.equal(s[k], v, `web/_headers differs from the Worker on ${k}`);
});

test("the Content-Security-Policy is strict", () => {
  const p = csp(workerHeaders());
  assert.deepEqual(p["default-src"], ["'none'"]);
  assert.deepEqual(p["script-src"], ["'self'"]);
  assert.deepEqual(p["style-src"], ["'self'"]);
  assert.deepEqual(p["connect-src"], ["'self'"]);
  assert.deepEqual(p["object-src"], ["'none'"]);
  assert.deepEqual(p["base-uri"], ["'none'"]);
  assert.deepEqual(p["frame-ancestors"], ["'none'"]);
  assert.deepEqual(p["form-action"], ["'self'"]);
  for (const [k, v] of Object.entries(p)) for (const bad of ["'unsafe-inline'", "'unsafe-eval'", "*", "http:", "https:"]) assert.ok(!v.includes(bad), `${k} allows ${bad}`);
});

test("HSTS is on for two years", () => {
  assert.match(workerHeaders()["strict-transport-security"], /^max-age=63072000; includeSubDomains$/);
});

test("the page has no inline script, inline handler or inline style the policy would block", () => {
  const html = read("web/index.html");
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) assert.match(m[1], /\bsrc=|type="application\/ld\+json"/, "inline <script> in index.html (only JSON-LD data blocks are allowed)");
  assert.doesNotMatch(html, /\son[a-z]+=/i, "inline event handler in index.html");
  assert.doesNotMatch(html, /\sstyle=/i, "inline style in index.html");
  for (const f of readdirSync(new URL("web/", root)).filter((f) => f.endsWith(".js"))) {
    const js = read(`web/${f}`);
    assert.doesNotMatch(js, /\sstyle=\\?["'`]/, `markup with an inline style in web/${f}`);
    assert.doesNotMatch(js, /\son[a-z]+=\\?["'`]/, `markup with an inline handler in web/${f}`);
    assert.doesNotMatch(js, /\beval\(|new Function\(/, `eval in web/${f}`);
  }
});
