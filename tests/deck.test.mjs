// The panel end to end against the fake AWS (which enforces the real generated policies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Deck, parseConnection, QUOTE_VALID_MS, GRACE_MS, REPORT_WITHIN_MS, ORPHAN_AFTER_MS } from "../src/worker/deck.js";
import { FakeAws, Clock, MemoryStorage, CONNECTION, PANEL } from "./helpers/fake-aws.mjs";
import { RECIPE_EXAMPLE } from "../src/shared/recipe.js";

async function setup({ recipe = {}, connect = true } = {}) {
  const clock = new Clock();
  const storage = new MemoryStorage();
  const holder = {};
  const deck = new Deck({ storage, env: { PANEL_URL: PANEL }, fetch: (u, i) => holder.aws.fetch(u, i), now: clock.now });
  holder.aws = new FakeAws({ deck, clock });
  if (connect) await deck.connect(CONNECTION);
  await deck.saveRecipe({ ...RECIPE_EXAMPLE, ...recipe });
  return { deck, aws: holder.aws, clock, storage };
}
const rejects = async (p, status, re) => {
  await assert.rejects(p, (e) => { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return true; });
};

test("connection line: parsed strictly", () => {
  assert.equal(parseConnection(CONNECTION).bucket, "bd-results");
  assert.throws(() => parseConnection("region=eu-north-1"), /check: start, control/);
  assert.throws(() => parseConnection(CONNECTION.replace("bucket=bd-results", "bucket=BAD BUCKET")), /bucket/);
});

test("the panel publishes an OIDC discovery document and a public key, never the private one", async () => {
  const { deck } = await setup();
  const d = await deck.discovery();
  assert.equal(d.issuer, PANEL);
  assert.equal(d.jwks_uri, `${PANEL}/.well-known/jwks.json`);
  const k = await deck.jwks();
  assert.equal(k.keys.length, 1);
  assert.equal(k.keys[0].d, undefined);
  assert.equal(k.keys[0].alg, "RS256");
});

test("the whole life of a run: quote, approve, launch, report, finish", async () => {
  const { deck, aws, clock } = await setup({ recipe: { hours: 2, diskGiB: 16 } });
  const run = await deck.request("hello");
  assert.equal(run.state, "requested");
  // 2 h × $0.1228 + 2 h × $0.005 + 16 GiB × $0.0836 / 672 h × 2 h, rounded up to the cent
  assert.equal(run.maxCents, Math.ceil((2 * 122_800 + 2 * 5_000 + Math.ceil((83_600 * 16 * 2) / 672)) / 10_000));
  assert.equal(run.quote.asOf, clock.now().toISOString());
  assert.equal(aws.instances.size, 0, "nothing starts before approval");

  const launched = await deck.approve(run.id, run.terms);
  assert.equal(launched.state, "starting", launched.error);
  assert.equal(aws.instances.size, 1);
  const inst = [...aws.instances.values()][0];
  assert.deepEqual(aws.calls.filter((c) => c.startsWith("ec2:RunInstances")), ["ec2:RunInstances:dry", "ec2:RunInstances"], "dry run first");
  assert.equal(inst.tags["burstdeck:run"], run.id);
  assert.equal(inst.params["MetadataOptions.HttpTokens"], "required");
  assert.equal(inst.params["BlockDeviceMapping.1.Ebs.Encrypted"], "true");
  assert.equal(inst.userData.split("\n")[1], 'shutdown -h +120 "Burstdeck: hard time limit reached" # FIRST LINE OF WORK. Never move anything above it.');

  clock.add(60_000); aws.advance();
  await deck.reconcile();
  assert.equal((await deck.state()).runs[0].state, "starting", "running but not reported yet");

  aws.report(run.id, "running", { progress: "17/40" });
  clock.add(60_000);
  await deck.reconcile();
  let r = (await deck.state()).runs[0];
  assert.equal(r.state, "running");
  assert.equal(r.progress, "17/40");
  assert.ok(r.spentCentsUpTo > 0 && r.spentCentsUpTo <= r.maxCents);

  aws.report(run.id, "done", { exitCode: 0, detail: "finished" });
  aws.selfShutdown(inst.id);
  await deck.reconcile();
  assert.equal((await deck.state()).runs[0].state, "ending", "never 'done' while the server still exists");
  aws.advance();
  clock.add(60_000);
  await deck.reconcile();
  r = (await deck.state()).runs[0];
  assert.equal(r.state, "done");
  assert.equal(r.exitCode, 0);
  assert.ok(r.endedAt);
  assert.deepEqual(r.events.map((e) => e.state), ["requested", "approved", "launched", "running", "ending", "done"]);
});

