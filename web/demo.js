// The demo behind the preview and burstdeck.dev: the same answers as the real panel's API, but made up and
// kept in memory for this page. "Get the price" builds a ticket for exactly that job, approving moves it to
// "Running", rejecting removes it. Nothing leaves the browser, no server starts anywhere. What an approved run then
// does is real: the visitor's browser estimates π (pi.js), and app.js reports here how far it is.
import { SAMPLE, PER_CORE, SAMPLE_SPOT } from "./sample.js";
import { TYPES } from "./catalog.generated.js";

// The sample's regions and how much dearer each is than the cheapest (Ohio), like the sample ticket.
const REGION_FACTORS = [["us-east-2", 1], ["us-east-1", 1.004], ["eu-north-1", 1.052], ["eu-central-1", 1.085], ["eu-west-1", 1.117], ["us-west-2", 1.139]];
const DISK_USD_PER_GIB_HOUR = 0.08 / 730; // gp3, per GiB-month
const IPV4_USD_PER_HOUR = 0.005;

const OPEN = ["requested", "launching", "starting", "running", "ending", "stopping"];

const WORDS = {
  de: { busy: "Für diesen Job wartet oder läuft schon ein Lauf (Demo).", unknown: "Diesen Job gibt es in der Demo nicht." },
  en: { busy: "This job already has a run waiting or running (demo).", unknown: "This job does not exist in the demo." },
};

/** Price of one run in micro-US$: every core for the full time limit, plus disk and the public IPv4 address. */
export function demoPrice(type, hours, market, diskGiB = 16, factor = 1) {
  const t = TYPES.find((x) => x.type === type);
  const fam = type.split(".")[0];
  const perCore = (PER_CORE[fam] ?? 0.05) * factor * (market === "spot" ? SAMPLE_SPOT : 1);
  const usd = t.vcpu * perCore * hours + diskGiB * DISK_USD_PER_GIB_HOUR * hours + IPV4_USD_PER_HOUR * hours;
  return { maxMicro: Math.ceil(usd * 1e6), perCoreHourMicro: Math.round(perCore * 1e6), cores: t.vcpu };
}

export class Demo {
  constructor({ now = () => new Date(), lang = () => "en", location: loc = { hash: "#preview" } } = {}) {
    this.now = now; this.lang = lang; this.loc = loc;
    this.region = null; this.market = "spot"; // the sample's own waiting ticket
    this.removed = new Set(); // runs rejected in the demo
    this.started = new Map(); // id -> the run as it looks after approval
    this.tickets = []; // tickets made by "Get the price"
    this.recipes = []; // jobs saved in the demo
    this.gone = new Set(); // jobs deleted in the demo
    this.n = 0;
  }

  words() { return WORDS[this.lang()] || WORDS.en; }

  ticket(recipe, market = "spot", region = null) {
    const now = this.now();
    const hours = Number(recipe.hours) || 1, diskGiB = Number(recipe.diskGiB) || 16;
    const options = REGION_FACTORS.map(([r, f]) => ({ region: r, ...demoPrice(recipe.type, hours, market, diskGiB, f) }))
      .map((o) => ({ region: o.region, maxCents: Math.ceil(o.maxMicro / 10_000), p: o }));
    const chosen = options.find((o) => o.region === region) || options[0];
    const other = market === "spot" ? "on-demand" : "spot";
    const alt = demoPrice(recipe.type, hours, other, diskGiB, REGION_FACTORS.find(([r]) => r === chosen.region)[1]);
    return {
      sample: true, id: this.ticketId(recipe.id), recipeId: recipe.id, recipeName: recipe.name, type: recipe.type, market, hours, diskGiB,
      repo: recipe.repo || "https://github.com/maxim91136/burstdeck-examples", commit: recipe.commit || "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39",
      state: "requested", requestedAt: now.toISOString(), quotedAt: now.toISOString(), maxCents: chosen.maxCents, terms: "demo",
      // Like the panel: the ticket knows the job, a private one asks for the token, one from a link says so.
      recipe: { run: recipe.run, setup: recipe.setup, workdir: recipe.workdir, private: recipe.private === true, fromLink: recipe.fromLink === true },
      alt: { market: other, maxCents: Math.ceil(alt.maxMicro / 10_000) }, region: chosen.region, pinnedRegion: region,
      options: options.map(({ region: r, maxCents }) => ({ region: r, maxCents })), unpriced: [], regionCount: options.length, dearer: [],
      capacity: { quota: 192 },
      quote: { cores: chosen.p.cores, maxMicro: chosen.p.maxMicro, perCoreHourMicro: chosen.p.perCoreHourMicro, asOf: now.toISOString(), excludes: [] },
    };
  }

  ticketId(recipeId) {
    const own = this.tickets.find((t) => t.recipeId === recipeId && !this.finished(t.id));
    return own ? own.id : `demo${String(++this.n).padStart(4, "0")}${recipeId.replace(/[^a-z0-9]/g, "").slice(0, 8)}`;
  }

  finished(id) { return this.started.has(id) && !OPEN.includes(this.started.get(id).state); }

