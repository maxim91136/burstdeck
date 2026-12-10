// "What's new": web/news.json is the only source. It becomes the Atom feed (web/feed.xml) and the visible
// block in web/index.html (between the news markers). No script, no tracking, nothing loaded from elsewhere.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const SHOWN = 5;

export function sorted(news) {
  return [...news.entries].sort((a, b) => b.date.localeCompare(a.date));
}

export function feedXml(news) {
  const es = sorted(news);
  const host = new URL(news.site).host;
  const items = es.map((e) => `  <entry>
    <id>tag:${host},${e.date}:${esc(e.id)}</id>
    <title>${esc(e.title)}</title>
    <link href="${esc(e.link)}"/>
    <updated>${e.date}T00:00:00Z</updated>
    <summary>${esc(e.summary)}</summary>
  </entry>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
  <id>${esc(news.site)}feed.xml</id>
  <title>${esc(news.title)}</title>
  <link rel="self" href="${esc(news.site)}feed.xml"/>
  <link href="${esc(news.site)}"/>
  <updated>${es[0].date}T00:00:00Z</updated>
  <author><name>${esc(news.author)}</name></author>
${items}
</feed>
`;
}

export function block(news) {
  const items = sorted(news).slice(0, SHOWN).map((e) => `        <li><time datetime="${e.date}">${e.date}</time> <a href="${esc(e.link)}">${esc(e.title)}</a><span class="news-sum">${esc(e.summary)}</span></li>`).join("\n");
  return `    <section class="news" id="news" lang="en" aria-labelledby="news-h">
      <h2 id="news-h">What's new</h2>
      <ul>
${items}
      </ul>
      <p class="news-feed"><a href="feed.xml" type="application/atom+xml">Atom feed</a></p>
    </section>
`;
}

export function generate() {
  const news = JSON.parse(readFileSync(ROOT + "web/news.json", "utf8"));
  const html = readFileSync(ROOT + "web/index.html", "utf8");
  const re = /(<!-- news:start[^>]*-->\n)[\s\S]*?(    <!-- news:end -->)/;
  if (!re.test(html)) throw new Error("web/index.html: news markers missing");
  return { "web/feed.xml": feedXml(news), "web/index.html": html.replace(re, (_, a, b) => a + block(news) + b) };
}
