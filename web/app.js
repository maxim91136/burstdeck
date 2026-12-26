// Burstdeck panel UI: a console in front of a sealed lab. No framework: one state object from
// /api/state, rendered into plain HTML. Every number carries the time it was read.
// Approving needs two deliberate acts: lift the safety cover, then hold the red button for a second.
import { Demo } from "./demo.js";
import { pickLang, saveLang, texts, LANGS } from "./i18n.js";
import { GUIDE, REGION_NAMES } from "./guide.js";
import { TYPES, LIMITS, FAMILY_INFO } from "./catalog.generated.js";
import * as L from "./logic.js";
import { deMessage } from "./errors-de.js";
import { PiRun, rightDigits } from "./pi.js";
import { PiView } from "./pi-view.js";
import { sevenSeg } from "./seven-seg.js";
import { INPUT_LIMITS, checkInputs, diskNeededGiB, inputStale, isPacked } from "./inputs.generated.js";
import { SKINS, FAMILIES, esc, mins } from "./logic.js";

const $ = (s, el = document) => el.querySelector(s);
const main = $("#main");
// The design preview on *.pages.dev has no backend, so it always shows the clearly labelled sample data.
// The public showcase on burstdeck.dev has no backend either: a live demo with sample numbers, and no account
// buttons that would pretend a connection. Burstdeck itself is everyone's own installation in their own account.
const showcase = L.isShowcase(location);
const preview = showcase || location.hash.startsWith("#preview") || location.hostname.endsWith(".pages.dev");
const wide = matchMedia("(min-width: 900px)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const HOLD_MS = 1000;
const ARM_MS = 8000;
let state = null;
let showTicket = null; // id of a ticket to bring into view after the next refresh
let lang = pickLang();
function pickSkin() {
  let saved = null;
  try { saved = localStorage.getItem("burstdeck-skin"); } catch { /* storage may be blocked */ }
  return L.chooseSkin(saved); // first visit: Kristall on every device; a skin someone picked stays theirs
}
let skin = pickSkin();
document.documentElement.dataset.skin = skin;
document.documentElement.lang = lang;
document.documentElement.classList.add("js"); // lets the style sheet show only the news block of the chosen language
let T = texts(lang);
const liveLost = new Set(); // runs whose last live request failed: the panel says so instead of looking frozen
const liveText = new Map(); // run id -> the last lines the job printed (plain text; kept across redraws)
const computing = new Map(); // demo runs this browser is computing right now: run id -> { view, pi, … }
const open = new Map(); // which modules and runs are unfolded (kept across refreshes)
const isOpen = (key) => (open.get(key) ? "open" : "");

// ---------- helpers ----------
const reportLink = () => L.reportHref(T, { page: location.origin + location.pathname, lang, skin, device: navigator.userAgent, width: innerWidth, height: innerHeight, time: new Date().toISOString() });
const money = (cents) => L.money(lang, cents);
const microUsd = (m) => L.microUsd(lang, m);
const time = (iso) => L.clock(lang, iso);
const dayTime = (iso) => (iso ? new Date(iso).toLocaleString(lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const ago = (iso) => { const m = mins(iso, state.now); return m < 1 ? T.justNow : m < 60 ? T.minAgo(m) : T.hAgo(Math.floor(m / 60), m % 60); };
const hm = (m) => T.hm(Math.floor(m / 60), m % 60);
const place = (code) => (REGION_NAMES[lang] || REGION_NAMES.en)[code] || code;
const coresOf = (r) => r.quote?.cores ?? TYPES.find((t) => t.type === r.type)?.vcpu ?? "?";
const machine = (r) => `${r.type}, ${coresOf(r)} ${coresOf(r) === 1 ? T.core : T.cores}, ${r.market === "spot" ? T.spot : T.onDemand}${r.diskGiB ? `, ${r.diskGiB} ${T.disk}` : ""}`;

// ---------- why a start failed, in the page's language ----------
const QUOTA_CODES = ["VcpuLimitExceeded", "MaxSpotInstanceCountExceeded"];
const quotaUrl = (region) => `https://${region}.console.aws.amazon.com/servicequotas/home/services/ec2/quotas`;

/** Servers the panel can see that hold cores in the same region and market as a failed run. */
function quotaHolders(r) {
  return (state.others?.servers || []).filter((sv) => sv.region === r.region && sv.market === r.market && ["running", "pending"].includes(sv.state))
    .map((sv) => sv.name || sv.type);
}

/** Short words for a failed start; the long version with the link is in the past runs. */
function failText(r, { long = false } = {}) {
  if (!QUOTA_CODES.includes(r.errorCode)) return esc(say(r.error || ""));
  const t = T.quotaNoRoom({ where: place(r.region), spot: r.market === "spot", holders: quotaHolders(r) });
  if (!long) return esc(t);
  // One sentence per line, the link to more quota as the last one.
  return [...L.sentences(t).map((x) => `<span class="sentence">${esc(x)}</span>`),
    `<span class="sentence">${T.quotaMore(`<a href="${quotaUrl(r.region)}" target="_blank" rel="noopener">${esc(T.quotaLink)}</a>`)}</span>`].join(" ");
}

function toast(text, tone = "") {
  const t = $("#toast");
  t.setAttribute("role", tone === "fault" ? "alert" : "status");
  t.textContent = text; t.dataset.tone = tone; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, tone === "fault" ? 9000 : 4000);
}

/** The server reports in lower case ("setup command failed"); a sentence on the page starts upper case. */
const sentenceCase = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

/** A message of the panel in the page's language (the panel itself answers in English). */
const say = (msg) => (lang === "de" ? deMessage(msg) : String(msg ?? ""));

async function api(path, body) {
  if (preview) return previewApi(path, body);
  const r = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json", "x-burstdeck": "1" }, body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({ error: T.panelAnswered(r.status) }));
  if (!r.ok) { const e = new Error(data.error ? say(data.error) : T.panelAnswered(r.status)); e.data = data; throw e; }
  return data;
}

// ---------- the drawn lab (fallback when the film cannot play) ----------
function labScene(busy, W) {
  const racks = [];
  const n = Math.floor((W - 20) / 60);
  const left = (W - n * 60 + 16) / 2;
  for (let i = 0; i < n; i++) {
    const x = left + i * 60, on = i < busy;
    const leds = [];
    for (let r = 0; r < 9; r++) for (let c = 0; c < 3; c++) {
      const k = (i * 31 + r * 7 + c * 13) % 17;
      leds.push(`<rect class="led d${k}${k % 5 === 0 ? " a" : ""}" x="${x + 7 + c * 11}" y="${52 + r * 9}" width="6" height="3" rx="1"/>`); // delay by class: the CSP allows no inline styles
    }
    racks.push(`<g class="${on ? "busy" : ""}"><rect class="rack" x="${x}" y="40" width="44" height="104" rx="2"/><rect class="rack-top" x="${x}" y="40" width="44" height="7" rx="2"/>${leds.join("")}<circle class="standby" cx="${x + 38}" cy="135" r="2.2"/></g>`);
  }
  const tiles = [];
  for (let x = 20; x < W; x += 40) tiles.push(`<line class="tile" x1="${x}" y1="0" x2="${x}" y2="144"/>`);
  for (let y = 24; y < 144; y += 30) tiles.push(`<line class="tile" x1="0" y1="${y}" x2="${W}" y2="${y}"/>`);
  return `<rect class="wall" width="${W}" height="144"/>${tiles.join("")}<rect class="floor" y="144" width="${W}" height="26"/>${racks.join("")}`;
}

// ---------- rendering ----------
const TONE = { launching: "amber", starting: "amber", running: "green", ending: "amber", stopping: "amber", done: "green" };
const LIVE = ["launching", "starting", "running", "ending", "stopping"];
const stateLabel = (s) => T.states[s] || s;

function module(id, { title, lamp = "", count = "", body, cls = "", defaultOpen = false }) {
  // Open by default: what you act on or watch (waiting, running, recipes, other servers while any run).
  // Folded: reference material (prices, past runs, the guide). A choice by hand wins until reload.
  const isOpen = open.has(id) ? open.get(id) : defaultOpen;
  return `<details class="module ${cls}" data-key="${id}" ${isOpen ? "open" : ""}>
    <summary><span class="lamp" data-on="${lamp}" aria-hidden="true"></span><h2 class="plate">${esc(title)}</h2><span class="count">${count}</span><span class="chev" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg></span></summary>
    <div class="module-body">${body}</div></details>`;
}

function render() {
  const s = state;
  const waiting = s.runs.filter((r) => r.state === "requested");
  const live = s.runs.filter((r) => LIVE.includes(r.state));
  const others = s.others?.servers?.length || 0; // servers in the account that Burstdeck did not start: they cost money too
  const past = s.runs.filter((r) => !waiting.includes(r) && !live.includes(r));

  document.documentElement.lang = lang;
  $("#explain").innerHTML = T.explain;
  document.title = T.pageTitle;
  $(".tagline").textContent = T.tagline;
  const dot = '<span class="dot" aria-hidden="true">·</span>';
  // Two groups: who makes it, and the links. Side by side on wide screens, one under the other on phones.
  const foot = `<span class="foot-item">${T.madeBy} <a href="https://dreierlabs.com/" target="_blank" rel="noopener"><b>Dreier Labs™</b></a></span>`
    + `<span class="foot-item foot-links">${dot}<a href="https://dreierlabs.com/impressum" target="_blank" rel="noopener">${T.legalNotice}</a>${dot}`
    + `<a href="https://dreierlabs.com/datenschutz" target="_blank" rel="noopener">${T.privacy}</a>${dot}<a class="report" href="mailto:${L.REPORT_MAIL}">${T.reportBtn}</a></span>`;
  if ($("#foot-line").dataset.html !== foot) { $("#foot-line").innerHTML = foot; $("#foot-line").dataset.html = foot; } // only on a language change
  const acctHtml = accounts(s);
  if ($("#accounts").dataset.html !== acctHtml) { $("#accounts").innerHTML = acctHtml; $("#accounts").dataset.html = acctHtml; } // keeps an open info
  $("#accounts").setAttribute("aria-label", T.accountsLabel);
  $("#preview-note").textContent = showcase ? T.showcaseNote : T.previewNote;
  $("#sound-label").textContent = T.sound;
  const W = wide.matches ? 980 : 400;
  $("#lab").setAttribute("viewBox", `0 0 ${W} 170`);
  const scene = labScene(s.configured ? live.length : 0, W);
  if (scene !== lastScene) { $("#lab").innerHTML = scene; lastScene = scene; }
  const labStatus = !s.configured ? T.labNotConnected
    : live.length ? T.labRunning(live.length, waiting.length)
    : waiting.length ? T.labWaiting(waiting.length) : others ? T.labIdleOthers(others) : T.labIdle;
  $("#lab-status").textContent = showcase ? T.sampleStatus(labStatus) : labStatus;

  if (!s.configured) { paint(setup() + start(false) + how(false)); return; }

  // Two calm columns on wide screens: what you do on the left, what you look up on the right.
  // On a phone they simply stack in this order.
  paint([
    strip(s),
    showcase && linked ? linkedCard() : "",
    // On the showcase one path for people with nothing yet; the panel's own "New here?" is for people who have their panel.
    showcase ? tourCard() : start(true),
    // Prices are what people come for: full width, right at the top; folded, with the cheapest price on the bar.
    module("board", {
      title: T.pricePerCore, body: board(s), cls: "m-board",
      // Folded by default, but the cheapest per-core price is readable on the bar itself.
      count: s.board?.ranked?.length ? `${T.fromPerCore(microUsd(Math.min(...s.board.ranked.map((o) => o.perCoreHourMicro))))}<span class="count-extra"> · ${T.readAt(time(s.board.at))}</span>` : s.board ? T.readAt(time(s.board.at)) : "",
    }),
    '<div class="col col-work">',
    waiting.length ? module("wait", { title: T.waiting, lamp: "red", count: T.requests(waiting.length), body: waiting.map(ticket).join(""), cls: "m-wait", defaultOpen: true }) : "",
    module("run", {
      title: T.running, lamp: live.length ? "amber" : "", count: live.length ? T.servers(live.length) : T.none,
      body: live.length ? live.map(running).join("") : `<p class="quiet-empty well">${others ? T.noneRunningOthers(others) : T.noneRunning}</p>`, cls: "m-run", defaultOpen: true,
    }),
    module("recipes", { title: T.recipes, count: T.recipeCount(s.recipes.length), body: recipes(s), cls: "m-recipes", defaultOpen: true }),
    '</div><div class="col col-info">',
    s.others ? module("others", {
      title: T.othersTitle, lamp: s.others.servers?.length ? "amber" : "", cls: "m-others",
      count: s.others.servers ? (s.others.servers.length ? T.servers(s.others.servers.length) : T.labOff) : "", body: othersCard(s.others),
      defaultOpen: Boolean(s.others.servers?.length),
    }) : "",
    s.budget ? module("budget", { title: T.budgetTitle, lamp: s.budget.exists === false ? "red" : s.budget.panelManages ? "amber" : "", count: budgetCount(s.budget), body: budgetCard(s.budget), cls: "m-budget", defaultOpen: s.budget.exists === false }) : "",
    module("past", { title: T.pastRuns, count: past.length ? String(past.length) : T.none, body: history(past), cls: "m-past", defaultOpen: wide.matches && past.length > 0 }),
    "</div>",
    // After the demo, not before it: a visitor first sees the price and the red button, then how to get their own.
    showcase ? installCard() : "",
    wide.matches && open.get("form") ? `<section class="form-wide" aria-label="${esc(T.newRecipe)}">${recipeForm()}</section>` : "",
    how(false),
  ].join(""));
}

/**
 * Writes the console only when something changed, and keeps what the person was looking at:
 * the scroll position, the focused control and every unfolded section stay as they were.
 */
let lastMain = "";
let lastScene = "";
function paint(html) {
  if (html === lastMain) return;
  const y = window.scrollY;
  const focus = focusKey(document.activeElement);
  main.innerHTML = html;
  lastMain = html;
  wire();
  if (focus) main.querySelector(focus)?.focus({ preventScroll: true });
  const hold = main.querySelector("[data-act=budget-hold]");
  if (hold) holdToConfirm(hold, () => budgetSend(true));
  if (window.scrollY !== y) window.scrollTo(0, y);
}
function focusKey(el) {
  if (!el || !main.contains(el)) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  const attrs = ["data-act", "data-id", "data-field", "data-value", "data-key", "data-region", "data-file", "data-skin", "data-lang"]
    .filter((a) => el.hasAttribute(a)).map((a) => `[${a}="${CSS.escape(el.getAttribute(a))}"]`).join("");
  if (attrs) return el.tagName.toLowerCase() + attrs;
  const d = el.closest("details[data-key]");
  return el.tagName === "SUMMARY" && d ? `details[data-key="${CSS.escape(d.dataset.key)}"] > summary` : null;
}

function langSwitch() {
  return `<span class="langs" role="group" aria-label="Sprache / Language">${LANGS.map((l) =>
    `<button class="lang" data-act="lang" data-lang="${l}" aria-pressed="${l === lang}">${l.toUpperCase()}</button>`).join("")}</span>`;
}

function skinSwitch() {
  return `<span class="skins" role="group" aria-label="${T.skinLabel}">${SKINS.map((k) =>
    `<button class="skin" data-act="skin" data-skin="${k}" aria-pressed="${k === skin}" aria-label="${T.skins[k]}" data-name="${T.skinNames[k]}"></button>`).join("")}</span>`;
}
const sampleTag = (r) => (r.sample ? ` <span class="sample-tag">${T.sample}</span>` : "");

/**
 * The two accounts Burstdeck needs, one tap away. The panel cannot see whether this browser is logged in
 * at AWS or GitHub (browsers keep that private); it shows whether its own connection to AWS stands.
 */
function accounts(s) {
  if (showcase) return `<a class="key acct" href="${L.installUrl(lang)}" target="_blank" rel="noopener"><span class="lamp" data-on="green" aria-hidden="true"></span>${T.installOwn}<span class="acct-go">GitHub</span></a>`
    + `<button type="button" class="key acct" data-act="open-guide" data-part="0">${T.howItWorks}</button>`
    + `<details class="acct-why"><summary class="key acct">${T.rightsBtn}</summary><div class="acct-pop"><button type="button" class="acct-x" data-act="close-pop" aria-label="${T.close}">×</button><p>${esc(T.rightsText)} <button type="button" class="linklike" data-act="open-guide" data-part="2">${T.rightsMore}</button></p></div></details>`
    + `<a class="key acct" href="mailto:${L.REPORT_MAIL}">${T.contact}</a>`;
  const region = s.region || "us-east-1";
  const aws = s.configured
    ? `<a class="key acct" href="https://${region}.console.aws.amazon.com/console/home?region=${region}" target="_blank" rel="noopener"><span class="lamp" data-on="green" aria-hidden="true"></span>${T.awsConnected}<span class="acct-go">${T.openConsole}</span></a>`
    : `<a class="key acct" href="https://aws.amazon.com/resources/create-account/" target="_blank" rel="noopener"><span class="lamp" data-on="red" aria-hidden="true"></span>${T.awsNotConnected}<span class="acct-go">${T.createAccount}</span></a>`;
  const rights = s.configured ? `<details class="acct-why"><summary class="key acct">${T.rightsBtn}</summary>
    <div class="acct-pop"><button type="button" class="acct-x" data-act="close-pop" aria-label="${T.close}">×</button><p>${esc(T.rightsText)} <button type="button" class="linklike" data-act="open-guide" data-part="2">${T.rightsMore}</button></p></div></details>` : "";
  return `${aws}${rights}<a class="key acct" href="https://github.com/" target="_blank" rel="noopener"><svg class="acct-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3.5h5l1.5 1.5H14v7.5H2z"/></svg>GitHub<span class="acct-go">${T.openGithub}</span></a>`;
}

const SPEND_KEEP_MS = L.SPEND_MAX_AGE_MS; // the panel keeps the cost answer this long (deck.spend)

function strip(s) {
  // Each Cost Explorer request costs 0.01 $ at AWS. The panel asks only on a tap, and keeps the answer 6 hours;
  // the refresh button appears only once a new tap would really ask AWS again.
  const old = s.spend && Date.parse(state.now) - Date.parse(s.spend.at) >= SPEND_KEEP_MS;
  const m = s.spend
    ? `<span class="unit">${T.monthCost(time(s.spend.at))}${Number(s.spend.creditsUsd) > 0 ? `<br>${T.creditsPaid(money(Number(s.spend.creditsUsd) * 100))}` : ""}<br>${T.spendHow}${old && !preview ? `<br><button class="key light spend-again" data-act="spend">${T.spendAgain}</button>` : ""}</span><span class="digits">${sevenSeg(Number(s.spend.usd).toFixed(2), { label: `$${s.spend.usd}` })}</span>`
    : `<span class="spend-ask"><button class="key" data-act="spend">${T.showMonthCost}</button><span class="unit">${T.spendHow}</span></span>`;
  const regions = s.regions && s.regions.length ? s.regions : [s.region];
  const where = T.regionsStrip(regions.length, place(s.region));
  return `<div class="module m-strip"><div class="strip">
    <details class="region-info" data-key="region-info" ${isOpen("region-info")}><summary class="region">${esc(where)}<span class="info-dot" aria-hidden="true">?</span></summary>
      <div class="region-pop"><p>${esc((showcase ? T.regionsAllowedSample : T.regionsAllowed)(regions.map(place).join(", ")))}</p><p>${esc(T.regionsHow)}</p><p>${esc(T.regionsElsewhere)}</p></div></details>
    <span class="strip-controls">${skinSwitch()}${langSwitch()}</span><span class="money">${m}</span></div></div>`;
}

function ticket(r) {
  const q = r.quote;
  const stale = Date.parse(state.now) - Date.parse(r.quotedAt) > 10 * 60_000;
  const needsToken = r.recipe?.private && !githubToken;
  const uploading = uploads.get(r.id)?.active;
  const locked = stale || r.syncing || needsToken || uploading; // no approval while the panel has not confirmed what is shown
  return `
  <div class="ticket" data-id="${r.id}">
    <div class="ticket-head"><h3 class="ticket-name">${esc(r.recipeName)}${sampleTag(r)}</h3></div>
    <div class="ticket-grid">
      <div class="ticket-price well">
        <span class="label">${T.atMost}</span>
        <span class="digits">${sevenSeg((r.maxCents / 100).toFixed(2), { cells: 4, label: money(r.maxCents) })}</span>
        <span class="for">${T.forHours(r.hours)}</span>
      </div>
      <div class="arm">
        <div class="housing">
          <span class="screw s1"></span><span class="screw s2"></span><span class="screw s3"></span><span class="screw s4"></span>
          <button class="cover" data-act="arm" aria-label="${T.liftCover}" ${locked ? "disabled" : ""}><span class="hinge"></span><span class="cover-tab">${T.liftCover}</span></button>
          <span class="bezel"><button class="redbutton" data-id="${r.id}" aria-label="${T.holdLabel}" tabindex="-1" aria-hidden="true" ${locked ? "disabled" : ""}><span class="dome"></span></button></span>
        </div>
        <p class="arm-label" aria-live="polite">${stale ? T.priceTooOld : r.syncing ? T.priceConfirming : needsToken ? T.tokenFirst : uploading ? T.inputsWait : T.liftToApprove}</p>
      </div>
    </div>
    ${r.recipe?.fromLink ? `<div class="linked-note"><p><b>${T.linkedTitle}.</b> ${T.linkedTicket}</p>${linkedFacts({ ...r.recipe, repo: r.repo, type: r.type, hours: r.hours })}</div>` : ""}
    ${r.recipe?.private ? `<div class="ticket-token">${needsToken ? `<p>${T.privateTicket}</p>` : ""}${tokenBox(r.id)}</div>` : ""}
    ${inputsBox(r)}
    ${regionPick(r)}
    ${marketPick(r)}
    <p class="ticket-machine">${esc(T.machineLine(machine(r), time(q.asOf), ago(r.requestedAt)))}</p>
    ${stale ? `<p class="ticket-note">${T.priceOld} <button class="key" data-act="requote" data-id="${r.id}">${T.freshPrice}</button></p>` : ""}
    <details class="ticket-more" data-key="more:${r.id}" ${isOpen(`more:${r.id}`)}><summary>${T.whatRuns}</summary>
      <dl>
        <dt>${T.code}</dt><dd>${esc(r.repo || "")} @ ${esc(r.commit.slice(0, 12))}</dd>
        ${[[T.linkedSetup, r.recipe?.setup], [T.runLabel, r.recipe?.run]].filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd><code>${esc(v)}</code></dd>`).join("")}
        <dt>${T.perCoreHour}</dt><dd>${microUsd(q.perCoreHourMicro)}</dd>
        <dt>${T.yourQuota}</dt><dd>${r.capacity?.quota ?? T.unknown} ${T.cores}</dd>
        <dt>${T.notIncluded}</dt><dd>${esc(T.excludes.join(", "))}</dd>
      </dl>
    </details>
    <p class="ticket-actions"><button class="reject" data-act="reject" data-id="${r.id}">${T.reject}</button></p>
  </div>`;
}

// ---------- input files ----------
// Per run: the files waiting to go up, the one going up now, and what went wrong. Files go one after the other:
// the panel holds one 16 MB part at a time, and a Durable Object has 128 MB.
const uploads = new Map();
const fmtSize = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function inputsBox(r) {
  const u = uploads.get(r.id) || {};
  const list = r.inputs || [];
  const now = Date.parse(state.now);
  const need = list.length ? diskNeededGiB(list) : 0;
  const rows = list.map((f) => {
    const old = inputStale(f, now);
    return `<li class="${old ? "in-stale" : ""}"><span class="in-name">${esc(f.name)}</span><span class="in-size">${fmtSize(f.bytes)}</span>
      <span class="in-sum" title="SHA-256 ${esc(f.sha256)}">${esc(f.sha256.slice(0, 8))}</span>${old ? `<span class="in-old">${T.inputsStale}</span>` : ""}
      <button type="button" class="key" data-act="rm-input" data-id="${r.id}" data-name="${esc(f.name)}" ${u.active ? "disabled" : ""} aria-label="${esc(T.inputsRemoveLabel(f.name))}">${T.inputsRemove}</button></li>`;
  }).join("");
  const going = (u.queue || []).map((q, i) => `<li class="in-going"><span class="in-name">${esc(q.name)}</span><span class="in-size">${fmtSize(q.file.size)}</span>
      <span class="in-progress" id="${i === 0 && u.active ? `inprog-${r.id}` : ""}">${i === 0 && u.active ? `${u.pct ?? 0} %` : T.inputsQueued}</span></li>`).join("");
  return `<div class="ticket-inputs" data-id="${r.id}">
    <h4>${T.inputsTitle}</h4>
    <p class="in-lead">${esc(list.length ? T.inputsHints[2] : T.inputsHints[0])}</p>
    <details class="ticket-more in-rules" data-key="inrules:${r.id}" ${isOpen(`inrules:${r.id}`)}><summary>${T.inputsRules}</summary><ul class="in-hints">${T.inputsHints.filter((_, i) => i !== (list.length ? 2 : 0)).map((h) => `<li>${esc(h)}</li>`).join("")}${list.some((f) => isPacked(f.name)) ? `<li>${esc(T.inputsPacked)}</li>` : ""}${preview ? `<li>${esc(T.inputsDemo)}</li>` : ""}</ul></details>
    ${rows || going ? `<ul class="in-list">${rows}${going}</ul>` : ""}
    ${need > r.diskGiB ? `<p class="in-error" role="alert">${esc(T.inputsDisk(need, r.diskGiB))}</p>` : ""}
    ${(u.errors || []).length ? `<ul class="in-error" role="alert">${u.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
    <label class="key light in-choose ${u.active ? "is-off" : ""}"><input type="file" multiple class="in-file" data-id="${r.id}" ${u.active ? "disabled" : ""}>${T.inputsChoose}</label>
    <p class="in-drop-hint">${esc(T.inputsDropHint)}</p>
  </div>`;
}

/** Words for one problem the limits found, naming the file and the limit. */
function inputProblemText(p) {
  if (p.problem === "name") return T.inputsBadName(p.name, p.suggest);
  if (p.problem === "fileTooLarge") return T.inputsTooLarge(p.name, fmtSize(p.bytes));
  if (p.problem === "empty") return T.inputsEmpty(p.name);
  if (p.problem === "tooMany") return T.inputsTooMany(p.count);
  return T.inputsTotal(fmtSize(p.bytes));
}

async function addInputs(runId, files) {
  const run = state.runs.find((x) => x.id === runId);
  if (!run || uploads.get(runId)?.active) return;
  const incoming = files.map((file) => ({ name: file.name, bytes: file.size, file }));
  const problems = checkInputs(run.inputs, incoming);
  if (problems.length) {
    // Nothing goes up when anything is off: the person fixes it and chooses again.
    uploads.set(runId, { errors: problems.map(inputProblemText) });
    render();
    return;
  }
  const u = { active: true, queue: incoming, errors: [], pct: 0 };
  uploads.set(runId, u);
  render();
  let done = 0;
  while (u.queue.length) {
    const q = u.queue[0];
    u.pct = 0;
    try {
      if (preview) await demoInput(runId, q.file);
      else await putInput(runId, q.file, (pct) => { u.pct = pct; const el = document.getElementById(`inprog-${runId}`); if (el) el.textContent = `${pct} %`; });
      done++;
    } catch (e) {
      u.errors.push(`${q.name}: ${e.message}`);
      if (e.data?.stackUpdate) { u.queue.length = 0; break; } // every further file would fail the same way
    }
    u.queue.shift();
    render();
  }
  u.active = false;
  if (done) toast(T.inputsDone(done));
  await refresh(); // the panel changed the terms with each file; the page shows the new ones before anything is approved
}

/** One file, raw bytes, with progress. fetch() cannot report upload progress, so this uses XMLHttpRequest. */
function putInput(runId, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", `/api/runs/${runId}/inputs/${encodeURIComponent(file.name)}`);
    x.setRequestHeader("content-type", "application/octet-stream");
    x.setRequestHeader("x-burstdeck", "1");
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.floor((e.loaded / e.total) * 100)); };
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch { /* not JSON: the status says enough */ }
      if (x.status >= 200 && x.status < 300) resolve(data);
      else reject(Object.assign(new Error(data.error ? say(data.error) : T.panelAnswered(x.status)), { data }));
    };
    x.onerror = () => reject(new Error(T.inputsNetwork));
    x.send(file);
  });
}

