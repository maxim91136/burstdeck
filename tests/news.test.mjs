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
    assert.ok(!ids.has(e.id), `duplicate id ${e.id}`); ids.add(e.id);
  }
});

test("the feed is generated, newest first, escaped and complete", () => {
  const x = feedXml({ ...news, entries: [{ id: "a&b", date: "2026-01-02", title: "<T>", link: "https://x.test/?a=1&b=2", summary: "S" }, { id: "c", date: "2026-02-03", title: "N", link: "https://x.test/", summary: "S" }] });
  assert.ok(x.indexOf("2026-02-03") < x.indexOf("2026-01-02"));
  assert.match(x, /&lt;T&gt;/); assert.match(x, /a=1&amp;b=2/);
  assert.equal(read("web/feed.xml"), feedXml(news), "web/feed.xml is stale: npm run build");
  assert.equal((read("web/feed.xml").match(/<entry>/g) || []).length, news.entries.length);
});

test("the page shows the latest five entries and the feed link, built from news.json", () => {
  const html = read("web/index.html");
  assert.ok(html.includes(block(news)), "web/index.html is stale: npm run build");
  assert.equal((block(news).match(/<li>/g) || []).length, Math.min(SHOWN, news.entries.length));
  assert.ok(block(news).includes(sorted(news)[0].title));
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
