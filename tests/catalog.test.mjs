import { test } from "node:test";
import assert from "node:assert/strict";
import { TYPES, getType, toMicro, quote, rankPerCore, formatUsd, approvalTerms, HOURS_PER_SHORTEST_MONTH } from "../src/shared/catalog.js";

const AT = "2026-12-03T10:00:00Z";
const prices = (h, d = "0.08", ip = "0.005") => ({
  compute: { usdPerHour: h, at: AT }, disk: { usdPerGiBMonth: d, at: "2026-12-03T09:00:00Z" }, ipv4: { usdPerHour: ip, at: AT },
});

test("catalog: unique names, known families, cores = vCPU for every family", () => {
  const names = TYPES.map((t) => t.type);
  assert.equal(new Set(names).size, names.length);
  for (const t of TYPES) {
    assert.ok(t.vcpu >= 1 && t.memGiB >= 1, t.type);
    assert.equal(t.cores, t.vcpu, `${t.type}: catalog promises one core per vCPU`);
    assert.match(t.arch, /^(x86_64|arm64)$/);
  }
});

test("toMicro parses AWS price strings exactly and rounds up beyond micro-dollars", () => {
  assert.equal(toMicro("0.0435000000"), 43_500);
  assert.equal(toMicro("2.5"), 2_500_000);
  assert.equal(toMicro("0.0000001"), 1);
  assert.equal(toMicro("0"), 0);
  for (const bad of ["-1", "1e3", "abc", "", "0.1.2"]) assert.throws(() => toMicro(bad));
});

test("quote is an upper bound with its oldest timestamp", () => {
  const q = quote({ type: "c7a.8xlarge", market: "on-demand", hours: 4, diskGiB: 100, prices: prices("1.6421") });
  assert.equal(q.parts.compute, 1_642_100 * 4);
  assert.equal(q.parts.ipv4, 5_000 * 4);
  assert.equal(q.parts.disk, Math.ceil((80_000 * 100 * 4) / HOURS_PER_SHORTEST_MONTH));
  assert.equal(q.maxMicro, q.parts.compute + q.parts.ipv4 + q.parts.disk);
  assert.equal(q.maxCents, Math.ceil(q.maxMicro / 10_000));
  assert.equal(q.asOf, "2026-12-03T09:00:00Z");
  assert.equal(q.perCoreHourMicro, Math.ceil(1_642_100 / 32));
  assert.ok(q.excludes.length > 0);
});

test("quote refuses missing timestamps and out-of-range values", () => {
  const ok = { type: "c7a.large", market: "spot", hours: 1, diskGiB: 8, prices: prices("0.1") };
  assert.doesNotThrow(() => quote(ok));
  assert.throws(() => quote({ ...ok, prices: { ...ok.prices, disk: { usdPerGiBMonth: "0.08" } } }), /timestamp/);
  assert.throws(() => quote({ ...ok, type: "t2.nano" }));
  assert.throws(() => quote({ ...ok, market: "reserved" }));
  assert.throws(() => quote({ ...ok, hours: 0 }));
  assert.throws(() => quote({ ...ok, hours: 1.5 }));
  assert.throws(() => quote({ ...ok, diskGiB: 4 }));
});

test("rankPerCore puts the cheapest core first and skips unknown types", () => {
  const r = rankPerCore([
    { type: "c7a.48xlarge", usdPerHour: "9.85", at: AT },
    { type: "c7a.metal-48xl", usdPerHour: "7.30", at: AT },
    { type: "c7a.large", usdPerHour: "0.11", at: AT },
    { type: "x9.huge", usdPerHour: "0.01", at: AT },
  ]);
  assert.deepEqual(r.map((o) => o.type), ["c7a.metal-48xl", "c7a.48xlarge", "c7a.large"]);
});

test("formatUsd rounds up to the cent", () => {
  assert.equal(formatUsd(1_000_001), "$1.01");
  assert.equal(formatUsd(1_000_000), "$1.00");
});

test("approval terms change when any approved value changes", () => {
  const run = { recipeId: "a", repo: "https://x.org/a/b", commit: "c".repeat(40), type: "c7a.large", market: "on-demand", hours: 1, diskGiB: 8, maxCents: 12 };
  const base = approvalTerms(run);
  for (const [k, v] of Object.entries({ commit: "d".repeat(40), type: "c7a.xlarge", hours: 2, maxCents: 13, diskGiB: 9, market: "spot" }))
    assert.notEqual(approvalTerms({ ...run, [k]: v }), base, k);
  assert.ok(getType("c7a.large"));
});
