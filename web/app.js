// Burstdeck panel UI. No framework: one state object from /api/state, rendered into plain HTML.
// Every number is shown with the time it was read. Approving needs a deliberate hold, not a tap.
import { SAMPLE } from "./sample.js";

const $ = (s, el = document) => el.querySelector(s);
const main = $("#main");
const preview = location.hash.startsWith("#preview");
let state = null;
const HOLD_MS = 1200;

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (cents) => `$${(cents / 100).toFixed(2)}`;
const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const dayTime = (iso) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const ago = (iso, now) => {
  const m = Math.max(0, Math.round((Date.parse(now) - Date.parse(iso)) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
};
const left = (deadline, now) => {
  const m = Math.max(0, Math.round((Date.parse(deadline) - Date.parse(now)) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min left` : `${m} min left`;
};
const machine = (r) => `${r.type}, ${r.quote?.cores ?? ""} cores, ${r.market === "spot" ? "Spot" : "on-demand"}, ${r.diskGiB} GB disk`;

function toast(text, tone = "") {
  const t = $("#toast");
  t.textContent = text; t.dataset.tone = tone; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, tone === "fault" ? 9000 : 4000);
}

async function api(path, body) {
  if (preview) return previewApi(path, body);
  const r = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json", "x-burstdeck": "1" }, body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({ error: `The panel answered ${r.status}.` }));
  if (!r.ok) { const e = new Error(data.error || `The panel answered ${r.status}.`); e.data = data; throw e; }
  return data;
}

// ---------- rendering ----------
const STATES = {
  launching: ["Starting the server", "live"], starting: ["Server is booting", "live"], running: ["Running", "live"],
  ending: ["Saving and shutting down", "live"], stopping: ["Stopping, saving first", "live"],
  done: ["Finished", "good"], failed: ["Failed", "fault"], timeout: ["Hit its time limit", "fault"], stopped: ["Stopped by you", ""],
  interrupted: ["Taken back by AWS (Spot)", "fault"], lost: ["Ended without a report", "fault"], launch_failed: ["Did not start", "fault"],
  rejected: ["Rejected, nothing started", ""], expired: ["Not approved in time", ""],
};

function render() {
  const s = state;
  $("#account").innerHTML = s.configured
    ? `${esc(s.region)}<br>${s.spend ? `This month <strong>$${Number(s.spend.usd).toFixed(2)}</strong> as of ${dayTime(s.spend.at)}` : `<button class="line-button" data-act="spend">Show this month's cost</button>`}`
    : "Not connected";
  if (!s.configured) return renderSetup();

  const waiting = s.runs.filter((r) => r.state === "requested");
  const live = s.runs.filter((r) => ["launching", "starting", "running", "ending", "stopping"].includes(r.state));
  const past = s.runs.filter((r) => !waiting.includes(r) && !live.includes(r));

  main.innerHTML = `
    <div class="columns">
      <div class="live">
        ${waiting.length ? `<section><h2>Waiting for your approval</h2>${waiting.map(ticket).join("")}</section>` : ""}
        <section><h2>Running now</h2>${live.length ? live.map(running).join("") : `<p class="empty">No server is running. Nothing costs money right now.</p>`}</section>
      </div>
      <div>
        <section><h2>Recipes</h2>${recipes(s)}</section>
        <section><h2>Cheapest price per core</h2>${board(s)}</section>
        <section><h2>Past runs</h2>${history(past, s.now)}</section>
      </div>
    </div>`;
  wireHolds();
}

function ticket(r) {
  const q = r.quote;
  const [dollars, cents] = usd(r.maxCents).slice(1).split(".");
  const stale = Date.parse(state.now) - Date.parse(r.quotedAt) > 10 * 60_000;
  return `
  <article class="ticket" aria-label="Approval for ${esc(r.recipeName)}">
    <div class="ticket-body">
      <div class="ticket-head">
        <h3 class="ticket-name">${esc(r.recipeName)}</h3>
        <span class="ticket-age">asked ${ago(r.requestedAt, state.now)}</span>
      </div>
      <p class="ticket-machine">${esc(machine(r))}</p>
      <p class="price-upto">At most</p>
      <p class="price" aria-label="At most ${usd(r.maxCents)}"><span class="cur">$</span><span class="whole">${dollars}</span><span class="cents">.${cents}</span></p>
      <p class="price-terms">for ${r.hours} ${r.hours === 1 ? "hour" : "hours"} at the very most, then the server deletes itself. AWS prices as of ${time(q.asOf)}. Not included: ${esc(q.excludes.join(", "))}.</p>
      <dl class="ticket-facts">
        <div><dt>Per core-hour</dt><dd>$${(q.perCoreHourMicro / 1e6).toFixed(4)}</dd></div>
        <div><dt>Code</dt><dd>${esc(r.commit.slice(0, 7))}</dd></div>
        <div><dt>Quota</dt><dd>${r.capacity?.quota ?? "?"} vCPU</dd></div>
      </dl>
      ${stale ? `<p class="ticket-note fault">This price is older than 10 minutes. <button class="reject" data-act="requote" data-id="${r.id}">Get a fresh price</button></p>` : ""}
    </div>
    <div class="ticket-stub">
      <button class="hold" data-id="${r.id}" ${stale ? "disabled" : ""} aria-describedby="hold-help-${r.id}"><span>Hold to approve</span></button>
      <button class="reject" data-act="reject" data-id="${r.id}">Reject</button>
      <span id="hold-help-${r.id}" hidden>Press and hold for about one second to start this server.</span>
    </div>
  </article>`;
}

function fuse(r) {
  const total = r.hours * 3600_000;
  const start = Date.parse(r.launchedAt || r.approvedAt || state.now);
  const done = Math.min(1, Math.max(0, (Date.parse(state.now) - start) / total));
  const W = 600, a = 6, b = W - 14, x = a + done * (b - a);
  const step = r.hours <= 12 ? 1 : r.hours <= 24 ? 2 : 6;
  const ticks = [];
  for (let h = 0; h <= r.hours; h += step) ticks.push(`<line class="tick" x1="${a + (h / r.hours) * (b - a)}" y1="26" x2="${a + (h / r.hours) * (b - a)}" y2="${h % (step * 2) === 0 ? 31 : 29}"/>`);
  return `<svg class="fuse" viewBox="0 0 ${W} 34" preserveAspectRatio="none" role="img" aria-label="${Math.round(done * 100)} percent of the ${r.hours} hour limit used">
    ${ticks.join("")}
    <line class="burnt" x1="${a}" y1="15" x2="${x}" y2="15"/>
    <line class="left" x1="${x}" y1="15" x2="${b}" y2="15"/>
    <rect class="end" x="${b}" y="8" width="9" height="14" rx="2"/>
    <circle class="glow" cx="${x}" cy="15" r="11"/>
    <circle class="spark" cx="${x}" cy="15" r="4.5"/>
  </svg>`;
}

function running(r) {
  const [label, tone] = STATES[r.state] || [r.state, ""];
  return `
  <article class="run">
    <div class="run-head"><h3 class="run-name">${esc(r.recipeName)}</h3><span class="run-state" data-tone="${tone}">${label}</span></div>
    <p class="run-machine">${esc(machine(r))}${r.instanceId ? `, server ${esc(r.instanceId)}` : ""}</p>
    ${fuse(r)}
    <div class="run-figures">
      <span><strong>${r.spentCentsUpTo !== undefined ? usd(r.spentCentsUpTo) : "$0.00"}</strong> so far, at most ${usd(r.maxCents)}</span>
      <span>${r.deadlineAt ? left(r.deadlineAt, state.now) : ""}</span>
    </div>
    ${r.progress ? `<p class="run-progress">Progress: ${esc(r.progress)}${r.reportedAt ? `, reported ${time(r.reportedAt)}` : ""}</p>` : `<p class="run-progress">${r.state === "starting" ? "Waiting for the first report from the server." : ""}</p>`}
    ${["starting", "running"].includes(r.state) ? `<div class="run-actions"><button class="line-button" data-act="stop" data-id="${r.id}">Stop and save</button></div>` : ""}
  </article>`;
}

function recipes(s) {
  if (!s.recipes.length) return `<p class="empty">No recipes yet. A recipe says which code to run, on which server, for how long at most.</p>`;
  return `<ul class="recipes">${s.recipes.map((r) => `
    <li class="recipe">
      <p class="recipe-name">${esc(r.name)}</p>
      <p class="recipe-meta">${esc(r.type)}, ${r.market === "spot" ? "Spot" : "on-demand"}, up to ${r.hours} h, code ${esc(r.commit.slice(0, 7))}</p>
      <button class="line-button" data-act="request" data-id="${esc(r.id)}">Get a price</button>
    </li>`).join("")}</ul>`;
}

function board(s) {
  if (!s.board) return `<p class="board-note">Compare every server in the catalog by what one core costs per hour in ${esc(s.region)}. <button class="line-button" data-act="board">Load prices</button></p>`;
  const rows = s.board.ranked.slice(0, 8);
  const max = Math.max(...rows.map((o) => o.perCoreHourMicro));
  return `<ol class="board">${rows.map((o) => `
    <li><span class="type">${esc(o.type)}</span><span class="bar"><i style="width:${Math.max(4, (o.perCoreHourMicro / max) * 100)}%"></i></span><span class="per">$${(o.perCoreHourMicro / 1e6).toFixed(4)} per core</span></li>`).join("")}</ol>
    <p class="board-note">On-demand list prices, read at ${dayTime(s.board.at)}. Spot is often cheaper and changes by the minute; you see it on the price ticket.</p>`;
}

function history(runs, now) {
  if (!runs.length) return `<p class="empty">Finished runs show up here with what they cost at most.</p>`;
  return `<ul class="history">${runs.slice(0, 12).map((r) => {
    const [label] = STATES[r.state] || [r.state];
    return `<li><span><span class="what">${esc(r.recipeName)}</span><br>${esc(label)}, <span class="when">${dayTime(r.endedAt || r.requestedAt)}${r.error ? `: ${esc(r.error)}` : ""}</span></span>
      <span class="cost">${r.spentCentsUpTo !== undefined ? `up to ${usd(r.spentCentsUpTo)}` : "$0.00"}</span></li>`;
  }).join("")}</ul>`;
  void now;
}

function renderSetup() {
  const panel = location.origin;
  main.innerHTML = `
  <div class="setup">
    <p class="setup-lede">Connect your own AWS account. It takes three steps and needs no access keys.</p>
    <ol class="steps">
      <li>
        <h3>Create the Burstdeck stack in AWS</h3>
        <p>Download the template, then open CloudFormation, choose <em>Create stack</em> and upload it. When it asks for the panel address, use this one:</p>
        <div class="copy-field"><code>${esc(panel)}</code><button class="line-button" data-act="copy" data-text="${esc(panel)}">Copy</button></div>
        <p style="margin-top:.75rem"><a href="burstdeck.json" download>Download the template</a>, then <a href="https://console.aws.amazon.com/cloudformation/home#/stacks/create" target="_blank" rel="noopener">open CloudFormation</a>.</p>
      </li>
      <li>
        <h3>Paste the connection line</h3>
        <p>When the stack is done, open its <em>Outputs</em> tab and copy the value of <em>PanelConnection</em>.</p>
        <textarea id="connection" placeholder="region=…;start=…;control=…" spellcheck="false" autocomplete="off"></textarea>
        <p><button class="line-button solid" data-act="connect">Connect</button></p>
      </li>
      <li>
        <h3>Run the setup check</h3>
        <p>The panel tests everything a first start needs, with a dry run that starts nothing.</p>
        <button class="line-button" data-act="check">Run the check</button>
        <ul class="checks" id="checks"></ul>
      </li>
    </ol>
  </div>`;
}

// ---------- hold to approve ----------
function wireHolds() {
  for (const btn of main.querySelectorAll(".hold")) {
    let start = 0, frame = 0;
    const set = (v) => btn.style.setProperty("--exposure", v);
    const stop = () => { cancelAnimationFrame(frame); start = 0; if (!btn.dataset.done) set(0); };
    const tick = (t) => {
      if (!start) return;
      const p = Math.min(1, (t - start) / HOLD_MS);
      set(p);
      if (p < 1) frame = requestAnimationFrame(tick);
      else { btn.dataset.done = ""; btn.querySelector("span").textContent = "Approved, starting"; approve(btn.dataset.id); }
    };
    const begin = (e) => {
      if (btn.disabled || btn.dataset.done || start) return;
      e.preventDefault();
      start = performance.now(); frame = requestAnimationFrame(tick);
    };
    btn.addEventListener("pointerdown", begin);
    btn.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) begin(e); });
    for (const ev of ["pointerup", "pointerleave", "pointercancel", "keyup", "blur"]) btn.addEventListener(ev, stop);
    btn.addEventListener("click", (e) => e.preventDefault());
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  }
}

async function approve(id) {
  const run = state.runs.find((r) => r.id === id);
  try {
    const r = await api(`runs/${id}/approve`, { terms: run.terms });
    if (r.state === "launch_failed") toast(r.error, "fault"); else toast("Approved. The server is starting.");
  } catch (e) { toast(e.message, "fault"); }
  await refresh();
}

// ---------- actions ----------
main.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const id = b.dataset.id;
  b.disabled = true;
  try {
    switch (b.dataset.act) {
      case "request": await api("runs", { recipeId: id }); break;
      case "reject": await api(`runs/${id}/reject`, {}); toast("Rejected. Nothing was started."); break;
      case "requote": await api(`runs/${id}/requote`, {}); break;
      case "stop": await api(`runs/${id}/stop`, {}); toast("Stopping. The server saves its results first."); break;
      case "board": await api("board", {}); break;
      case "copy": await navigator.clipboard.writeText(b.dataset.text); toast("Copied."); break;
      case "connect": await api("connect", { connection: $("#connection").value }); toast("Connected. Now run the setup check."); break;
      case "check": {
        const r = await api("check", {});
        $("#checks").innerHTML = r.checks.map((c) => `<li data-ok="${c.ok}">${esc(CHECK_NAMES[c.id] || c.id)}: ${esc(c.detail)}</li>`).join("");
        b.disabled = false;
        return;
      }
    }
    await refresh();
  } catch (err) {
    toast(err.message, "fault");
    b.disabled = false;
  }
});
$("#account").addEventListener("click", async (e) => {
  if (!e.target.closest("[data-act=spend]")) return;
  try { await api("spend", {}); await refresh(); } catch (err) { toast(err.message, "fault"); }
});

const CHECK_NAMES = {
  "panel-url": "Panel address", connected: "Connection", trust: "AWS trusts the panel", "default-network": "Default network",
  "quota-on-demand": "On-demand quota", "quota-spot": "Spot quota", "spot-role": "Spot service role",
  "start-dry-run": "Test start", "start-role-is-narrow": "Start role is narrow",
};

async function refresh() {
  try {
    state = await api("state");
    render();
  } catch (e) {
    main.innerHTML = `<p class="empty">${esc(e.message)}</p>`;
  }
}

// ---------- preview with sample data (design review only, clearly labelled) ----------
function previewApi(path) {
  const now = new Date();
  const s = SAMPLE(now);
  if (path === "state") return s;
  if (path.endsWith("/approve")) return { state: "starting" };
  return {};
}
if (preview) $("#preview-note").hidden = false;

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 30_000);
