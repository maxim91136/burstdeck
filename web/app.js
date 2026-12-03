// Burstdeck panel UI: a console in front of a sealed lab. No framework: one state object from
// /api/state, rendered into plain HTML. Every number carries the time it was read.
// Approving needs two deliberate acts: lift the safety cover, then hold the red button for a second.
import { SAMPLE } from "./sample.js";

const $ = (s, el = document) => el.querySelector(s);
const main = $("#main");
// The design preview on *.pages.dev has no backend, so it always shows the clearly labelled sample data.
const preview = location.hash.startsWith("#preview") || location.hostname.endsWith(".pages.dev");
const wide = matchMedia("(min-width: 900px)");
const HOLD_MS = 1000;
const ARM_MS = 8000;
let state = null;
const open = new Map(); // which modules and runs are unfolded (kept across refreshes)

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (cents) => `$${(cents / 100).toFixed(2)}`;
const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const dayTime = (iso) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const mins = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000));
const ago = (iso) => { const m = mins(iso, state.now); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const machine = (r) => `${r.type}, ${r.quote?.cores ?? "?"} cores, ${r.market === "spot" ? "Spot" : "on-demand"}${r.diskGiB ? `, ${r.diskGiB} GB disk` : ""}`;

function toast(text, tone = "") {
  const t = $("#toast");
  t.textContent = text; t.dataset.tone = tone; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, tone === "fault" ? 9000 : 4000);
}

async function api(path, body) {
  if (preview) return previewApi(path);
  const r = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json", "x-burstdeck": "1" }, body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({ error: `The panel answered ${r.status}.` }));
  if (!r.ok) { const e = new Error(data.error || `The panel answered ${r.status}.`); e.data = data; throw e; }
  return data;
}

// ---------- seven-segment digits ----------
const SEGS = { 0: "abcdef", 1: "bc", 2: "abged", 3: "abgcd", 4: "fgbc", 5: "afgcd", 6: "afgedc", 7: "abc", 8: "abcdefg", 9: "abcdfg", "-": "g", " ": "" };
const T = 3.6, G = 0.7;
const H = (x1, x2, y) => `${x1},${y} ${x1 + T / 2},${y - T / 2} ${x2 - T / 2},${y - T / 2} ${x2},${y} ${x2 - T / 2},${y + T / 2} ${x1 + T / 2},${y + T / 2}`;
const V = (x, y1, y2) => `${x},${y1} ${x + T / 2},${y1 + T / 2} ${x + T / 2},${y2 - T / 2} ${x},${y2} ${x - T / 2},${y2 - T / 2} ${x - T / 2},${y1 + T / 2}`;
const SHAPE = {
  a: H(2 + G, 18 - G, 2), g: H(2 + G, 18 - G, 18), d: H(2 + G, 18 - G, 34),
  f: V(2, 2 + G, 18 - G), b: V(18, 2 + G, 18 - G), e: V(2, 18 + G, 34 - G), c: V(18, 18 + G, 34 - G),
};
/** "8.04" -> an SVG of lit and unlit segments. `cells` pads with dark digits on the left, like a real display. */
function sevenSeg(text, { cells = 0, label = "" } = {}) {
  const chars = [];
  for (const ch of String(text)) {
    if (ch === "." && chars.length) chars[chars.length - 1].dot = true;
    else chars.push({ ch, dot: false });
  }
  while (chars.length < cells) chars.unshift({ ch: " ", dot: false });
  const W = chars.length * 24;
  const body = chars.map(({ ch, dot }, i) => {
    const on = SEGS[ch] ?? "";
    const segs = Object.entries(SHAPE).map(([k, p]) => `<polygon class="${on.includes(k) ? "on" : "off"}" points="${p}"/>`).join("");
    return `<g transform="translate(${i * 24 + 2} 1) skewX(-6)">${segs}<circle class="${dot ? "on" : "off"}" cx="21.5" cy="34" r="2"/></g>`;
  }).join("");
  return `<svg class="seg" viewBox="0 0 ${W + 4} 38" role="img" aria-label="${esc(label || text)}">${body}</svg>`;
}