/** Showcase: name, size and checksum, read in the browser. Nothing leaves the machine. */
async function demoInput(runId, file) {
  const sum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return api(`runs/${runId}/inputs`, { name: file.name, bytes: file.size, sha256: sum });
}

// ---------- the budget ----------
const budgetCount = (b) => (b.exists === undefined ? "" : b.exists ? `${money(Number(b.limitUsd) * 100)} ${T.budgetPerMonth}` : T.budgetNone);

function budgetCard(b) {
  const hints = `<ul class="in-hints">${T.budgetHints.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>`;
  const status = b.exists === undefined ? `<p class="note">${T.budgetUnknown} <button class="key light" data-act="budget-read">${T.budgetRead}</button></p>`
    : b.exists ? `<p class="budget-now"><span class="lamp" data-on="${b.stop ? "green" : "red"}"></span>${esc(T.budgetNow(money(Number(b.limitUsd) * 100), b.stop))}</p>`
      : `<p class="budget-now"><span class="lamp" data-on="red"></span>${esc(T.budgetMissing)}</p>`;
  // Changed in AWS since? The age of what is shown, and one tap to ask AWS again.
  const again = b.exists === undefined || !b.at ? "" : `<p class="note">${esc(T.readAt(time(b.at)))} <button class="key light" data-act="budget-read">${T.budgetReread}</button></p>`;
  if (!b.panelManages) {
    const where = b.exists === false && b.here === "unsupported-region" ? `<p class="note">${esc(T.budgetUseTemplate)}</p>` : "";
    return `<div class="well budget-card">${status}${again}${where}<p class="note">${esc(T.budgetOff)}</p>${hints}</div>`;
  }
  const raise = budgetRaise && budgetRaise.toUsd
    ? `<div class="budget-raise" role="alert"><p>${esc(T.budgetRaiseAsk(money(Number(budgetRaise.fromUsd) * 100), money(budgetRaise.toUsd * 100)))}</p>
        <button class="key hold" data-act="budget-hold" aria-describedby="budget-hold-how"><span class="hold-fill" aria-hidden="true"></span><span>${esc(T.budgetRaiseHold(money(budgetRaise.toUsd * 100)))}</span></button>
        <span class="rf-hint" id="budget-hold-how">${esc(T.budgetHoldHow)}</span> <button class="key budget-cancel" data-act="budget-cancel">${T.cancel}</button></div>` : "";
  const usd = b.exists ? b.limitUsd : b.suggestUsd || "";
  return `<div class="well budget-card">${status}${again}
    <p class="budget-warn"><span class="lamp" data-on="amber"></span>${esc(T.budgetPanelOn)}</p>
    <form class="budget-form" data-act-form="budget" novalidate>
      <label class="rf-field"><span class="rf-label">${T.budgetAmount}</span><input id="bd-usd" type="number" inputmode="decimal" min="1" max="100000" step="1" value="${esc(String(usd))}"></label>
      <label class="rf-field"><span class="rf-label">${T.budgetEmail}</span><input id="bd-mail" type="email" autocomplete="email" value="${esc(b.exists ? "" : b.suggestEmail || "")}" placeholder="${esc(b.exists ? T.budgetEmailKeep : "")}"></label>
      <button type="button" class="key" data-act="${b.exists ? "budget-save" : "budget-create"}">${b.exists ? T.budgetSave : T.budgetCreate}</button>
    </form>${raise}${hints}</div>`;
}

