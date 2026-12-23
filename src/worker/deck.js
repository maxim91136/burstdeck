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
import { getType, quote, approvalTerms, TYPE_NAMES, rankPerCore, MARKETS } from "../shared/catalog.js";
import { DEFAULT_REGIONS, BUDGET_TAG } from "../../infra/constants.js";
import { checkRecipe, normalizeRecipe } from "../shared/recipe.js";
import { renderUserData, BUCKET, REGION } from "../shared/userdata.js";
import * as aws from "./aws.js";
import * as prices from "./prices.js";
import { createKey, mintToken, discovery, jwks } from "./oidc.js";
import { presignGet } from "./sigv4.js";
import { inspectRepo, RepoError } from "./repo.js";
import { inspectPrivate, fetchArchive, validToken, MAX_ARCHIVE_BYTES } from "./github.js";
import { Sha256 } from "./sha256.js";
import { INPUT_LIMITS, checkInputs, validInputName, diskNeededGiB, inputStale } from "../shared/inputs.js";
import { OtherServers } from "./others.js";

export class DeckError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export const QUOTE_VALID_MS = 10 * 60_000;
export const REQUEST_VALID_MS = 24 * 3600_000;
export const GRACE_MS = 15 * 60_000;        // after the hard limit, the panel terminates the server itself
export const REPORT_WITHIN_MS = 20 * 60_000; // a server that has not written to S3 by then is terminated
export const ORPHAN_AFTER_MS = 60 * 60_000;
export const VISIBLE_AFTER_MS = 5 * 60_000; // a new server may take a moment to show up in AWS's own lists
export const FAILED_START_WATCH_MS = 30 * 60_000;
export const MAX_RUNS = 100;
export const SHOW_REGIONS = 5; // regions priced in full on each request, at least
const byPrice = (a, b) => a.q.maxMicro - b.q.maxMicro || a.region.localeCompare(b.region);
const ACTIVE = new Set(["launching", "starting", "running", "ending", "stopping"]);
const FINAL_PHASES = new Set(["done", "failed", "timeout", "stopped"]);
const QUOTA = { "on-demand": "L-1216C47A", spot: "L-34B43A08" }; // vCPU quotas for standard instance families
const QUOTA_URL = (region) => `https://${region}.console.aws.amazon.com/servicequotas/home/services/ec2/quotas`;

const REGION_LIST = /^[a-z]{2}(-[a-z]+)+-\d(,[a-z]{2}(-[a-z]+)+-\d){0,24}$/;
const CONNECTION = {
  region: REGION,
  regions: REGION_LIST,
  start: /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@-]{1,64}$/,
  control: /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@-]{1,64}$/,
  bucket: BUCKET,
  profile: /^arn:aws[a-z-]*:iam::\d{12}:instance-profile\/[\w+=,.@-]{1,128}$/,
  budget: /^[\w.:-]{1,100}$/,
  stack: /^[A-Za-z][A-Za-z0-9-]{0,127}$/,
};

/** The watch role sits next to the control role: same account, same stack name, suffix -watch. */
export const watchRoleArn = (config) => config.control.replace(/-control$/, "-watch");