// ---------- the lab behind the glass ----------
function labScene(busy, W) {
  const racks = [];
  const n = Math.floor((W - 20) / 60);
  const left = (W - n * 60 + 16) / 2;
  for (let i = 0; i < n; i++) {
    const x = left + i * 60, on = i < busy;
    const leds = [];
    for (let r = 0; r < 9; r++) for (let c = 0; c < 3; c++) {
      const k = (i * 31 + r * 7 + c * 13) % 17;
      leds.push(`<rect class="led${k % 5 === 0 ? " a" : ""}" x="${x + 7 + c * 11}" y="${52 + r * 9}" width="6" height="3" rx="1" style="animation-delay:-${(k * 0.17).toFixed(2)}s"/>`);
    }
    racks.push(`<g class="${on ? "busy" : ""}"><rect class="rack" x="${x}" y="40" width="44" height="104" rx="2"/><rect class="rack-top" x="${x}" y="40" width="44" height="7" rx="2"/>${leds.join("")}<circle class="standby" cx="${x + 38}" cy="135" r="2.2"/></g>`);
  }
  const tiles = [];
  for (let x = 20; x < W; x += 40) tiles.push(`<line class="tile" x1="${x}" y1="0" x2="${x}" y2="144"/>`);
  for (let y = 24; y < 144; y += 30) tiles.push(`<line class="tile" x1="0" y1="${y}" x2="${W}" y2="${y}"/>`);
  return `<defs><linearGradient id="cone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fe3ff" stop-opacity=".22"/><stop offset="1" stop-color="#8fe3ff" stop-opacity="0"/></linearGradient></defs>
    <rect class="wall" width="${W}" height="144"/>${tiles.join("")}
    ${[...Array(Math.max(1, Math.round(W / 400))).keys()].map((k) => { const c = (W / Math.max(1, Math.round(W / 400))) * (k + 0.5); return `<polygon points="${c - 50},0 ${c + 50},0 ${c + 160},144 ${c - 160},144" fill="url(#cone)"/><rect x="${c - 50}" y="0" width="100" height="4" fill="#cdefff" opacity=".7"/>`; }).join("")}
    <rect class="floor" y="144" width="${W}" height="26"/>
    ${racks.join("")}
    <g transform="translate(${W - 400} 0)"><polygon class="sign" points="384,14 394,31 374,31"/><rect class="sign-mark" x="383" y="19" width="2" height="7"/><rect class="sign-mark" x="383" y="27.5" width="2" height="2"/></g>`;
}

// ---------- rendering ----------
const STATES = {
  launching: ["Starting the server", "amber"], starting: ["Server is booting", "amber"], running: ["Running", "green"],
  ending: ["Saving and shutting down", "amber"], stopping: ["Stopping, saving first", "amber"],
  done: ["Finished", "green"], failed: ["Failed", "fault"], timeout: ["Hit its time limit", "fault"], stopped: ["Stopped by you", ""],
  interrupted: ["Taken back by AWS (Spot)", "fault"], lost: ["Ended without a report", "fault"], launch_failed: ["Did not start", "fault"],
  rejected: ["Rejected, nothing started", ""], expired: ["Not approved in time", ""],
};
const LIVE = ["launching", "starting", "running", "ending", "stopping"];

function module(id, { title, lamp = "", count = "", body, cls = "", defaultOpen = false }) {
  const isOpen = open.has(id) ? open.get(id) : defaultOpen || (wide.matches && id !== "how");
  return `<details class="module ${cls}" data-key="${id}" ${isOpen ? "open" : ""}>
    <summary><span class="lamp" data-on="${lamp}"></span><span class="plate">${esc(title)}</span><span class="count">${count}</span><span class="lever" aria-hidden="true"></span></summary>
    <div class="module-body">${body}</div></details>`;
}