let budgetRaise = null; // { fromUsd, toUsd, email } while a higher amount waits for the hold

async function budgetSend(confirmRaise = false) {
  const usd = $("#bd-usd")?.value.trim(), email = $("#bd-mail")?.value.trim();
  const body = { ...(usd ? { usd: Number(usd) } : {}), ...(email ? { email } : {}), ...(confirmRaise ? { usd: budgetRaise.toUsd, email: budgetRaise.email, confirmRaise: true } : {}) };
  try {
    await api("budget/change", body);
    budgetRaise = null;
    toast(T.budgetSaved);
  } catch (e) {
    if (e.data?.needsConfirm) { budgetRaise = { fromUsd: e.data.fromUsd, toUsd: e.data.toUsd, email: email || undefined }; render(); main.querySelector("[data-act=budget-hold]")?.focus(); return; }
    toast(e.message, "fault");
  }
  await refresh();
}

/** Raising the budget: hold for 1.5 s, like the start button, so it never happens by a stray tap. */
function holdToConfirm(btn, done) {
  let timer = null;
  const start = (e) => { e.preventDefault(); btn.classList.add("holding"); timer = setTimeout(() => { btn.classList.remove("holding"); timer = null; done(); }, 1500); };
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; } btn.classList.remove("holding"); };
  btn.addEventListener("pointerdown", start);
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) btn.addEventListener(ev, stop);
  btn.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat && !timer) start(e); });
  btn.addEventListener("keyup", (e) => { if (e.key === " " || e.key === "Enter") stop(); });
}

/** Normal or Spot: both prices side by side, one tap switches. */
function marketPick(r) {
  if (!r.alt) return "";
  const both = [{ market: r.market, maxCents: r.maxCents }, r.alt].sort((a, b) => (a.market === "spot" ? -1 : 1) - (b.market === "spot" ? -1 : 1)); // Spot first: the default
  const seg = (m) => {
    const on = m.market === r.market;
    const inner = `<span class="mkt-name">${on ? '<svg class="mkt-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>' : ""}${T.marketName[m.market]}</span>
      <span class="mkt-price">${money(m.maxCents)}</span>`;
    return on ? `<span class="mkt-opt on" role="radio" aria-checked="true">${inner}</span>`
      : `<button class="mkt-opt" role="radio" aria-checked="false" data-act="market" data-id="${r.id}" data-market="${m.market}">${inner}</button>`;
  };
  return `<div class="marketpick"><div class="mkt" role="radiogroup" aria-label="${esc(T.marketLabel)}">${both.map(seg).join("")}</div>
    <p class="rf-hint">${T.marketHint[r.market]}</p></div>`;
}

/** Where the run will compute, what that saves, and the other allowed regions with their price. */
function regionPick(r) {
  if (!r.region) return "";
  const opts = r.options || [];
  const priced = opts.filter((o) => !o.blocked);
  const dearest = priced.length ? Math.max(...priced.map((o) => o.maxCents)) : r.maxCents;
  const saves = dearest - r.maxCents;
  const count = r.regionCount || opts.length;
  const head = r.pinnedRegion ? T.regionChosen(place(r.region)) : count > 1 ? T.regionCheapest(place(r.region), count) : place(r.region);
  const dearer = r.dearer || [];
  const others = opts.filter((o) => o.region !== r.region);
  const row = (o) => `<li><span class="rp-name">${esc(place(o.region))} <span class="rp-code">${esc(o.region)}</span></span>
      <span class="rp-price">${o.blocked ? `<span class="rp-blocked" title="${esc(o.blocked)}">${T.quotaFull}</span>` : money(o.maxCents)}</span>
      ${o.blocked ? "" : `<button class="key" data-act="region" data-id="${r.id}" data-region="${esc(o.region)}" aria-label="${esc(T.useRegionLabel(place(o.region), money(o.maxCents)))}">${T.useRegion}</button>`}</li>`;
  return `<div class="regionpick">
    <p class="rp-head"><span class="rp-pin" aria-hidden="true"></span><span>${esc(head)}</span>${saves > 0 ? `<span class="rp-save">${esc(T.savesUpTo(money(saves)))}</span>` : ""}</p>
    ${others.length || dearer.length || (r.unpriced || []).length ? `<details class="rp-more" data-key="regions:${r.id}" ${isOpen(`regions:${r.id}`)}><summary>${T.otherRegions(others.length + dearer.length)}</summary>
      <ul>${others.map(row).join("")}</ul>
      ${dearer.length ? `<p class="rp-note">${esc(T.dearerIn(dearer.length, dearer.map((d) => place(d.region)).join(", "), money(Math.min(...dearer.map((d) => d.fromCents)))))}</p>` : ""}
      ${(r.unpriced || []).length ? `<p class="rp-note">${esc(T.noPriceIn(r.unpriced.map(place).join(", ")))}</p>` : ""}
    </details>` : ""}
  </div>`;
}

function running(r) {
  const label = stateLabel(r.state);
  const start = r.launchedAt || r.approvedAt || state.now;
  const used = Math.min(1, mins(start, state.now) / (r.hours * 60));
  const lit = Math.max(r.state === "launching" ? 0 : 1, Math.round(used * 24));
  const cells = Array.from({ length: 24 }, (_, i) => `<i class="${i < lit ? (i >= 20 ? "late" : "used") : ""}${i === lit - 1 ? " now" : ""}"></i>`).join("");
  const key = `run:${r.id}`;
  return `<details class="run well" data-key="${key}" ${open.get(key) ? "open" : ""}>
    <summary>
      <span class="lamp" data-on="${TONE[r.state] || ""}"></span>
      <h3 class="run-name">${esc(r.recipeName)}${sampleTag(r)}</h3>
      <span class="run-cost">${money(r.spentCentsUpTo ?? 0)} <span class="of">${T.of} ${money(r.maxCents)}</span></span>
      <span class="ledbar" role="img" aria-label="${T.percentUsed(Math.round(used * 100), r.hours)}">${cells}</span>
      <span class="run-sub"><span class="state" data-tone="live">${label}</span><span>${computing.has(r.id) ? T.browserRun : r.deadlineAt ? T.left(hm(mins(state.now, r.deadlineAt))) : ""}</span></span>
      ${r.progress ? `<span class="run-progress">${T.progress}: ${esc(L.utcToLocal(lang, r.progress, r.reportedAt || state.now))}${r.reportedAt ? `, ${T.reported} ${time(r.reportedAt)}` : ""}</span>` : ""}
    </summary>
    <div class="run-detail">
      ${computing.has(r.id) ? "" : `<p>${esc(machine(r))}${r.region ? `, ${esc(place(r.region))}` : ""}${r.instanceId ? `, ${T.serverWord} ${esc(r.instanceId)}` : ""}.</p>`}
      ${!r.progress && r.state === "starting" && !computing.has(r.id) ? `<p>${T.waitingReport}</p>` : ""}
      ${computing.has(r.id) ? `${computing.get(r.id).instead ? `<p>${T.piInstead}</p>` : ""}<div class="pi-stage" id="pi-${r.id}"></div>` : ["starting", "running"].includes(r.state) ? `<pre class="live" id="live-${r.id}" tabindex="0" aria-label="${T.liveLabel}">${esc(liveText.get(r.id) || T.liveWaiting)}</pre>
      <p class="live-lost" id="live-lost-${r.id}" role="status" ${liveLost.has(r.id) ? "" : "hidden"}>${T.liveLost}</p>` : ""}
      ${computing.has(r.id) ? "" : `<p>${T.costNote}</p>`}
      ${["starting", "running"].includes(r.state) ? `<p>${sureBtn("stop", r.id, T.stop, T.stopSure)}</p>` : ""}
    </div>
  </details>`;
}

