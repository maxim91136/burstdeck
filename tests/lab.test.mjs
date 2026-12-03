// Watched lab: a public status file of another project, shown read only. Made-up data in the same format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readLabStatus, LabWatch, LAB_REFRESH_MS, LAB_STALE_MS } from "../src/worker/lab.js";
import { Deck } from "../src/worker/deck.js";
import { MemoryStorage } from "./helpers/fake-aws.mjs";

const FILE = {
  stand: "2026-12-04T10:00:00Z", zustand: "laeuft",
  laeufe: [{
    experiment: "e1", typ: "c7a.8xlarge", markt: "spot", zustand: "running", seit: "2026-12-04T09:00:00Z", laufzeit_min: 60,
    obergrenze_h: 4, lauf: "1", instanz: "i-0example", preis_usd_h: 0.43, kosten_usd_bisher: 0.43, erledigt_beim_start: 10,
    fortschritt: { loeser: "solver", geht_nicht: 12, weiter_zerlegt: 3, wartend: 40, minuten: 58 },
  }],
  letzte: [{ experiment: "e0", typ: "c7a.large", markt: "normal", zustand: "beendet", ereignis: "spot_abbruch", ende: "Ende 2026-12-04T08:00:00Z, Rückgabewert 0", kosten_usd_bisher: 0.1 }],
  guthaben: { usd: 170.5, ausgestellt_usd: 180, abgefragt: "2026-12-04T06:00:00Z" },
  kontingent_kerne: { spot: 192, normal: 32 },
};

test("lab file: read by name, in the panel's words, nothing else passes", () => {
  const r = readLabStatus({ ...FILE, laeufe: [{ ...FILE.laeufe[0], typ: "<img src=x>".repeat(20), extra: "ignored", kosten_usd_bisher: -5 }] });
  assert.equal(r.running, true);
  assert.equal(r.runs[0].market, "spot");
  assert.equal(r.runs[0].type.length, 40, "strings are cut");
  assert.equal(r.runs[0].costUsd, null, "negative money is dropped, not shown");
  assert.equal(r.runs[0].extra, undefined);
  assert.equal(r.runs[0].instanz, undefined, "no instance ids in the panel");
  assert.deepEqual(r.runs[0].progress, { solver: "solver", ruledOut: 12, unconfirmed: null, split: 3, waiting: 40, minutes: 58 });
  assert.equal(r.recent[0].market, "on-demand");
  assert.equal(r.recent[0].event, "spot-reclaimed");
  assert.equal(r.recent[0].endedOk, true);
  assert.deepEqual(r.quota, { spot: 192, onDemand: 32 });
  assert.equal(r.credit.usd, 170.5);
  assert.throws(() => readLabStatus({ hello: 1 }), /unknown format/);
});

test("lab watch: at most one fetch a minute, keeps the last good copy, says when it is stale", async () => {
  let t = Date.parse("2026-12-04T10:05:00Z"), calls = 0, answer = () => new Response(JSON.stringify(FILE));
  const w = LabWatch.from({ LAB_STATUS_URL: "https://example.org/status.json", LAB_NAME: "Lab" }, { fetch: async () => { calls++; return answer(); }, now: () => new Date(t) });
  let r = await w.get();
  assert.equal(r.runs.length, 1); assert.equal(r.problem, null); assert.equal(r.stale, false);
  await w.get(); assert.equal(calls, 1, "cached");
  t += LAB_REFRESH_MS; answer = () => new Response("nope", { status: 404 });
  r = await w.get();
  assert.equal(calls, 2); assert.match(r.problem, /404/); assert.equal(r.runs.length, 1, "last good copy stays");
  t = Date.parse(FILE.stand) + LAB_STALE_MS + 1;
  r = await w.get();
  assert.equal(r.stale, true);
  assert.equal(LabWatch.from({}, {}), null, "not configured: no card");
  assert.equal(LabWatch.from({ LAB_STATUS_URL: "http://example.org/x" }, {}), null, "https only");
});

test("lab watch: shows up in the panel state, and a failing file never breaks the panel", async () => {
  const deck = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: "https://panel.example", LAB_STATUS_URL: "https://example.org/s.json", LAB_NAME: "Lab" }, fetch: async () => { throw new Error("offline"); } });
  const s = await deck.state();
  assert.equal(s.lab.name, "Lab");
  assert.match(s.lab.problem, /offline/);
  const plain = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: "https://panel.example" } });
  assert.equal((await plain.state()).lab, null);
});

test("lab live: AWS says which servers exist now, the file adds progress; a new server shows at once", async () => {
  const t = Date.parse("2026-12-04T10:30:00Z");
  let servers = [
    { type: "c7a.8xlarge", spot: true, state: "running", launchTime: "2026-12-04T09:00:00Z", tags: { Lauf: "1", Experiment: "e1", MaxStunden: "4" } },
    { type: "c7a.large", spot: false, state: "pending", launchTime: "2026-12-04T10:29:00Z", tags: { Lauf: "2", Experiment: "e2", MaxStunden: "1" } },
  ];
  const w = LabWatch.from({ LAB_STATUS_URL: "https://example.org/s.json" }, { fetch: async () => new Response(JSON.stringify(FILE)), now: () => new Date(t) }, async () => servers);
  const r = await w.get();
  assert.equal(r.runs.length, 2);
  assert.equal(r.runs[0].progress.ruledOut, 12, "progress from the file");
  assert.equal(r.runs[0].minutes, 90, "runtime from AWS, not from the file");
  assert.equal(r.runs[0].costUsd, 0.65);
  assert.equal(r.runs[1].fresh, true); assert.equal(r.runs[1].market, "on-demand"); assert.equal(r.runs[1].maxHours, 1);
  assert.equal(r.running, true);
});

test("lab live: a run AWS no longer has is marked ended; a missing role is a calm note", async () => {
  const t = Date.parse("2026-12-04T10:30:00Z");
  const file = { fetch: async () => new Response(JSON.stringify(FILE)), now: () => new Date(t) };
  let r = await LabWatch.from({ LAB_STATUS_URL: "https://example.org/s.json" }, file, async () => []).get();
  assert.equal(r.runs.length, 0); assert.equal(r.justEnded.length, 1); assert.equal(r.running, false);
  const denied = Object.assign(new Error("Not authorized to perform sts:AssumeRoleWithWebIdentity"), { code: "AccessDenied" });
  r = await LabWatch.from({ LAB_STATUS_URL: "https://example.org/s.json" }, file, async () => { throw denied; }).get();
  assert.equal(r.liveProblem, "no-role"); assert.equal(r.runs.length, 1, "the file alone still works");
  r = await LabWatch.from({ LAB_STATUS_URL: "https://example.org/s.json" }, file, async () => null).get();
  assert.equal(r.liveProblem, "not-connected");
});
