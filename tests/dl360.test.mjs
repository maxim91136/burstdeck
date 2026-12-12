// Dreier Labs 360 seal (dl360.js): runs in a small stand-in for the browser; checks where the seal goes, the link and the language switch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const FILES = ["web/dl360.js"];

function el(tag) {
  return {
    tagName: tag, children: [], style: {}, attrs: {}, parentElement: null, textContent: "",
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
    get lastChild() { return this.children[this.children.length - 1]; },
    getAttribute(n) { return this.attrs[n] ?? null; },
  };
}

function page({ lang = "de", footer = true, ziel = null, imprint = false, domain = "example.org" } = {}) {
  const root = el("html"); root.lang = lang;
  const foot = footer ? el("footer") : null;
  const box = ziel ? el("div") : null;
  const link = imprint ? el("p") : null;
  if (link) { const a = el("a"); link.appendChild(a); }
  const byId = {};
  const script = el("script"); script.attrs["data-domain"] = domain; if (ziel) script.attrs["data-ziel"] = ziel;
  const observers = [];
  const document = {
    documentElement: root, currentScript: script,
    createElement: (t) => el(t),
    getElementById: (id) => byId[id] || null,
    querySelector(sel) {
      if (sel === "footer") return foot;
      if (ziel && sel === ziel) return box;
      if (sel.startsWith("a[href*=")) return link ? link.children[0] : null;
      return null;
    },
  };
  const win = {
    document, location: { hostname: "www." + domain },
    requestAnimationFrame: (f) => f(),
    MutationObserver: class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} },
  };
  win.window = win;
  return { win, foot, box, link, byId, observers, root };
}

let n = 0;
async function run(file, p) {
  // browser names on globalThis (each test file runs in its own process), then the file loaded as a module, so coverage counts it
  for (const k of ["document", "location", "requestAnimationFrame", "MutationObserver", "window"]) Object.defineProperty(globalThis, k, { value: p.win[k], configurable: true, writable: true });
  await import(pathToFileURL(file).href + "?fall=" + (n++));
  const host = p.box || p.foot || (p.link && p.link);
  const a = host && host.children.length ? host.children[host.children.length - 1].children[0] : null;
  if (a) p.byId[a.id] = a;
  return a;
}

for (const file of FILES) {
  test(`${file}: seal goes into the footer, links to this domain on dreierlabs.com, German text`, async () => {
    const p = page({ domain: "example.org" });
    const a = await run(file, p);
    assert.equal(a.id, "dl360-marke");
    assert.equal(a.href, "https://dreierlabs.com/audit/#dl360-example.org");
    assert.match(a.lastChild.textContent, /Dreier-Labs-360-Siegel/);
    assert.equal(a.children[0].src, "/dl360.svg");
    assert.equal(a.children[0].alt, "");
  });

  test(`${file}: English page gets the English link and text; a language switch is followed`, async () => {
    const p = page({ lang: "en" });
    const a = await run(file, p);
    assert.equal(a.href, "https://dreierlabs.com/en/audit/#dl360-example.org");
    assert.match(a.lastChild.textContent, /Dreier Labs 360 Seal/);
    p.root.lang = "de";
    p.observers[0].cb();
    assert.match(a.lastChild.textContent, /Siegel/);
    assert.equal(p.foot.children.length, 1);   // not added twice
  });

  test(`${file}: own place via data-ziel, else next to the imprint link, else nothing`, async () => {
    const p = page({ footer: false, ziel: ".fuss" });
    assert.ok(await run(file, p));
    assert.equal(p.box.children.length, 1);
    const q = page({ footer: false, imprint: true });
    await run(file, q);
    assert.equal(q.link.children.length, 2);
    const r = page({ footer: false });
    await run(file, r);
  });
}