function recipes(s) {
  const list = s.recipes.length ? `<ul class="rows well">${s.recipes.map((r) => `
    <li><p class="name">${esc(r.name)}${sampleTag(r)}${r.fromLink ? ` <span class="sample-tag">${T.fromLink}</span>` : ""}</p><p class="meta">${esc(serverWords(r.type))}, ${T.upTo(r.hours)}</p>
      <button class="key light" data-act="request" data-id="${esc(r.id)}">${T.getPrice}</button>
      ${s.runs.some((x) => x.recipeId === r.id && (x.state === "requested" || LIVE.includes(x.state))) ? "" : `<span class="dl"><button class="key quiet" data-act="edit-job" data-id="${esc(r.id)}" aria-label="${esc(T.editTitle(r.name))}">${T.editJob}</button>${sureBtn("delete-job", r.id, T.deleteJob, T.deleteJobSure)}</span>`}</li>`).join("")}</ul>` : `<p class="quiet-empty well">${T.noRecipes}</p>`;
  // On a wide screen the form opens across the full width below both columns, so neither column grows alone.
  if (!wide.matches) return list + recipeForm();
  const isOpenNow = Boolean(open.get("form"));
  return list + `<button type="button" class="recipe-form-stub well" data-act="toggle-form" aria-expanded="${isOpenNow}">
    <span class="rf-plus" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="${isOpenNow ? "M3.5 8h9" : "M8 3.5v9M3.5 8h9"}"/></svg></span>${T.newRecipe}${isOpenNow ? `<span class="rf-stub-note">${T.formBelow}</span>` : ""}</button>`;
}

// ---------- a recipe in one go: paste a link, check, adjust, save ----------
const CORE_CHOICES = [2, 8, 32, 64, 128, 192];
const FAMILIES_ALL = Object.keys(FAMILY_INFO);
const HOUR_CHOICES = [1, 2, 4, 8, 12, 24, 48, 72].filter((h) => h <= LIMITS.maxHours);
const newDraft = () => ({ cores: 8, mem: "normal", spot: true, hours: 1, outputs: "all" });
let draft = newDraft(); // Spot is the default: usually far cheaper
// A job someone passed on as a link. It only fills in; checking, saving, price and approval stay with the person.
let linked = L.jobFromUrl(location, TYPES, LIMITS);
if (linked && !showcase) { draft = { ...newDraft(), ...linked }; open.set("recipes", true); open.set("form", true); history.replaceState?.(null, "", location.pathname + (preview ? "#preview" : "")); }
// GitHub token for private repositories: only in this variable, so only in this tab's memory. Never in storage,
// never in the page's HTML. Reloading or closing the tab forgets it; the panel uses it once per approval.
let githubToken = "";

/** The token box: a password field, or the note that this tab holds one with a button to forget it. */
function tokenBox(where) {
  if (githubToken) return `<span class="token-held"><span class="lamp" data-on="green"></span>${T.tokenHeld} <button type="button" class="key" data-act="forget-token">${T.tokenForget}</button></span>`;
  return `<span class="rf-row"><input class="token-in" id="token-${where}" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…" aria-label="${esc(T.tokenLabel)}">
    <button type="button" class="key light" data-act="use-token">${T.tokenUse}</button></span>
    <span class="rf-hint">${showcase || preview ? T.tokenDemo : T.tokenHint}</span>`;
}

// Ready-made recipes from the public examples repository: one tap fills the whole form.
const EXAMPLES_REPO = "https://github.com/maxim91136/burstdeck-examples";
const PIP = "apt-get install -y -q python3-pip && pip3 install --break-system-packages -r requirements.txt";
const TEMPLATES = [
  { key: "pi", workdir: "pi", run: "python3 run.py", setup: "", cores: 8, hours: 1 },
  { key: "primes", workdir: "primes", run: "python3 run.py", setup: "", cores: 32, hours: 1 },
  { key: "matrix", workdir: "matrix", run: "python3 run.py", setup: PIP, cores: 8, hours: 1 },
];

/** The smallest catalog server of the chosen kind with at least the chosen number of cores. */
const pickType = (cores, mem) => L.pickType(TYPES, cores, mem);
function serverWords(type) {
  const t = TYPES.find((x) => x.type === type);
  const arm = FAMILY_INFO[type.split(".")[0]]?.arch === "arm64";
  return t ? T.serverSize(t.vcpu, t.memGiB, type) + (arm ? ", ARM" : "") : type;
}

function chips(name, values, current, label) {
  return `<span class="chips" role="radiogroup" aria-label="${esc(label)}">${values.map(([v, text]) =>
    `<button type="button" class="chip" role="radio" aria-checked="${String(v) === String(current)}" data-act="draft" data-field="${name}" data-value="${esc(v)}">${esc(text)}</button>`).join("")}</span>`;
}