function render() {
  const s = state;
  const waiting = s.runs.filter((r) => r.state === "requested");
  const live = s.runs.filter((r) => LIVE.includes(r.state));
  const past = s.runs.filter((r) => !waiting.includes(r) && !live.includes(r));

  const W = wide.matches ? 980 : 400;
  $("#lab").setAttribute("viewBox", `0 0 ${W} 170`);
  $("#lab").innerHTML = labScene(s.configured ? live.length : 0, W);
  $("#lab-status").textContent = !s.configured ? "Lab not connected yet"
    : live.length ? `${plural(live.length, "server", "servers")} running${waiting.length ? `, ${waiting.length} waiting for you` : ""}`
    : waiting.length ? `${waiting.length} waiting for you` : "Lab idle. Nothing costs money right now.";

  if (!s.configured) { main.innerHTML = setup() + how(false); wire(); return; }

  main.innerHTML = [
    strip(s),
    waiting.length ? module("wait", { title: "Waiting for you", lamp: "red", count: plural(waiting.length, "request", "requests"), body: waiting.map(ticket).join(""), cls: "m-wait", defaultOpen: true }) : "",
    module("run", {
      title: "Running", lamp: live.length ? "amber" : "", count: live.length ? plural(live.length, "server", "servers") : "none",
      body: live.length ? live.map(running).join("") : `<p class="quiet-empty well">No server is running. Nothing costs money right now.</p>`, cls: "m-run", defaultOpen: true,
    }),
    module("recipes", { title: "Recipes", count: plural(s.recipes.length, "recipe", "recipes"), body: recipes(s), cls: "m-recipes" }),
    module("board", { title: "Price per core", count: s.board ? `read ${time(s.board.at)}` : "", body: board(s), cls: "m-board" }),
    module("past", { title: "Past runs", count: past.length ? String(past.length) : "none", body: history(past), cls: "m-past" }),
    how(false),
  ].join("");
  wire();
}

function strip(s) {
  const money = s.spend
    ? `<span class="unit">this month, US$<br>as of ${time(s.spend.at)}</span><span class="digits">${sevenSeg(Number(s.spend.usd).toFixed(2), { label: `$${s.spend.usd} this month` })}</span>`
    : `<button class="key" data-act="spend">Show this month's cost</button>`;
  return `<div class="module m-strip"><div class="strip"><span class="region">AWS ${esc(s.region)}</span><span class="money">${money}</span></div></div>`;
}

function ticket(r) {
  const q = r.quote;
  const stale = Date.parse(state.now) - Date.parse(r.quotedAt) > 10 * 60_000;
  return `
  <div class="ticket" data-id="${r.id}">
    <div class="ticket-head"><h3 class="ticket-name">${esc(r.recipeName)}</h3></div>
    <div class="ticket-grid">
      <div class="ticket-price well">
        <span class="label">At most, in US dollars</span>
        <span class="digits">${sevenSeg((r.maxCents / 100).toFixed(2), { cells: 4, label: `At most ${usd(r.maxCents)}` })}</span>
        <span class="for">for up to ${plural(r.hours, "hour", "hours")}, then the server deletes itself</span>
      </div>
      <div class="arm">
        <div class="housing">
          <button class="cover" data-act="arm" aria-label="Lift the safety cover" ${stale ? "disabled" : ""}>Lift</button>
          <button class="redbutton" data-id="${r.id}" aria-label="Hold to approve and start" ${stale ? "disabled" : ""}></button>
        </div>
        <p class="arm-label">${stale ? "Price too old" : "Lift the cover to approve"}</p>
      </div>
    </div>
    <p class="ticket-machine">${esc(machine(r))}. AWS prices as of ${time(q.asOf)}, asked ${ago(r.requestedAt)}.</p>
    ${stale ? `<p class="ticket-note">This price is older than 10 minutes. <button class="key" data-act="requote" data-id="${r.id}">Get a fresh price</button></p>` : ""}
    <details class="ticket-more"><summary>What exactly runs, and what is not included</summary>
      <dl>
        <dt>Code</dt><dd>${esc(r.repo || "")} at ${esc(r.commit.slice(0, 12))}</dd>
        <dt>Per core-hour</dt><dd>$${(q.perCoreHourMicro / 1e6).toFixed(4)}</dd>
        <dt>Your quota</dt><dd>${r.capacity?.quota ?? "unknown"} vCPU</dd>
        <dt>Not included</dt><dd>${esc(q.excludes.join(", "))}</dd>
      </dl>
    </details>
    <p style="margin:.625rem 0 0"><button class="reject" data-act="reject" data-id="${r.id}">Reject, start nothing</button></p>
  </div>`;
}

