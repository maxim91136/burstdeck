// Read-only view of runs that another project starts and steers itself ("watched lab").
// Burstdeck only reads a public status file the other project publishes; it never gets a key, never starts
// and never stops anything there. Configure with two plain variables:
//   LAB_STATUS_URL  https address of the status.json (format: laeufe[], letzte[], fortschritt, …)
//   LAB_NAME        the title of the card
// Every field is copied by name and checked, so the file cannot put markup or surprises into the panel.

export const LAB_MAX_BYTES = 256_000;
export const LAB_REFRESH_MS = 60_000;   // the file itself changes every 10 minutes while a server runs
export const LAB_STALE_MS = 25 * 60_000; // two missed updates while running: say so

const str = (v, max = 80) => (typeof v === "string" && v.length ? v.slice(0, max) : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const time = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
const EVENTS = new Set(["spot_abbruch", "obergrenze", "von_aussen_beendet", "abbruch"]);
const EVENT_NAMES = { spot_abbruch: "spot-reclaimed", obergrenze: "time-limit", von_aussen_beendet: "stopped-from-outside", abbruch: "aborted" };

function run(x) {
  if (!x || typeof x !== "object") return null;
  const f = x.fortschritt && typeof x.fortschritt === "object" ? x.fortschritt : null;
  const ended = str(x.ende, 120);
  return {
    experiment: str(x.experiment, 40),
    type: str(x.typ, 40),
    market: x.markt === "spot" ? "spot" : x.markt === "normal" ? "on-demand" : null,
    state: str(x.zustand, 30),
    since: time(x.seit),
    minutes: num(x.laufzeit_min),
    maxHours: num(x.obergrenze_h),
    usdPerHour: num(x.preis_usd_h),
    costUsd: num(x.kosten_usd_bisher),
    doneAtStart: num(x.erledigt_beim_start),
    progress: f ? {
      solver: str(f.loeser, 60), ruledOut: num(f.geht_nicht), unconfirmed: num(f.nicht_bestaetigt),
      split: num(f.weiter_zerlegt), waiting: num(f.wartend), minutes: num(f.minuten),
    } : null,
    event: EVENTS.has(x.ereignis) ? EVENT_NAMES[x.ereignis] : null,
    endedOk: ended ? /Rückgabewert 0\b/.test(ended) : null,
    run: str(x.lauf, 40),
  };
}

/** The status file in the panel's own words, or a DeckError-style problem. */
export function readLabStatus(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.laeufe)) throw new Error("The status file has an unknown format.");
  const g = data.guthaben && typeof data.guthaben === "object" ? data.guthaben : null;
  const k = data.kontingent_kerne && typeof data.kontingent_kerne === "object" ? data.kontingent_kerne : null;
  return {
    at: time(data.stand),
    running: data.zustand === "laeuft",
    runs: data.laeufe.slice(0, 20).map(run).filter(Boolean),
    recent: (Array.isArray(data.letzte) ? data.letzte : []).slice(0, 5).map(run).filter(Boolean),
    credit: g && num(g.usd) !== null ? { usd: num(g.usd), issuedUsd: num(g.ausgestellt_usd), at: time(g.abgefragt) } : null,
    quota: k ? { spot: num(k.spot), onDemand: num(k.normal) } : null,
  };
}

/**
 * AWS knows which servers exist right now, the status file knows their progress (up to 10 minutes old).
 * Joined by the run tag: a server the file does not know yet appears at once; a run the file still lists
 * but AWS no longer has is marked as gone.
 */
function merge(status, live, now) {
  const runs = (status.runs || []).map((r) => ({ ...r, live: false }));
  for (const s of live) {
    const r = runs.find((x) => s.run && x.run === s.run);
    if (r) Object.assign(r, { live: true, state: s.state });
    else runs.push({ experiment: s.experiment, type: s.type, market: s.market, state: s.state, since: s.since, maxHours: s.maxHours, run: s.run,
      minutes: null, usdPerHour: null, costUsd: null, progress: null, live: true, fresh: true });
  }
  for (const r of runs) {
    if (!r.live) r.gone = true;
    else if (r.since) {   // runtime from AWS's launch time, not from the file's last update
      r.minutes = Math.max(0, Math.round((now - Date.parse(r.since)) / 60000));
      if (r.usdPerHour !== null && r.usdPerHour !== undefined) r.costUsd = Math.round(r.usdPerHour * r.minutes / 60 * 100) / 100;
    }
  }
  return { runs: runs.filter((r) => r.live), justEnded: runs.filter((r) => r.gone), running: live.length > 0 };
}

/** Fetches the file at most once a minute per panel; a failure keeps the last good copy and says why. */
export class LabWatch {
  constructor({ url, name, fetch: fetchFn, now, servers = null }) {
    this.url = url; this.name = name; this.fetch = fetchFn; this.now = now; this.servers = servers;
    this.last = null; this.tried = 0; this.problem = null;
    this.live = null; this.liveTried = 0; this.liveProblem = null;
  }

  static from(env, ctx, servers = null) {
    const url = env?.LAB_STATUS_URL;
    if (!url || !/^https:\/\/[^\s/]+\/\S+$/.test(url)) return null;
    return new LabWatch({ url, name: str(env.LAB_NAME, 60) || "Lab", fetch: ctx.fetch, now: ctx.now, servers });
  }

  /** The live server list from AWS, at most once a minute. A missing role is a note, never an error. */
  async liveServers(now) {
    if (!this.servers || now - this.liveTried < LAB_REFRESH_MS) return;
    this.liveTried = now;
    try {
      const list = await this.servers();
      if (list === null) { this.liveProblem = "not-connected"; return; }
      this.live = list.map((i) => ({
        type: str(i.type, 40), market: i.spot ? "spot" : "on-demand", state: str(i.state, 30), since: time(i.launchTime),
        experiment: str(i.tags?.Experiment, 40), run: str(i.tags?.Lauf, 40), name: str(i.tags?.Name, 80),
        maxHours: /^\d+$/.test(i.tags?.MaxStunden || "") ? Number(i.tags.MaxStunden) : null,
      }));
      this.liveAt = new Date(now).toISOString();
      this.liveProblem = null;
    } catch (e) {
      this.liveProblem = /AccessDenied|InvalidIdentityToken|NoSuchEntity|not authorized/i.test(`${e.code || ""} ${e.message || ""}`) ? "no-role" : String(e.message || e).slice(0, 160);
    }
  }

  async get() {
    const now = this.now().getTime();
    if (now - this.tried >= LAB_REFRESH_MS) {
      this.tried = now;
      try {
        const r = await this.fetch(this.url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
        if (!r.ok) throw new Error(`The status file answered ${r.status}.`);
        const text = await r.text();
        if (text.length > LAB_MAX_BYTES) throw new Error("The status file is too large.");
        this.last = readLabStatus(JSON.parse(text));
        this.problem = null;
      } catch (e) {
        this.problem = e instanceof SyntaxError ? "The status file is not valid JSON." : String(e.message || e).slice(0, 160);
      }
    }
    await this.liveServers(now);
    const stale = Boolean(this.last?.running && this.last.at && now - Date.parse(this.last.at) > LAB_STALE_MS);
    const out = { name: this.name, source: this.url, readAt: new Date(this.tried).toISOString(), problem: this.problem, stale, ...(this.last || {}) };
    if (this.servers) {
      out.liveProblem = this.liveProblem;
      if (this.live) Object.assign(out, merge(out, this.live, now), { liveAt: this.liveAt });
    }
    return out;
  }
}