/** What a link would run, in full: a long command must not hide its end in a one-line field. */
function linkedFacts(d, cost = "") {
  const t = TYPES.find((x) => x.type === d.type) || pickType(d.cores, d.mem);
  const rows = [[T.linkedCode, d.repo], [T.workdirLabel, d.workdir === "." ? "" : d.workdir], [T.linkedSetup, d.setup], [T.runLabel, d.run], [T.sizeLabel, `${serverWords(t.type)}, ${T.upTo(d.hours)}`], [T.linkedCost, cost]].filter(([, v]) => v);
  return `<dl class="linked-facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v === d.repo ? `<a href="${esc(v)}" target="_blank" rel="noopener noreferrer"><code>${esc(v)}</code></a>` : v === cost ? `<b class="linked-cost">${esc(v)}</b>` : `<code>${esc(v)}</code>`}</dd>`).join("")}</dl>`;
}

/** What it may cost if it runs to its limit, as far as known before the ticket with the exact price. Sample prices do not count. */
function linkedCost(d) {
  const type = d.type || pickType(d.cores, d.mem).type;
  const usd = preview ? 0 : Number(state.board?.ranked?.find((o) => o.type === type)?.usdPerHour) || 0;
  return usd ? T.linkedCostAbout(money(Math.ceil(usd * d.hours * 100)), d.hours) : T.linkedCostLater;
}

/** On burstdeck.dev: the passed-on job, and the way into the visitor's own panel. */
function linkedCard() {
  let mine = "";
  try { mine = localStorage.getItem("burstdeck-panel") || ""; } catch { /* storage may be blocked */ }
  return module("linked", {
    title: T.linkedTitle, count: "", lamp: "amber", cls: "m-linked", defaultOpen: true,
    body: `<h3 class="linked-name">${esc(linked.name || linked.repo.replace(/^https:\/\//, ""))}</h3>${linkedFacts(linked, linkedCost(linked))}<p class="linked-warn">${T.linkedWarn}</p>
      <label class="rf-field" for="own-panel"><span class="rf-label">${T.ownPanel}</span></label>
      <p class="rf-row"><input id="own-panel" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://burstdeck.name.workers.dev" value="${esc(mine)}"> <button type="button" class="key light" data-act="open-linked">${T.openInPanel}</button></p>
      <p class="rf-hint">${T.ownPanelHint} <a href="${L.installUrl(lang)}" target="_blank" rel="noopener">${T.installOwn}</a></p>`,
  });
}

function recipeForm() {
  const d = draft;
  const t = pickType(d.cores, d.mem);
  const key = "form";
  const title = d.id ? T.editTitle(state.recipes.find((r) => r.id === d.id)?.name || d.name) : T.newRecipe;
  const checked = d.commit && d.id && !d.branch ? `<p class="rf-found"><span class="lamp" data-on="green"></span>${esc(T.savedVersion(d.commit.slice(0, 7)))}</p>` : d.commit ? `<p class="rf-found"><span class="lamp" data-on="green"></span>${esc(preview ? T.demoChecked : T.foundVersion(d.branch || "HEAD", d.commit.slice(0, 7)))}</p>` : "";
  return `<details class="recipe-form well" data-key="${key}" ${open.get(key) ? "open" : ""}>
    <summary><span class="rf-plus" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg></span>${esc(title)}</summary>
    <form id="recipe-form" novalidate>
      ${d.linked ? `<div class="linked-note"><p><b>${T.linkedTitle}.</b> ${T.linkedWarn}</p>${linkedFacts(d, linkedCost(d))}</div>` : ""}
      ${d.id || d.linked ? "" : `<div class="rf-field"><span class="rf-label">${T.templatesLabel}</span>
        <span class="chips">${TEMPLATES.map((x) => `<button type="button" class="chip" data-act="template" data-key="${x.key}" aria-pressed="${d.template === x.key}">${esc(T.templates[x.key])}</button>`).join("")}</span>
        <span class="rf-hint">${T.templatesHint}</span></div>`}
      <label class="rf-field"><span class="rf-label">${T.repoLabel}</span>
        <span class="rf-row"><input id="rf-repo" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://github.com/…" value="${esc(d.repo || "")}">
        <button type="button" class="key light" data-act="inspect">${T.checkRepo}</button></span>
        <span class="rf-hint">${d.id ? T.editHint : T.repoHint}</span></label>
      <div class="rf-field rf-private"><label class="rf-check"><input id="rf-private" type="checkbox" data-act="private" ${d.private ? "checked" : ""}> ${T.privateLabel}</label>
        ${d.private ? `<span class="rf-label">${T.tokenLabel}</span>${tokenBox("form")}` : ""}</div>
      ${checked}
      <fieldset class="rf-rest" ${d.commit ? "" : "disabled"}><div class="rf-cols"><div class="rf-col">
        <label class="rf-field"><span class="rf-label">${T.nameLabel}</span><input id="rf-name" maxlength="80" value="${esc(d.name || "")}"></label>
        <label class="rf-field"><span class="rf-label">${T.runLabel}</span><input id="rf-run" spellcheck="false" value="${esc(d.run || "")}" placeholder="python3 main.py"><span class="rf-hint">${T.runHint}</span></label>
        <label class="rf-field"><span class="rf-label">${T.setupLabel}</span><input id="rf-setup" spellcheck="false" value="${esc(d.setup || "")}"><span class="rf-hint">${T.setupHint}</span></label>
        </div><div class="rf-col">
        <div class="rf-field"><span class="rf-label">${T.sizeLabel}</span>
          ${chips("cores", CORE_CHOICES.map((c) => [c, T.coresN(c)]), d.cores, T.sizeLabel)}
          ${chips("mem", FAMILIES.map(([, m]) => [m, T.mem[m]]), d.mem, T.memLabel)}
          <label class="rf-sub"><span class="rf-hint">${T.modelLabel}</span>
            <select id="rf-type"><option value="">${esc(T.modelAuto(t.type))}</option>${FAMILIES_ALL.map((fam) => `<optgroup label="${esc(`${T.family[fam[0]]}, ${FAMILY_INFO[fam].arch === "arm64" ? "ARM" : "x86"} (${fam})`)}">${TYPES.filter((x) => x.type.startsWith(fam + ".")).map((x) => `<option value="${x.type}" ${d.type === x.type ? "selected" : ""}>${esc(`${x.type}: ${serverWords(x.type).split(" (")[0]}`)}</option>`).join("")}</optgroup>`).join("")}</select></label>
          <span class="rf-hint">${esc(T.serverPicked(serverWords(d.type || t.type)))}${d.type && FAMILY_INFO[d.type.split(".")[0]]?.arch === "arm64" ? " " + esc(T.armHint) : ""}</span></div>
        <div class="rf-field"><span class="rf-label">${T.hoursLabel}</span>
          ${chips("hours", HOUR_CHOICES.map((h) => [h, T.hoursN(h)]), d.hours, T.hoursLabel)}
          <span class="rf-hint">${T.hoursHint}</span></div>
        <details class="rf-more" data-key="rf-more" ${isOpen("rf-more")}><summary>${T.advanced}</summary>
          <div class="rf-field"><span class="rf-label">${T.outputsLabel}</span>
            ${chips("outputs", [["all", T.outputsAll], ["custom", T.outputsCustom]], d.outputs, T.outputsLabel)}
            ${d.outputs === "custom" ? `<textarea id="rf-outputs" spellcheck="false" placeholder="results/**">${esc(d.patterns || "")}</textarea>` : ""}</div>
          <label class="rf-field"><span class="rf-label">${T.workdirLabel}</span><input id="rf-workdir" spellcheck="false" value="${esc(d.workdir || ".")}"></label>
          <label class="rf-field"><span class="rf-label">${T.progressLabel}</span><input id="rf-progress" spellcheck="false" value="${esc(d.progressFile || "")}" placeholder="progress.txt"></label>
          <label class="rf-field"><span class="rf-label">${T.diskLabel}</span><input id="rf-disk" type="number" min="${LIMITS.minDiskGiB}" max="${LIMITS.maxDiskGiB}" value="${d.diskGiB || 16}"></label>
        </details>
        <button type="button" class="key light rf-save" data-act="save-recipe">${d.id ? T.editSave : T.saveRecipe}</button>${d.id ? ` <button type="button" class="key" data-act="edit-cancel">${T.editCancel}</button>` : ""}
        ${d.id && !d.private ? `<details class="rf-more rf-share" data-key="rf-share" ${isOpen("rf-share")}><summary>${T.shareTitle}</summary><p class="rf-hint">${T.shareText}</p>
          <p class="rf-row"><button type="button" class="key" data-act="copy" data-text="${esc(L.JOB_LINK + L.jobQuery(d))}">${T.shareLink}</button> <button type="button" class="key" data-act="copy" data-text="${esc(L.jobBadge(L.jobQuery(d)))}">${T.shareBadge}</button></p></details>` : ""}
      </div></div></fieldset>
    </form>
  </details>`;
}

function showForm() {
  open.set("recipes", true); open.set("form", true); render();
  const f = $(".form-wide") || $("#recipe-form");
  f?.scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "start" });
  if (draft.id) $("#rf-name")?.focus({ preventScroll: true });
}

/** Keeps what the person typed across re-renders. */
function readDraft() {
  for (const i of main.querySelectorAll("input.token-in")) if (i.value.trim()) { githubToken = i.value.trim(); i.value = ""; }
  const v = (id) => $(id)?.value;
  if (!$("#recipe-form")) return;
  Object.assign(draft, {
    repo: v("#rf-repo")?.trim(), name: v("#rf-name"), run: v("#rf-run"), setup: v("#rf-setup"),
    workdir: v("#rf-workdir"), progressFile: v("#rf-progress"), diskGiB: Number(v("#rf-disk")) || draft.diskGiB,
    patterns: v("#rf-outputs") ?? draft.patterns,
    private: $("#rf-private") ? $("#rf-private").checked : draft.private,
    type: $("#rf-type") ? v("#rf-type") || "" : draft.type,
  });
}

const recipeFromDraft = () => L.recipeFromDraft(draft, TYPES, state.recipes.map((r) => r.id));

/** Families as headings, every exact model inside: name, size, price per hour and per core, where. */
function board(s) {
  if (!s.board) return `<p class="quiet-empty well">${T.boardEmpty} <button class="key" data-act="board">${T.loadPrices}</button></p>`;
  const byFam = new Map();
  for (const o of s.board.ranked) {
    const fam = o.type.split(".")[0];
    if (!byFam.has(fam)) byFam.set(fam, []);
    byFam.get(fam).push(o);
  }
  const fams = [...byFam.entries()].map(([fam, list]) => [fam, list.sort((a, b) => cores(a.type) - cores(b.type))])
    .sort((a, b) => Math.min(...a[1].map((o) => o.perCoreHourMicro)) - Math.min(...b[1].map((o) => o.perCoreHourMicro)));
  const best = Math.min(...s.board.ranked.map((o) => o.perCoreHourMicro));
  const group = ([fam, list]) => {
    const arm = FAMILY_INFO[fam]?.arch === "arm64";
    const low = Math.min(...list.map((o) => o.perCoreHourMicro));
    const gb = list[0] ? TYPES.find((t) => t.type === list[0].type)?.memGiB / cores(list[0].type) : 0;
    const key = `fam:${fam}`;
    return `<details class="fam-group" data-key="${key}" ${isOpen(key)}>
      <summary><span class="fam-head"><span class="fam">${esc(T.family[fam[0]] || fam)}, ${arm ? "ARM" : "x86"} <code class="code">${esc(fam)}</code></span>
        <span class="where">${esc(T.familySummary(list.length, gb))}</span></span>
        <span class="per${low === best ? " best" : ""}">${T.fromPerCore(microUsd(low))}</span><span class="chev" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg></span></summary>
      <ul class="models">${list.map((o) => {
        const t = TYPES.find((x) => x.type === o.type);
        return `<li><span class="m-name"><code>${esc(o.type)}</code><span class="where">${esc(T.modelLine(t.vcpu, t.memGiB, place(o.region)))}</span>
            ${o.elsewhere ? `<span class="elsewhere">${esc(T.elsewhere(place(o.elsewhere.region), usd4(o.elsewhere.usdPerHour)))}</span>` : ""}</span>
          <span class="m-price"><strong>${usd4(o.usdPerHour)}</strong><span class="where">${T.perHour}</span></span>
          <button class="key" data-act="use-type" data-type="${esc(o.type)}" aria-label="${esc(T.useTypeLabel(o.type))}">${T.useType}</button></li>`;
      }).join("")}</ul></details>`;
  };
  return `<div class="board well">${fams.map(group).join("")}</div>
  <p class="note">${esc(T.boardNote(dayTime(s.board.at)))}</p>
  <details class="rp-more board-key" data-key="board-key" ${isOpen("board-key")}><summary>${T.namesTitle}</summary>${T.namesText.map((t) => `<p class="rp-note">${esc(t)}</p>`).join("")}</details>`;
}
const cores = (type) => TYPES.find((t) => t.type === type)?.vcpu || 0;
const usd4 = (usd) => new Intl.NumberFormat(lang, { style: "currency", currency: "USD", minimumFractionDigits: 4 }).format(Number(usd));

/** Servers in the account that Burstdeck did not start. Only shown: nothing here can start or stop them. */
function othersCard(o) {
  const usd2 = (v) => new Intl.NumberFormat(lang, { style: "currency", currency: "USD" }).format(v);
  const parts = [`<p class="rp-note">${esc(showcase ? T.othersReadOnlySample : T.othersReadOnly)}</p>`];
  if (o.problem === "not-set-up") return parts.concat(`<p class="rp-note">${esc(T.othersSetUp)}</p>`).join("");
  if (o.problem) parts.push(`<p class="lab-warn">${esc(T.othersFailed(o.problem))}</p>`);
  if (!o.servers) return parts.join("");
  if (!o.servers.length) parts.push(`<p class="quiet-empty well">${T.othersNone}</p>`);
  else parts.push(`<ul class="rows well">${o.servers.map((x) => `<li><p class="name"><span class="lamp" data-on="${x.state === "running" ? "green" : "amber"}" aria-hidden="true"></span>${esc(x.name || x.type || "?")}</p>
      <p class="meta">${esc([x.name ? x.type : null, T.marketName[x.market], place(x.region), x.minutes !== null ? T.othersSince(hm(x.minutes)) : null,
        x.state !== "running" ? T.othersState[x.state] || x.state : null, x.usdPerHour ? `${usd4(x.usdPerHour)} ${T.perHour}` : T.othersNoPrice].filter(Boolean).join(" · "))}</p>
      <span class="right">${x.costUsd !== null ? T.labAbout(usd2(x.costUsd)) : ""}</span></li>`).join("")}</ul>`);
  parts.push(`<p class="note">${esc(o.at ? T.othersAt(dayTime(o.at)) : "")} ${esc(T.othersEstimate)}</p>`);
  return parts.join("");
}

// A button that asks once more before it deletes: the first tap turns it red and says "Really?", the second does it.
// Falls back after 6 s. No browser dialog.
let sure = "";
let sureTimer = 0;
const sureBtn = (act, id, label, ask) => {
  const on = sure === `${act}:${id}`;
  return `<button class="key quiet${on ? " sure" : ""}" data-act="${act}" data-id="${esc(id)}" ${on ? 'aria-live="polite"' : ""}>${on ? ask : label}</button>`;
};

/** A finished run on one slip: what was promised before, what came of it. Real numbers of the run, nothing estimated twice. */
function receipt(r) {
  const key = `receipt:${r.id}`;
  const seconds = Math.max(0, Math.round((Date.parse(r.endedAt) - Date.parse(r.launchedAt)) / 1000));
  const b = r.browser; // the demo: computed right here
  const lines = [
    [T.rcJob, r.recipeName],
    b ? [T.rcWhere, T.rcBrowser(b.cores)] : [T.rcServer, machine(r)],
    !b && r.region && [T.rcPlace, place(r.region)],
    !b && r.commit && [T.rcCode, r.commit.slice(0, 7)],
    [T.rcStart, dayTime(r.launchedAt)], [T.rcEnd, dayTime(r.endedAt)], [T.rcTime, T.dur(b ? Math.round(b.seconds) : seconds)],
    b && [T.rcPoints, bigNumber(b.points)], b && [T.rcResult, `π ≈ ${new Intl.NumberFormat(lang, { minimumFractionDigits: 6, maximumFractionDigits: 6 }).format(b.pi_estimate)}`],
    !b && [T.rcEndState, stateLabel(r.state)],
    r.maxCents !== undefined && [T.rcMax, money(r.maxCents)],
    r.spentCentsUpTo !== undefined && [b ? T.rcCostSample : T.rcCost, T.upToCost(money(r.spentCentsUpTo)), "sum"],
    r.maxCents !== undefined && r.spentCentsUpTo !== undefined && r.maxCents > r.spentCentsUpTo && [T.rcLeft, T.rcAtLeast(money(r.maxCents - r.spentCentsUpTo))],
  ].filter(Boolean);
  const end = b ? T.rcNoServer : T.rcGone, note = b ? T.rcNoteDemo : T.rcNote;
  const text = [`Burstdeck, ${T.receiptTitle}`, ...lines.map(([k, v]) => `${k}: ${v}`), end, note].join("\n");
  return `<details class="receipt" data-key="${key}" ${isOpen(key)}><summary>${T.receipt}</summary>
    <div class="slip"><p class="slip-title">${T.receiptTitle}${b ? "" : sampleTag(r)}</p>
      <dl>${lines.map(([k, v, c]) => `<div${c ? ` class="${c}"` : ""}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
      <p class="slip-end">${esc(end)}</p><p class="slip-note">${esc(note)}</p>
      <button class="key" data-act="copy" data-text="${esc(text)}">${T.receiptCopy}</button></div></details>`;
}

function history(runs) {
  if (!runs.length) return `<p class="quiet-empty well">${T.noPast}</p>`;
  const row = (r) => `<li><p class="name">${esc(r.recipeName)}${sampleTag(r)}</p><p class="meta">${esc(stateLabel(r.state))}, ${dayTime(r.endedAt || r.requestedAt)}${r.error && !QUOTA_CODES.includes(r.errorCode) ? `. ${failText(r)}` : ""}${!r.error && r.detail && r.state !== "done" ? `. ${esc(sentenceCase(say(r.detail)))}` : ""}</p>${QUOTA_CODES.includes(r.errorCode) ? `<p class="meta fail-why">${failText(r, { long: true })}</p>` : ""}
      <span class="right">${r.spentCentsUpTo !== undefined ? T.upToCost(money(r.spentCentsUpTo)) : money(0)}</span>
      <span class="dl">${r.launchedAt ? `<button class="key" data-act="result" data-id="${r.id}" data-file="results">${T.resultBtn}</button><button class="key" data-act="result" data-id="${r.id}" data-file="log">${T.logBtn}</button>` : ""}${sureBtn("remove-run", r.id, T.removeRun, r.launchedAt ? T.removeRunSureResults : T.removeRunSure)}</span>${r.launchedAt && r.endedAt ? receipt(r) : ""}</li>`;
  // At a glance the newest three runs that really ran (with results); rejections and the rest wait behind one tap.
  const { first, rest } = L.pastAtAGlance(runs);
  const unstarted = runs.filter((r) => !r.launchedAt).length; // rejected, expired, failed to start: nothing to keep
  const clear = unstarted > 1 ? `<p class="rp-clear">${sureBtn("clear-runs", "all", T.clearUnstarted(unstarted), T.clearUnstartedSure(unstarted))}</p>` : "";
  return `<ul class="rows well">${first.map(row).join("")}</ul>${rest.length ? `<details class="rp-more" data-key="past-more" ${isOpen("past-more")}><summary>${T.olderRuns(rest.length)}</summary><ul class="rows well">${rest.map(row).join("")}</ul></details>` : ""}${runs.some((r) => r.launchedAt) ? `<p class="note">${T.keepNote}</p>` : ""}${clear}`;
}

function how(openIt) {
  const sections = (GUIDE[lang] || GUIDE.en).map((g, i) => {
    const key = `guide:${i}`;
    return `<details class="guide-part" data-key="${key}" ${open.get(key) ? "open" : ""}><summary><span>${esc(g.h)}</span><svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg></summary>${g.p.map((p) => `<p>${esc(p)}</p>`).join("")}</details>`;
  }).join("");
  return module("how", {
    title: T.howItWorks, cls: "m-how", defaultOpen: openIt, count: T.guideCount,
    body: `<ol class="how well">${T.how.map((l) => `<li>${esc(l)}</li>`).join("")}</ol><div class="guide">${sections}</div>`,
  });
}

/** For newcomers: from no GitHub account to a downloaded result, in five steps with a picture each. */
const STARTER_SIGNUP = "https://github.com/signup";
const AWS_SIGNUP = "https://aws.amazon.com/resources/create-account/";
const GUIDE_PICTURES = true;
function start(connected) {
  const link = (href, label) => `<a class="key start-link" href="${href}" target="_blank" rel="noopener">${esc(label)}</a>`;
  const extra = [connected ? `<span class="start-done">${esc(T.startAwsDone)}</span>` : link(AWS_SIGNUP, T.startOpenAws), link(STARTER_SIGNUP, T.startOpenGithub), link(EXAMPLES_REPO, T.startOpenTemplate), "",
    connected ? `<button class="key start-link" data-act="start-form">${T.startAddNow}</button>` : "", ""];
  return module("start", {
    title: T.startTitle, count: T.startCount, cls: "m-start", defaultOpen: !connected,
    body: `<p class="start-intro">${byLine(T.startIntro)}</p>
      <ol class="start-steps${GUIDE_PICTURES ? "" : " no-pics"}">${T.startSteps.map((st, i) => `<li>
        ${GUIDE_PICTURES ? `<img src="guide/step${i + 1}.jpg" alt="" width="160" height="120" loading="lazy" decoding="async">` : ""}
        <div><h3>${esc(st.h)}</h3><p>${byLine(st.p)}</p>${extra[i] ? `<p class="start-links">${extra[i]}</p>` : ""}</div></li>`).join("")}</ol>
      <p class="rp-note">${esc(T.startTry)}</p>`,
  });
}

// Pictures for the seven showcase steps: GitHub, Cloudflare, AWS, copy the panel, login values, connect AWS, first job.
const INSTALL_PICTURES = ["step2", "cloudflare", "step1", "step3", "step4", "step5", "step6"];
/** One sentence per line: easier to read on a phone than one block. */
const byLine = (text) => L.sentences(text).map((s) => `<span class="sentence">${esc(s)}</span>`).join(" ");

/** On the showcase: the demo in four steps, so a visitor sees the price, the approval and the run in a minute. */
function tourCard() {
  return module("tour", {
    title: T.tourTitle, count: T.tourCount, lamp: "amber", cls: "m-start m-tour", defaultOpen: true,
    body: `<p class="start-intro">${byLine(T.tourIntro)}</p>
      <ol class="tour-steps">${T.tourSteps.map((st) => `<li><h3>${esc(st.h)}</h3><p>${esc(st.p)}</p></li>`).join("")}</ol>`,
  });
}

/** On the showcase: how someone gets their own Burstdeck, short, with the links; the full guide is INSTALL.md. */
function installCard() {
  const link = (href, label) => `<a class="key start-link" href="${href}" target="_blank" rel="noopener">${esc(label)}</a>`;
  const extra = [link(STARTER_SIGNUP, T.installGithub), link("https://dash.cloudflare.com/sign-up", T.installCloudflare), `${link(AWS_SIGNUP, T.startOpenAws)} ${link("https://aws.amazon.com/free/", T.installCredits)}`,
    link(L.DEPLOY_URL, T.installDeploy), link("https://one.dash.cloudflare.com/", T.installZeroTrust), "", link(EXAMPLES_REPO, T.startOpenTemplate)];
  return module("install", {
    title: T.installTitle, count: T.installCount, lamp: "green", cls: "m-start m-install", defaultOpen: wide.matches,
    body: `<p class="start-intro">${byLine(T.installIntro)}</p>
      <p class="start-time">${byLine(T.installTime)}</p>
      <ol class="start-steps">${T.installSteps.map((st, i) => `<li>
        <img src="guide/${INSTALL_PICTURES[i]}.jpg" alt="" width="160" height="120" loading="lazy" decoding="async">
        <div><h3>${esc(st.h)}</h3><p>${byLine(st.p)}</p>${st.list ? `<ol class="substeps">${st.list.map((x) => `<li>${byLine(x)}</li>`).join("")}</ol>` : ""}${extra[i] ? `<p class="start-links">${extra[i]}</p>` : ""}</div></li>`).join("")}</ol>
      <p>${link(L.installUrl(lang), T.installFull)}</p>`,
  });
}

function setup() {
  const panel = state?.panelUrl || location.origin;
  const dl = `<a href="burstdeck.json" download>${T.downloadTemplate}</a>`;
  const cf = `<a href="https://console.aws.amazon.com/cloudformation/home#/stacks/create" target="_blank" rel="noopener">${T.openCf}</a>`;
  return `<div class="module m-strip"><div class="strip"><span class="region">${T.labNotConnected}</span><span class="strip-controls">${skinSwitch()}${langSwitch()}</span></div></div>` + module("setup", {
    title: T.connect, lamp: "red", count: T.threeSteps, cls: "m-setup", defaultOpen: true,
    body: `<ol class="steps well">
      <li><h3>${T.step1}</h3><p>${T.step1Text(dl, cf)}</p>
        <div class="field"><code>${esc(panel)}</code><button class="key" data-act="copy" data-text="${esc(panel)}">${T.copy}</button></div>
        <p class="hint">${T.step1After}</p></li>
      <li><h3>${T.step2}</h3><p>${T.step2Text}</p>
        <textarea id="connection" placeholder="region=…;start=…;control=…" spellcheck="false" autocomplete="off"></textarea>
        <button class="key light" data-act="connect">${T.connectBtn}</button></li>
      <li><h3>${T.step3}</h3><p>${T.step3Text}</p>
        <button class="key" data-act="check">${T.runCheck}</button><ul class="checks" id="checks"></ul></li>
    </ol>`,
  });
}

// ---------- the cover and the red button ----------
/**
 * Two columns, one closed outline: in each column the lowest open card grows to the height of the other column,
 * so opening or folding anything never leaves a hole and never moves a card into the other column.
 */
function fillColumns() {
  for (const col of main.querySelectorAll(".col")) {
    const cards = [...col.querySelectorAll(":scope > details.module")];
    cards.forEach((c) => c.classList.remove("fill"));
    if (!wide.matches) continue;
    (cards.filter((c) => c.open).at(-1) || cards.at(-1))?.classList.add("fill");
  }
}

document.addEventListener("click", (e) => {
  const x = e.target.closest?.('[data-act="close-pop"]');
  for (const d of document.querySelectorAll("details.acct-why[open]")) if (x || !d.contains(e.target)) d.open = false;
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") for (const d of document.querySelectorAll("details.acct-why[open]")) d.open = false; });

function wire() {
  for (const d of main.querySelectorAll("details[data-key]")) d.addEventListener("toggle", () => {
    if (open.get(d.dataset.key) === d.open) return;
    open.set(d.dataset.key, d.open);
    if (d.classList.contains("module")) fillColumns();
    if (d.dataset.key === "form" && wide.matches) { readDraft(); render(); } // the wide form lives outside the columns
  });
  fillColumns();
  for (const [id, c] of computing) { c.view.label(); document.getElementById(`pi-${id}`)?.replaceChildren(c.view.el); }
  for (const btn of main.querySelectorAll(".redbutton")) {
    const housing = btn.closest(".housing");
    const label = housing.parentElement.querySelector(".arm-label");
    let start = 0, frame = 0;
    const set = (v) => housing.style.setProperty("--held", v);
    const release = () => { cancelAnimationFrame(frame); start = 0; delete housing.dataset.pressed; if (btn.dataset.done === undefined) set(0); };
    const tick = (t) => {
      if (!start) return;
      const p = Math.min(1, (t - start) / HOLD_MS);
      set(p);
      if (p < 1) { frame = requestAnimationFrame(tick); return; }
      btn.dataset.done = ""; housing.dataset.done = ""; label.textContent = T.approvedStarting;
      if (navigator.vibrate) navigator.vibrate([30, 60, 90]);
      approve(btn.dataset.id);
    };
    const press = (e) => {
      if (btn.disabled || btn.dataset.done !== undefined || start || housing.dataset.armed === undefined) return;
      e.preventDefault(); housing.dataset.pressed = "";
      if (navigator.vibrate) navigator.vibrate(12);
      start = performance.now(); frame = requestAnimationFrame(tick);
    };
    btn.addEventListener("pointerdown", press);
    // Keyboard: hold Space like the mouse, or press Enter to confirm in words.
    btn.addEventListener("keydown", (e) => {
      if (e.repeat) return;
      if (e.key === " ") press(e);
      else if (e.key === "Enter" && housing.dataset.armed !== undefined && btn.dataset.done === undefined) { e.preventDefault(); confirmInWords(btn, housing, label); }
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel", "keyup", "blur"]) btn.addEventListener(ev, release);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      // Screen readers activate with a plain click and cannot hold. They get the same decision as a
      // second, explicit step in words instead of the hold.
      if (e.detail === 0 && housing.dataset.armed !== undefined && btn.dataset.done === undefined) confirmInWords(btn, housing, label);
    });
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  }
}

function confirmInWords(btn, housing, label) {
  const ticketEl = housing.closest(".ticket");
  if (ticketEl.querySelector(".confirm")) return;
  const run = state.runs.find((r) => r.id === btn.dataset.id);
  clearTimeout(housing.timer);
  const box = document.createElement("div");
  box.className = "confirm";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", T.confirmTitle);
  box.innerHTML = `<p>${esc(T.confirmText(money(run.maxCents), run.hours))}</p>
    <button class="key light" data-confirm="yes">${T.confirmYes}</button> <button class="key" data-confirm="no">${T.confirmNo}</button>`;
  ticketEl.querySelector(".ticket-grid").after(box);
  box.querySelector("[data-confirm=yes]").focus();
  box.addEventListener("click", (e) => {
    const c = e.target.closest("[data-confirm]");
    if (!c) return;
    box.remove();
    if (c.dataset.confirm === "yes") { btn.dataset.done = ""; housing.dataset.done = ""; label.textContent = T.approvedStarting; approve(btn.dataset.id); }
    else { delete housing.dataset.armed; label.textContent = T.liftToApprove; btn.tabIndex = -1; btn.setAttribute("aria-hidden", "true"); housing.querySelector(".cover").focus(); }
  });
}

function arm(cover) {
  const housing = cover.closest(".housing");
  const label = housing.parentElement.querySelector(".arm-label");
  const button = housing.querySelector(".redbutton");
  housing.dataset.armed = "";
  button.tabIndex = 0; button.removeAttribute("aria-hidden");
  label.textContent = T.holdButton;
  if (navigator.vibrate) navigator.vibrate(8);
  button.focus({ preventScroll: true });
  clearTimeout(housing.timer);
  housing.timer = setTimeout(() => { // the cover falls shut again if nothing happens
    if (button.dataset.done !== undefined) return;
    delete housing.dataset.armed; label.textContent = T.liftToApprove;
    button.tabIndex = -1; button.setAttribute("aria-hidden", "true");
  }, ARM_MS);
}

async function approve(id) {
  const run = state.runs.find((r) => r.id === id);
  try {
    const r = await api(`runs/${id}/approve`, { terms: run.terms, ...(run.recipe?.private ? { githubToken } : {}) });
    if (r.state === "launch_failed") { await refresh(); toast(new DOMParser().parseFromString(failText(r), "text/html").body.textContent, "fault"); } else toast(preview ? (compute(run) ? T.demoComputes : T.demoApproved) : T.approved);
  } catch (e) {
    if (e.data?.needsToken) githubToken = "";
    toast(e.data?.needsToken ? T.tokenNeeded : e.message, "fault");
  }
  for (const h of main.querySelectorAll(".housing[data-armed]")) delete h.dataset.armed;
  await refresh();
  if (computing.has(id)) document.getElementById(`pi-${id}`)?.closest(".run").scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "center" });
}

// ---------- the demo computes for real: the visitor's browser instead of a server ----------
const COMPUTE_S = 12, BOOT_MS = 2500, MAX_WORKERS = 8;
const bigNumber = (n) => new Intl.NumberFormat(lang, { notation: "compact", compactDisplay: "short", maximumSignificantDigits: 3 }).format(n);

/** Shows the approved run at once, "boots" for a moment, then lets every core of this device estimate π. */
function compute(run) {
  if (typeof Worker === "undefined") return false;
  const recipe = state.recipes.find((r) => r.id === run.recipeId);
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const view = new PiView({ words: () => T, seg: sevenSeg, big: bigNumber, theme: () => [css("--pi-in"), css("--pi-out")] });
  const c = { view, instead: !(run.recipeId === "estimate-pi" || recipe?.workdir === "pi"), pi: null, timer: 0 };
  computing.set(run.id, c);
  open.set("run", true); open.set(`run:${run.id}`, true);
  c.timer = setTimeout(() => {
    demo.report(run.id, { state: "running" });
    c.pi = new PiRun({
      cores: Math.min(MAX_WORKERS, Math.max(1, navigator.hardwareConcurrency || 2)), seconds: COMPUTE_S,
      makeWorker: () => new Worker("pi-worker.js", { type: "module" }),
      onChange: (pi, dots) => view.report(pi, dots),
      onDone: () => computed(run.id, c),
      onError: () => { computing.delete(run.id); demo.handle(`runs/${run.id}/stop`); toast(T.demoFailed, "fault"); refresh(); },
    });
    view.start(c.pi);
    refresh();
  }, BOOT_MS);
  return true;
}

/** The end: the run moves to the past runs with its receipt open, the result is a real file. */
async function computed(id, c, stopped = false) {
  computing.delete(id);
  demo.report(id, { state: stopped ? "stopped" : "done", browser: c.pi.result() });
  open.set("past", true); open.set(`receipt:${id}`, true);
  await refresh();
  toast(T.demoDone(rightDigits(c.pi.pi)));
  main.querySelector(`[data-key="receipt:${CSS.escape(id)}"]`)?.closest("li").scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "center" });
}

/** Stops the demo's computation. With points on the table there is a result, like in the panel. */
function stopComputing(id) {
  const c = computing.get(id);
  if (!c) return false;
  clearTimeout(c.timer);
  if (!c.pi?.points) { c.pi?.close(); computing.delete(id); return false; }
  c.pi.close(); computed(id, c, true);
  return true;
}

function saveFile(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- other actions ----------
main.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  if (b.dataset.act === "open-linked") {
    const panel = L.panelOrigin($("#own-panel").value);
    if (!panel) { toast(T.ownPanelWrong, "fault"); $("#own-panel").focus(); return; }
    try { localStorage.setItem("burstdeck-panel", panel); } catch { /* storage may be blocked */ }
    location.href = `${panel}/?job=${encodeURIComponent(L.jobQuery(linked))}`;
    return;
  }
  if (b.dataset.act === "arm") { e.preventDefault(); arm(b); return; }
  if (b.dataset.act === "private") { readDraft(); render(); $("#rf-private")?.focus({ preventScroll: true }); return; }
  if (b.dataset.act === "use-token") {
    const field = b.parentElement.querySelector("input.token-in");
    if (!field.value.trim()) { toast(T.tokenEmpty, "fault"); field.focus(); return; }
    readDraft(); render(); toast(T.tokenTaken); return;
  }
  if (b.dataset.act === "rm-input") {
    const id = b.dataset.id, name = b.dataset.name;
    b.disabled = true;
    try {
      if (preview) await api(`runs/${id}/inputs`, { name, remove: true });
      else {
        const r = await fetch(`/api/runs/${id}/inputs/${encodeURIComponent(name)}`, { method: "DELETE", headers: { "x-burstdeck": "1" } });
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error ? say(d.error) : T.panelAnswered(r.status)); }
      }
      uploads.delete(id);
      toast(T.inputsRemoved(name));
    } catch (e) { toast(e.message, "fault"); }
    await refresh();
    return;
  }
  if (b.dataset.act === "budget-hold") return; // handled by holdToConfirm
  if (b.dataset.act === "budget-cancel") { budgetRaise = null; render(); return; }
  if (b.dataset.act === "budget-read") { b.disabled = true; try { await api("budget", {}); } catch (err) { toast(err.message, "fault"); } await refresh(); return; }
  if (b.dataset.act === "budget-save") { b.disabled = true; await budgetSend(false); return; }
  if (b.dataset.act === "budget-create") {
    b.disabled = true;
    try { await api("budget/create", { usd: Number($("#bd-usd").value), email: $("#bd-mail").value.trim() }); toast(T.budgetCreated); }
    catch (err) { toast(err.message, "fault"); }
    await refresh();
    return;
  }
  if (b.dataset.act === "forget-token") { githubToken = ""; render(); toast(T.tokenForgotten); main.querySelector("input.token-in")?.focus({ preventScroll: true }); return; }
  if (b.dataset.act === "lang") { lang = b.dataset.lang; T = texts(lang); saveLang(lang); render(); return; }
  if (b.dataset.act === "skin") {
    skin = b.dataset.skin; document.documentElement.dataset.skin = skin;
    try { localStorage.setItem("burstdeck-skin", skin); } catch { /* storage may be blocked */ }
    render(); loadFilm(); switchSound(); main.querySelector(`[data-act=skin][data-skin=${skin}]`)?.focus(); toast(T.skins[skin]); return;
  }
  if (b.dataset.act === "draft") {
    readDraft();
    const v = b.dataset.value;
    draft[b.dataset.field] = /^\d+$/.test(v) ? Number(v) : v;
    if (b.dataset.field === "cores" || b.dataset.field === "mem") draft.type = "";
    render(); main.querySelector(`[data-act=draft][data-field=${b.dataset.field}][data-value="${v}"]`)?.focus(); return;
  }
  const id = b.dataset.id;
  if (["delete-job", "remove-run", "clear-runs", "stop"].includes(b.dataset.act)) {
    const key = `${b.dataset.act}:${id}`;
    clearTimeout(sureTimer);
    if (sure !== key) { // first tap: ask
      sure = key; render();
      main.querySelector(`[data-act="${b.dataset.act}"][data-id="${id}"]`)?.focus({ preventScroll: true });
      sureTimer = setTimeout(() => { sure = ""; render(); }, 6000);
      return;
    }
    sure = "";
  }
  b.disabled = true;
  try {
    switch (b.dataset.act) {
      case "delete-job": await api(`recipes/${id}/delete`, {}); toast(preview ? T.demoJobDeleted : T.jobDeleted); break;
      case "remove-run": await api(`runs/${id}/remove`, {}); toast(T.runRemoved); break;
      case "clear-runs": { const r = await api("runs/clear", {}); toast(T.runsCleared(r.removed ?? 0)); break; }
      // Every request starts on Spot; one tap on the ticket switches to normal.
      case "request": {
        let r;
        try { r = await api("runs", { recipeId: id, market: "spot" }); } catch (err) { showTicket = err.runId || err.data?.runId || null; throw err; }
        open.set("wait", true); showTicket = r?.id || null; toast(preview ? T.demoPriceReady : T.priceReady); break;
      }
      case "reject": await api(`runs/${id}/reject`, {}); toast(preview ? T.demoRejected : T.rejected); break;
      case "requote": await api(`runs/${id}/requote`, {}); break;
      case "region": await api(`runs/${id}/requote`, { region: b.dataset.region }); break;
      case "market": {
        // Both prices are already known: the switch flips at once, the panel confirms in the background.
        const r = state.runs.find((x) => x.id === id);
        if (r?.alt && r.alt.market === b.dataset.market) {
          const was = { market: r.market, maxCents: r.maxCents, asOf: r.quote?.asOf };
          Object.assign(r, { market: r.alt.market, maxCents: r.alt.maxCents, alt: was, syncing: true });
          render();
        }
        await api(`runs/${id}/requote`, { market: b.dataset.market });
        break;
      }
      case "toggle-form": {
        readDraft();
        open.set("form", !open.get("form")); render();
        if (open.get("form")) document.querySelector(".form-wide")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
        b.disabled = false;
        return;
      }
      case "start-form": {
        showForm();
        b.disabled = false;
        return;
      }
      case "use-type": {
        readDraft();
        draft.type = b.dataset.type;
        open.set("recipes", true); open.set("form", true); render();
        toast(T.typeChosen(b.dataset.type));
        b.disabled = false;
        return;
      }
      case "stop": if (stopComputing(id)) return; await api(`runs/${id}/stop`, {}); toast(T.stopping); break;
      case "board": await api("board", {}); break;
      case "spend": await api("spend", {}); break;
      case "copy": await navigator.clipboard.writeText(b.dataset.text); toast(T.copied); b.disabled = false; return;
      case "connect": await api("connect", { connection: $("#connection").value }); toast(T.connected); break;
      case "template": {
        const x = TEMPLATES.find((t) => t.key === b.dataset.key);
        const r = await api("inspect", { repo: EXAMPLES_REPO });
        draft = { ...draft, template: x.key, repo: r.repo, codeOf: r.repo, commit: r.commit, branch: r.branch, name: T.templates[x.key], run: x.run, setup: x.setup,
          workdir: x.workdir, progressFile: "progress.txt", cores: x.cores, hours: x.hours, outputs: "all" };
        open.set("form", true); render();
        toast(T.templateReady);
        return;
      }
      case "inspect": {
        readDraft();
        if (draft.private && !githubToken) { toast(T.tokenNeeded, "fault"); b.disabled = false; main.querySelector("input.token-in")?.focus(); return; }
        const r = await api("inspect", { repo: draft.repo, ...(draft.private ? { private: true, githubToken } : {}) });
        Object.assign(draft, { repo: r.repo, codeOf: r.repo, commit: r.commit, branch: r.branch, name: draft.name || r.name, run: draft.run || r.run, setup: draft.setup || r.setup });
        open.set("form", true); render();
        toast(preview ? T.demoChecked : r.run ? T.repoReady : T.repoReadyNoRun);
        if (!r.run) $("#rf-run")?.focus({ preventScroll: true });
        return;
      }
      case "edit-job": {
        const r = state.recipes.find((x) => x.id === id);
        // Sample jobs in the demo carry no code of their own; they show the example repository.
        draft = L.draftFromRecipe({ repo: EXAMPLES_REPO, run: r.sample ? "python3 run.py" : "", ...r }, TYPES);
        draft.codeOf = draft.repo;
        showForm();
        b.disabled = false;
        return;
      }
      case "edit-cancel": draft = newDraft(); open.set("form", false); render(); main.querySelector(".recipe-form-stub, .recipe-form > summary")?.focus({ preventScroll: true }); return;
      case "save-recipe": {
        readDraft();
        // A new address with the old version would only fail on the server: the code is checked first.
        if (draft.codeOf && draft.codeOf !== draft.repo) { toast(T.checkFirst, "fault"); b.disabled = false; $("#rf-repo")?.focus(); return; }
        if (!draft.run?.trim()) { toast(T.runMissing, "fault"); b.disabled = false; $("#rf-run")?.focus(); return; }
        await api("recipes", recipeFromDraft());
        document.activeElement?.blur?.(); // done typing: otherwise the refresh below would spare the form and the job would show up late
        const edited = Boolean(draft.id);
        draft = newDraft();
        open.set("form", false); open.set("recipes", true);
        toast(edited ? T.editSaved : T.recipeSaved);
        break;
      }
      case "result": {
        const mine = state.runs.find((r) => r.id === id)?.browser;
        if (mine) {
          if (b.dataset.file === "log") saveFile("job.log", `${JSON.stringify(mine)}\n`); else saveFile("pi.json", `${JSON.stringify(mine, null, 2)}\n`);
          b.disabled = false;
          return;
        }
        const r = await api(`runs/${id}/result`, { file: b.dataset.file });
        if (r.url) window.open(r.url, "_blank", "noopener"); else toast(T.notInPreview);
        b.disabled = false;
        return;
      }
      case "check": {
        const r = await api("check", {});
        const label = (id) => { const [k, r] = id.split(":"); return `${T.checks[k] || k}${r ? ` ${place(r)}` : ""}`; };
        $("#checks").innerHTML = r.checks.map((c) => `<li><span class="lamp" data-on="${c.ok === "warn" ? "amber" : c.ok ? "green" : "red"}"></span><span>${esc(label(c.id))}: ${esc(say(c.detail))}</span></li>`).join("");
        b.disabled = false;
        return;
      }
    }
    await refresh();
  } catch (err) {
    toast(err.message, "fault");
    b.disabled = false;
    if (b.dataset.act === "market" || showTicket) await refresh(); // undo the early flip, or show the ticket that already waits
  }
});

