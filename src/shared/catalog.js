// The server catalog and the price arithmetic. Pure functions, used by the panel, the build script and the tests.
//
// Money is kept in integer micro-dollars (1 USD = 1_000_000) so that sums never drift.
// A quote is always an upper bound: every rounding goes up, and per-month prices are spread over the
// shortest month (28 days), so the real bill can only be lower.
import catalog from "../../catalog/types.json" with { type: "json" };

export { catalog };
export const TYPES = catalog.types.map((t) => {
  const family = t.type.split(".")[0];
  const f = catalog.families[family];
  if (!f) throw new Error(`catalog: unknown family ${family}`);
  return Object.freeze({ ...t, family, arch: f.arch, cores: t.vcpu * f.coresPerVcpu, familyLabel: f.label });
});
export const TYPE_NAMES = TYPES.map((t) => t.type);
export const LIMITS = Object.freeze({ ...catalog.limits });
export const MARKETS = Object.freeze(["on-demand", "spot"]);

const byName = new Map(TYPES.map((t) => [t.type, t]));
export const getType = (name) => byName.get(name) || null;

export const HOURS_PER_SHORTEST_MONTH = 28 * 24;
const MICRO = 1_000_000;

/** "0.0435000000" -> 43500 micro-dollars, rounded up. Throws on anything that is not a plain non-negative number. */
export function toMicro(usd) {
  const s = String(usd).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`not a price: ${s}`);
  const [whole, frac = ""] = s.split(".");
  const head = frac.slice(0, 6).padEnd(6, "0");
  const rest = frac.slice(6);
  let micro = Number(whole) * MICRO + Number(head);
  if (/[1-9]/.test(rest)) micro += 1;
  return micro;
}

export const microToUsd = (m) => m / MICRO;
/** Cents, rounded up: 1_000_001 micro -> 101 cents. */
export const microToCentsUp = (m) => Math.ceil(m / 10_000);
export const formatUsd = (m) => `$${(microToCentsUp(m) / 100).toFixed(2)}`;

/**
 * Upper bound for one run.
 * prices: { compute: {usdPerHour, at}, disk: {usdPerGiBMonth, at}, ipv4: {usdPerHour, at} }
 * Each price must carry its own timestamp `at` (ISO). The quote's `asOf` is the oldest of them.
 */
export function quote({ type, market, hours, diskGiB, prices }) {
  const t = getType(type);
  if (!t) throw new Error(`unknown type ${type}`);
  if (!MARKETS.includes(market)) throw new Error(`unknown market ${market}`);
  if (!Number.isInteger(hours) || hours < 1 || hours > LIMITS.maxHours) throw new Error("hours out of range");
  if (!Number.isInteger(diskGiB) || diskGiB < LIMITS.minDiskGiB || diskGiB > LIMITS.maxDiskGiB) throw new Error("disk out of range");
  for (const k of ["compute", "disk", "ipv4"]) {
    if (!prices?.[k]?.at || Number.isNaN(Date.parse(prices[k].at))) throw new Error(`price ${k} has no timestamp`);
  }
  const computePerHour = toMicro(prices.compute.usdPerHour);
  const ipv4PerHour = toMicro(prices.ipv4.usdPerHour);
  const diskPerMonth = toMicro(prices.disk.usdPerGiBMonth) * diskGiB;
  const compute = computePerHour * hours;
  const ipv4 = ipv4PerHour * hours;
  const disk = Math.ceil((diskPerMonth * hours) / HOURS_PER_SHORTEST_MONTH);
  const total = compute + ipv4 + disk;
  const asOf = [prices.compute.at, prices.disk.at, prices.ipv4.at].sort()[0];
  return {
    type, market, hours, diskGiB, cores: t.cores,
    computePerHourMicro: computePerHour,
    perCoreHourMicro: Math.ceil(computePerHour / t.cores),
    parts: { compute, disk, ipv4 },
    maxMicro: total,
    maxCents: microToCentsUp(total),
    asOf,
    excludes: ["data transfer out of AWS", "S3 storage of results after the run", "taxes"],
  };
}

/** Rank types by price per core-hour. offers: [{type, usdPerHour, at}] (missing = not offered in this region). */
export function rankPerCore(offers) {
  return offers
    .filter((o) => getType(o.type))
    .map((o) => {
      const t = getType(o.type);
      const perHour = toMicro(o.usdPerHour);
      return { ...o, cores: t.cores, arch: t.arch, memGiB: t.memGiB, perHourMicro: perHour, perCoreHourMicro: Math.ceil(perHour / t.cores) };
    })
    .sort((a, b) => a.perCoreHourMicro - b.perCoreHourMicro || b.cores - a.cores);
}

/** A stable fingerprint of what the person approves. Approval is only valid for exactly these values. */
export function approvalTerms(run) {
  const keys = ["recipeId", "repo", "commit", "type", "market", "region", "hours", "diskGiB", "maxCents", "spotMaxUsdPerHour"];
  // Input files are part of what is approved: name and checksum of each, so a swapped file needs a new look.
  const inputs = (run.inputs || []).map((f) => `${f.name}:${f.bytes}:${f.sha256}`).join(",");
  return [...keys.map((k) => `${k}=${run[k] ?? ""}`), ...(inputs ? [`inputs=${inputs}`] : [])].join("\n");
}