/** Fields of newer stacks. Older stacks lack them; then the panel behaves as before (budget managed elsewhere). */
const CONNECTION_OPTIONAL = {
  budgetHere: /^(stack|skipped|unsupported-region)$/,
  budgetAdmin: /^(none|arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@-]{1,64})$/,
  budgetUsd: /^\d{1,6}(\.\d{1,2})?$/,
  budgetEmail: /^$|^[^@\s;]+@[^@\s;]+\.[^@\s;]+$/,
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
  const config = Object.fromEntries(Object.keys(CONNECTION).map((k) => [k, out[k]]));
  for (const [k, re] of Object.entries(CONNECTION_OPTIONAL)) if (out[k] !== undefined && re.test(out[k])) config[k] = out[k];
  config.regions = [...new Set(config.regions.split(","))];
  return config;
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
  constructor({ storage, env, fetch: fetchFn = (...args) => fetch(...args), now = () => new Date() }) {
    // fetch is wrapped: called as ctx.fetch(...), the bare Workers fetch would throw "Illegal invocation".
    this.storage = storage;
    this.env = env;
    this.ctx = { fetch: fetchFn, now };
    this.creds = new Map();
    // Read only: the other servers in the account (needs the stack's watch role; without it the card says how).
    this.others = new OtherServers({ list: () => this.listOtherServers(), price: (sv) => this.otherPrice(sv), now: this.ctx.now });
    this.otherPrices = { cache: {} };
    this.inflight = new Map();
    this.queue = Promise.resolve();
    // Every method that changes state runs strictly one after another, so a double tap or a watchdog
    // round in the middle of a launch can never act on an outdated copy of the state.
    for (const m of ["connect", "saveRecipe", "deleteRecipe", "removeRun", "clearRuns", "request", "requote", "reject", "approve", "stop", "reconcile", "priceBoard", "spend", "budget", "budgetCreate", "budgetChange", "removeInput", "addInput"]) {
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
  async credsFor(config, kind, tags = {}, { minValidMs = 60_000 } = {}) {
    const cacheKey = kind === "control" || kind === "watch" ? kind : null;
    const c = cacheKey && this.creds.get(cacheKey);
    if (c && Date.parse(c.expiration) - this.ctx.now().getTime() > minValidMs) return c;
    const token = await mintToken(await this.key(), { issuer: this.issuer, kind, ...tags, now: this.ctx.now() });
    const creds = await aws.assumeRole(this.ctx, {
      region: config.region, roleArn: kind === "start" ? config.start : kind === "watch" ? watchRoleArn(config) : kind === "budget" ? config.budgetAdmin : config.control, token,
      session: kind === "start" ? `burstdeck-${tags.run}` : `burstdeck-${kind}`,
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
      panelUrl: this.issuer || null, // the address AWS trusts; setup shows it even when the panel is opened elsewhere
      configured: Boolean(s.config),
      region: s.config?.region || null,
      regions: s.config?.regions || [],
      recipes: Object.values(s.recipes).sort((a, b) => a.name.localeCompare(b.name)),
      runs,
      spend: s.cache.spend || null,
      board: s.cache.board || null,
      quotas: s.cache.quotas || null,
      others: s.config ? await this.others.get() : null,
      budget: s.config ? {
        ...(s.cache.budget || {}),
        here: s.config.budgetHere || null, // stack | skipped | unsupported-region; null on stacks from before this
        panelManages: Boolean(s.config.budgetAdmin && s.config.budgetAdmin !== "none"),
        suggestUsd: s.config.budgetUsd || null, suggestEmail: s.config.budgetEmail || null,
      } : null,
    };
  }

  async listOtherServers() {
    const s = await this.load();
    const creds = await this.credsFor(s.config, "watch");
    const lists = await Promise.all(s.config.regions.map((region) => aws.describeOtherInstances(this.ctx, creds, region)));
    return lists.flat();
  }

  /** Current hourly price of a server that is not Burstdeck's: Spot price now, or the on-demand list price. */
  async otherPrice(sv) {
    if (!sv.type || !sv.region) return null;
    // The price list is only read here and kept in memory: this runs next to approvals and the watchdog, so it
    // must never write its (by then outdated) copy of the state back.
    const { config } = await this.load();
    const c = await this.credsFor(config, "control");
    const s = this.otherPrices;
    const p = sv.market === "spot"
      ? await this.cachedPrice(s, `spot:${sv.region}:${sv.type}`, 10 * 60_000, () => prices.spotHourly(this.ctx, c, sv.region, sv.type))
      : (await this.cachedPrice(s, `od:${sv.type}`, 24 * 3600_000, () => prices.onDemandByRegion(this.ctx, c, sv.type)))?.byRegion?.[sv.region];
    return p || null;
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
    return { ok: true, region: config.region, regions: config.regions };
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

  /**
   * Takes one finished run off the list. Only the panel's note is dropped: nothing at AWS is touched, results and
   * log stay in the bucket. Waiting and running jobs stay (a waiting one is rejected, a running one is stopped).
   */
  async removeRun(id) {
    const s = await this.load();
    const run = s.runs[id];
    if (!run) throw new DeckError(404, "No such run.");
    if (ACTIVE.has(run.state) || run.state === "requested") throw new DeckError(409, "This run is not finished. Reject or stop it first.");
    delete s.runs[id];
    await this.save(s);
    return { ok: true, removed: 1 };
  }

  /** Takes every finished run off the list that never started a server (rejected, expired, failed to start). Runs with results stay. */
  async clearRuns() {
    const s = await this.load();
    const gone = Object.values(s.runs).filter((r) => !ACTIVE.has(r.state) && r.state !== "requested" && !r.launchedAt);
    for (const r of gone) delete s.runs[r.id];
    if (gone.length) await this.save(s);
    return { ok: true, removed: gone.length };
  }

  // ---- quote and request ------------------------------------------------------------------------------------
  async cachedPrice(s, key, maxAgeMs, load) {
    const hit = s.cache.prices?.[key];
    if (hit && this.ctx.now().getTime() - Date.parse(hit.at) < maxAgeMs) return hit;
    // Regions are priced in parallel: the same list is fetched once, not once per region.
    if (!this.inflight.has(key)) this.inflight.set(key, Promise.resolve().then(load).finally(() => this.inflight.delete(key)));
    const v = await this.inflight.get(key);
    if (v) (s.cache.prices ||= {})[key] = v;
    return v;
  }

  /**
   * The maximum price of a run in one region, or what AWS did not price there.
   * With `lowerBound`, the public IPv4 price is left out (counted as 0): a cheap first pass over every
   * region, because that one price needs its own large Price List call per region.
   */
  async regionQuote(s, run, region, c, { lowerBound = false } = {}) {
    const od = run.market === "spot" ? null : await this.cachedPrice(s, `od:${run.type}`, 3600_000, () => prices.onDemandByRegion(this.ctx, c, run.type));
    const compute = run.market === "spot"
      ? await prices.spotHourly(this.ctx, c, region, run.type).catch(() => null)
      : od?.byRegion?.[region] || null;
    const disk = (await this.cachedPrice(s, "gp3", 3600_000, () => prices.diskByRegion(this.ctx, c)))?.byRegion?.[region] || null;
    const ipv4 = lowerBound
      ? { usdPerHour: "0", at: this.ctx.now().toISOString() }
      : await this.cachedPrice(s, `ipv4:${region}`, 3600_000, () => prices.publicIpv4Hourly(this.ctx, c, region));
    const missing = [!compute && `${run.type} (${run.market})`, !disk && "disk", !ipv4 && "public IPv4"].filter(Boolean);
    if (missing.length) return { region, missing };
    return { region, compute, q: quote({ type: run.type, market: run.market, hours: run.hours, diskGiB: run.diskGiB, prices: { compute, disk, ipv4 } }) };
  }

  async checkCapacity(s, run, region) {
    const c = await this.credsFor(s.config, "control");
    const quota = await aws.serviceQuota(this.ctx, c, region, QUOTA[run.market]).catch(() => null);
    const busy = Object.values(s.runs).filter((r) => ACTIVE.has(r.state) && r.market === run.market && (r.region || s.config.region) === region).reduce((n, r) => n + getType(r.type).vcpu, 0);
    ((s.cache.quotas ||= {})[region] ||= {})[run.market] = { vcpu: quota, at: this.ctx.now().toISOString() };
    const need = getType(run.type).vcpu;
    if (quota !== null && busy + need > quota)
      throw new DeckError(409, `This needs ${need} vCPU, ${busy} are in use by Burstdeck in ${region} and your ${run.market} quota there is ${quota}. Request more at ${QUOTA_URL(region)} (approval can take hours).`);
    return { quota, busy, need };
  }

  /** A price request for a job. market: the market to start on (the panel sends Spot); default the job's own. */
  async request(recipeId, market) {
    const s = await this.load();
    if (!s.config) throw new DeckError(409, "Connect your AWS account first.");
    const recipe = s.recipes[recipeId];
    if (!recipe) throw new DeckError(404, "No such recipe.");
    const open = Object.values(s.runs).find((r) => r.recipeId === recipeId && (ACTIVE.has(r.state) || r.state === "requested"));
    if (open) throw new DeckError(409, "This recipe already has a run waiting or running.", { runId: open.id });
    const now = this.ctx.now().toISOString();
    const run = {
      id: newId(), recipeId, recipeName: recipe.name, recipe: normalizeRecipe(recipe),
      repo: recipe.repo, commit: recipe.commit, type: recipe.type, market: market ?? recipe.market, hours: recipe.hours, diskGiB: recipe.diskGiB,
      state: "requested", requestedAt: now, events: [],
    };
    if (!MARKETS.includes(run.market)) throw new DeckError(400, `market: one of ${MARKETS.join(", ")}.`);
    try { await this.fillQuote(s, run); } catch (e) {
      // No Spot here (no price, no quota, blocked for this account): offer the normal price instead of nothing.
      if (!(e instanceof DeckError) || run.market !== "spot") throw e;
      run.market = "on-demand";
      await this.fillQuote(s, run);
    }
    s.runs[run.id] = run;
    event(run, now, "requested", `Max ${fmtCents(run.maxCents)} for ${run.hours} h on ${run.type} (${run.market}) in ${run.region}, prices as of ${run.quote.asOf}`);
    await this.save(s);
    return run;
  }

  /**
   * Prices the run in the allowed regions and picks the cheapest one that has room in its vCPU quota.
   *
   * Two passes keep this light with many regions and still exact: every region gets a lower bound first
   * (everything but the IPv4 price, from two Price List calls in total). Then regions are priced in full,
   * cheapest bound first, until the pick is provably the cheapest: no region left over has a lower bound
   * below it. At least SHOW_REGIONS regions are priced in full, so the person sees real alternatives.
   * With `region`, the person chose a region themselves: that one is used.
   */
  async fillQuote(s, run, { region } = {}) {
    if (region && !s.config.regions.includes(region)) throw new DeckError(400, `${region} is not one of the regions allowed in your stack.`);
    const c = await this.credsFor(s.config, "control");
    const bounds = await Promise.all(s.config.regions.map((r) => this.regionQuote(s, run, r, c, { lowerBound: true })));
    const queue = bounds.filter((o) => o.q).sort(byPrice);
    const unpriced = bounds.filter((o) => !o.q);
    if (!queue.length) throw new DeckError(409, `AWS returned no price in any allowed region (${unpriced.map((o) => `${o.region}: ${o.missing.join(", ")}`).join("; ")}). Without a price there is no start.`);
    const total = queue.length;
    const full = [];
    let lastError = null;
    const priceNext = async (o) => {
      const f = await this.regionQuote(s, run, o.region, c);
      if (f.q) { full.push(f); full.sort(byPrice); } else unpriced.push(f);
      return f;
    };
    const firstFree = async () => {
      for (const o of full) {
        if (o.blocked) continue;
        if (!o.capacity) {
          try { o.capacity = await this.checkCapacity(s, run, o.region); }
          catch (e) { if (!(e instanceof DeckError)) throw e; o.blocked = e.message; lastError = e; continue; }
        }
        return o;
      }
      return null;
    };
    let pick = null;
    for (;;) {
      pick = region ? null : await firstFree();
      const next = queue[0];
      const proven = pick && (!next || pick.q.maxMicro <= next.q.maxMicro);
      if (proven && full.length >= Math.min(SHOW_REGIONS, total)) break;
      if (!next) break;
      await priceNext(queue.shift());
    }
    if (region) {
      let mine = full.find((o) => o.region === region);
      if (!mine) {
        const i = queue.findIndex((o) => o.region === region);
        if (i >= 0) mine = await priceNext(queue.splice(i, 1)[0]);
      }
      if (!mine?.q) throw new DeckError(409, `AWS returned no price for ${run.type} (${run.market}) in ${region}. Pick another region.`);
      mine.capacity = await this.checkCapacity(s, run, region);
      pick = mine;
    }
    if (!pick) throw lastError || new DeckError(409, `AWS returned no price in any allowed region (${unpriced.map((o) => `${o.region}: ${o.missing.join(", ")}`).join("; ")}). Without a price there is no start.`);
    run.region = pick.region;
    run.pinnedRegion = region || null;
    run.capacity = pick.capacity;
    run.quote = pick.q;
    run.maxCents = pick.q.maxCents;
    run.spotMaxUsdPerHour = run.market === "spot" ? pick.compute.usdPerHour : "";
    // The other market in the same region, so the person can compare and switch with one tap.
    const other = run.market === "spot" ? "on-demand" : "spot";
    const alt = await this.regionQuote(s, { ...run, market: other }, pick.region, c).catch(() => ({}));
    run.alt = alt.q ? { market: other, maxCents: alt.q.maxCents, asOf: alt.q.asOf } : null;
    run.options = full.map((o) => ({ region: o.region, maxCents: o.q.maxCents, asOf: o.q.asOf, ...(o.blocked && { blocked: o.blocked }) }));
    // Regions that were not priced in full: their lower bound is already above the pick.
    run.dearer = queue.map((o) => ({ region: o.region, fromCents: o.q.maxCents }));
    run.regionCount = total;
    run.unpriced = unpriced.map((o) => o.region);
    run.quotedAt = this.ctx.now().toISOString();
    run.terms = approvalTerms(run);
  }

  async requote(runId, region, market) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run || run.state !== "requested") throw new DeckError(409, "Only a waiting request can get a new quote.");
    if (market !== undefined) {
      if (!MARKETS.includes(market)) throw new DeckError(400, `market: one of ${MARKETS.join(", ")}.`);
      run.market = market;
    }
    await this.fillQuote(s, run, { region: region || run.pinnedRegion || undefined });
    event(run, run.quotedAt, "requoted", `Max ${fmtCents(run.maxCents)} in ${run.region}, prices as of ${run.quote.asOf}`);
    await this.save(s);
    return run;
  }

  // ---- input files -------------------------------------------------------------------------------------------
  /**
   * Streams one file into the bucket under this run's own prefix and records name, size and checksum. One upload
   * at a time per panel: a Durable Object has 128 MB, and each upload holds a 16 MB part. The approval terms
   * change with every file, so the page confirms again once its queue is done.
   */
  async uploadInput(runId, name, bytes, stream) {
    const s0 = await this.load();
    const run0 = s0.runs[runId];
    if (!run0) throw new DeckError(404, "No such run.");
    if (run0.state !== "requested") throw new DeckError(409, "Files can only be added while the run waits for approval.");
    const problems = checkInputs(run0.inputs, [{ name, bytes }]);
    if (problems.length) throw new DeckError(400, inputProblem(problems[0]), { problem: problems[0] });
    if (this.uploading) throw new DeckError(409, "Another file is uploading. Files go one after the other.");
    this.uploading = runId;
    try {
      const creds = await this.credsFor(s0.config, "start", { run: run0.id, type: run0.type, region: run0.region });
      const prefix = run0.inputsPrefix || `inputs/${run0.id}-${randomHex(16)}`;
      const key = `${prefix}/${name}`;
      let up;
      try {
        up = await aws.uploadArchive(this.ctx, creds, s0.config.region, s0.config.bucket, key, stream, { maxBytes: Math.min(bytes, INPUT_LIMITS.maxFileBytes), hash: new Sha256() });
      } catch (e) {
        if (e?.code === "TooLarge") throw new DeckError(400, `${name} is larger than announced or than ${INPUT_LIMITS.maxFileBytes / 1024 / 1024} MB.`);
        if (e?.code === "AccessDenied") throw new DeckError(409, "Your Burstdeck stack is older than input files: update it in CloudFormation with the current template.", { stackUpdate: true });
        throw e;
      }
      if (up.bytes !== bytes) throw new DeckError(400, `${name} arrived incomplete (${up.bytes} of ${bytes} bytes). Upload it again.`);
      return await this.addInput(runId, { name, bytes: up.bytes, sha256: up.sha256, key, uploadedAt: this.ctx.now().toISOString() }, prefix, creds);
    } finally {
      this.uploading = null;
    }
  }

  /** Others may have changed the state during the upload (a new quote, a rejection): write onto the current one. */
  async addInput(runId, file, prefix, creds) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run || run.state !== "requested") {
      await aws.deleteObject(this.ctx, creds, s.config.region, s.config.bucket, file.key).catch(() => {});
      throw new DeckError(409, "The run is no longer waiting; the file was removed again.");
    }
    run.inputsPrefix = prefix;
    run.inputs = [...(run.inputs || []).filter((f) => f.name !== file.name), file];
    run.terms = approvalTerms(run);
    event(run, this.ctx.now().toISOString(), "input", `File ${file.name} (${fmtBytes(file.bytes)}) placed in your bucket for this run.`);
    await this.save(s);
    return run;
  }

  async removeInput(runId, name) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run) throw new DeckError(404, "No such run.");
    if (run.state !== "requested") throw new DeckError(409, "Files can only be removed while the run waits for approval.");
    const f = (run.inputs || []).find((x) => x.name === name);
    if (!f) throw new DeckError(404, `No file ${validInputName(name) ? name : ""} in this run.`);
    const creds = await this.credsFor(s.config, "start", { run: run.id, type: run.type, region: run.region });
    await aws.deleteObject(this.ctx, creds, s.config.region, s.config.bucket, f.key);
    run.inputs = run.inputs.filter((x) => x.name !== name);
    run.terms = approvalTerms(run);
    event(run, this.ctx.now().toISOString(), "input", `File ${name} removed.`);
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
  /** githubToken: only for a job from a private repository. Used once to fetch the code, never stored. */
  async approve(runId, terms, githubToken) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run) throw new DeckError(404, "No such run.");
    if (run.state !== "requested") throw new DeckError(409, `This run is ${run.state}; only a waiting request can be approved.`);
    if (terms !== run.terms || terms !== approvalTerms(run)) throw new DeckError(409, "What you approved is not what is waiting. Reload and look again.");
    const now = this.ctx.now();
    if (now.getTime() - Date.parse(run.quotedAt) > QUOTE_VALID_MS) throw new DeckError(409, "The price is older than 10 minutes. Get a new quote first.", { requote: true });
    if (run.recipe?.private && !validToken(githubToken)) throw new DeckError(400, "This job comes from a private repository: a GitHub token is needed to fetch its code.", { needsToken: true });
    if (this.uploading === runId) throw new DeckError(409, "A file is still uploading. Approve when it is done.");
    if (run.inputs?.length) {
      const stale = run.inputs.find((f) => inputStale(f, now.getTime()));
      if (stale) throw new DeckError(409, `${stale.name} was uploaded more than ${INPUT_LIMITS.staleHours} hours ago and may be deleted before the server fetches it. Remove it and upload it again.`, { staleInput: stale.name });
      const need = diskNeededGiB(run.inputs);
      if (need > run.diskGiB) throw new DeckError(409, `Code and files need a disk of at least ${need} GB; this job has ${run.diskGiB} GB. Set a larger disk in the job and get a new price.`);
    }

    // From here on the run is taken: a second tap finds "launching" and stops above.
    run.state = "launching";
    run.approvedAt = now.toISOString();
    event(run, run.approvedAt, "approved", `Approved: max ${fmtCents(run.maxCents)}`);
    await this.save(s);

    try {
      const region = run.region;
      run.securityGroup = await this.closedGroup(s, region);
      const creds = await this.credsFor(s.config, "start", { run: run.id, type: run.type, region });
      if (run.recipe?.private) {
        // Private code: the archive of exactly the approved commit goes into the bucket under a name nobody can
        // guess; the server gets only that name and the checksum. The token ends its life in this block.
        const stream = await fetchArchive(this.ctx.fetch, run.recipe.repo, run.recipe.commit, githubToken);
        const key = `code/${run.id}-${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("")}.tar.gz`;
        try {
          const { bytes, sha256 } = await aws.uploadArchive(this.ctx, creds, s.config.region, s.config.bucket, key, stream, { maxBytes: MAX_ARCHIVE_BYTES, hash: new Sha256() });
          run.code = { key, sha256, bytes };
        } catch (e) {
          if (e?.code === "TooLarge") throw new RepoError(`The code is larger than ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB. Large data belongs in input files, not in the repository.`);
          if (e?.code === "AccessDenied") throw new RepoError("Your Burstdeck stack is older than private code: update it in CloudFormation with the current template (setup check, section 'Update').");
          throw e;
        }
        event(run, this.ctx.now().toISOString(), "code", `Private code at ${run.recipe.commit.slice(0, 7)} (${(run.code.bytes / 1024 / 1024).toFixed(1)} MB) placed in your bucket for this run.`);
      }
      if (run.inputs?.length) {
        // Every file still there with its size; then the list itself into the bucket, so the start data stay small.
        // One listing of this run's prefix, not one request per file: a start must stay within 50 subrequests.
        const sizes = await aws.listSizes(this.ctx, creds, s.config.region, s.config.bucket, `${run.inputsPrefix}/`);
        for (const f of run.inputs) {
          if (sizes.get(f.key) !== f.bytes) throw new RepoError(`Input file ${f.name} is no longer in your bucket. Remove it and upload it again.`);
        }
        const manifest = new TextEncoder().encode(JSON.stringify({ files: run.inputs.map(({ name, bytes, sha256, key }) => ({ name, bytes, sha256, key })) }));
        // A leading dot: user files may not start with one, so the list can never overwrite one of them.
        const key = `${run.inputsPrefix}/.manifest.json`;
        await aws.putSmallObject(this.ctx, creds, s.config.region, s.config.bucket, key, manifest);
        run.inputsManifest = { key, sha256: new Sha256().update(manifest).hex() };
      }
      const image = await aws.ubuntuImage(this.ctx, creds, region, getType(run.type).arch);
      // Results always go to the bucket in the stack's home region, wherever the server runs.
      const userData = renderUserData({ recipe: run.recipe, runId: run.id, bucket: s.config.bucket, region: s.config.region, code: run.code, inputs: run.inputsManifest });
      const packed = await aws.packUserData(userData);
      const params = (dryRun) => aws.runInstancesParams({ run, imageId: image, userData: packed, profile: s.config.profile, securityGroup: run.securityGroup, dryRun });
      // Pitfall 11: ask AWS first whether the start would work, so a missing right shows up now and not later.
      try {
        await aws.runInstances(this.ctx, creds, region, params(true));
        throw new Error("dry run unexpectedly started a server");
      } catch (e) {
        if (e.code !== "DryRunOperation") throw e;
      }
      run.instanceId = await aws.runInstances(this.ctx, creds, region, params(false));
      const at = this.ctx.now();
      run.launchedAt = at.toISOString();
      run.deadlineAt = new Date(at.getTime() + run.hours * 3600_000).toISOString();
      run.state = "starting";
      event(run, run.launchedAt, "launched", `Server ${run.instanceId} is starting. It deletes itself after ${run.hours} h at the latest.`);
    } catch (e) {
      run.state = "launch_failed";
      run.error = explain(e, { region: run.region });
      run.errorCode = typeof e?.code === "string" ? e.code.slice(0, 60) : null; // lets the page explain it in its language
      event(run, this.ctx.now().toISOString(), "launch_failed", run.error);
    }
    await this.save(s);
    return run;
  }

  /** The closed security group of this stack in the region's default VPC, created on first use. */
  async closedGroup(s, region) {
    const c = await this.credsFor(s.config, "control");
    const vpcId = await aws.defaultVpc(this.ctx, c, region);
    if (!vpcId) throw new DeckError(409, `There is no default network (VPC) in ${region}. Create one in the VPC console there (Actions → Create default VPC), or remove ${region} from the stack's regions.`);
    const name = `${s.config.stack}-closed`;
    return (await aws.findClosedGroup(this.ctx, c, region, { vpcId, name })) || aws.createClosedGroup(this.ctx, c, region, { vpcId, name });
  }

  async stop(runId) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run || !["starting", "running"].includes(run.state) || !run.instanceId) throw new DeckError(409, "Only a starting or running server can be stopped.");
    const c = await this.credsFor(s.config, "control");
    await aws.terminate(this.ctx, c, run.region || s.config.region, run.instanceId);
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
    // A start whose answer got lost may have left a server behind: look again soon after a failed start, too.
    const t = this.ctx.now().getTime();
    const failedStart = (r) => r.state === "launch_failed" && t - Date.parse(r.approvedAt) < FAILED_START_WATCH_MS;
    return Object.values(s.runs).some((r) => r.state === "requested" || ACTIVE.has(r.state) || failedStart(r)) ? "soon" : "idle";
  }

  async reconcile() {
    const s = await this.load();
    if (!s.config) return { skipped: "not configured" };
    const now = this.ctx.now();
    const t = now.getTime();
    const iso = now.toISOString();
    const c = await this.credsFor(s.config, "control");
    // Every allowed region is looked at, also for stray servers, plus any region a run still lives in.
    const regions = [...new Set([...s.config.regions, ...Object.values(s.runs).filter((r) => ACTIVE.has(r.state) && r.region).map((r) => r.region)])];
    // One region that does not answer must not stop the watch over the others. Its runs stay as they are.
    const answers = await Promise.allSettled(regions.map((r) => aws.describeBurstdeckInstances(this.ctx, c, r)));
    const instances = answers.flatMap((a) => a.value || []);
    const unread = new Set(regions.filter((_, i) => answers[i].status === "rejected"));
    if (unread.size === regions.length) throw answers[0].reason;
    const actions = [];
    const problems = answers.flatMap((a, i) => (a.reason ? [{ region: regions[i], why: explain(a.reason, { region: regions[i] }) }] : []));
    const kill = async (inst, why, run) => {
      if (["shutting-down", "terminated"].includes(inst.state)) return true;
      try { await aws.terminate(this.ctx, c, inst.region, inst.instanceId); }
      catch (e) { problems.push({ region: inst.region, instanceId: inst.instanceId, why: explain(e, { region: inst.region }) }); return false; } // tried again next round
      actions.push({ instanceId: inst.instanceId, why });
      if (run) event(run, iso, "terminated_by_panel", why);
      return true;
    };

    for (const run of Object.values(s.runs)) {
      if (run.state === "requested" && t - Date.parse(run.requestedAt) > REQUEST_VALID_MS) {
        run.state = "expired"; event(run, iso, "expired", "Not approved within 24 h. Nothing was started.");
        continue;
      }
      if (!ACTIVE.has(run.state) || unread.has(run.region)) continue;
      const inst = instances.find((i) => i.runId === run.id);
      if (run.state === "launching") {
        // Only possible if the panel was interrupted in the middle of a launch.
        if (t - Date.parse(run.approvedAt) < 5 * 60_000) continue;
        if (inst) { run.instanceId = inst.instanceId; run.launchedAt = inst.launchTime; run.deadlineAt = new Date(Date.parse(inst.launchTime) + run.hours * 3600_000).toISOString(); run.state = "starting"; event(run, iso, "launched", `Server ${inst.instanceId} found after an interrupted launch.`); }
        else { run.state = "launch_failed"; run.error = "The launch was interrupted. Nothing is running."; event(run, iso, "launch_failed", run.error); }
        continue;
      }
      let st = null;
      try { st = JSON.parse(await aws.s3Get(this.ctx, c, s.config.region, s.config.bucket, `runs/${run.id}/status.json`) || "null"); } catch { st = null; }
      if (st) { run.phase = st.phase; run.progress = st.progress || ""; run.exitCode = st.exitCode; run.detail = st.detail || ""; run.reportedAt = new Date(st.updatedAt * 1000).toISOString(); }

      if (!inst && !st && t - Date.parse(run.launchedAt) < VISIBLE_AFTER_MS) continue;
      if (!inst || inst.state === "terminated") {
        const final = st && (FINAL_PHASES.has(st.phase) || st.phase === "interrupted") ? st.phase
          : inst?.stateReason?.includes("Spot") ? "interrupted"
          : run.forced || (run.state === "stopping" ? "stopped" : "lost");
        run.state = final;
        run.endedAt = run.endedAt || iso;
        event(run, iso, final, final === "lost" ? "The server is gone without a final report. Check the log in S3." : `Server deleted. ${run.detail || ""}`.trim());
        continue;
      }
      if (t > Date.parse(run.deadlineAt) + GRACE_MS) { if (await kill(inst, `Past its ${run.hours} h limit: terminated by the panel.`, run)) { run.state = "stopping"; run.forced = "timeout"; } continue; }
      if (!st && t - Date.parse(run.launchedAt) > REPORT_WITHIN_MS) { if (await kill(inst, "No report from the server within 20 minutes: terminated by the panel.", run)) { run.state = "stopping"; run.forced = "failed"; } continue; }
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
    return { actions, ...(problems.length && { problems }), at: iso };
  }

  // ---- recipes from a repository, results to the person --------------------------------------------------------
  /** Reads a public repository: current commit and suggestions for install and run. Changes nothing. */
  async inspect(repo, { private: priv = false, token } = {}) {
    try { return priv ? await inspectPrivate(this.ctx.fetch, String(repo || "").trim(), token) : await inspectRepo(this.ctx.fetch, String(repo || "").trim()); }
    catch (e) { if (e instanceof RepoError) throw new DeckError(400, e.message); throw e; }
  }

  /** A link that downloads one file of a run for 5 minutes, without any key in the browser. */
  async resultLink(runId, file) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run) throw new DeckError(404, "No such run.");
    const name = { results: "results.tar.gz", log: "log.txt" }[file];
    if (!name) throw new DeckError(400, "Ask for results or log.");
    const c = await this.credsFor(s.config, "control", {}, { minValidMs: 6 * 60_000 });
    const key = `runs/${run.id}/${name}`;
    const there = (k) => aws.s3Exists(this.ctx, c, s.config.region, s.config.bucket, k);
    if (!(await there(key))) {
      // Every run leaves a log. Neither file a day later: the bucket's own rule has deleted them (ResultsRetentionDays).
      const old = run.endedAt && this.ctx.now().getTime() - Date.parse(run.endedAt) > 24 * 3600_000;
      if (old && (file === "log" || !(await there(`runs/${run.id}/log.txt`))))
        throw new DeckError(404, "The files of this run are no longer in your bucket. AWS deletes them after the number of days set in your stack (30 unless you changed it).");
      throw new DeckError(404, file === "results" ? "This run saved no result files. Its log shows why." : "There is no log for this run (yet).");
    }
    const url = await presignGet({ url: `https://${s.config.bucket}.s3.${s.config.region}.amazonaws.com/${key}`, region: s.config.region, credentials: c, now: this.ctx.now(), expires: 300 });
    return { url, file: name, validSeconds: 300 };
  }

  /** The last lines the job printed, for the live view. Plain text, at most 6000 characters; only for a run that has a server. */
  async live(runId) {
    const s = await this.load();
    const run = s.runs[runId];
    if (!run) throw new DeckError(404, "No such run.");
    if (!s.config || !run.launchedAt) return { text: "", running: false };
    const c = await this.credsFor(s.config, "control", {}, { minValidMs: 6 * 60_000 });
    const text = (await aws.s3Get(this.ctx, c, s.config.region, s.config.bucket, `runs/${run.id}/live.txt`)) || "";
    return { text: text.slice(-6000), running: ACTIVE.has(run.state) };
  }

  // ---- extras ------------------------------------------------------------------------------------------------
  async priceBoard() {
    const s = await this.load();
    if (!s.config) throw new DeckError(409, "Connect your AWS account first.");
    const c = await this.credsFor(s.config, "control");
    const offers = [];
    // For each type, the cheapest of the allowed regions (one Price List call per type covers every region).
    for (const type of TYPE_NAMES) {
      const all = await this.cachedPrice(s, `od:${type}`, 3600_000, () => prices.onDemandByRegion(this.ctx, c, type));
      const best = s.config.regions.map((region) => ({ region, p: all?.byRegion?.[region] })).filter((x) => x.p)
        .sort((a, b) => Number(a.p.usdPerHour) - Number(b.p.usdPerHour))[0];
      // The same list also shows what the type costs in the standard regions this stack does not allow,
      // so the person can see whether widening the regions would pay off.
      const anywhere = DEFAULT_REGIONS.map((region) => ({ region, p: all?.byRegion?.[region] })).filter((x) => x.p)
        .sort((a, b) => Number(a.p.usdPerHour) - Number(b.p.usdPerHour))[0];
      if (best) offers.push({
        type, region: best.region, usdPerHour: best.p.usdPerHour, at: best.p.at,
        ...(anywhere && !s.config.regions.includes(anywhere.region) && Number(anywhere.p.usdPerHour) < Number(best.p.usdPerHour)
          ? { elsewhere: { region: anywhere.region, usdPerHour: anywhere.p.usdPerHour } } : {}),
      });
    }
    s.cache.board = { market: "on-demand", regions: s.config.regions, at: this.ctx.now().toISOString(), ranked: rankPerCore(offers) };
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

  // ---- the budget ----------------------------------------------------------------------------------------
  /** How the budget stands, for the card. Reading needs only the control role (ViewBudget on this budget). */
  async budget() { return this.readBudget(); }

  /** Not serialized itself, so the budget changes below can call it while they hold the lock. */
  async readBudget() {
    const s = await this.load();
    if (!s.config) throw new DeckError(409, "Connect your AWS account first.");
    const c = await this.credsFor(s.config, "control");
    const accountId = s.config.start.split(":")[4];
    const status = await aws.budgetStatus(this.ctx, c, { accountId, name: s.config.budget, startRoleName: s.config.start.split("/").pop() });
    s.cache.budget = { ...(status || { limitUsd: null, stop: false }), exists: Boolean(status), at: this.ctx.now().toISOString() };
    await this.save(s);
    return s.cache.budget;
  }

  /** Only with PanelManagesBudget = Yes: the budget with alerts and the emergency stop, made by the panel. */
  async budgetCreate({ usd, email } = {}) {
    const s = await this.load();
    const { cfg, accountId } = budgetAdminOrThrow(s);
    const amount = checkBudgetUsd(usd), mail = checkBudgetEmail(email);
    const c = await this.credsFor(cfg, "budget");
    const name = cfg.budget, stack = cfg.stack;
    if (await aws.budgetStatus(this.ctx, c, { accountId, name, startRoleName: cfg.start.split("/").pop() })) throw new DeckError(409, "There already is a budget. Change it instead.");
    await aws.createBudget(this.ctx, c, { accountId, name, usd: amount, email: mail, tag: { key: BUDGET_TAG.key, value: BUDGET_TAG.panel } });
    await aws.createBudgetStop(this.ctx, c, {
      accountId, name, email: mail, startRoleName: cfg.start.split("/").pop(),
      actionRoleArn: `arn:aws:iam::${accountId}:role/${stack}-budget-action`, stopPolicyArn: `arn:aws:iam::${accountId}:policy/${stack}-budget-stop`,
    });
    const b = await this.readBudget();
    if (!b.stop) throw new DeckError(502, "The budget was created, but AWS does not show the emergency stop on it. Run the setup check.");
    return b;
  }

  /** Only with PanelManagesBudget = Yes and only for a budget the panel made: amount and alert email. */
  async budgetChange({ usd, email, confirmRaise = false } = {}) {
    const s = await this.load();
    const { cfg, accountId } = budgetAdminOrThrow(s);
    const c = await this.credsFor(cfg, "budget");
    const name = cfg.budget;
    const now = await aws.budgetStatus(this.ctx, c, { accountId, name, startRoleName: cfg.start.split("/").pop() });
    if (!now) throw new DeckError(404, "There is no budget yet. Create it first.");
    const tags = await aws.budgetTags(this.ctx, c, { accountId, name });
    if (tags[BUDGET_TAG.key] !== BUDGET_TAG.panel) throw new DeckError(409, "This budget belongs to a CloudFormation stack. Change the amount there, or the next stack update would undo it.");
    if (usd !== undefined) {
      const amount = checkBudgetUsd(usd);
      if (amount > Number(now.limitUsd) && confirmRaise !== true) throw new DeckError(409, "Raising the budget needs the same confirmation as a start.", { needsConfirm: true, fromUsd: now.limitUsd, toUsd: amount });
      await aws.setBudgetAmount(this.ctx, c, { accountId, name, usd: amount });
    }
    if (email !== undefined) await aws.setBudgetEmail(this.ctx, c, { accountId, name, email: checkBudgetEmail(email) });
    return this.readBudget();
  }

  /** The setup check: everything a first start needs, tested before the first real tap. */
  async setupCheck() {
    const s = await this.load();
    const checks = [];
    const add = (id, ok, detail) => checks.push({ id, ok, detail });
    add("panel-url", /^https:\/\/[a-z0-9.-]+$/.test(this.issuer), this.issuer || "PANEL_URL is not set");
    if (!s.config) { add("connected", false, "Paste the PanelConnection line from the stack's Outputs."); return { checks }; }
    add("connected", true, `Results in ${s.config.region}. Servers may run in: ${s.config.regions.join(", ")}`);
    let c;
    try { c = await this.credsFor(s.config, "control"); add("trust", true, "AWS accepts the panel's token (no keys stored)."); }
    catch (e) { add("trust", false, explain(e, s.config)); return { checks }; }
    for (const r of s.config.regions) {
      // Prepares the region on the way: the closed security group is created here if it is missing.
      const group = await step(add, `network:${r}`, async () => `${await this.closedGroup(s, r)} (closed: nothing inbound)`);
      await step(add, `quota:${r}`, async () => {
        const q = await Promise.all(["on-demand", "spot"].map((m) => aws.serviceQuota(this.ctx, c, r, QUOTA[m]).catch(() => null)));
        if (!q[0]) return `0 vCPU on-demand: request more at ${QUOTA_URL(r)}`;
        return `${q[0]} vCPU on-demand, ${q[1] ?? 0} vCPU Spot`;
      });
      if (!group) continue;
      await step(add, `start-dry-run:${r}`, async () => {
        const run = { id: `check${newId()}`.slice(0, 16), recipeId: "check", type: "c7a.medium", market: "on-demand", diskGiB: 8, hours: 1 };
        const securityGroup = await this.closedGroup(s, r);
        const creds = await this.credsFor(s.config, "start", { run: run.id, type: run.type, region: r });
        const image = await aws.ubuntuImage(this.ctx, creds, r, "x86_64");
        try {
          await aws.runInstances(this.ctx, creds, r, aws.runInstancesParams({ run, imageId: image, userData: await aws.packUserData("#!/bin/bash\nshutdown -h now\n"), profile: s.config.profile, securityGroup, dryRun: true }));
          return "dry run started a server: this must not happen";
        } catch (e) {
          if (e.code === "DryRunOperation") return "A start would succeed (tested as a dry run, nothing was started).";
          throw e;
        }
      });
    }
    await step(add, "budget", async () => {
      const accountId = s.config.start.split(":")[4];
      const g = await aws.budgetGuard(this.ctx, c, { accountId, name: s.config.budget });
      if (!g) {
        const panel = s.config.budgetAdmin && s.config.budgetAdmin !== "none";
        if (panel) return "Missing: no budget yet. Create it in the panel, card Budget.";
        if (s.config.budgetHere === "unsupported-region") return "Missing: CloudFormation has no budgets in this region. Create the budget with the small budget template in us-east-1 (N. Virginia); it counts the whole account.";
        if (s.config.budgetHere === "skipped") return "Missing: no budget yet. Set a monthly amount and email in the stack (update it), or use the small budget template.";
        return `Missing: no budget "${s.config.budget}" yet. Create it with burstdeck-budget.json, or in the AWS Budgets console (see the guide).`;
      }
      const startRole = s.config.start.split("/").pop();
      const stop = g.actions.find((x) => x.type === "APPLY_IAM_POLICY" && x.roles.includes(startRole) && /budget-stop$/.test(x.policy || "") && x.approval === "AUTOMATIC");
      return stop ? `${g.limitUsd} USD per month; at 100 % AWS blocks new starts automatically.` : `Missing: the budget exists (${g.limitUsd} USD) but has no automatic stop for ${startRole}.`;
    });
    await step(add, "budget-panel", async () => (s.config.budgetAdmin && s.config.budgetAdmin !== "none"
      ? "On: the panel can change the budget, and so could a faulty or misused panel. For more protection set PanelManagesBudget = No in the stack."
      : "Off: only you in AWS can change the budget."));
    await step(add, "spot-role", async () => (await aws.roleExists(this.ctx, c, "AWSServiceRoleForEC2Spot")) || "Missing. Only needed for Spot: update the stack with 'Create the Spot service role' = Yes.");
    // Real tests with the start role, as an upload does it: the IAM simulator cannot fill the run tag
    // into resource names and answered "missing" on stacks that had the right. Nothing stays behind.
    const probeRun = `check${newId()}`.slice(0, 16);
    const probeCreds = () => this.credsFor(s.config, "start", { run: probeRun, type: "c7a.medium", region: s.config.region });
    const denied = (e) => e?.code === "AccessDenied";
    await step(add, "private-code", async () => {
      const ok = await aws.probeWrite(this.ctx, await probeCreds(), s.config.region, s.config.bucket, `code/${probeRun}-${randomHex(16)}.tar.gz`);
      return ok || "Missing. Only needed for private repositories: update the stack in CloudFormation with the current template.";
    });
    await step(add, "input-files", async () => {
      const missing = "Missing. Only needed for input files: update the stack in CloudFormation with the current template.";
      const creds = await probeCreds();
      const prefix = `inputs/${probeRun}-${randomHex(16)}`;
      if (!(await aws.probeWrite(this.ctx, creds, s.config.region, s.config.bucket, `${prefix}/probe`))) return missing;
      try {
        await aws.listSizes(this.ctx, creds, s.config.region, s.config.bucket, `${prefix}/`);
        await aws.deleteObject(this.ctx, creds, s.config.region, s.config.bucket, `${prefix}/probe`); // nothing there: only the right is tested
      } catch (e) { if (denied(e)) return missing; throw e; }
      return true;
    });
    await step(add, "start-role-is-narrow", async () => {
      const res = await aws.simulate(this.ctx, c, { roleArn: s.config.start, actions: ["ec2:TerminateInstances", "iam:CreateUser", "ec2:AuthorizeSecurityGroupIngress", "s3:GetObject"] });
      const wide = res.filter((x) => x.decision === "allowed").map((x) => x.action);
      return wide.length ? `The start role can do more than it should: ${wide.join(", ")}` : true;
    });
    await step(add, "control-role-cannot-open-the-group", async () => {
      const res = await aws.simulate(this.ctx, c, { roleArn: s.config.control, actions: ["ec2:AuthorizeSecurityGroupIngress", "ec2:RunInstances", "ec2:ModifyInstanceAttribute"] });
      const wide = res.filter((x) => x.decision === "allowed").map((x) => x.action);
      return wide.length ? `The control role can do more than it should: ${wide.join(", ")}` : true;
    });
    for (const ch of checks) if (ch.ok === true && ch.detail === true) ch.detail = "ok";
    return { checks, at: this.ctx.now().toISOString() };
  }
}