// The panel lost its connection (no network, or the login ran out): keep the last state on the page and say how
// old it is. Reloading stays a tap, because it would drop files picked for a run that waits for its approval.
const conn = document.createElement("div");
conn.className = "conn-lost"; conn.hidden = true; conn.setAttribute("role", "status");
conn.addEventListener("click", (e) => { if (e.target.closest("button")) location.reload(); });
main.before(conn);
function connection(ok) {
  if (!ok && conn.hidden) conn.innerHTML = `<span>${esc(T.connLost(time(state.now)))}</span><button class="key">${T.reload}</button>`;
  conn.hidden = ok;
}

async function refresh() {
  // Do not redraw under a finger that is lifting the cover or holding the button, or while typing a recipe.
  if (main.querySelector(".housing[data-armed]")) return;
  if (document.activeElement?.closest?.("#recipe-form, .budget-form, .m-linked") || document.activeElement?.classList?.contains("token-in")) return;
  readDraft();
  let next;
  try { next = await api("state"); } catch (e) {
    if (state) connection(false); else main.innerHTML = `<p class="quiet-empty well">${esc(e.message)}</p>`;
    return;
  }
  connection(true);
  liveLost.clear();
  try {
    state = next;
    render();
    if (showTicket) { // the ticket that "Get the price" just made, or the one already waiting
      const t = main.querySelector(`.ticket[data-id="${CSS.escape(showTicket)}"]`) || main.querySelector(`[data-id="${CSS.escape(showTicket)}"]`);
      t?.scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "center" });
      showTicket = null;
    }
    if (linked && !linked.seen) { linked.seen = true; main.querySelector(".m-linked, .linked-note")?.scrollIntoView({ block: "center" }); }
    freshen();
  } catch (e) {
    main.innerHTML = `<p class="quiet-empty well">${esc(e.message)}</p>`;
  }
}

