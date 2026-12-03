// The heart of the panel: recipes, quotes, approvals, launches and the watchdog.
// Runs inside one Durable Object, so every decision about a run happens in one place, one at a time.
//
// Life of a run:
//   requested ─approve─▶ launching ─▶ starting ─▶ running ─▶ ending ─▶ done | failed | timeout | stopped | interrupted
//       │                    └──▶ launch_failed                 │
//       ├─reject─▶ rejected                                     └─stop─▶ stopping ─▶ stopped
//       └─24 h───▶ expired
// "ending" and "stopping" exist because a server needs a minute to save and shut down (Pitfall 10):
// the panel never shows "finished" while the server still exists.
import { getType, quote, approvalTerms, TYPE_NAMES, rankPerCore } from "../shared/catalog.js";
import { checkRecipe, normalizeRecipe } from "../shared/recipe.js";
import { renderUserData, BUCKET, REGION } from "../shared/userdata.js";
import * as aws from "./aws.js";
import * as prices from "./prices.js";
import { createKey, mintToken, discovery, jwks } from "./oidc.js";

export class DeckError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export const QUOTE_VALID_MS = 10 * 60_000;
export const REQUEST_VALID_MS = 24 * 3600_000;
export const GRACE_MS = 15 * 60_000;        // after the hard limit, the panel terminates the server itself
export const REPORT_WITHIN_MS = 20 * 60_000; // a server that has not written to S3 by then is terminated
export const ORPHAN_AFTER_MS = 60 * 60_000;
export const MAX_RUNS = 100;
const ACTIVE = new Set(["launching", "starting", "running", "ending", "stopping"]);
const FINAL_PHASES = new Set(["done", "failed", "timeout", "stopped"]);
const QUOTA = { "on-demand": "L-1216C47A", spot: "L-34B43A08" }; // vCPU quotas for standard instance families
const QUOTA_URL = (region) => `https://${region}.console.aws.amazon.com/servicequotas/home/services/ec2/quotas`;

const CONNECTION = {
  region: REGION,
  start: /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@-]{1,64}$/,
  control: /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@-]{1,64}$/,
  bucket: BUCKET,
  securityGroup: /^sg-[0-9a-f]{8,17}$/,
  profile: /^arn:aws[a-z-]*:iam::\d{12}:instance-profile\/[\w+=,.@-]{1,128}$/,
  budget: /^[\w.:-]{1,100}$/,
};

export function parseConnection(line) {
  const out = {};
  for (const part of String(line || "").trim().split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  const problems = Object.entries(CONNECTION).filter(([k, re]) => !re.test(out[k] || "")).map(([k]) => k);
  if (problems.length) throw new DeckError(400, `This does not look like the PanelConnection output of the Burstdeck stack (check: ${problems.join(", ")}).`);
  return Object.fromEntries(Object.keys(CONNECTION).map((k) => [k, out[k]]));
}

const newId = () => {
  const a = "abcdefghijkmnpqrstuvwxyz23456789";
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => a[b % a.length]).join("");
};

/** Turns an AWS error into a sentence a person can act on. */
export function explain(e, { region } = {}) {
  const msg = e?.awsMessage || e?.message || String(e);
  switch (e?.code) {
    case "UnauthorizedOperation":
    case "AccessDenied":
      if (/service control policy/i.test(msg))
        return "Your AWS organization blocks this with a service control policy (common on new accounts, especially for Spot). See the guide, section 'Organization blocks'.";
      return `AWS refused: a permission is missing. Run the setup check. (${e.code})`;
    case "InvalidIdentityToken":
    case "IDPCommunicationError":
      return "AWS could not verify the panel. Check that the stack's PanelUrl is exactly this panel's address and that /.well-known/ is reachable without login.";
    case "VcpuLimitExceeded":
    case "MaxSpotInstanceCountExceeded":
      return `Your AWS vCPU quota is too small for this server. Request more at ${QUOTA_URL(region || "us-east-1")} (approval can take hours).`;
    case "InsufficientInstanceCapacity":
      return "AWS has no free capacity for this server type right now. Try another type or later.";
    case "SpotMaxPriceTooLow":
      return "The Spot price rose above the approved maximum. Request a new quote.";
    case "AuthFailure.ServiceLinkedRoleCreationNotPermitted":
      return "Spot needs its service role once per account. Update the Burstdeck stack with 'Create the Spot service role' = Yes.";
    case "OptInRequired":
      return "This AWS account is not fully activated yet. Finish the sign-up in the AWS console.";
    default:
      return `AWS: ${e?.code || "error"}: ${msg}`.slice(0, 300);
  }
}