function running(r) {
  const [label, lamp] = STATES[r.state] || [r.state, ""];
  const start = r.launchedAt || r.approvedAt || state.now;
  const used = Math.min(1, mins(start, state.now) / (r.hours * 60));
  const lit = Math.max(r.state === "launching" ? 0 : 1, Math.round(used * 24));
  const cells = Array.from({ length: 24 }, (_, i) => `<i class="${i < lit ? (i >= 20 ? "late" : "used") : ""}${i === lit - 1 ? " now" : ""}"></i>`).join("");
  const key = `run:${r.id}`;
  return `<details class="run well" data-key="${key}" ${open.get(key) ? "open" : ""}>
    <summary>
      <span class="lamp" data-on="${lamp}"></span>
      <h3 class="run-name">${esc(r.recipeName)}</h3>
      <span class="run-cost">${usd(r.spentCentsUpTo ?? 0)} <span class="of">of ${usd(r.maxCents)}</span></span>
      <span class="ledbar" role="img" aria-label="${Math.round(used * 100)} percent of the ${r.hours} hour limit used">${cells}</span>
      <span class="run-sub"><span class="state" data-tone="live">${label}</span><span>${r.deadlineAt ? `${hm(mins(state.now, r.deadlineAt))} left` : ""}</span></span>
    </summary>
    <div class="run-detail">
      <p>${esc(machine(r))}${r.instanceId ? `, server ${esc(r.instanceId)}` : ""}.</p>
      <p>${r.progress ? `Progress: ${esc(r.progress)}${r.reportedAt ? `, reported ${time(r.reportedAt)}` : ""}.` : r.state === "starting" ? "Waiting for the first report from the server." : ""}</p>
      <p>Cost so far is an upper bound: quoted hourly price times time used. AWS bills by the second.</p>
      ${["starting", "running"].includes(r.state) ? `<button class="key" data-act="stop" data-id="${r.id}">Stop and save results</button>` : ""}
    </div>
  </details>`;
}

function recipes(s) {
  if (!s.recipes.length) return `<p class="quiet-empty well">No recipes yet. A recipe says which code to run, on which server, for how long at most.</p>`;
  return `<ul class="rows well">${s.recipes.map((r) => `
    <li><p class="name">${esc(r.name)}</p><p class="meta">${esc(r.type)}, ${r.market === "spot" ? "Spot" : "on-demand"}, up to ${r.hours} h</p>
      <button class="key light" data-act="request" data-id="${esc(r.id)}">Get price</button></li>`).join("")}</ul>`;
}

function board(s) {
  if (!s.board) return `<p class="quiet-empty well">What one core costs per hour, for every server in the catalog. <button class="key" data-act="board">Load prices</button></p>`;
  const rows = s.board.ranked.slice(0, 8);
  const max = Math.max(...rows.map((o) => o.perCoreHourMicro));
  return `<ol class="board well">${rows.map((o) => {
    const n = Math.max(1, Math.round((o.perCoreHourMicro / max) * 16));
    return `<li><span class="type">${esc(o.type)}</span><span class="bar">${Array.from({ length: 16 }, (_, i) => `<i class="${i < n ? "on" : ""}"></i>`).join("")}</span><span class="per">$${(o.perCoreHourMicro / 1e6).toFixed(4)}</span></li>`;
  }).join("")}</ol>
  <p class="note">On-demand list prices per core and hour in ${esc(s.region)}, read ${dayTime(s.board.at)}. Spot is often cheaper; you see it on the request.</p>`;
}