// From the accounts row: open one part of "How it works" and bring it into view.
$("#accounts").addEventListener("click", (e) => {
  const b = e.target.closest("[data-act=open-guide]");
  if (!b) return;
  open.set("how", true); open.set(`guide:${b.dataset.part}`, true); render();
  document.querySelector(`[data-key="guide:${b.dataset.part}"]`)?.scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "center" });
});

// Month cost and the price board are only fetched when asked. Once known, the free price board renews itself
// every hour; the month cost never does (each request costs 0.01 $ at AWS), only a tap asks again.
const freshened = new Set();
async function freshen() {
  const due = L.staleWork(state, Date.now(), freshened);
  for (const { key, path } of due) {
    freshened.add(key);
    try { await api(path, {}); } catch { /* shown as before (a waiting ticket keeps its "get a fresh price" button); the next visit tries again */ }
  }
  if (due.length) { state = await api("state"); render(); }
}

// ---------- the film behind the glass (one per style) ----------
// Two copies of the same clip take turns: shortly before one ends, the other starts from the beginning and
// fades in. Browsers stall for a moment when a single video loops; with two there is no visible seam.
const films = [...document.querySelectorAll(".lab-film")];
const FADE_S = 0.6;
let filmRun = 0; // bumps on every style change, so an old loop stops itself
let active = films[0];
function loadFilm() {
  if (films.length !== 2) return;
  const run = ++filmRun;
  const [a, b] = films;
  $("#window").classList.remove("has-film");
  let ready = 0;
  for (const v of films) {
    v.pause(); v.hidden = true;
    v.oncanplaythrough = () => {
      v.oncanplaythrough = null;
      if (run !== filmRun || ++ready < 2) return;
      $("#window").classList.add("has-film");
      a.hidden = false; b.hidden = false; a.style.opacity = "1"; b.style.opacity = "0";
      $("#sound").hidden = false;
      active = a;
      if (!calm.matches) a.play().catch(() => {});
      requestAnimationFrame(watch);
    };
    v.onerror = () => { v.hidden = true; $("#window").classList.remove("has-film"); };
    v.poster = `lab/${skin}.jpg`;
    v.src = `lab/${skin}.mp4`;
    v.load();
  }
  const watch = () => {
    if (run !== filmRun) return;
    if (!active.paused && active.duration && active.duration - active.currentTime < FADE_S) {
      const next = active === a ? b : a, prev = active;
      next.currentTime = 0;
      next.play().then(() => { next.style.opacity = "1"; prev.style.opacity = "0"; setTimeout(() => prev.pause(), FADE_S * 1000 + 50); }).catch(() => {});
      active = next;
    }
    requestAnimationFrame(watch);
  };
}
calm.addEventListener("change", () => (calm.matches ? active.pause() : active.play().catch(() => {})));
loadFilm();