test("approval: only once, only for exactly what was shown, only while the price is fresh", async () => {
  const { deck, aws, clock } = await setup();
  const run = await deck.request("hello");
  await rejects(deck.approve(run.id, run.terms.replace("hours=1", "hours=9")), 409, /not what is waiting/);
  clock.add(QUOTE_VALID_MS + 1);
  await rejects(deck.approve(run.id, run.terms), 409, /older than 10 minutes/);
  const fresh = await deck.requote(run.id);
  const [a, b] = await Promise.allSettled([deck.approve(run.id, fresh.terms), deck.approve(run.id, fresh.terms)]);
  assert.equal([a, b].filter((x) => x.status === "fulfilled").length, 1, "a double tap launches once");
  assert.equal(aws.instances.size, 1);
  await rejects(deck.request("hello"), 409, /already has a run/);
});

test("a refused launch is explained at once and starts nothing (organization blocks Spot)", async () => {
  const { deck, aws } = await setup({ recipe: { market: "spot" } });
  aws.scp = "spot";
  const run = await deck.request("hello");
  assert.equal(run.spotMaxUsdPerHour, "0.0452", "Spot max price = highest current zone price");
  const r = await deck.approve(run.id, run.terms);
  assert.equal(r.state, "launch_failed");
  assert.match(r.error, /service control policy/);
  assert.equal(aws.instances.size, 0);
  assert.deepEqual(aws.calls.filter((c) => c.startsWith("ec2:RunInstances")), ["ec2:RunInstances:dry"]);
});

test("Spot launch carries the approved max price, so the bill cannot exceed the quote", async () => {
  const { deck, aws } = await setup({ recipe: { market: "spot" } });
  const run = await deck.request("hello");
  const r = await deck.approve(run.id, run.terms);
  assert.equal(r.state, "starting", r.error);
  assert.equal([...aws.instances.values()][0].maxPrice, "0.0452");
});

test("once the budget stop is attached, no server can start", async () => {
  const { deck, aws } = await setup();
  aws.budgetStopAttached = true;
  const run = await deck.request("hello");
  const r = await deck.approve(run.id, run.terms);
  assert.equal(r.state, "launch_failed");
  assert.match(r.error, /permission is missing/);
  assert.equal(aws.instances.size, 0);
});

test("no price, no start; not enough quota, no start", async () => {
  const a = await setup();
  a.aws.ipv4 = null;
  await rejects(a.deck.request("hello"), 409, /no price for: public IPv4/);
  const b = await setup({ recipe: { type: "c7a.metal-48xl" } });
  await rejects(b.deck.request("hello"), 409, /needs 192 vCPU.*quota is 32/);
});

