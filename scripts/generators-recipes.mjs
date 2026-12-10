// Recipe pages: web/recipes.json is the only source. It becomes /recipes/ and one page per example job.
// Plain HTML, no script, no tracking. No prices on purpose: prices change, the panel shows the current maximum
// price before anything starts, and the demo on the front page uses sample numbers.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { esc } from "./generators-news.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SITE = "https://burstdeck.dev";

function page({ path, title, description, body }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0a0b18">
  <link rel="canonical" href="${SITE}${path}">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="burstdeck.dev">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:image" content="${SITE}/og.jpg">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
</head>
<body class="doc-page">
  <div class="deck">
    <header class="doc-head"><a class="doc-brand" href="/"><img src="/logo-mark.svg" alt="" width="26" height="26"><span>burstdeck<span class="tld">.dev</span></span></a><a class="doc-back" href="/recipes/">Example jobs</a></header>
    <main class="doc">
${body}
    </main>
  </div>
</body>
</html>
`;
}

const repoLink = (data, r) => `${data.repo}/tree/main/${r.folder}`;

function recipePage(data, r) {
  const body = `      <h1>${esc(r.title)}</h1>
      <p class="doc-lead">${esc(r.summary)}</p>
      <h2>What you get</h2>
      <p>${esc(r.result)} Every example uses all cores of the server it runs on.</p>
      <h2>Run it in Burstdeck</h2>
      <ol>
        <li>In your panel open <b>Your jobs → New job</b> and tap <b>${esc(r.chip)}</b>. It fills in the repository, the folder <code>${esc(r.folder)}</code> and the command.</li>
        <li>Tap <b>Get price</b>. The panel shows the most the run can cost, Spot and normal side by side, from current AWS prices.</li>
        <li>Open the cover and hold the red button to approve. Only then does a server start, in your own AWS account.</li>
        <li>Download the result when the run is done. The server deletes itself.</li>
      </ol>
      <h2>The settings</h2>
      <table class="doc-table">
        <tr><th scope="row">Repository</th><td><a href="${esc(data.repo)}">burstdeck-examples</a>, folder <code>${esc(r.folder)}</code></td></tr>
        <tr><th scope="row">Command</th><td><code>${esc(r.command)}</code></td></tr>
        <tr><th scope="row">Install first</th><td>${esc(r.install)}</td></tr>
        <tr><th scope="row">Suggested size</th><td>${r.cores} cores, time limit ${r.hours} hour${r.hours === 1 ? "" : "s"}</td></tr>
      </table>
      <h2>What it costs</h2>
      <p>No number is printed here on purpose: AWS prices change. The panel reads the current prices and shows the maximum price of this exact run before anything starts. The <a href="/">live demo</a> shows the same screens with sample numbers.</p>
      <p><a href="${esc(repoLink(data, r))}">Source of this example</a> · <a href="/">Try the demo</a> · <a href="https://github.com/maxim91136/burstdeck/blob/main/INSTALL.md">Install your own Burstdeck</a></p>`;
  return page({ path: `/recipes/${r.key}/`, title: `${r.title} · Burstdeck example job`, description: r.summary, body });
}

function indexPage(data) {
  const items = data.recipes.map((r) => `        <li><a href="/recipes/${r.key}/">${esc(r.title)}</a><span class="news-sum">${esc(r.summary)}</span></li>`).join("\n");
  const body = `      <h1>Example jobs for Burstdeck</h1>
      <p class="doc-lead">Small, honest jobs to try Burstdeck with: each one uses every core of the server, keeps one line of progress for the panel and writes its result as JSON. In your panel, one tap fills in the whole job.</p>
      <ul class="doc-list">
${items}
      </ul>
      <p>Your own code works the same way: any public Git repository, or a private one on GitHub. <a href="${esc(data.repo)}">All examples on GitHub</a> · <a href="/">Try the demo</a></p>`;
  return page({ path: "/recipes/", title: "Example jobs · Burstdeck", description: "Ready-made example jobs for Burstdeck: estimate π, count primes, measure NumPy speed. One tap fills in the job in your panel.", body });
}

export function generate() {
  const data = JSON.parse(readFileSync(ROOT + "web/recipes.json", "utf8"));
  const files = { "web/recipes/index.html": indexPage(data) };
  for (const r of data.recipes) files[`web/recipes/${r.key}/index.html`] = recipePage(data, r);
  return files;
}
