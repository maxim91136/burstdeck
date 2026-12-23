// The panel end to end against the fake AWS (which enforces the real generated policies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Deck, parseConnection, QUOTE_VALID_MS, GRACE_MS, REPORT_WITHIN_MS, ORPHAN_AFTER_MS, VISIBLE_AFTER_MS, FAILED_START_WATCH_MS } from "../src/worker/deck.js";
import { suggest } from "../src/worker/repo.js";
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
  assert.throws(() => parseConnection("region=eu-north-1"), /check: regions, start, control/);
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

test("a job without the optional fields starts, too: no progress file, no install step", async () => {
  const { deck, aws } = await setup();
  const { id, name, repo, commit, run: command, outputs, type, market, hours, diskGiB } = RECIPE_EXAMPLE;
  await deck.saveRecipe({ id: "plain", name, repo, commit, run: command, outputs, type, market, hours, diskGiB });
  await deck.saveRecipe((({ updatedAt, ...r }) => r)((await deck.state()).recipes.find((r) => r.id === id)));
  const run = await deck.request("plain");
  const launched = await deck.approve(run.id, run.terms);
  assert.equal(launched.state, "starting", launched.error);
  assert.equal(aws.instances.size, 1);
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
  await rejects(a.deck.request("hello"), 409, /no price in any allowed region.*public IPv4/);
  const b = await setup({ recipe: { type: "c7a.metal-48xl" } });
  await rejects(b.deck.request("hello"), 409, /needs 192 vCPU.*quota there is 32/);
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
  s3.aws.instances.set("i-orphan", { id: "i-orphan", region: "us-east-1", type: "c7a.large", state: "running", launchTime: s3.clock.now().toISOString(), tags: { "burstdeck:managed": "true", "burstdeck:run": "unknownrun1" } });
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

test("finished runs can be taken off the list; waiting and running ones cannot", async () => {
  const { deck } = await setup();
  const a = await deck.request("hello");
  await rejects(deck.removeRun(a.id), 409, /not finished/);
  await deck.reject(a.id);
  const b = await deck.request("hello");
  await deck.reject(b.id);
  const c = await deck.request("hello");
  assert.deepEqual(await deck.removeRun(a.id), { ok: true, removed: 1 });
  await rejects(deck.removeRun(a.id), 404);
  assert.deepEqual(await deck.clearRuns(), { ok: true, removed: 1 }, "only the other rejected one");
  const ids = (await deck.state()).runs.map((r) => r.id);
  assert.deepEqual(ids, [c.id], "the waiting request stays");
});

test("a run that started a server is not touched by clearRuns, and removeRun leaves AWS alone", async () => {
  const { deck, aws } = await setup();
  const run = await deck.request("hello");
  await deck.approve(run.id, run.terms);
  await rejects(deck.removeRun(run.id), 409, /not finished/);
  aws.advance();
  await deck.stop(run.id);
  await rejects(deck.removeRun(run.id), 409, /not finished/);
  aws.report(run.id, "stopped", { detail: "stopped from outside" });
  aws.advance();
  await deck.reconcile();
  const before = aws.instances.size;
  assert.deepEqual(await deck.clearRuns(), { ok: true, removed: 0 });
  await deck.removeRun(run.id);
  assert.equal(aws.instances.size, before);
  assert.equal((await deck.state()).runs.length, 0);
});

test("setup check: green on a good account, names what is missing otherwise", async () => {
  const { deck, aws } = await setup();
  let c = await deck.setupCheck();
  assert.deepEqual(c.checks.filter((x) => !x.ok), [], JSON.stringify(c.checks));
  assert.equal(aws.instances.size, 0, "the check never starts a server");
  assert.equal(aws.groups.size, 3, "one closed group per allowed region, prepared by the check");
  assert.ok([...aws.groups.values()].every((g) => g.inbound.length === 0 && g.tags["burstdeck:sg"] === "bd-closed"));
  const again = await deck.setupCheck();
  assert.equal(aws.groups.size, 3, "an existing group is reused, not duplicated");
  assert.deepEqual(again.checks.filter((x) => !x.ok), []);
  aws.spotRole = false; aws.noDefaultVpc.add("us-east-1"); aws.quota["L-1216C47A"] = 0; aws.budget = null;
  c = await deck.setupCheck();
  assert.deepEqual(c.checks.filter((x) => !x.ok).map((x) => x.id).sort(),
    ["budget", "network:us-east-1", "quota:eu-central-1", "quota:eu-north-1", "quota:us-east-1", "spot-role"]);
  aws.budget = { limit: "170.0", stop: false };
  c = await deck.setupCheck();
  assert.match(c.checks.find((x) => x.id === "budget").detail, /no automatic stop/);
  assert.match(c.checks.find((x) => x.id === "network:us-east-1").detail, /no default network \(VPC\) in us-east-1/);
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
  assert.equal(a.usd, "3.17", "usage and tax, before credits");
  assert.equal(a.creditsUsd, "3.17", "what credits paid, as a positive amount");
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

test("regions: the cheapest allowed region is picked, the others are shown with their price", async () => {
  const { deck, aws } = await setup({ recipe: { hours: 2, diskGiB: 16 } });
  aws.odByRegion["us-east-1"] = { "c7a.large": "0.1000" };
  const run = await deck.request("hello");
  assert.equal(run.region, "us-east-1");
  assert.deepEqual(run.options.map((o) => o.region), ["us-east-1", "eu-north-1", "eu-central-1"], "cheapest first");
  assert.ok(run.options[0].maxCents < run.options[1].maxCents);
  assert.match(run.terms, /region=us-east-1/, "the region is part of what is approved");
  const launched = await deck.approve(run.id, run.terms);
  assert.equal(launched.state, "starting", launched.error);
  const inst = [...aws.instances.values()][0];
  assert.equal(inst.region, "us-east-1");
  assert.equal(aws.groups.get(inst.securityGroup).region, "us-east-1", "behind the closed group of that region");
  assert.match(inst.userData, /shutdown -h \+120/);
  // results still go to the home bucket
  const spec = JSON.parse(Buffer.from(inst.userData.match(/SPEC_B64="([A-Za-z0-9+/=]+)"/)[1], "base64").toString());
  assert.equal(spec.region, "eu-north-1");
  // the watchdog finds it there and can stop it there
  aws.advance(); aws.report(run.id, "running");
  await deck.reconcile();
  assert.equal((await deck.state()).runs[0].state, "running");
  assert.equal((await deck.stop(run.id)).state, "stopping");
  assert.equal(inst.state, "shutting-down");
});

test("regions: a region chosen by hand sticks; a region outside the stack is refused", async () => {
  const { deck } = await setup();
  const run = await deck.request("hello");
  assert.equal(run.region, "eu-north-1");
  const moved = await deck.requote(run.id, "eu-central-1");
  assert.equal(moved.region, "eu-central-1");
  assert.equal(moved.pinnedRegion, "eu-central-1");
  assert.ok(moved.maxCents > moved.options[0].maxCents, "the person sees that it costs more");
  assert.equal((await deck.requote(run.id)).region, "eu-central-1", "a plain refresh keeps the choice");
  await rejects(deck.requote(run.id, "ap-south-1"), 400, /not one of the regions allowed/);
  const old = moved.terms;
  const back = await deck.requote(run.id, "eu-north-1");
  await rejects(deck.approve(run.id, old), 409, /not what is waiting/);
  assert.equal((await deck.approve(run.id, back.terms)).state, "starting");
});

test("regions: a cheaper region without quota is skipped, and the reason is kept", async () => {
  const { deck, aws } = await setup({ recipe: { type: "c7a.8xlarge" } });
  aws.odByRegion["us-east-1"] = { "c7a.8xlarge": "1.5000" };
  const busy = await deck.request("hello");
  await deck.approve(busy.id, busy.terms); // 32 vCPU in us-east-1, quota 32
  await deck.saveRecipe({ ...RECIPE_EXAMPLE, id: "second", name: "Second", type: "c7a.8xlarge" });
  const run = await deck.request("second");
  assert.equal(run.region, "eu-north-1");
  assert.match(run.options.find((o) => o.region === "us-east-1").blocked, /quota there is 32/);
});

test("regions: no default network in a region means no start there, with a clear reason", async () => {
  const { deck, aws } = await setup();
  aws.odByRegion["us-east-1"] = { "c7a.large": "0.0500" };
  aws.noDefaultVpc.add("us-east-1");
  const run = await deck.request("hello");
  assert.equal(run.region, "us-east-1");
  const r = await deck.approve(run.id, run.terms);
  assert.equal(r.state, "launch_failed");
  assert.match(r.error, /no default network \(VPC\) in us-east-1/);
  assert.equal(aws.instances.size, 0);
});

test("regions: with many regions only the cheapest are priced in full, and the pick is provably cheapest", async () => {
  const { deck, aws } = await setup();
  const many = ["eu-north-1", "eu-central-1", "us-east-1", "us-east-2", "us-west-2", "eu-west-1", "eu-west-2", "ap-south-1"];
  await deck.connect(CONNECTION.replace(/regions=[^;]+/, `regions=${many.join(",")}`));
  aws.extraRegions = many;
  aws.odByRegion["ap-south-1"] = { "c7a.large": "0.0900" };
  const ipv4Before = aws.calls.filter((x) => x === "pricing:GetProducts").length;
  const run = await deck.request("hello");
  assert.equal(run.region, "ap-south-1", "the cheapest region wins, wherever it is");
  assert.equal(run.regionCount, many.length);
  assert.equal(run.options.length, 5, "five regions priced in full");
  assert.equal(run.dearer.length, many.length - 5);
  assert.ok(run.dearer.every((d) => d.fromCents >= run.maxCents), "every region left out is at least as expensive");
  const pricingCalls = aws.calls.filter((x) => x === "pricing:GetProducts").length - ipv4Before;
  assert.ok(pricingCalls <= 2 + 5, `few Price List calls (${pricingCalls})`);
});

test("the default fetch works when called as a method (Workers throws 'Illegal invocation' otherwise)", async () => {
  const original = globalThis.fetch;
  let seenThis = "unset";
  globalThis.fetch = function (...a) { seenThis = this; return Promise.resolve(new Response("{}")); };
  try {
    const deck = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: PANEL } });
    await deck.ctx.fetch("https://example.com/");
    assert.ok(seenThis === undefined || seenThis === globalThis, "fetch must not be bound to the ctx object");
  } finally { globalThis.fetch = original; }
});

test("a recipe from a repository: current commit and sensible suggestions, no key needed", async () => {
  const { deck, aws } = await setup();
  const r = await deck.inspect("https://github.com/octo/stats");
  assert.equal(r.commit, "a".repeat(40));
  assert.equal(r.branch, "main");
  assert.deepEqual(r.files.sort(), ["main.py", "requirements.txt"]);
  assert.match(r.setup, /pip3 install --break-system-packages -r requirements.txt/);
  assert.equal(r.run, "python3 main.py");
  assert.equal(r.name, "stats");
  await rejects(deck.inspect("https://github.com/octo/secret"), 400, /not public/);
  await rejects(deck.inspect("http://github.com/octo/stats"), 400, /public https Git address/);
  aws.repos["/team/tool"] = { head: "b".repeat(40), branch: "trunk", files: [] };
  const other = await deck.inspect("https://git.example.org/team/tool.git");
  assert.equal(other.commit, "b".repeat(40));
  assert.deepEqual(other.files, [], "outside GitHub: commit only, no guessing");
  // what inspect suggests is a valid recipe right away
  const saved = await deck.saveRecipe({ ...RECIPE_EXAMPLE, id: "stats", name: r.name, repo: r.repo, commit: r.commit, setup: r.setup, run: r.run, outputs: ["**"] });
  assert.equal(saved.commit, r.commit);
});

test("results and log: a 5-minute download link, only for files that exist", async () => {
  const { deck, aws, clock } = await setup();
  const run = await deck.request("hello");
  await deck.approve(run.id, run.terms);
  await rejects(deck.resultLink(run.id, "results"), 404, /saved no result files/);
  aws.s3.set(`bd-results/runs/${run.id}/results.tar.gz`, "tar");
  const link = await deck.resultLink(run.id, "results");
  const u = new URL(link.url);
  assert.equal(u.hostname, "bd-results.s3.eu-north-1.amazonaws.com");
  assert.equal(u.pathname, `/runs/${run.id}/results.tar.gz`);
  assert.equal(u.searchParams.get("X-Amz-Expires"), "300");
  assert.ok(u.searchParams.get("X-Amz-Security-Token"), "temporary credentials only");
  // long after the run, with no log either: the bucket's rule has deleted the files, and the panel says exactly that
  aws.advance(); aws.report(run.id, "done", { exitCode: 0 }); aws.selfShutdown([...aws.instances.keys()][0]); await deck.reconcile(); aws.advance(); await deck.reconcile();
  aws.s3.delete(`bd-results/runs/${run.id}/results.tar.gz`);
  await rejects(deck.resultLink(run.id, "results"), 404, /saved no result files/);
  clock.add(31 * 24 * 3600_000);
  await rejects(deck.resultLink(run.id, "log"), 404, /30 unless you changed it/);
  await rejects(deck.resultLink(run.id, "results"), 404, /30 unless you changed it/);
  aws.s3.set(`bd-results/runs/${run.id}/log.txt`, "log");
  await rejects(deck.resultLink(run.id, "results"), 404, /saved no result files/);
  await rejects(deck.resultLink(run.id, "../../etc"), 400);
  await rejects(deck.resultLink("nope", "log"), 404);
});

test("live view: the last lines of the job, only for a run that has a server", async () => {
  const { deck, aws } = await setup();
  const run = await deck.request("hello");
  assert.deepEqual(await deck.live(run.id), { text: "", running: false }, "nothing before the server exists");
  await deck.approve(run.id, run.terms);
  assert.deepEqual(await deck.live(run.id), { text: "", running: true }, "no file yet");
  aws.s3.set(`bd-results/runs/${run.id}/live.txt`, "Glas 3 von 8 fertig\n" + "x".repeat(9000));
  const r = await deck.live(run.id);
  assert.equal(r.text.length, 6000, "capped");
  assert.equal(r.running, true);
  await rejects(deck.live("nope"), 404);
});

test("market: the other market's price is shown, and one tap switches (the approval follows)", async () => {
  const { deck } = await setup({ recipe: { hours: 2 } });
  const run = await deck.request("hello");
  assert.equal(run.market, "on-demand");
  assert.equal(run.alt.market, "spot");
  assert.ok(run.alt.maxCents < run.maxCents, "Spot is cheaper in the fake price list");
  const spot = await deck.requote(run.id, undefined, "spot");
  assert.equal(spot.market, "spot");
  assert.equal(spot.spotMaxUsdPerHour, "0.0452", "the Spot cap is the highest current zone price");
  assert.equal(spot.alt.market, "on-demand");
  assert.match(spot.terms, /market=spot/);
  await rejects(deck.requote(run.id, undefined, "cheap"), 400, /market/);
  assert.equal((await deck.approve(run.id, spot.terms)).state, "starting");
});

test("a price request starts on Spot when the panel asks for it, and falls back to normal without Spot", async () => {
  const { deck, aws } = await setup({ recipe: { hours: 2 } });
  const run = await deck.request("hello", "spot");
  assert.equal(run.market, "spot");
  assert.equal(run.alt.market, "on-demand");
  await deck.reject(run.id);
  await rejects(deck.request("hello", "cheap"), 400, /market/);
  aws.spot = {}; // no Spot price anywhere
  const fallback = await deck.request("hello", "spot");
  assert.equal(fallback.market, "on-demand", "a normal price instead of no price");
  assert.equal((await deck.state()).recipes[0].market, "on-demand", "the saved job is not changed");
});

test("price board: cheapest allowed region per model, and a cheaper region outside the stack is pointed out", async () => {
  const { deck, aws } = await setup();
  aws.extraRegions = ["eu-north-1", "eu-central-1", "us-east-1", "us-east-2"];
  aws.odByRegion["us-east-2"] = { "c7a.large": "0.0900" };
  const board = await deck.priceBoard();
  const large = board.ranked.find((o) => o.type === "c7a.large");
  assert.equal(large.region, "eu-north-1");
  assert.deepEqual(large.elsewhere, { region: "us-east-2", usdPerHour: "0.0900" });
  assert.equal(board.ranked.find((o) => o.type === "c7a.medium").elsewhere, undefined);
});

test("watchdog: one region that does not answer never stops the watch over the others", async () => {
  const { deck, aws, clock } = await setup({ recipe: { hours: 1 } });
  const run = await deck.request("hello");
  await deck.approve(run.id, run.terms);
  aws.advance(); aws.report(run.id, "running"); await deck.reconcile();
  aws.instances.set("i-stray", { id: "i-stray", region: "us-east-1", type: "c7a.large", state: "running", launchTime: clock.now().toISOString(), tags: { "burstdeck:managed": "true", "burstdeck:run": "unknownrun1" } });
  clock.add(ORPHAN_AFTER_MS + GRACE_MS + 1);
  const real = aws.fetch; const down = new Set([run.region]);
  aws.fetch = (u, i) => {
    if ([...down].some((r) => new URL(u).hostname === `ec2.${r}.amazonaws.com`)) return Promise.reject(new Error("network"));
    return real(u, i);
  };
  const res = await deck.reconcile();
  assert.deepEqual(res.actions.map((a) => a.instanceId), ["i-stray"], "the stray server elsewhere is still terminated");
  assert.equal(res.problems[0].region, run.region);
  assert.equal((await deck.state()).runs[0].state, "running", "a run in the silent region is not declared lost");
  down.clear();
  assert.match((await deck.reconcile()).actions[0].why, /Past its 1 h limit/, "the next round catches up");
  aws.fetch = () => Promise.reject(new Error("network"));
  await assert.rejects(deck.reconcile(), "nothing readable at all is an error, not a quiet success");
});

test("watchdog: a terminate call that fails is tried again, and the rest of the round is kept", async () => {
  const { deck, aws, clock } = await setup({ recipe: { hours: 1 } });
  const run = await deck.request("hello");
  await deck.approve(run.id, run.terms);
  aws.advance(); aws.report(run.id, "running"); await deck.reconcile();
  clock.add(3600_000 + GRACE_MS + 1);
  aws.fail.TerminateInstances = { code: "RequestLimitExceeded", message: "slow down", status: 503 };
  const first = await deck.reconcile();
  assert.equal(first.actions.length, 0);
  assert.match(first.problems[0].why, /RequestLimitExceeded/);
  assert.equal((await deck.state()).runs[0].state, "running");
  delete aws.fail.TerminateInstances;
  assert.equal((await deck.reconcile()).actions.length, 1);
});

test("watchdog: a server AWS does not list yet is not lost", async () => {
  const { deck, aws, clock } = await setup();
  const run = await deck.request("hello");
  await deck.approve(run.id, run.terms);
  const [id, inst] = [...aws.instances][0];
  aws.instances.delete(id);
  await deck.reconcile();
  assert.equal((await deck.state()).runs[0].state, "starting");
  aws.instances.set(id, inst); aws.advance(); clock.add(60_000); aws.report(run.id, "running");
  assert.equal((await deck.reconcile()).actions.length, 0, "and it is certainly not terminated");
  assert.equal((await deck.state()).runs[0].state, "running");
  aws.instances.delete(id); aws.s3.clear(); clock.add(VISIBLE_AFTER_MS);
  await deck.reconcile();
  assert.equal((await deck.state()).runs[0].state, "lost", "gone for good is still noticed");
});

test("a start whose answer got lost: the server is found and terminated within minutes", async () => {
  const { deck, aws, clock } = await setup();
  const run = await deck.request("hello");
  const real = aws.fetch;
  aws.fetch = async (u, i) => {
    const r = await real(u, i);
    if (String(i?.body).includes("Action=RunInstances") && !String(i.body).includes("DryRun")) throw new Error("connection reset");
    return r;
  };
  assert.equal((await deck.approve(run.id, run.terms)).state, "launch_failed");
  aws.fetch = real;
  assert.equal(await deck.watch(), "soon");
  assert.equal((await deck.reconcile()).actions.length, 1);
  clock.add(FAILED_START_WATCH_MS);
  assert.equal(await deck.watch(), "idle");
});

test("looking up other servers' prices never writes the state back", async () => {
  const { deck, aws, storage } = await setup();
  const run = await deck.request("hello");
  const real = aws.fetch; let release; const gate = new Promise((r) => { release = r; });
  aws.fetch = async (u, i) => { if (String(u).includes("api.pricing.")) await gate; return real(u, i); };
  const lookup = deck.otherPrice({ type: "c7a.large", market: "on-demand", region: "eu-north-1" });
  await deck.approve(run.id, run.terms);
  release();
  assert.equal((await lookup).usdPerHour, "0.1228");
  assert.equal((await storage.get("runs"))[run.id].state, "starting", "the approval that happened meanwhile stays");
});

test("repository suggestions also cover Rust, Go and make", () => {
  assert.deepEqual(suggest(["Cargo.toml"]), { setup: "apt-get install -y -q cargo", run: "cargo run --release" });
  assert.deepEqual(suggest(["go.mod", "Makefile"]), { setup: "apt-get install -y -q golang-go", run: "go run ." });
  assert.deepEqual(suggest(["Makefile"]), { setup: "apt-get install -y -q build-essential", run: "make" }, "Ubuntu's server image has no make");
  assert.deepEqual(suggest(["Makefile", "run.sh"]), { setup: "", run: "bash run.sh" });
});