test("watchdog: past the limit, silent, or orphaned servers are terminated", async () => {
  const { deck, aws, clock } = await setup({ recipe: { hours: 1 } });
  // past the limit
  let run = await deck.request("hello");
  await deck.approve(run.id, run.terms);
  aws.advance(); aws.report(run.id, "running");
  await deck.reconcile();
  clock.add(3600_000 + GRACE_MS + 1);
  aws.report(run.id, "running");
  const res = await deck.reconcile();
  assert.match(res.actions[0].why, /Past its 1 h limit/);
  assert.equal([...aws.instances.values()][0].state, "shutting-down");
  aws.advance(); await deck.reconcile();
  assert.equal((await deck.state()).runs[0].state, "timeout");

  // silent server
  const s2 = await setup();
  run = await s2.deck.request("hello");
  await s2.deck.approve(run.id, run.terms);
  s2.aws.advance();
  s2.clock.add(REPORT_WITHIN_MS + 1);
  const r2 = await s2.deck.reconcile();
  assert.match(r2.actions[0].why, /No report/);

  // orphan: a Burstdeck server that belongs to no run of this panel
  const s3 = await setup();
  s3.aws.instances.set("i-orphan", { id: "i-orphan", type: "c7a.large", state: "running", launchTime: s3.clock.now().toISOString(), tags: { "burstdeck:managed": "true", "burstdeck:run": "unknownrun1" } });
  assert.equal((await s3.deck.reconcile()).actions.length, 0, "young orphans get a grace period");
  s3.clock.add(ORPHAN_AFTER_MS + 1);
  assert.match((await s3.deck.reconcile()).actions[0].why, /without an active run/);
});

test("stop: saves, shuts down, ends as stopped", async () => {
  const { deck, aws } = await setup();
  const run = await deck.request("hello");
  await deck.approve(run.id, run.terms);
  aws.advance();
  assert.equal((await deck.stop(run.id)).state, "stopping");
  aws.report(run.id, "stopped", { detail: "stopped from outside" });
  aws.advance();
  await deck.reconcile();
  assert.equal((await deck.state()).runs[0].state, "stopped");
});

test("reject and expiry start nothing", async () => {
  const { deck, aws, clock } = await setup();
  let run = await deck.request("hello");
  assert.equal((await deck.reject(run.id)).state, "rejected");
  run = await deck.request("hello");
  clock.add(24 * 3600_000 + 1);
  await deck.reconcile();
  assert.equal((await deck.state()).runs.find((r) => r.id === run.id).state, "expired");
  assert.equal(aws.instances.size, 0);
});

test("setup check: green on a good account, names what is missing otherwise", async () => {
  const { deck, aws } = await setup();
  let c = await deck.setupCheck();
  assert.deepEqual(c.checks.filter((x) => !x.ok), [], JSON.stringify(c.checks));
  assert.equal(aws.instances.size, 0, "the check never starts a server");
  aws.spotRole = false; aws.defaultVpc = false; aws.quota["L-34B43A08"] = 0;
  c = await deck.setupCheck();
  assert.deepEqual(c.checks.filter((x) => !x.ok).map((x) => x.id).sort(), ["default-network", "quota-spot", "spot-role"]);
});

test("setup check: a panel at another address is not trusted by AWS", async () => {
  const { deck } = await setup();
  deck.env.PANEL_URL = "https://other.example.com";
  const c = await deck.setupCheck();
  const trust = c.checks.find((x) => x.id === "trust");
  assert.equal(trust.ok, false);
  assert.match(trust.detail, /could not verify the panel/);
});

test("month-to-date cost is cached for 6 hours (each call costs money at AWS)", async () => {
  const { deck, aws, clock } = await setup();
  const a = await deck.spend();
  assert.equal(a.usd, "3.17");
  await deck.spend();
  assert.equal(aws.calls.filter((c) => c === "sts:AssumeRoleWithWebIdentity").length, 1);
  clock.add(6 * 3600_000 + 1);
  const b = await deck.spend();
  assert.notEqual(a.at, b.at);
});

test("watchdog rhythm: nothing before connecting, fast while a run waits or runs, slow otherwise", async () => {
  const bare = await setup({ connect: false }).catch(() => null);
  if (bare) assert.equal(await bare.deck.watch(), null);
  const { deck, aws, clock } = await setup();
  assert.equal(await deck.watch(), "idle");
  const run = await deck.request("hello");
  assert.equal(await deck.watch(), "soon", "a waiting request must expire on time");
  await deck.reject(run.id);
  assert.equal(await deck.watch(), "idle");
  const r2 = await deck.request("hello");
  await deck.approve(r2.id, r2.terms);
  assert.equal(await deck.watch(), "soon");
  clock.add(60_000); aws.advance();
});