/** Runs one check. Returns true when it passed. */
async function step(add, id, fn) {
  try {
    const v = await fn();
    if (v === true) { add(id, true, "ok"); return true; }
    if (typeof v === "string" && /^(No |Missing|0 vCPU|The (start|control) role can|dry run started)/.test(v)) { add(id, false, v); return false; }
    if (typeof v === "string" && /^On: the panel can change the budget/.test(v)) { add(id, "warn", v); return true; }
    add(id, true, v);
    return true;
  } catch (e) {
    add(id, false, e instanceof DeckError ? e.message : explain(e, { region: id.split(":")[1] }));
    return false;
  }
}

function event(run, at, state, note) {
  run.events = [...(run.events || []), { at, state, note }].slice(-30);
}
const fmtCents = (c) => `$${(c / 100).toFixed(2)}`;

const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
const fmtBytes = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** One problem with planned input files, in words that name the file and the limit. */
function inputProblem(p) {
  if (p.problem === "name") return `"${p.name}" is not a usable file name: letters, digits, . _ - only, no folder. For example: ${p.suggest}`;
  if (p.problem === "fileTooLarge") return `${p.name} has ${fmtBytes(p.bytes)}. At most ${INPUT_LIMITS.maxFileBytes / 1024 / 1024} MB per file.`;
  if (p.problem === "empty") return `${p.name} is empty.`;
  if (p.problem === "tooMany") return `That would be ${p.count} files. At most ${INPUT_LIMITS.maxFiles} per run.`;
  return `That would be ${fmtBytes(p.bytes)} together. At most ${INPUT_LIMITS.maxTotalBytes / 1024 ** 3} GB per run.`;
}

/** The panel may change the budget only when the stack said so (PanelManagesBudget = Yes). */
function budgetAdminOrThrow(s) {
  if (!s.config) throw new DeckError(409, "Connect your AWS account first.");
  if (!s.config.budgetAdmin || s.config.budgetAdmin === "none") throw new DeckError(403, "The panel may not change the budget. That needs PanelManagesBudget = Yes in the stack.");
  return { cfg: s.config, accountId: s.config.start.split(":")[4] };
}
function checkBudgetUsd(usd) {
  const n = Number(usd);
  if (!Number.isFinite(n) || n < 1 || n > 100000 || Math.round(n * 100) !== n * 100) throw new DeckError(400, "The budget: a number of US dollars from 1 to 100000.");
  return n;
}
function checkBudgetEmail(email) {
  const e = String(email || "").trim();
  if (!/^[^@\s;]+@[^@\s;]+\.[^@\s;]+$/.test(e) || e.length > 200) throw new DeckError(400, "The alert email does not look like an email address.");
  return e;
}
