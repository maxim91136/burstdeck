// Other servers in the account: listed read only through the watch role, Burstdeck's own left out, priced.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OtherServers, describeOther, OTHERS_REFRESH_MS } from "../src/worker/others.js";
import { Deck } from "../src/worker/deck.js";
import { MemoryStorage } from "./helpers/fake-aws.mjs";

const T = Date.parse("2026-12-04T10:30:00Z");
const SERVERS = [
  { type: "c7a.8xlarge", spot: true, state: "running", launchTime: "2026-12-04T09:00:00Z", region: "eu-north-1", tags: { Name: "lab s4", Projekt: "x", Secret: "y" } },
  { type: "c7a.large", spot: false, state: "pending", launchTime: "2026-12-04T10:29:00Z", region: "eu-north-1", tags: {} },
  { type: "c7a.xlarge", spot: false, state: "running", launchTime: "2026-12-04T10:00:00Z", region: "eu-north-1", tags: { "burstdeck:managed": "true" } },
];

test("other servers: Burstdeck's own are left out, the rest shown with name, market, runtime and price", async () => {
  let calls = 0, t = T;
  const o = new OtherServers({ list: async () => { calls++; return SERVERS; }, price: async (sv) => ({ usdPerHour: sv.market === "spot" ? "0.4" : "0.1" }), now: () => new Date(t) });
  const r = await o.get();
  assert.equal(r.problem, null);
  assert.equal(r.servers.length, 2, "the Burstdeck server is not listed twice");
  assert.deepEqual(r.servers[0], { name: "lab s4", type: "c7a.8xlarge", market: "spot", state: "running", region: "eu-north-1", since: "2026-12-04T09:00:00.000Z", minutes: 90, usdPerHour: "0.4", costUsd: 0.6 });
  assert.equal(r.servers[1].name, null); assert.equal(r.servers[1].market, "on-demand");
  assert.equal(r.servers[0].Secret, undefined, "other tags stay out");
  await o.get(); assert.equal(calls, 1, "at most once a minute");
  t += OTHERS_REFRESH_MS; await o.get(); assert.equal(calls, 2);
});

test("other servers: a missing price or a broken price lookup only leaves the price empty", async () => {
  const o = new OtherServers({ list: async () => SERVERS.slice(0, 1), price: async () => { throw new Error("pricing down"); }, now: () => new Date(T) });
  const r = await o.get();
  assert.equal(r.servers[0].usdPerHour, null); assert.equal(r.servers[0].costUsd, null);
});

test("other servers: without the watch role the card says so calmly; other errors keep the last list", async () => {
  const denied = Object.assign(new Error("Not authorized to perform sts:AssumeRoleWithWebIdentity"), { code: "AccessDenied" });
  let fail = denied, t = T;
  const o = new OtherServers({ list: async () => { if (fail) throw fail; return SERVERS.slice(0, 1); }, price: async () => null, now: () => new Date(t) });
  assert.equal((await o.get()).problem, "not-set-up");
  fail = null; t += OTHERS_REFRESH_MS; assert.equal((await o.get()).servers.length, 1);
  fail = new Error("throttled"); t += OTHERS_REFRESH_MS;
  const r = await o.get();
  assert.match(r.problem, /throttled/); assert.equal(r.servers.length, 1);
  assert.equal(describeOther({ launchTime: "nonsense", tags: {} }, T).minutes, null);
});

test("other servers: part of the panel state once connected, never before", async () => {
  const deck = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: "https://panel.example" } });
  assert.equal((await deck.state()).others, null);
});

test("other servers end to end: the watch role lists them, the panel prices them; without the role a calm note", async () => {
  const { FakeAws, Clock, CONNECTION, PANEL } = await import("./helpers/fake-aws.mjs");
  const clock = new Clock(); const holder = {};
  const deck = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: PANEL }, fetch: (u, i) => holder.aws.fetch(u, i), now: clock.now });
  holder.aws = new FakeAws({ deck, clock });
  await deck.connect(CONNECTION);
  const at = clock.now().toISOString();
  holder.aws.instances.set("i-other", { id: "i-other", region: "eu-north-1", type: "c7a.large", state: "running", launchTime: at, tags: { Name: "lab" }, spot: false });
  holder.aws.instances.set("i-spot", { id: "i-spot", region: "eu-north-1", type: "c7a.large", state: "running", launchTime: at, tags: {}, spot: true });
  holder.aws.instances.set("i-off", { id: "i-off", region: "eu-north-1", type: "c7a.large", state: "terminated", launchTime: at, tags: {} });
  let s = await deck.state();
  assert.equal(s.others.problem, "not-set-up");
  holder.aws.watchRole = true;
  clock.add(OTHERS_REFRESH_MS);
  s = await deck.state();
  assert.equal(s.others.problem, null);
  assert.deepEqual(s.others.servers.map((x) => [x.name, x.region, x.market]).sort(), [["lab", "eu-north-1", "on-demand"], [null, "eu-north-1", "spot"]].sort());
  assert.ok(s.others.servers.every((x) => Number(x.usdPerHour) > 0), JSON.stringify(s.others.servers));
  assert.ok(!holder.aws.calls.some((c) => /Terminate|RunInstances/.test(c)), "nothing started or stopped");
});
