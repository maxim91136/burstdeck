// "Other servers in your account": every EC2 server in the allowed regions that Burstdeck did not start,
// shown read only. Listed through the stack's watch role (CreateWatchRole=Yes), which can list servers and
// do nothing else; prices come from the public price lists. Nothing here can start, stop or change a server.

export const OTHERS_REFRESH_MS = 30_000; // with the page asking every 30 s, a new server shows within about a minute
const NOT_SET_UP = /AccessDenied|InvalidIdentityToken|NoSuchEntity|not authorized/i;

const clip = (v, max = 80) => (typeof v === "string" && v.length ? v.slice(0, max) : null);

/** One server as the panel shows it. Instance ids, addresses and all other tags stay out. */
export function describeOther(inst, now) {
  const since = inst.launchTime && !Number.isNaN(Date.parse(inst.launchTime)) ? new Date(Date.parse(inst.launchTime)).toISOString() : null;
  return {
    name: clip(inst.tags?.Name), type: clip(inst.type, 40), market: inst.spot ? "spot" : "on-demand",
    state: clip(inst.state, 30), region: clip(inst.region, 30), since,
    minutes: since ? Math.max(0, Math.round((now - Date.parse(since)) / 60000)) : null,
  };
}

export class OtherServers {
  /** list(): servers of the allowed regions; price(server): { usdPerHour, at } or null. */
  constructor({ list, price, now }) {
    this.list = list; this.price = price; this.now = now;
    this.last = null; this.tried = 0; this.problem = null;
  }

  async get() {
    const now = this.now().getTime();
    if (now - this.tried >= OTHERS_REFRESH_MS) {
      this.tried = now;
      try {
        const servers = (await this.list()).filter((i) => i.tags?.["burstdeck:managed"] !== "true").map((i) => describeOther(i, now));
        for (const sv of servers) {
          const p = await this.price(sv).catch(() => null);
          sv.usdPerHour = p?.usdPerHour ?? null;
          sv.costUsd = p && sv.minutes !== null ? Math.round(Number(p.usdPerHour) * sv.minutes / 60 * 100) / 100 : null;
        }
        servers.sort((a, b) => (a.since || "").localeCompare(b.since || ""));
        this.last = { at: new Date(now).toISOString(), servers };
        this.problem = null;
      } catch (e) {
        this.problem = NOT_SET_UP.test(`${e.code || ""} ${e.message || ""}`) ? "not-set-up" : String(e.message || e).slice(0, 160);
      }
    }
    return { problem: this.problem, ...(this.last || {}) };
  }
}
