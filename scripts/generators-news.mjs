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

const LANGS = {
  en: { feed: "feed.xml", heading: "What's new", atom: "Atom feed", title: (n, e) => e.title, summary: (n, e) => e.summary, feedTitle: (n) => n.title },
  de: { feed: "feed.de.xml", heading: "Was ist neu", atom: "Atom-Feed", title: (n, e) => e.title_de, summary: (n, e) => e.summary_de, feedTitle: (n) => n.title_de },
};

export function feedXml(news, lang = "en") {
  const l = LANGS[lang];
  const es = sorted(news);
  const host = new URL(news.site).host;
  const items = es.map((e) => `  <entry>
    <id>tag:${host},${e.date}:${esc(e.id)}</id>
    <title>${esc(l.title(news, e))}</title>
    <link href="${esc(e.link)}"/>
    <updated>${e.date}T00:00:00Z</updated>
    <summary>${esc(l.summary(news, e))}</summary>
  </entry>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${lang}">
  <id>${esc(news.site)}${l.feed}</id>
  <title>${esc(l.feedTitle(news))}</title>
  <link rel="self" href="${esc(news.site)}${l.feed}"/>
  <link href="${esc(news.site)}"/>
  <updated>${es[0].date}T00:00:00Z</updated>
  <author><name>${esc(news.author)}</name></author>
${items}
</feed>
`;
}

// One section per language. The page script shows the one that matches the chosen language; without a script both show.
export function block(news) {
  return ["de", "en"].map((lang) => {
    const l = LANGS[lang];
    const items = sorted(news).slice(0, SHOWN).map((e) => `        <li><time datetime="${e.date}">${e.date}</time> <a href="${esc(lang === "de" && e.link_de ? e.link_de : e.link)}">${esc(l.title(news, e))}</a><span class="news-sum">${esc(l.summary(news, e))}</span></li>`).join("\n");
    return `    <section class="news" id="news-${lang}" lang="${lang}" aria-labelledby="news-h-${lang}">
      <h2 id="news-h-${lang}">${l.heading}</h2>
      <ul>
${items}
      </ul>
      <p class="news-feed"><a href="${l.feed}" type="application/atom+xml">${l.atom}</a></p>
    </section>
`;
  }).join("");
}

export function generate() {
  const news = JSON.parse(readFileSync(ROOT + "web/news.json", "utf8"));
  const html = readFileSync(ROOT + "web/index.html", "utf8");
  const re = /(<!-- news:start[^>]*-->\n)[\s\S]*?(    <!-- news:end -->)/;
  if (!re.test(html)) throw new Error("web/index.html: news markers missing");
  return { "web/feed.xml": feedXml(news), "web/feed.de.xml": feedXml(news, "de"), "web/index.html": html.replace(re, (_, a, b) => a + block(news) + b) };
}
