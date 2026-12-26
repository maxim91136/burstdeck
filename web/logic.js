// The panel's pure logic: no page, no network, no storage. app.js draws with it; tests/logic.test.mjs
// checks it in Node. Everything that decides a number, a name or "is this stale?" belongs here.

export const SKINS = ["nacht", "studio", "labor", "kristall", "bauhaus"];
export const FIRST_SKIN = "kristall";
/** A skin someone picked stays theirs; everyone else starts in Kristall. */
export const chooseSkin = (saved) => (SKINS.includes(saved) ? saved : FIRST_SKIN);

/** Kinds of server in the form: normal, more memory, lots of memory. */
export const FAMILIES = [["c7a", "normal"], ["m7a", "more"], ["r7a", "lots"]];

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const money = (lang, cents) => new Intl.NumberFormat(lang, { style: "currency", currency: "USD" }).format(cents / 100);
export const microUsd = (lang, m) => new Intl.NumberFormat(lang, { style: "currency", currency: "USD", minimumFractionDigits: 4 }).format(m / 1e6);

/** A clock time alone only for today; anything older carries its date, so "22:51" never passes for this afternoon. */
export function clock(lang, iso, now = new Date()) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString(lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Clock times a job writes as "13:09 UTC" shown in the viewer's own time zone ("14:09"). `ref` (ISO) gives the UTC date. */
export function utcToLocal(lang, text, ref = new Date().toISOString()) {
  const day = new Date(ref).toISOString().slice(0, 10);
  return String(text ?? "").replace(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s?UTC\b/g, (_, h, m) =>
    new Date(`${day}T${h.padStart(2, "0")}:${m}:00Z`).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }));
}

/** Whole minutes from a to b, never negative. */
export const mins = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000));

export const slug = (n) => (n || "").toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
  .normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "job";

/** The smallest catalog server of the chosen kind with at least the chosen number of cores (never bare metal). */
export function pickType(types, cores, mem) {
  const fam = FAMILIES.find(([, m]) => m === mem)[0];
  const list = types.filter((t) => t.type.startsWith(fam + ".") && !t.type.includes("metal")).sort((a, b) => a.vcpu - b.vcpu);
  return list.find((t) => t.vcpu >= cores) || list.at(-1);
}

/** A job from a link never takes the place of another one: a fork shares name and commit with the original. */
function linkedId(d, taken) {
  const base = `link-${slug(d.name).slice(0, 24)}-${d.commit.slice(0, 6)}`;
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** The job the form describes, as the API stores it. */
export function recipeFromDraft(d, types, taken = []) {
  // An edited job keeps its id, so it is changed in place and not stored a second time.
  const id = d.id || (d.linked ? linkedId(d, taken) : [d.template || slug(d.name), d.commit.slice(0, 6)].join("-").slice(0, 40));
  return {
    id, name: (d.name || "").trim(), repo: d.repo, commit: d.commit, setup: d.setup || "", run: (d.run || "").trim(),
    workdir: (d.workdir || ".").trim() || ".",
    outputs: d.outputs === "custom" ? (d.patterns || "").split("\n").map((x) => x.trim()).filter(Boolean) : ["**"],
    ...(d.progressFile?.trim() ? { progressFile: d.progressFile.trim() } : {}),
    type: d.type || pickType(types, d.cores, d.mem).type, market: d.spot ? "spot" : "on-demand", hours: Number(d.hours), diskGiB: Number(d.diskGiB || 16),
    ...(d.private ? { private: true } : {}), ...(d.linked ? { fromLink: true } : {}),
  };
}

/** The other way round: a saved job as the form shows it, for editing. */
export function draftFromRecipe(r, types) {
  const t = types.find((x) => x.type === r.type);
  const mem = FAMILIES.find(([fam]) => r.type.startsWith(`${fam}.`))?.[1] || "normal";
  const cores = t?.vcpu || 8;
  const all = !r.outputs || (r.outputs.length === 1 && r.outputs[0] === "**");
  return {
    id: r.id, name: r.name, repo: r.repo || "", commit: r.commit, setup: r.setup || "", run: r.run || "", workdir: r.workdir || ".",
    progressFile: r.progressFile || "", outputs: all ? "all" : "custom", patterns: all ? "" : r.outputs.join("\n"),
    cores, mem, type: pickType(types, cores, mem)?.type === r.type ? "" : r.type,
    spot: r.market !== "on-demand", hours: r.hours, diskGiB: r.diskGiB || 16, private: Boolean(r.private), linked: Boolean(r.fromLink),
  };
}

// ---------- a job in a link ----------
export const JOB_LINK = "https://burstdeck.dev/#job?";
const JOB_TEXT = { repo: 300, name: 80, run: 1000, setup: 1000, dir: 200, progress: 200 };
// Characters that make a text look different from what it is: control, invisible, blank and direction marks.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{DI}\u2800]|(?! )\p{Zs}/u;
// The same shape the panel accepts, letter by letter: no look-alike letters from other alphabets, no port, no login.
const okRepo = (v) => /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[A-Za-z0-9._~-]+){2,}$/.test(v) && !v.split("/").includes("..");

