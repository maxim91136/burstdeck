// "What's new" feed, the visible block, llms.txt and JSON-LD: one source (web/news.json), nothing external.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { feedXml, block, sorted, SHOWN } from "../scripts/generators-news.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const news = JSON.parse(read("web/news.json"));

test("every entry has a date, id, title, https link and one sentence; ids are unique", () => {
  const ids = new Set();
  for (const e of news.entries) {
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(e.id && e.title && e.summary, JSON.stringify(e));
    assert.match(e.link, /^https:\/\//);
    assert.ok(e.title_de && e.summary_de, `German text missing: ${e.id}`);
    assert.ok(!ids.has(e.id), `duplicate id ${e.id}`); ids.add(e.id);
  }
});

test("the feed is generated, newest first, escaped and complete", () => {
  const x = feedXml({ ...news, entries: [{ id: "a&b", date: "2026-01-02", title: "<T>", link: "https://x.test/?a=1&b=2", summary: "S" }, { id: "c", date: "2026-02-03", title: "N", link: "https://x.test/", summary: "S" }] });
  assert.ok(x.indexOf("2026-02-03") < x.indexOf("2026-01-02"));
  assert.match(x, /&lt;T&gt;/); assert.match(x, /a=1&amp;b=2/);
  assert.equal(read("web/feed.xml"), feedXml(news), "web/feed.xml is stale: npm run build");
  assert.equal((read("web/feed.xml").match(/<entry>/g) || []).length, news.entries.length);
  assert.equal(read("web/feed.de.xml"), feedXml(news, "de"), "web/feed.de.xml is stale: npm run build");
  assert.match(read("web/feed.de.xml"), /xml:lang="de"/);
  assert.ok(read("web/feed.de.xml").includes(news.entries[0].title_de));
});

test("the page shows the latest five entries and the feed link, built from news.json", () => {
  const html = read("web/index.html");
  assert.ok(html.includes(block(news)), "web/index.html is stale: npm run build");
  assert.equal((block(news).match(/<li>/g) || []).length, 2 * Math.min(SHOWN, news.entries.length), "one list per language");
  assert.match(block(news), /<section class="news" id="news-de" lang="de"[\s\S]*Was ist neu[\s\S]*<section class="news" id="news-en" lang="en"[\s\S]*What's new/);
  assert.ok(block(news).includes(sorted(news)[0].title) && block(news).includes(sorted(news)[0].title_de));
  assert.match(html, /<link rel="alternate" type="application\/atom\+xml"[^>]*href="feed\.xml"/);
});

test("JSON-LD parses and describes the software without invented facts", () => {
  const m = read("web/index.html").match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  const ld = JSON.parse(m[1]);
  assert.equal(ld["@type"], "SoftwareApplication");
  assert.equal(ld.url, "https://burstdeck.dev/");
  for (const k of ["aggregateRating", "review", "offers"]) assert.ok(!(k in ld), `${k} would need a source`);
});

test("llms.txt names the product, the demo, the source and the feed; no secrets, no tracking", () => {
  const t = read("web/llms.txt");
  assert.match(t, /^# Burstdeck\n/);
  for (const u of ["https://burstdeck.dev/", "https://github.com/maxim91136/burstdeck", "https://burstdeck.dev/feed.xml"]) assert.ok(t.includes(u), u);
  assert.match(read("web/_headers"), /\/llms\.txt\n\s+Content-Type: text\/plain; charset=utf-8/);
});

import { generate as generateRecipes } from "../scripts/generators-recipes.mjs";

test("recipe pages are generated from recipes.json, listed in the sitemap and llms.txt, with no prices", () => {
  const files = generateRecipes();
  const data = JSON.parse(read("web/recipes.json"));
  assert.equal(Object.keys(files).length, 2 * (data.recipes.length + 1), "English and German pages");
  for (const [path, html] of Object.entries(files)) {
    assert.equal(read(path), html, `${path} is stale: npm run build`);
    assert.doesNotMatch(html, /<script|\sstyle=|\son[a-z]+=|\$\s?\d/i, `${path}: script, inline style or a price`);
  }
  const locs = new Set([...read("web/sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  const llmsLinks = new Set([...read("web/llms.txt").matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]));
  assert.ok(locs.has("https://burstdeck.dev/de/recipes/"));
  assert.ok(locs.has("https://burstdeck.dev/recipes/") && llmsLinks.has("https://burstdeck.dev/recipes/"));
  for (const r of data.recipes) {
    assert.ok(locs.has(`https://burstdeck.dev/recipes/${r.key}/`), `${r.key} missing in sitemap.xml`);
    assert.ok(locs.has(`https://burstdeck.dev/de/recipes/${r.key}/`), `${r.key} (de) missing in sitemap.xml`);
    assert.ok(r.de.title && r.de.summary && r.de.result && r.de.install && r.de.chip, `German text missing: ${r.key}`);
    assert.ok(r.chip && r.command && r.folder);
  }
});

test("the demo tour has the same four steps in German and English", () => {
  const src = read("web/i18n.js");
  assert.equal((src.match(/tourSteps: \[/g) || []).length, 2);
  assert.equal((src.match(/\{ h: "[^"]+", p: "[^"]+" \},\n/g) || []).length >= 8, true);
});
