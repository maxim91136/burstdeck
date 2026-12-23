// The demo on burstdeck.dev behaves like a panel: a price for exactly the job you tapped,
// approving moves it to running, rejecting removes it. All made up, all in memory.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.location ??= { hash: "#preview" };
const { Demo, demoPrice } = await import("../web/demo.js");
const NOW = new Date("2026-12-05T12:00:00Z");
const demo = () => new Demo({ now: () => NOW, lang: () => "de" });

test("Get the price builds a ticket for exactly that job", () => {
  const d = demo();
  const t = d.handle("runs", { recipeId: "estimate-pi", market: "spot" });
  assert.equal(t.recipeId, "estimate-pi");
  assert.equal(t.recipeName, "π schätzen");
  assert.equal(t.type, "c7a.2xlarge");
  assert.equal(t.hours, 1);
  assert.equal(t.market, "spot");
  assert.equal(t.state, "requested");
  assert.ok(t.maxCents > 0 && t.alt.maxCents > t.maxCents, "Spot is cheaper than normal");
  assert.equal(t.region, "us-east-2", "the cheapest region is preselected");
  const s = d.handle("state");
  assert.equal(s.runs.filter((r) => r.state === "requested").length, 2, "the new ticket plus the sample's own");
  assert.ok(s.runs.find((r) => r.id === t.id));
});

test("prices agree with the sample price board: cores x price per core x hours, plus disk and IPv4", () => {
  const p = demoPrice("c7a.2xlarge", 1, "on-demand", 16);
  assert.equal(p.cores, 8);
  assert.equal(p.perCoreHourMicro, 52_100);
  assert.ok(Math.abs(p.maxMicro - (8 * 0.0521 + 16 * 0.08 / 730 + 0.005) * 1e6) < 2);
});

test("a job that already waits or runs gets no second ticket", () => {
  const d = demo();
  assert.throws(() => d.handle("runs", { recipeId: "measurements" }), (e) => e.status === 409 && e.runId === "smpl0001aaaa");
  assert.throws(() => d.handle("runs", { recipeId: "prime-search" }), (e) => e.status === 409);
  assert.throws(() => d.handle("runs", { recipeId: "nope" }), (e) => e.status === 404);
});

test("approve moves the ticket to running, reject removes it", () => {
  const d = demo();
  const t = d.handle("runs", { recipeId: "estimate-pi" });
  assert.deepEqual(d.handle(`runs/${t.id}/approve`, { terms: "demo" }), { state: "starting" });
  let run = d.handle("state").runs.find((r) => r.id === t.id);
  assert.equal(run.state, "starting");
  assert.equal(run.deadlineAt, new Date(NOW.getTime() + 3600_000).toISOString());
  d.handle("runs/smpl0001aaaa/reject");
  assert.equal(d.handle("state").runs.find((r) => r.id === "smpl0001aaaa"), undefined);
  // the job is free again only after its run is gone
  assert.throws(() => d.handle("runs", { recipeId: "estimate-pi" }), (e) => e.status === 409);
  d.handle(`runs/${t.id}/stop`);
  run = d.handle("runs", { recipeId: "estimate-pi" });
  assert.equal(run.state, "requested");
});

test("switching market or region on a demo ticket reprices it; a saved job can be priced", () => {
  const d = demo();
  const t = d.handle("runs", { recipeId: "estimate-pi" });
  const normal = d.handle(`runs/${t.id}/requote`, { market: "on-demand" });
  assert.equal(normal.id, t.id);
  assert.equal(normal.market, "on-demand");
  assert.equal(normal.maxCents, t.alt.maxCents);
  const north = d.handle(`runs/${t.id}/requote`, { region: "eu-north-1" });
  assert.equal(north.region, "eu-north-1");
  d.handle("recipes", { id: "mine", name: "Mein Job", type: "m7a.8xlarge", hours: 2, market: "spot" });
  const mine = d.handle("runs", { recipeId: "mine" });
  assert.equal(mine.recipeName, "Mein Job");
  assert.equal(mine.quote.cores, 32);
});

test("guide texts split into sentences without breaking addresses", async () => {
  const { sentences } = await import("../web/logic.js");
  assert.deepEqual(sentences("Für alle. Es hat eine Adresse wie burstdeck.dein-name.workers.dev und ist zu. Mit /api/health am Ende „ok“: true!"),
    ["Für alle.", "Es hat eine Adresse wie burstdeck.dein-name.workers.dev und ist zu.", "Mit /api/health am Ende „ok“: true!"]);
});

test("a run the browser computed ends with its cost at the sample price and stays when the job runs again", () => {
  const d = demo();
  const t = d.handle("runs", { recipeId: "estimate-pi" });
  d.handle(`runs/${t.id}/approve`, {});
  d.report(t.id, { state: "running" });
  assert.equal(d.handle("state").runs.find((r) => r.id === t.id).endedAt, undefined);
  d.report(t.id, { state: "done", browser: { points: 1 } });
  const run = d.handle("state").runs.find((r) => r.id === t.id);
  assert.equal(run.endedAt, NOW.toISOString());
  assert.ok(run.spentCentsUpTo <= run.maxCents);
  const again = d.handle("runs", { recipeId: "estimate-pi" });
  assert.notEqual(again.id, t.id);
  assert.equal(d.handle("state").runs.filter((r) => r.recipeId === "estimate-pi").length, 2);
  d.report("unknown", { state: "done" }); // a run that is gone stays gone
});