function history(runs) {
  if (!runs.length) return `<p class="quiet-empty well">Finished runs show up here with what they cost at most.</p>`;
  return `<ul class="rows well">${runs.slice(0, 12).map((r) => {
    const [label] = STATES[r.state] || [r.state];
    return `<li><p class="name">${esc(r.recipeName)}</p><p class="meta">${esc(label)}, ${dayTime(r.endedAt || r.requestedAt)}${r.error ? `. ${esc(r.error)}` : ""}</p>
      <span class="right">${r.spentCentsUpTo !== undefined ? `up to ${usd(r.spentCentsUpTo)}` : "$0.00"}</span></li>`;
  }).join("")}</ul>`;
}

function how(openIt) {
  return module("how", {
    title: "How it works", cls: "m-how", defaultOpen: openIt,
    body: `<ol class="how well">
      <li>A recipe names public code at an exact commit, a server type and a time limit.</li>
      <li>You ask for a price. The panel reads current AWS prices and shows the most the run can cost.</li>
      <li>You lift the cover and hold the red button. Only then does a server start, in your own AWS account.</li>
      <li>The server runs the code, saves results to your storage every few minutes, and deletes itself when it is done or at the time limit, whichever comes first.</li>
      <li>A monthly budget in your account blocks new starts when it is used up. No access keys exist anywhere: AWS trusts this panel through a short-lived signed token.</li>
    </ol>`,
  });
}

function setup() {
  const panel = location.origin;
  return module("setup", {
    title: "Connect your AWS account", lamp: "red", count: "three steps", cls: "m-setup", defaultOpen: true,
    body: `<ol class="steps well">
      <li><h3>Create the Burstdeck stack</h3>
        <p><a href="burstdeck.json" download>Download the template</a>, <a href="https://console.aws.amazon.com/cloudformation/home#/stacks/create" target="_blank" rel="noopener">open CloudFormation</a>, choose Create stack and upload it. Use this panel address:</p>
        <div class="field"><code>${esc(panel)}</code><button class="key" data-act="copy" data-text="${esc(panel)}">Copy</button></div></li>
      <li><h3>Paste the connection line</h3>
        <p>When the stack is complete, copy <em>PanelConnection</em> from its Outputs tab.</p>
        <textarea id="connection" placeholder="region=…;start=…;control=…" spellcheck="false" autocomplete="off"></textarea>
        <button class="key light" data-act="connect">Connect</button></li>
      <li><h3>Run the setup check</h3>
        <p>Tests everything a first start needs, with a dry run that starts nothing.</p>
        <button class="key" data-act="check">Run the check</button><ul class="checks" id="checks"></ul></li>
    </ol>`,
  });
}

// ---------- the cover and the red button ----------
function wire() {
  for (const d of main.querySelectorAll("details[data-key]")) d.addEventListener("toggle", () => open.set(d.dataset.key, d.open));
  for (const btn of main.querySelectorAll(".redbutton")) {
    const housing = btn.closest(".housing");
    const label = housing.parentElement.querySelector(".arm-label");
    let start = 0, frame = 0;
    const set = (v) => btn.style.setProperty("--held", v);
    const release = () => { cancelAnimationFrame(frame); start = 0; delete btn.dataset.pressed; if (btn.dataset.done === undefined) set(0); };
    const tick = (t) => {
      if (!start) return;
      const p = Math.min(1, (t - start) / HOLD_MS);
      set(p);
      if (p < 1) { frame = requestAnimationFrame(tick); return; }
      btn.dataset.done = ""; label.textContent = "Approved. Starting…";
      approve(btn.dataset.id);
    };
    const press = (e) => {
      if (btn.disabled || btn.dataset.done !== undefined || start || housing.dataset.armed === undefined) return;
      e.preventDefault(); btn.dataset.pressed = "";
      start = performance.now(); frame = requestAnimationFrame(tick);
    };
    btn.addEventListener("pointerdown", press);
    btn.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) press(e); });
    for (const ev of ["pointerup", "pointerleave", "pointercancel", "keyup", "blur"]) btn.addEventListener(ev, release);
    btn.addEventListener("click", (e) => e.preventDefault());
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  }
}

