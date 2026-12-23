// Recipe pages: web/recipes.json is the only source. It becomes /recipes/ and one page per example job.
// Plain HTML, no script, no tracking. No prices on purpose: prices change, the panel shows the current maximum
// price before anything starts, and the demo on the front page uses sample numbers.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { esc } from "./generators-news.mjs";
import { JOB_LINK, jobQuery } from "../web/logic.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SITE = "https://burstdeck.dev";

function page({ lang, path, alt, title, description, body, back, backText, ogLocale }) {
  return `<!doctype html>
<html lang="${lang}" data-skin="kristall">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0a0b18">
  <link rel="canonical" href="${SITE}${path}">
  <link rel="alternate" hreflang="${lang}" href="${SITE}${path}">
  <link rel="alternate" hreflang="${lang === "en" ? "de" : "en"}" href="${SITE}${alt}">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="burstdeck.dev">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:image" content="${SITE}/og.jpg">
  <meta property="og:locale" content="${ogLocale}">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
</head>
<body class="doc-page">
  <div class="deck">
    <header class="doc-head"><a class="doc-brand" href="/"><img src="/logo-mark.svg" alt="" width="26" height="26"><span>burstdeck<span class="tld">.dev</span></span></a><span class="doc-nav"><a class="doc-back" href="${back}">${backText}</a> <a class="doc-back" href="${alt}" hreflang="${lang === "en" ? "de" : "en"}" lang="${lang === "en" ? "de" : "en"}">${lang === "en" ? "Deutsch" : "English"}</a></span></header>
    <main class="doc">
${body}
    </main>
  </div>
</body>
</html>
`;
}

const jobLink = (data, r, lang) => JOB_LINK.replace(SITE, "") + jobQuery({ repo: data.repo, name: tr(r, lang, "chip"), run: r.command, setup: r.setup, workdir: r.folder, progressFile: "progress.txt", cores: r.cores, hours: r.hours });
const repoLink = (data, r) => `${data.repo}/tree/main/${r.folder}`;
const INSTALL = (lang) => `https://github.com/maxim91136/burstdeck/blob/main/${lang === "de" ? "INSTALL.de.md" : "INSTALL.md"}`;

const UI = {
  en: {
    prefix: "", base: "/recipes/", other: "/de/recipes/", ogLocale: "en_US", backText: "Example jobs",
    what: "What you get", every: "Every example uses all cores of the server it runs on.",
    run: "Run it in Burstdeck", open: "Open this job in my panel", settings: "The settings", repo: "Repository", command: "Command", install: "Install first", size: "Suggested size",
    cost: "What it costs", source: "Source of this example", demo: "Try the demo", own: "Install your own Burstdeck",
    steps: (r) => [
      `In your panel open <b>Your jobs → New job</b> and tap <b>${esc(r.chip)}</b>. It fills in the repository, the folder <code>${esc(r.folder)}</code> and the command.`,
      "Tap <b>Get price</b>. The panel shows the most the run can cost, Spot and normal side by side, from current AWS prices.",
      "Open the cover and hold the red button to approve. Only then does a server start, in your own AWS account.",
      "Download the result when the run is done. The server deletes itself.",
    ],
    costText: 'No number is printed here on purpose: AWS prices change. The panel reads the current prices and shows the maximum price of this exact run before anything starts. The <a href="/">live demo</a> shows the same screens with sample numbers.',
    sizeText: (r) => `${r.cores} cores, time limit ${r.hours} hour${r.hours === 1 ? "" : "s"}`,
    folder: "folder", examples: "burstdeck-examples",
    idxTitle: "Example jobs for Burstdeck", idxLead: "Small, honest jobs to try Burstdeck with: each one uses every core of the server, keeps one line of progress for the panel and writes its result as JSON. In your panel, one tap fills in the whole job.",
    idxOwn: (data) => `Your own code works the same way: any public Git repository, or a private one on GitHub. <a href="${esc(data.repo)}">All examples on GitHub</a> · <a href="/">Try the demo</a>`,
    idxMeta: "Example jobs · Burstdeck", idxDesc: "Ready-made example jobs for Burstdeck: estimate π, count primes, measure NumPy speed. One tap fills in the job in your panel.",
    pageTitle: (r) => `${r.title} · Burstdeck example job`,
  },
  de: {
    prefix: "/de", base: "/de/recipes/", other: "/recipes/", ogLocale: "de_DE", backText: "Beispieljobs",
    what: "Was du bekommst", every: "Jedes Beispiel nutzt alle Kerne des Servers, auf dem es läuft.",
    run: "In Burstdeck ausführen", open: "Diesen Job in meinem Pult öffnen", settings: "Die Einstellungen", repo: "Repository", command: "Befehl", install: "Vorher installieren", size: "Empfohlene Größe",
    cost: "Was es kostet", source: "Quelle dieses Beispiels", demo: "Demo ausprobieren", own: "Eigenes Burstdeck installieren",
    steps: (r) => [
      `Im Pult unter <b>Deine Jobs → Neuer Job</b> auf <b>${esc(r.de.chip)}</b> tippen. Das trägt Repository, den Ordner <code>${esc(r.folder)}</code> und den Befehl ein.`,
      "<b>Preis holen</b> antippen. Das Pult zeigt, was der Lauf höchstens kostet, Spot und normal nebeneinander, aus den aktuellen AWS-Preisen.",
      "Klappe öffnen und den roten Knopf halten, um freizugeben. Erst dann startet ein Server, in deinem eigenen AWS-Konto.",
      "Ergebnis laden, wenn der Lauf fertig ist. Der Server löscht sich selbst.",
    ],
    costText: 'Hier steht absichtlich keine Zahl: AWS-Preise ändern sich. Das Pult liest die aktuellen Preise und zeigt den Höchstpreis genau dieses Laufs, bevor etwas startet. Die <a href="/">Live-Demo</a> zeigt dieselben Ansichten mit Beispielzahlen.',
    sizeText: (r) => `${r.cores} Kerne, Zeitgrenze ${r.hours} ${r.hours === 1 ? "Stunde" : "Stunden"}`,
    folder: "Ordner", examples: "burstdeck-examples",
    idxTitle: "Beispieljobs für Burstdeck", idxLead: "Kleine, ehrliche Jobs zum Ausprobieren: Jeder nutzt alle Kerne des Servers, hält eine Fortschrittszeile für das Pult bereit und schreibt sein Ergebnis als JSON. Im Pult füllt ein Tipp den ganzen Job aus.",
    idxOwn: (data) => `Dein eigener Code läuft genauso: jedes öffentliche Git-Repository oder ein privates auf GitHub. <a href="${esc(data.repo)}">Alle Beispiele auf GitHub</a> · <a href="/">Demo ausprobieren</a>`,
    idxMeta: "Beispieljobs · Burstdeck", idxDesc: "Fertige Beispieljobs für Burstdeck: π schätzen, Primzahlen zählen, NumPy-Tempo messen. Ein Tipp füllt den Job im Pult aus.",
    pageTitle: (r) => `${r.de.title} · Burstdeck-Beispieljob`,
  },
};
const tr = (r, lang, k) => (lang === "de" ? r.de[k] : r[k]);