export class Deck {
  /** storage: Durable Object storage (get/put); env: { PANEL_URL }; fetch, now: injectable for tests. */
  constructor({ storage, env, fetch: fetchFn = fetch, now = () => new Date() }) {
    this.storage = storage;
    this.env = env;
    this.ctx = { fetch: fetchFn, now };
    this.creds = new Map();
    this.queue = Promise.resolve();
    // Every method that changes state runs strictly one after another, so a double tap or a watchdog
    // round in the middle of a launch can never act on an outdated copy of the state.
    for (const m of ["connect", "saveRecipe", "deleteRecipe", "request", "requote", "reject", "approve", "stop", "reconcile", "priceBoard", "spend"]) {
      const fn = this[m].bind(this);
      this[m] = (...args) => this.exclusive(() => fn(...args));
    }
  }

  exclusive(fn) {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  get issuer() { return (this.env.PANEL_URL || "").replace(/\/+$/, ""); }

  // ---- storage --------------------------------------------------------------------------------------
  async load() {
    const [config, recipes, runs, cache] = await Promise.all(["config", "recipes", "runs", "cache"].map((k) => this.storage.get(k)));
    return { config: config || null, recipes: recipes || {}, runs: runs || {}, cache: cache || {} };
  }
  async save(s) {
    // Keep every unfinished run and the newest finished ones.
    const runs = Object.values(s.runs);
    if (runs.length > MAX_RUNS) {
      const done = runs.filter((r) => !ACTIVE.has(r.state) && r.state !== "requested").sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
      for (const r of done.slice(0, runs.length - MAX_RUNS)) delete s.runs[r.id];
    }
    await this.storage.put({ config: s.config, recipes: s.recipes, runs: s.runs, cache: s.cache });
  }
  async key() {
    let k = await this.storage.get("key");
    if (!k) { k = await createKey(); await this.storage.put("key", k); }
    return k;
  }

  // ---- OIDC endpoints (public: AWS fetches them) ------------------------------------------------------
  async discovery() {
    if (!/^https:\/\/[a-z0-9.-]+$/.test(this.issuer)) throw new DeckError(503, "PANEL_URL is not set.");
    return discovery(this.issuer);
  }
  async jwks() { return jwks(await this.key()); }

  // ---- credentials ------------------------------------------------------------------------------------
  async credsFor(config, kind, tags = {}) {
    const cacheKey = kind === "control" ? "control" : null;
    const c = cacheKey && this.creds.get(cacheKey);
    if (c && Date.parse(c.expiration) - this.ctx.now().getTime() > 60_000) return c;
    const token = await mintToken(await this.key(), { issuer: this.issuer, kind, ...tags, now: this.ctx.now() });
    const creds = await aws.assumeRole(this.ctx, {
      region: config.region, roleArn: kind === "start" ? config.start : config.control, token,
      session: kind === "start" ? `burstdeck-${tags.run}` : "burstdeck-control",
    });
    if (cacheKey) this.creds.set(cacheKey, creds);
    return creds;
  }

  // ---- read ---------------------------------------------------------------------------------------------
  async state() {
    const s = await this.load();
    const now = this.ctx.now();
    const runs = Object.values(s.runs).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)).slice(0, 50).map((r) => ({ ...r, ...this.spentSoFar(r, now) }));
    return {
      now: now.toISOString(),
      configured: Boolean(s.config),
      region: s.config?.region || null,
      recipes: Object.values(s.recipes).sort((a, b) => a.name.localeCompare(b.name)),
      runs,
      spend: s.cache.spend || null,
      board: s.cache.board || null,
      quotas: s.cache.quotas || null,
    };
  }

  /** Upper-bound estimate of what a run has cost so far: quoted hourly price × hours started (at most the cap). */
  spentSoFar(run, now) {
    if (!run.launchedAt || !run.quote) return {};
    const end = run.endedAt ? Date.parse(run.endedAt) : now.getTime();
    const hours = Math.min(run.hours, Math.max(0, (end - Date.parse(run.launchedAt)) / 3600_000));
    const micro = Math.ceil(run.quote.maxMicro * (hours / run.hours));
    return { spentCentsUpTo: Math.ceil(micro / 10_000), spentAsOf: new Date(Math.min(end, now.getTime())).toISOString() };
  }

  // ---- setup ----------------------------------------------------------------------------------------------
  async connect(line) {
    const config = parseConnection(line);
    const s = await this.load();
    s.config = config;
    this.creds.clear();
    await this.save(s);
    return { ok: true, region: config.region };
  }

  async saveRecipe(input) {
    const problems = checkRecipe(input);
    if (problems.length) throw new DeckError(400, "The recipe has problems.", { problems });
    const s = await this.load();
    s.recipes[input.id] = { ...normalizeRecipe(input), updatedAt: this.ctx.now().toISOString() };
    await this.save(s);
    return s.recipes[input.id];
  }

  async deleteRecipe(id) {
    const s = await this.load();
    if (!s.recipes[id]) throw new DeckError(404, "No such recipe.");
    if (Object.values(s.runs).some((r) => r.recipeId === id && (ACTIVE.has(r.state) || r.state === "requested")))
      throw new DeckError(409, "This recipe has a run that is not finished.");
    delete s.recipes[id];
    await this.save(s);
    return { ok: true };
  }

  // ---- quote and request ------------------------------------------------------------------------------------
  async cachedPrice(s, key, maxAgeMs, load) {
    const hit = s.cache.prices?.[key];
    if (hit && this.ctx.now().getTime() - Date.parse(hit.at) < maxAgeMs) return hit;
    const v = await load();
    if (v) (s.cache.prices ||= {})[key] = v;
    return v;
  }

  async buildQuote(s, recipe) {
    const c = await this.credsFor(s.config, "control");
    const region = s.config.region;
    const compute = recipe.market === "spot"
      ? await prices.spotHourly(this.ctx, c, region, recipe.type)
      : await this.cachedPrice(s, `od:${region}:${recipe.type}`, 3600_000, () => prices.onDemandHourly(this.ctx, c, region, recipe.type));
    const disk = await this.cachedPrice(s, `gp3:${region}`, 24 * 3600_000, () => prices.diskPerGiBMonth(this.ctx, c, region));
    const ipv4 = await this.cachedPrice(s, `ipv4:${region}`, 24 * 3600_000, () => prices.publicIpv4Hourly(this.ctx, c, region));
    const missing = [!compute && `${recipe.type} (${recipe.market})`, !disk && "disk", !ipv4 && "public IPv4"].filter(Boolean);
    if (missing.length) throw new DeckError(409, `AWS returned no price for: ${missing.join(", ")} in ${region}. Without a price there is no start.`);
    const q = quote({ type: recipe.type, market: recipe.market, hours: recipe.hours, diskGiB: recipe.diskGiB, prices: { compute, disk, ipv4 } });
    return { q, compute };
  }

  async checkCapacity(s, run) {
    const c = await this.credsFor(s.config, "control");
    const quota = await aws.serviceQuota(this.ctx, c, s.config.region, QUOTA[run.market]).catch(() => null);
    const busy = Object.values(s.runs).filter((r) => ACTIVE.has(r.state) && r.market === run.market).reduce((n, r) => n + getType(r.type).vcpu, 0);
    (s.cache.quotas ||= {})[run.market] = { vcpu: quota, at: this.ctx.now().toISOString() };
    const need = getType(run.type).vcpu;
    if (quota !== null && busy + need > quota)
      throw new DeckError(409, `This needs ${need} vCPU, ${busy} are in use by Burstdeck and your ${run.market} quota is ${quota}. Request more at ${QUOTA_URL(s.config.region)} (approval can take hours).`);
    return { quota, busy, need };
  }

  async request(recipeId) {
    const s = await this.load();
    if (!s.config) throw new DeckError(409, "Connect your AWS account first.");
    const recipe = s.recipes[recipeId];
    if (!recipe) throw new DeckError(404, "No such recipe.");
    const open = Object.values(s.runs).find((r) => r.recipeId === recipeId && (ACTIVE.has(r.state) || r.state === "requested"));
    if (open) throw new DeckError(409, "This recipe already has a run waiting or running.", { runId: open.id });
    const now = this.ctx.now().toISOString();
    const run = {
      id: newId(), recipeId, recipeName: recipe.name, recipe: normalizeRecipe(recipe),
      repo: recipe.repo, commit: recipe.commit, type: recipe.type, market: recipe.market, hours: recipe.hours, diskGiB: recipe.diskGiB,
      state: "requested", requestedAt: now, events: [],
    };
    await this.fillQuote(s, run);
    s.runs[run.id] = run;
    event(run, now, "requested", `Max ${fmtCents(run.maxCents)} for ${run.hours} h on ${run.type} (${run.market}), prices as of ${run.quote.asOf}`);
    await this.save(s);
    return run;
  }

  async fillQuote(s, run) {
    const { q, compute } = await this.buildQuote(s, run);
    run.capacity = await this.checkCapacity(s, run);
    run.quote = q;
    run.maxCents = q.maxCents;
    run.spotMaxUsdPerHour = run.market === "spot" ? compute.usdPerHour : "";
    run.quotedAt = this.ctx.now().toISOString();
    run.terms = approvalTerms(run);
  }

  async requote(runId) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run || run.state !== "requested") throw new DeckError(409, "Only a waiting request can get a new quote.");
    await this.fillQuote(s, run);
    event(run, run.quotedAt, "requoted", `Max ${fmtCents(run.maxCents)}, prices as of ${run.quote.asOf}`);
    await this.save(s);
    return run;
  }

  async reject(runId) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run || run.state !== "requested") throw new DeckError(409, "Only a waiting request can be rejected.");
    run.state = "rejected";
    event(run, this.ctx.now().toISOString(), "rejected", "Rejected by you. Nothing was started.");
    await this.save(s);
    return run;
  }

  // ---- approve and launch ------------------------------------------------------------------------------------
  async approve(runId, terms) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run) throw new DeckError(404, "No such run.");
    if (run.state !== "requested") throw new DeckError(409, `This run is ${run.state}; only a waiting request can be approved.`);
    if (terms !== run.terms || terms !== approvalTerms(run)) throw new DeckError(409, "What you approved is not what is waiting. Reload and look again.");
    const now = this.ctx.now();
    if (now.getTime() - Date.parse(run.quotedAt) > QUOTE_VALID_MS) throw new DeckError(409, "The price is older than 10 minutes. Get a new quote first.", { requote: true });

    // From here on the run is taken: a second tap finds "launching" and stops above.
    run.state = "launching";
    run.approvedAt = now.toISOString();
    event(run, run.approvedAt, "approved", `Approved: max ${fmtCents(run.maxCents)}`);
    await this.save(s);

    try {
      const creds = await this.credsFor(s.config, "start", { run: run.id, type: run.type });
      const image = await aws.ubuntuImage(this.ctx, creds, s.config.region, getType(run.type).arch);
      const userData = renderUserData({ recipe: run.recipe, runId: run.id, bucket: s.config.bucket, region: s.config.region });
      // Pitfall 11: ask AWS first whether the start would work, so a missing right shows up now and not later.
      try {
        await aws.runInstances(this.ctx, creds, s.config.region, aws.runInstancesParams({ run, imageId: image, userData, config: s.config, dryRun: true }));
        throw new Error("dry run unexpectedly started a server");
      } catch (e) {
        if (e.code !== "DryRunOperation") throw e;
      }
      run.instanceId = await aws.runInstances(this.ctx, creds, s.config.region, aws.runInstancesParams({ run, imageId: image, userData, config: s.config, dryRun: false }));
      const at = this.ctx.now();
      run.launchedAt = at.toISOString();
      run.deadlineAt = new Date(at.getTime() + run.hours * 3600_000).toISOString();
      run.state = "starting";
      event(run, run.launchedAt, "launched", `Server ${run.instanceId} is starting. It deletes itself after ${run.hours} h at the latest.`);
    } catch (e) {
      run.state = "launch_failed";
      run.error = explain(e, s.config);
      event(run, this.ctx.now().toISOString(), "launch_failed", run.error);
    }
    await this.save(s);
    return run;
  }

  async stop(runId) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run || !["starting", "running"].includes(run.state) || !run.instanceId) throw new DeckError(409, "Only a starting or running server can be stopped.");
    const c = await this.credsFor(s.config, "control");
    await aws.terminate(this.ctx, c, s.config.region, run.instanceId);
    run.state = "stopping";
    event(run, this.ctx.now().toISOString(), "stopping", "Stop requested. The server saves its results and shuts down.");
    await this.save(s);
    return run;
  }

  // ---- the watchdog --------------------------------------------------------------------------------------------
  /** How soon the watchdog should look again: "soon" (5 min) while a run is waiting or active, "idle" (a slow
   *  sweep for stray servers) once connected, null before that. Read-only. */
  async watch() {
    const s = await this.load();
    if (!s.config) return null;
    return Object.values(s.runs).some((r) => r.state === "requested" || ACTIVE.has(r.state)) ? "soon" : "idle";
  }

  async reconcile() {
    const s = await this.load();
    if (!s.config) return { skipped: "not configured" };
    const now = this.ctx.now();
    const t = now.getTime();
    const iso = now.toISOString();
    const c = await this.credsFor(s.config, "control");
    const region = s.config.region;
    const instances = await aws.describeBurstdeckInstances(this.ctx, c, region);
    const actions = [];
    const kill = async (inst, why, run) => {
      if (["shutting-down", "terminated"].includes(inst.state)) return;
      await aws.terminate(this.ctx, c, region, inst.instanceId);
      actions.push({ instanceId: inst.instanceId, why });
      if (run) event(run, iso, "terminated_by_panel", why);
    };

    for (const run of Object.values(s.runs)) {
      if (run.state === "requested" && t - Date.parse(run.requestedAt) > REQUEST_VALID_MS) {
        run.state = "expired"; event(run, iso, "expired", "Not approved within 24 h. Nothing was started.");
        continue;
      }
      if (!ACTIVE.has(run.state)) continue;
      const inst = instances.find((i) => i.runId === run.id);
      if (run.state === "launching") {
        // Only possible if the panel was interrupted in the middle of a launch.
        if (t - Date.parse(run.approvedAt) < 5 * 60_000) continue;
        if (inst) { run.instanceId = inst.instanceId; run.launchedAt = inst.launchTime; run.deadlineAt = new Date(Date.parse(inst.launchTime) + run.hours * 3600_000).toISOString(); run.state = "starting"; event(run, iso, "launched", `Server ${inst.instanceId} found after an interrupted launch.`); }
        else { run.state = "launch_failed"; run.error = "The launch was interrupted. Nothing is running."; event(run, iso, "launch_failed", run.error); }
        continue;
      }
      let st = null;
      try { st = JSON.parse(await aws.s3Get(this.ctx, c, region, s.config.bucket, `runs/${run.id}/status.json`) || "null"); } catch { st = null; }
      if (st) { run.phase = st.phase; run.progress = st.progress || ""; run.exitCode = st.exitCode; run.detail = st.detail || ""; run.reportedAt = new Date(st.updatedAt * 1000).toISOString(); }

      if (!inst || inst.state === "terminated") {
        const final = st && (FINAL_PHASES.has(st.phase) || st.phase === "interrupted") ? st.phase
          : inst?.stateReason?.includes("Spot") ? "interrupted"
          : run.forced || (run.state === "stopping" ? "stopped" : "lost");
        run.state = final;
        run.endedAt = run.endedAt || iso;
        event(run, iso, final, final === "lost" ? "The server is gone without a final report. Check the log in S3." : `Server deleted. ${run.detail || ""}`.trim());
        continue;
      }
      if (t > Date.parse(run.deadlineAt) + GRACE_MS) { await kill(inst, `Past its ${run.hours} h limit: terminated by the panel.`, run); run.state = "stopping"; run.forced = "timeout"; continue; }
      if (!st && t - Date.parse(run.launchedAt) > REPORT_WITHIN_MS) { await kill(inst, "No report from the server within 20 minutes: terminated by the panel.", run); run.state = "stopping"; run.forced = "failed"; continue; }
      if (run.state === "stopping") continue;
      if (inst.state === "shutting-down" || (st && FINAL_PHASES.has(st.phase))) { if (run.state !== "ending") event(run, iso, "ending", "Saving and shutting down."); run.state = "ending"; continue; }
      if (inst.state === "running" && st && run.state !== "running") { run.state = "running"; event(run, iso, "running", "The server reports in."); }
    }

    // Servers that belong to no active run of this panel are not allowed to linger.
    for (const inst of instances) {
      if (["shutting-down", "terminated"].includes(inst.state)) continue;
      const run = inst.runId && s.runs[inst.runId];
      if (run && ACTIVE.has(run.state)) continue;
      const age = t - Date.parse(inst.launchTime);
      if (age > ORPHAN_AFTER_MS || (run && !ACTIVE.has(run.state))) await kill(inst, "Burstdeck server without an active run: terminated by the panel.", run || null);
    }
    await this.save(s);
    return { actions, at: iso };
  }

  // ---- extras ------------------------------------------------------------------------------------------------
  async priceBoard() {
    const s = await this.load();
    if (!s.config) throw new DeckError(409, "Connect your AWS account first.");
    const c = await this.credsFor(s.config, "control");
    const offers = [];
    for (const type of TYPE_NAMES) {
      const p = await this.cachedPrice(s, `od:${s.config.region}:${type}`, 24 * 3600_000, () => prices.onDemandHourly(this.ctx, c, s.config.region, type));
      if (p) offers.push({ type, usdPerHour: p.usdPerHour, at: p.at });
    }
    s.cache.board = { market: "on-demand", region: s.config.region, at: this.ctx.now().toISOString(), ranked: rankPerCore(offers) };
    await this.save(s);
    return s.cache.board;
  }

  /** Month-to-date cost of the whole account, before credits. Each call costs $0.01 at AWS, so it is cached for 6 h. */
  async spend({ force = false } = {}) {
    const s = await this.load();
    if (!s.config) throw new DeckError(409, "Connect your AWS account first.");
    if (!force && s.cache.spend && this.ctx.now().getTime() - Date.parse(s.cache.spend.at) < 6 * 3600_000) return s.cache.spend;
    const c = await this.credsFor(s.config, "control");
    s.cache.spend = await aws.monthCost(this.ctx, c);
    await this.save(s);
    return s.cache.spend;
  }

  /** The setup check: everything a first start needs, tested before the first real tap. */
  async setupCheck() {
    const s = await this.load();
    const checks = [];
    const add = (id, ok, detail) => checks.push({ id, ok, detail });
    add("panel-url", /^https:\/\/[a-z0-9.-]+$/.test(this.issuer), this.issuer || "PANEL_URL is not set");
    if (!s.config) { add("connected", false, "Paste the PanelConnection line from the stack's Outputs."); return { checks }; }
    add("connected", true, `Region ${s.config.region}`);
    let c;
    try { c = await this.credsFor(s.config, "control"); add("trust", true, "AWS accepts the panel's token (no keys stored)."); }
    catch (e) { add("trust", false, explain(e, s.config)); return { checks }; }
    const r = s.config.region;
    await step(add, "default-network", async () => (await aws.hasDefaultVpc(this.ctx, c, r)) || "No default VPC in this region. Create one in the VPC console (Actions → Create default VPC).");
    for (const market of ["on-demand", "spot"]) {
      await step(add, `quota-${market}`, async () => {
        const q = await aws.serviceQuota(this.ctx, c, r, QUOTA[market]);
        return q > 0 ? `${q} vCPU` : `0 vCPU: request more at ${QUOTA_URL(r)}`;
      });
    }
    await step(add, "spot-role", async () => (await aws.roleExists(this.ctx, c, "AWSServiceRoleForEC2Spot")) || "Missing. Only needed for Spot: update the stack with 'Create the Spot service role' = Yes.");
    await step(add, "start-dry-run", async () => {
      const run = { id: `check${newId()}`.slice(0, 16), recipeId: "check", type: "c7a.medium", market: "on-demand", diskGiB: 8, hours: 1 };
      const creds = await this.credsFor(s.config, "start", { run: run.id, type: run.type });
      const image = await aws.ubuntuImage(this.ctx, creds, r, "x86_64");
      try {
        await aws.runInstances(this.ctx, creds, r, aws.runInstancesParams({ run, imageId: image, userData: "#!/bin/bash\nshutdown -h now\n", config: s.config, dryRun: true }));
        return "dry run started a server: this must not happen";
      } catch (e) {
        if (e.code === "DryRunOperation") return "A start would succeed (tested as a dry run, nothing was started).";
        throw e;
      }
    });
    await step(add, "start-role-is-narrow", async () => {
      const res = await aws.simulate(this.ctx, c, { roleArn: s.config.start, actions: ["ec2:TerminateInstances", "iam:CreateUser", "ec2:AuthorizeSecurityGroupIngress", "s3:GetObject"] });
      const wide = res.filter((x) => x.decision === "allowed").map((x) => x.action);
      return wide.length ? `The start role can do more than it should: ${wide.join(", ")}` : true;
    });
    for (const ch of checks) if (ch.ok === true && ch.detail === true) ch.detail = "ok";
    return { checks, at: this.ctx.now().toISOString() };
  }
}

async function step(add, id, fn) {
  try {
    const v = await fn();
    if (v === true) add(id, true, "ok");
    else if (typeof v === "string" && /^(No |Missing|0 vCPU|The start role can|dry run started)/.test(v)) add(id, false, v);
    else add(id, true, v);
  } catch (e) {
    add(id, false, explain(e));
  }
}

function event(run, at, state, note) {
  run.events = [...(run.events || []), { at, state, note }].slice(-30);
}
const fmtCents = (c) => `$${(c / 100).toFixed(2)}`;
