// The panel's pure logic (web/logic.js), checked without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as L from "../web/logic.js";
import { TYPES } from "../web/catalog.generated.js";

test("first visit starts in Kristall; a picked skin stays", () => {
  assert.equal(L.chooseSkin(null), "kristall");
  assert.equal(L.chooseSkin("something-old"), "kristall");
  for (const s of L.SKINS) assert.equal(L.chooseSkin(s), s);
  assert.ok(L.SKINS.includes(L.FIRST_SKIN));
});

test("esc makes any text safe inside HTML and attributes", () => {
  assert.equal(L.esc(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  assert.equal(L.esc(null), "");
  assert.equal(L.esc(undefined), "");
  assert.equal(L.esc(42), "42");
});

test("money is US dollars from cents, in the panel's language", () => {
  assert.equal(L.money("en", 742), "$7.42");
  assert.equal(L.money("de", 742).replace(/\s/g, " "), "7,42 $");
  assert.equal(L.money("en", 0), "$0.00");
  assert.equal(L.microUsd("en", 38700), "$0.0387");
});

test("a clock time alone only for today, older times carry their date", () => {
  const now = new Date("2026-12-04T15:00:00");
  assert.doesNotMatch(L.clock("en", "2026-12-04T09:05:00", now), /Dec/);
  assert.match(L.clock("en", "2026-12-03T22:51:00", now), /Dec/);
  assert.equal(L.clock("en", "", now), "");
});

test("minutes between two times are whole and never negative", () => {
  assert.equal(L.mins("2026-12-04T10:00:00Z", "2026-12-04T11:30:20Z"), 90);
  assert.equal(L.mins("2026-12-04T11:00:00Z", "2026-12-04T10:00:00Z"), 0);
});

test("slug: readable, short, ASCII only, never empty", () => {
  assert.equal(L.slug("Größe & Übung: Straße"), "groesse-uebung-strasse");
  assert.equal(L.slug("  Café   Résumé  "), "cafe-resume");
  assert.equal(L.slug(""), "job");
  assert.equal(L.slug("!!!"), "job");
  assert.ok(L.slug("x".repeat(80)).length <= 32);
});

test("pickType takes the smallest server with enough cores, never bare metal", () => {
  assert.equal(L.pickType(TYPES, 8, "normal").type, "c7a.2xlarge");
  assert.equal(L.pickType(TYPES, 3, "normal").type, "c7a.xlarge");
  assert.equal(L.pickType(TYPES, 192, "normal").type, "c7a.48xlarge");
  assert.equal(L.pickType(TYPES, 999, "normal").type, "c7a.48xlarge");
  assert.equal(L.pickType(TYPES, 8, "more").type, "m7a.2xlarge");
  assert.equal(L.pickType(TYPES, 3, "lots").type, "r7a.4xlarge");
  for (const [, mem] of L.FAMILIES) for (const c of [1, 2, 8, 32, 64, 128, 192]) assert.doesNotMatch(L.pickType(TYPES, c, mem).type, /metal/);
});

const draft = {
  name: " Rechentest mit NumPy ", repo: "https://github.com/example/jobs", commit: "7c8edd9abcdef", setup: "", run: " python3 run.py ",
  workdir: " matrix ", outputs: "all", patterns: "", progressFile: "", type: "", cores: 8, mem: "normal", spot: true, hours: "1", diskGiB: "",
};

test("the form becomes a job: trimmed, spot by default, automatic size, 16 GB disk", () => {
  const r = L.recipeFromDraft(draft, TYPES);
  assert.deepEqual(r, {
    id: "rechentest-mit-numpy-7c8edd", name: "Rechentest mit NumPy", repo: draft.repo, commit: draft.commit, setup: "", run: "python3 run.py",
    workdir: "matrix", outputs: ["**"], type: "c7a.2xlarge", market: "spot", hours: 1, diskGiB: 16,
  });
});

test("the form keeps an exact model, normal market, own outputs and a progress file", () => {
  const r = L.recipeFromDraft({ ...draft, template: "matrix", type: "m7a.8xlarge", spot: false, outputs: "custom", patterns: "out/*.csv\n\n  logs/**  ", progressFile: " progress.json ", workdir: "  " }, TYPES);
  assert.equal(r.id, "matrix-7c8edd");
  assert.equal(r.type, "m7a.8xlarge");
  assert.equal(r.market, "on-demand");
  assert.deepEqual(r.outputs, ["out/*.csv", "logs/**"]);
  assert.equal(r.progressFile, "progress.json");
  assert.equal(r.workdir, ".");
});

test("stale data: month cost after 6 h, prices after 1 h, a waiting price after 10 min, each once", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const at = (minAgo) => new Date(now - minAgo * 60_000).toISOString();
  const state = {
    spend: { at: at(361) }, board: { at: at(61) },
    runs: [
      { id: "a", state: "requested", quotedAt: at(11) },
      { id: "b", state: "requested", quotedAt: at(9) },
      { id: "c", state: "running", quotedAt: at(120) },
    ],
  };
  const work = L.staleWork(state, now);
  assert.deepEqual(work.map((w) => w.path), ["board", "runs/a/requote"], "never the month cost by itself: it costs 1 cent");
  assert.deepEqual(L.staleWork(state, now, new Set(work.map((w) => w.key))), []);
  assert.deepEqual(L.staleWork({ spend: { at: at(359) }, board: { at: at(59) }, runs: [] }, now), []);
  assert.deepEqual(L.staleWork({ spend: null, board: undefined }, now), []);
  assert.deepEqual(L.staleWork({ budget: { at: at(11) } }, now).map((w) => w.path), ["budget"]);
  assert.deepEqual(L.staleWork({ budget: { at: at(9) } }, now), []);
  assert.deepEqual(L.staleWork({ budget: { here: "stack" } }, now), [], "never read: only a tap");
  // A new price for the same request is a new key: it is watched again.
  assert.deepEqual(L.staleWork({ runs: [{ id: "a", state: "requested", quotedAt: at(11) }] }, now, new Set(["requote:a:old"])).map((w) => w.path), ["runs/a/requote"]);
});

test("report a problem: a prepared mail to the contact address with technical facts only", async () => {
  const { texts } = await import("../web/i18n.js");
  const href = L.reportHref(texts("de"), { page: "https://burstdeck.dev/", lang: "de", skin: "kristall", device: "X".repeat(500), width: 390, height: 844, time: "2026-12-04T18:00:00.000Z" });
  assert.match(href, /^mailto:kontakt@burstdeck\.dev\?subject=/);
  const q = new URLSearchParams(href.split("?")[1]);
  assert.equal(q.get("subject"), "Burstdeck: Problem melden");
  const body = q.get("body");
  for (const want of ["Seite: https://burstdeck.dev/", "Sprache: de", "Stil: kristall", "Fenster: 390 x 844", "Zeit: 2026-12-04T18:00:00.000Z"]) assert.ok(body.includes(want), want);
  assert.ok(body.includes("X".repeat(220)) && !body.includes("X".repeat(221)), "device text is cut");
});

test("the showcase is burstdeck.dev or #showcase, never the real panel", () => {
  const at = (hostname, hash = "") => L.isShowcase({ hostname, hash });
  assert.equal(at("burstdeck.dev"), true);
  assert.equal(at("www.burstdeck.dev"), true);
  assert.equal(at("localhost", "#showcase"), true);
  assert.equal(at("burstdeck.example.workers.dev"), false);
  assert.equal(at("burstdeck.dev.evil.example"), false);
  assert.equal(at("notburstdeck.dev"), false);
  assert.equal(at("localhost", "#preview"), false);
});

test("past runs: the ones that really ran come first, rejections wait behind one tap", () => {
  const runs = ["r1", "r2", "x3", "r4", "x5", "x6", "r7"].map((id) => ({ id, ...(id.startsWith("x") ? { launchedAt: "2026-12-04T10:00:00Z" } : {}) }));
  const { first, rest } = L.pastAtAGlance(runs);
  assert.deepEqual(first.map((r) => r.id), ["x3", "x5", "x6"]);
  assert.deepEqual(rest.map((r) => r.id), ["r1", "r2", "r4", "r7"]);
  const none = L.pastAtAGlance(runs.filter((r) => !r.launchedAt));
  assert.deepEqual(none.first.map((r) => r.id), ["r1", "r2", "r4"]);
  assert.deepEqual(none.rest.map((r) => r.id), ["r7"]);
});

test("the install guide opens in the reader's language", () => {
  assert.match(L.installUrl("de"), /INSTALL\.de\.md$/);
  assert.match(L.installUrl("en"), /\/INSTALL\.md$/);
});

import { utcToLocal } from "../web/logic.js";
import { test as _t } from "node:test";
import _assert from "node:assert/strict";
_t("utcToLocal: UTC clock times in job progress become local, other text stays", () => {
  const out = utcToLocal("en-GB", "15.5 min, fertig gegen 13:09 UTC, x", "2026-12-20T13:05:00Z");
  _assert.ok(!out.includes("UTC"));
  _assert.equal(utcToLocal("de", "kein Zeitpunkt 99:99", "2026-12-20T13:05:00Z"), "kein Zeitpunkt 99:99");
});

test("editing a job: the form shows it as saved, and saving it again changes that job, not a copy", () => {
  const saved = { id: "sim-4f1c2a", name: "Sim", repo: "https://github.com/you/sim", commit: "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39", setup: "true", run: "python3 main.py", workdir: "a", outputs: ["out/*.csv", "logs/**"], progressFile: "p.txt", type: "c7g.16xlarge", market: "on-demand", hours: 12, diskGiB: 64, private: true };
  assert.deepEqual(L.recipeFromDraft(L.draftFromRecipe(saved, TYPES), TYPES), saved);
  const plain = { ...saved, outputs: ["**"], type: "c7a.2xlarge", market: "spot" };
  const d = L.draftFromRecipe(plain, TYPES);
  assert.equal(d.type, "", "the automatic choice stays automatic");
  assert.equal(d.outputs, "all");
  assert.deepEqual(L.recipeFromDraft({ ...d, commit: "b".repeat(40), name: "New name" }, TYPES), { ...plain, commit: "b".repeat(40), name: "New name" });
});