// ---------- the sound: off until switched on, gapless through Web Audio ----------
const soundBtn = $("#sound");
let audio = null; // { ctx, gain, src }
async function soundOn() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const data = await fetch(`lab/${skin}.wav`).then((r) => r.arrayBuffer());
  const buffer = await ctx.decodeAudioData(data);
  const gain = ctx.createGain(); gain.gain.value = 0; gain.connect(ctx.destination);
  const src = ctx.createBufferSource(); src.buffer = buffer; src.loop = true; src.connect(gain); src.start();
  gain.gain.linearRampToValueAtTime(0.6, ctx.currentTime + 0.8);
  audio = { ctx, gain, src };
}
function soundOff() {
  if (!audio) return;
  const { ctx, gain } = audio;
  gain.gain.cancelScheduledValues(ctx.currentTime);
  gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.4);
  setTimeout(() => ctx.close(), 500);
  audio = null;
}
soundBtn.addEventListener("click", async () => {
  const on = soundBtn.getAttribute("aria-pressed") !== "true";
  soundBtn.setAttribute("aria-pressed", String(on));
  try { if (on) await soundOn(); else soundOff(); } catch { soundBtn.setAttribute("aria-pressed", "false"); }
});
async function switchSound() { // a new style brings its own room tone
  if (!audio) return;
  soundOff();
  try { await soundOn(); } catch { soundBtn.setAttribute("aria-pressed", "false"); }
}

// ---------- preview with sample data (design review only, clearly labelled) ----------
const demo = new Demo({ lang: () => lang });
function previewApi(path, body) {
  if (path === "inspect") return { repo: body.repo || "https://github.com/example/sim", commit: "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39", branch: "main", name: (body.repo || "").split("/").filter(Boolean).pop()?.replace(/\.git$/, "") || "sim", files: ["requirements.txt", "main.py"], setup: "apt-get install -y -q python3-pip && pip3 install --break-system-packages -r requirements.txt", run: "python3 main.py" };
  return demo.handle(path, body);
}
if (preview) $("#preview-note").hidden = false;
wide.addEventListener("change", () => { open.clear(); if (state) render(); });
// A choice in the recipe form that changes what the form says (model, Spot) redraws it at once.
main.addEventListener("change", (e) => {
  if (e.target.id === "rf-type") { readDraft(); render(); }
  if (e.target.classList?.contains("in-file") && e.target.files?.length) addInputs(e.target.dataset.id, [...e.target.files]);
});
// Files dragged onto "Input files" go up like chosen ones. Anywhere else the drop is caught, so the
// browser does not open the file in place of the panel (that is what a drop did before).
const dropBox = (e) => e.target.closest?.(".ticket-inputs");
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const box = dropBox(e);
  e.dataTransfer.dropEffect = box && !uploads.get(box.dataset.id)?.active ? "copy" : "none";
  document.querySelectorAll(".ticket-inputs.is-drop").forEach((b) => b !== box && b.classList.remove("is-drop"));
  box?.classList.add("is-drop");
});
// The same page with another job link: only the part after # changes, so the page does not load again.
window.addEventListener("hashchange", () => { const next = L.jobFromUrl(location, TYPES, LIMITS); if (showcase && next) { linked = next; open.set("linked", true); refresh(); } });
window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.querySelectorAll(".ticket-inputs.is-drop").forEach((b) => b.classList.remove("is-drop")); });
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  document.querySelectorAll(".ticket-inputs.is-drop").forEach((b) => b.classList.remove("is-drop"));
  const box = dropBox(e);
  if (!box) { toast(T.inputsDropElsewhere); return; }
  const files = [...e.dataTransfer.files];
  if (files.length) addInputs(box.dataset.id, files);
});
// Enter in a token field takes the token, like the button next to it.
main.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.classList?.contains("token-in")) { e.preventDefault(); e.target.parentElement.querySelector("[data-act=use-token]")?.click(); }
});

// "Report a problem" gets its prepared message just before it opens, so time and window size are current.
for (const ev of ["pointerdown", "focusin", "click"]) $("#foot-line").addEventListener(ev, (e) => { const a = e.target.closest?.("a.report"); if (a) a.href = reportLink(); });
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 30_000);

// Live view of what the job itself prints: every 10 s, only for an unfolded run that has a server. The text is
// put in with textContent, never as markup.
async function pollLive() {
  if (document.hidden || !state?.runs) return;
  for (const r of state.runs) {
    if (!["starting", "running"].includes(r.state) || !open.get(`run:${r.id}`)) continue;
    try {
      const { text } = await api(`runs/${r.id}/live`, {});
      showLiveLost(r.id, false);
      if (!text) continue;
      liveText.set(r.id, text);
      const el = document.getElementById(`live-${r.id}`);
      if (el) { const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 8; el.textContent = text; if (atEnd) el.scrollTop = el.scrollHeight; }
    } catch { showLiveLost(r.id, true); /* the next try asks again */ }
  }
}
function showLiveLost(id, lost) {
  if (lost) liveLost.add(id); else liveLost.delete(id);
  const el = document.getElementById(`live-lost-${id}`);
  if (el) el.hidden = !lost;
}
setInterval(pollLive, 10_000);
// Back in the app (home-screen app, other tab): show the current state at once, not after up to 30 s.
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

// ---------- pull down to refresh ----------
// An app on the home screen has no reload button. Pulling down at the very top reloads the panel's state
// (runs, servers, prices). It never asks AWS for the month cost: that costs 1 cent and stays a tap.
// Like the pull-to-refresh people know from their phones: a round indicator follows the finger with some
// resistance, its ring fills up, the arrow turns when letting go would refresh, then it spins until done.
(() => {
  const READY = 72; // px the indicator travels before letting go refreshes
  const REST = 56; // where it waits while refreshing
  const ring = 2 * Math.PI * 9;
  const ptr = document.createElement("div");
  ptr.className = "ptr"; ptr.setAttribute("aria-hidden", "true");
  ptr.innerHTML = `<svg viewBox="0 0 24 24"><circle class="ptr-track" cx="12" cy="12" r="9"/><circle class="ptr-ring" cx="12" cy="12" r="9" stroke-dasharray="${ring}" stroke-dashoffset="${ring}"/><path class="ptr-arrow" d="M12 7v9m-3.5-3.5L12 16l3.5-3.5"/></svg>`;
  document.body.prepend(ptr);
  const say = document.createElement("p");
  say.className = "sr-only"; say.setAttribute("role", "status"); say.setAttribute("aria-live", "polite");
  document.body.append(say);
  const ringEl = ptr.querySelector(".ptr-ring");
  let startY = null, pos = 0, busy = false;
  const place = (y, { animate = false } = {}) => {
    ptr.classList.toggle("ptr-anim", animate);
    pos = y;
    ptr.style.setProperty("--y", `${y}px`);
    ptr.style.setProperty("--o", String(Math.min(1, y / 24)));
    ringEl.setAttribute("stroke-dashoffset", String(ring * (1 - Math.min(1, y / READY))));
    ptr.classList.toggle("ptr-ready", y >= READY);
  };
  window.addEventListener("touchstart", (e) => {
    if (busy || window.scrollY > 0 || e.touches.length !== 1 || e.target.closest("input, textarea, select, .housing, .region-pop")) return;
    startY = e.touches[0].clientY;
  }, { passive: true });
  window.addEventListener("touchmove", (e) => {
    if (startY === null) return;
    const d = e.touches[0].clientY - startY;
    if (d <= 0 || window.scrollY > 0) { if (pos) place(0, { animate: true }); return; }
    // Resistance: the further you pull, the less it moves, so it never runs away from the finger.
    place(READY * 1.5 * (1 - Math.exp(-d / 120))); // ready after about 130 px of finger
  }, { passive: true });
  window.addEventListener("touchend", async () => {
    if (startY === null) return;
    startY = null;
    if (pos < READY) { place(0, { animate: true }); return; }
    busy = true;
    place(REST, { animate: true });
    ptr.classList.add("ptr-spin");
    const t0 = Date.now();
    await refresh();
    await new Promise((r) => setTimeout(r, Math.max(0, 450 - (Date.now() - t0)))); // no flicker on a fast answer
    ptr.classList.remove("ptr-spin");
    ptr.classList.add("ptr-done");
    say.textContent = T.pullDone;
    setTimeout(() => { ptr.classList.remove("ptr-done"); place(0, { animate: true }); busy = false; }, 250);
  });
})();