function recipePage(data, r, lang) {
  const u = UI[lang];
  const steps = u.steps(r).map((x) => `        <li>${x}</li>`).join("\n");
  const body = `      <h1>${esc(tr(r, lang, "title"))}</h1>
      <p class="doc-lead">${esc(tr(r, lang, "summary"))}</p>
      <h2>${u.what}</h2>
      <p>${esc(tr(r, lang, "result"))} ${u.every}</p>
      <h2>${u.run}</h2>
      <ol>
${steps}
      </ol>
      <p><a class="key light doc-key" href="${esc(jobLink(data, r, lang))}">${u.open}</a></p>
      <h2>${u.settings}</h2>
      <table class="doc-table">
        <tr><th scope="row">${u.repo}</th><td><a href="${esc(data.repo)}">${u.examples}</a>, ${u.folder} <code>${esc(r.folder)}</code></td></tr>
        <tr><th scope="row">${u.command}</th><td><code>${esc(r.command)}</code></td></tr>
        <tr><th scope="row">${u.install}</th><td>${esc(tr(r, lang, "install"))}</td></tr>
        <tr><th scope="row">${u.size}</th><td>${u.sizeText(r)}</td></tr>
      </table>
      <h2>${u.cost}</h2>
      <p>${u.costText}</p>
      <p><a href="${esc(repoLink(data, r))}">${u.source}</a> · <a href="/">${u.demo}</a> · <a href="${INSTALL(lang)}">${u.own}</a></p>`;
  return page({ lang, path: `${u.base}${r.key}/`, alt: `${u.other}${r.key}/`, title: u.pageTitle(r), description: tr(r, lang, "summary"), body, back: u.base, backText: u.backText, ogLocale: u.ogLocale });
}

function indexPage(data, lang) {
  const u = UI[lang];
  const items = data.recipes.map((r) => `        <li><a href="${u.base}${r.key}/">${esc(tr(r, lang, "title"))}</a><span class="news-sum">${esc(tr(r, lang, "summary"))}</span></li>`).join("\n");
  const body = `      <h1>${u.idxTitle}</h1>
      <p class="doc-lead">${u.idxLead}</p>
      <ul class="doc-list">
${items}
      </ul>
      <p>${u.idxOwn(data)}</p>`;
  return page({ lang, path: u.base, alt: u.other, title: u.idxMeta, description: u.idxDesc, body, back: u.base, backText: u.backText, ogLocale: u.ogLocale });
}

export function generate() {
  const data = JSON.parse(readFileSync(ROOT + "web/recipes.json", "utf8"));
  const files = { "web/recipes/index.html": indexPage(data, "en"), "web/de/recipes/index.html": indexPage(data, "de") };
  for (const r of data.recipes) {
    files[`web/recipes/${r.key}/index.html`] = recipePage(data, r, "en");
    files[`web/de/recipes/${r.key}/index.html`] = recipePage(data, r, "de");
  }
  return files;
}