  /** How far the browser's own computation for a run is (called by the page). */
  report(id, change) {
    const run = this.started.get(id);
    if (!run || this.removed.has(id)) return;
    const next = { ...run, ...change };
    if (!OPEN.includes(next.state)) next.endedAt ||= this.now().toISOString();
    // Like the panel: hourly price times time used, at the sample price.
    const ms = (next.endedAt ? Date.parse(next.endedAt) : this.now().getTime()) - Date.parse(next.launchedAt);
    next.spentCentsUpTo = Math.ceil((next.quote.maxMicro * Math.min(1, ms / (next.hours * 3600_000))) / 10_000);
    this.started.set(id, next);
  }

  /** The demo's state: the sample, plus what happened on this page. */
  state() {
    const s = SAMPLE(this.now(), this.lang(), this.region, this.market);
    const mine = new Map(this.recipes.map((r) => [r.id, r])); // an edited sample job takes the place of the original
    s.recipes = [...s.recipes.map((r) => mine.get(r.id) || r), ...this.recipes.filter((r) => !s.recipes.some((x) => x.id === r.id))].filter((r) => !this.gone.has(r.id));
    const runs = [...this.tickets, ...s.runs]
      .filter((r) => !this.removed.has(r.id))
      .map((r) => this.started.get(r.id) || r)
      .map((r) => (this.inputs?.has(r.id) ? { ...r, inputs: this.inputs.get(r.id) } : r));
    s.runs = runs;
    return s;
  }

  start(run) {
    const now = this.now();
    return {
      ...run, state: "starting", launchedAt: now.toISOString(), deadlineAt: new Date(now.getTime() + run.hours * 3600_000).toISOString(),
      spentCentsUpTo: 0, instanceId: `i-0demo${run.id.slice(-10)}`,
    };
  }

  /** Answers like the panel's API. Throws like it, too, with a message for the person. */
  handle(path, body = {}) {
    if (path === "state") return this.state();
    const s = this.state();
    const del = path.match(/^recipes\/([a-z0-9-]+)\/delete$/);
    if (del) {
      if (s.runs.some((r) => r.recipeId === del[1] && OPEN.includes(r.state))) throw Object.assign(new Error(this.words().busy), { status: 409 });
      this.gone.add(del[1]); this.recipes = this.recipes.filter((r) => r.id !== del[1]);
      return { ok: true };
    }
    if (path === "runs/clear") {
      const old = s.runs.filter((r) => !OPEN.includes(r.state) && !r.launchedAt);
      for (const r of old) this.removed.add(r.id);
      return { ok: true, removed: old.length };
    }
    if (path === "runs") {
      const recipe = s.recipes.find((r) => r.id === body.recipeId);
      if (!recipe) throw Object.assign(new Error(this.words().unknown), { status: 404 });
      const open = s.runs.find((r) => r.recipeId === recipe.id && OPEN.includes(r.state));
      if (open) throw Object.assign(new Error(this.words().busy), { status: 409, runId: open.id });
      const t = this.ticket(recipe, body.market || "spot");
      this.tickets = [t, ...this.tickets.filter((x) => x.recipeId !== recipe.id || this.finished(x.id))];
      this.removed.delete(t.id); this.started.delete(t.id);
      return t;
    }
    if (path === "recipes") {
      const r = { ...body, sample: true };
      this.recipes = [...this.recipes.filter((x) => x.id !== r.id), r];
      return r;
    }
    // Input files in the showcase: only name, size and checksum, read in the browser. Nothing is sent anywhere.
    const f = path.match(/^runs\/([^/]+)\/inputs$/);
    if (f) {
      this.inputs ||= new Map();
      const list = (this.inputs.get(f[1]) || []).filter((x) => x.name !== body.name);
      this.inputs.set(f[1], body.remove ? list : [...list, { name: body.name, bytes: body.bytes, sha256: body.sha256, uploadedAt: this.now().toISOString() }]);
      return {};
    }
    const m = path.match(/^runs\/([^/]+)\/(approve|reject|requote|result|stop|remove)$/);
    if (!m) return {};
    const [, id, act] = m;
    const run = s.runs.find((r) => r.id === id);
    if (act === "result") return {};
    if (!run) return {};
    if (act === "approve") { this.started.set(id, this.start(run)); return { state: "starting" }; }
    if (act === "reject") { this.removed.add(id); return { state: "rejected" }; }
    if (act === "remove") {
      if (OPEN.includes(run.state)) throw Object.assign(new Error(this.words().busy), { status: 409 });
      this.removed.add(id); return { ok: true, removed: 1 };
    }
    if (act === "stop") { this.removed.add(id); return { state: "stopped" }; }
    if (act === "requote") {
      const own = this.tickets.findIndex((t) => t.id === id);
      if (own >= 0) {
        const recipe = s.recipes.find((r) => r.id === run.recipeId) || run;
        this.tickets[own] = { ...this.ticket(recipe, body.market || run.market, body.region || run.pinnedRegion), id };
        return this.tickets[own];
      }
      if (body.region) this.region = body.region;
      if (body.market) this.market = body.market;
      return {};
    }
    return {};
  }
}