/** Everything a job link says, as query text. Private code stays out: a stranger could not open it anyway. */
export function jobQuery(d) {
  const q = new URLSearchParams();
  const put = (k, v, unless) => { if (v !== undefined && v !== "" && v !== unless) q.set(k, v); };
  put("repo", d.repo); put("name", d.name); put("run", d.run); put("setup", d.setup); put("dir", d.workdir, "."); put("progress", d.progressFile);
  put("cores", d.cores); put("type", d.type); put("hours", d.hours);
  return q.toString();
}

/**
 * The job in this address, as a draft for the form, or null. Public page: burstdeck.dev/#job?repo=… (never sent to a
 * server); own panel: /?job=… (a login in between would lose the part after #). Anyone can write such a link, so it
 * only fills in the form: a text that is too long, hidden characters or an address that is not plain https drop it all.
 */
export function jobFromUrl(loc, types, limits) {
  const hash = loc.hash || "";
  const raw = hash.startsWith("#job?") ? hash.slice(5) : new URLSearchParams(loc.search || "").get("job");
  if (!raw || raw.length > 6000) return null;
  const q = new URLSearchParams(raw), v = {};
  for (const [k, max] of Object.entries(JOB_TEXT)) {
    v[k] = (q.get(k) || "").trim();
    if (v[k].length > max || HIDDEN.test(v[k])) return null;
  }
  if (!okRepo(v.repo)) return null;
  const whole = (k, min, max, or) => { const n = Number(q.get(k)); return q.get(k) && Number.isInteger(n) && n >= min && n <= max ? n : or; };
  const type = types.find((t) => t.type === q.get("type"));
  return {
    repo: v.repo, name: v.name, run: v.run, setup: v.setup, workdir: v.dir || ".", progressFile: v.progress,
    cores: type?.vcpu || whole("cores", 1, Math.max(...types.map((t) => t.vcpu)), 8), type: type?.type || "", mem: "normal",
    hours: whole("hours", 1, limits.maxHours, 1), spot: true, outputs: "all", linked: true,
  };
}