function arm(cover) {
  const housing = cover.closest(".housing");
  const label = housing.parentElement.querySelector(".arm-label");
  const button = housing.querySelector(".redbutton");
  housing.dataset.armed = "";
  label.textContent = "Hold the red button";
  button.focus({ preventScroll: true });
  clearTimeout(housing.timer);
  housing.timer = setTimeout(() => { // the cover falls shut again if nothing happens
    if (button.dataset.done !== undefined) return;
    delete housing.dataset.armed; label.textContent = "Lift the cover to approve";
  }, ARM_MS);
}

async function approve(id) {
  const run = state.runs.find((r) => r.id === id);
  try {
    const r = await api(`runs/${id}/approve`, { terms: run.terms });
    if (r.state === "launch_failed") toast(r.error, "fault"); else toast("Approved. The server is starting.");
  } catch (e) { toast(e.message, "fault"); }
  for (const h of main.querySelectorAll(".housing[data-armed]")) delete h.dataset.armed;
  await refresh();
}

// ---------- other actions ----------
main.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  if (b.dataset.act === "arm") { e.preventDefault(); arm(b); return; }
  const id = b.dataset.id;
  b.disabled = true;
  try {
    switch (b.dataset.act) {
      case "request": await api("runs", { recipeId: id }); open.set("wait", true); toast("Price ready. Check it under Waiting for you."); break;
      case "reject": await api(`runs/${id}/reject`, {}); toast("Rejected. Nothing was started."); break;
      case "requote": await api(`runs/${id}/requote`, {}); break;
      case "stop": await api(`runs/${id}/stop`, {}); toast("Stopping. The server saves its results first."); break;
      case "board": await api("board", {}); break;
      case "spend": await api("spend", {}); break;
      case "copy": await navigator.clipboard.writeText(b.dataset.text); toast("Copied."); b.disabled = false; return;
      case "connect": await api("connect", { connection: $("#connection").value }); toast("Connected. Now run the setup check."); break;
      case "check": {
        const r = await api("check", {});
        $("#checks").innerHTML = r.checks.map((c) => `<li><span class="lamp" data-on="${c.ok ? "green" : "red"}"></span><span>${esc(CHECK_NAMES[c.id] || c.id)}: ${esc(c.detail)}</span></li>`).join("");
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

const CHECK_NAMES = {
  "panel-url": "Panel address", connected: "Connection", trust: "AWS trusts the panel", "default-network": "Default network",
  "quota-on-demand": "On-demand quota", "quota-spot": "Spot quota", "spot-role": "Spot service role",
  "start-dry-run": "Test start", "start-role-is-narrow": "Start role is narrow",
};

async function refresh() {
  // Do not redraw under a finger that is lifting the cover or holding the button.
  if (main.querySelector(".housing[data-armed]")) return;
  try {
    state = await api("state");
    render();
  } catch (e) {
    main.innerHTML = `<p class="quiet-empty well">${esc(e.message)}</p>`;
  }
}

// ---------- the film behind the glass, and its sound switch (off until you switch it on) ----------
const film = $("#lab-film");
const soundBtn = $("#sound");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
function setupFilm() {
  film.addEventListener("loadeddata", () => {
    film.hidden = false; soundBtn.hidden = false;
    $("#window").classList.add("has-film");
    if (!calm.matches) film.play().catch(() => {});
  }, { once: true });
  film.addEventListener("error", () => { film.remove(); }, true);
  film.load();
  soundBtn.addEventListener("click", () => {
    const on = soundBtn.getAttribute("aria-pressed") !== "true";
    soundBtn.setAttribute("aria-pressed", String(on));
    film.muted = !on;
    if (on) { film.volume = 0.5; film.play().catch(() => {}); }
  });
  calm.addEventListener("change", () => (calm.matches ? film.pause() : film.play().catch(() => {})));
}
setupFilm();

// ---------- preview with sample data (design review only, clearly labelled) ----------
function previewApi(path) {
  if (path === "state") return SAMPLE(new Date());
  if (path.endsWith("/approve")) return { state: "starting" };
  return {};
}
if (preview) $("#preview-note").hidden = false;
wide.addEventListener("change", () => { open.clear(); if (state) render(); });

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 30_000);