/** The address of someone's own panel as typed: https and nothing but the host. Null when it is not one. */
export function panelOrigin(text) {
  const v = String(text || "").trim();
  try { const u = new URL(/^[a-z]+:\/\//i.test(v) ? v : `https://${v}`); return u.protocol === "https:" && u.hostname.includes(".") && !u.username && !/^(www\.)?burstdeck\.dev$/.test(u.hostname) ? u.origin : null; } catch { return null; }
}

/** The button for a README, as Markdown. */
export const jobBadge = (query) => `[![Run with Burstdeck](https://burstdeck.dev/badge.svg)](${JOB_LINK}${query})`;

export const SPEND_MAX_AGE_MS = 6 * 3600_000;
export const BOARD_MAX_AGE_MS = 3600_000;
export const QUOTE_MAX_AGE_MS = 10 * 60_000;
export const BUDGET_MAX_AGE_MS = 10 * 60_000;

/**
 * What the page should fetch fresh by itself: the price board older than 1 h, a budget once read and older than
 * 10 minutes (it may have been changed in AWS meanwhile; reading it is free), and every waiting request whose price is older than 10 minutes. Each key only once per page (done).
 * Returns [{ key, path }] in that order.
 */
export function staleWork(state, nowMs, done = new Set()) {
  const age = (iso) => nowMs - Date.parse(iso);
  const out = [];
  // Only what is free renews itself. The month cost costs 0.01 $ per request at AWS: only a tap asks.
  for (const [key, v, max] of [["board", state.board, BOARD_MAX_AGE_MS], ["budget", state.budget, BUDGET_MAX_AGE_MS]]) {
    if (v?.at && age(v.at) > max && !done.has(key)) out.push({ key, path: key });
  }
  for (const r of state.runs || []) {
    if (r.state !== "requested" || !r.quotedAt || !(age(r.quotedAt) > QUOTE_MAX_AGE_MS)) continue;
    const key = `requote:${r.id}:${r.quotedAt}`;
    if (!done.has(key)) out.push({ key, path: `runs/${r.id}/requote` });
  }
  return out;
}

export const REPORT_MAIL = "kontakt@burstdeck.dev";

/**
 * "Report a problem": a mailto link with a prepared message. Only technical facts for finding the fault
 * (page, language, style, device, screen, time); no jobs, no repository, no account. Nothing is sent
 * until the person presses send in their own mail program.
 */
export function reportHref(T, info) {
  const rows = [
    `${T.reportPage}: ${info.page}`,
    `${T.reportLang}: ${info.lang}`,
    `${T.reportSkin}: ${info.skin}`,
    `${T.reportDevice}: ${String(info.device || "").slice(0, 220)}`,
    `${T.reportScreen}: ${info.width} x ${info.height}`,
    `${T.reportTime}: ${info.time}`,
  ];
  const body = `${T.reportIntro}\n\n\n\n----\n${rows.join("\n")}\n`;
  return `mailto:${REPORT_MAIL}?subject=${encodeURIComponent(T.reportSubject)}&body=${encodeURIComponent(body)}`;
}

/** The public showcase: burstdeck.dev (and www), or #showcase for a local look. Never the real panel's address. */
export const isShowcase = (loc) => /^(www\.)?burstdeck\.dev$/.test(loc.hostname) || (loc.hash || "").startsWith("#showcase");

/** Past runs at a glance: the newest three that really ran (they have results); everything else behind one tap. */
export function pastAtAGlance(runs, shown = 3, max = 30) {
  const ran = runs.filter((r) => r.launchedAt);
  const first = (ran.length ? ran : runs).slice(0, shown);
  return { first, rest: runs.filter((r) => !first.includes(r)).slice(0, max) };
}

/** Where strangers start: the install guide in the public repository. */
export const INSTALL_URL = "https://github.com/maxim91136/burstdeck/blob/main/INSTALL.md";
/** The install guide in the reader's language: German for German, English for everyone else. */
export const installUrl = (lang) => (lang === "de" ? INSTALL_URL.replace("INSTALL.md", "INSTALL.de.md") : INSTALL_URL);
export const DEPLOY_URL = "https://deploy.workers.cloudflare.com/?url=https://github.com/maxim91136/burstdeck";

/** Plain text split into sentences, so each can stand on its own line. Keeps "burstdeck.dev" and "/api/health" whole. */
export function sentences(text) {
  return String(text).split(/(?<=[.!?])\s+(?=\S)/).map((x) => x.trim()).filter(Boolean);
}
