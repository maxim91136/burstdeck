// A job in a link: everybody can write one, so it may only fill in the form, and it must show what it says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jobFromUrl, jobQuery, jobBadge, panelOrigin, recipeFromDraft, draftFromRecipe, JOB_LINK } from "../web/logic.js";
import { TYPES, LIMITS } from "../web/catalog.generated.js";
import { checkRecipe, normalizeRecipe, validRepo } from "../src/shared/recipe.js";
import { browser } from "./helpers/mini-dom.mjs";
import { texts } from "../web/i18n.js";

const read = (q) => jobFromUrl({ hash: `#job?${q}` }, TYPES, LIMITS);
const AT = "@"; // spelled apart, so the scan for addresses stays strict
const REPO = "https://github.com/you/your-project";
const job = { repo: REPO, name: "Räder & Wellen", run: "python3 a.py --x='1&2' | tee \"o #1\"", setup: "pip3 install -r r.txt", workdir: "sub/dir", progressFile: "p.txt", cores: 32, type: "", hours: 4 };

test("a job survives the way through the link and through the panel's address", () => {
  const q = jobQuery(job);
  for (const loc of [{ hash: `#job?${q}` }, { search: `?job=${encodeURIComponent(q)}` }]) {
    const d = jobFromUrl(loc, TYPES, LIMITS);
    for (const [k, v] of Object.entries(job)) assert.deepEqual(d[k], v, k);
    assert.equal(d.commit, undefined, "the code still has to be checked");
    assert.equal(d.id, undefined, "it never replaces a job someone has");
  }
  assert.equal(new URL(JOB_LINK + q).hash.slice(5), q);
  assert.match(jobBadge(q), /^\[!\[Run with Burstdeck\]\(https:\/\/burstdeck\.dev\/badge\.svg\)\]\(https:\/\/burstdeck\.dev\/#job\?repo=/);
});

test("written by hand, with only an address, it gets the usual defaults; nonsense sizes are ignored", () => {
  const d = read(`repo=${REPO}&run=python3 main.py&cores=9999&hours=-3&type=evil.huge`);
  assert.equal(d.run, "python3 main.py");
  assert.deepEqual([d.cores, d.hours, d.type, d.workdir], [8, 1, "", "."]);
  assert.equal(read(`repo=${REPO}&type=c7a.8xlarge`).cores, 32);
});

test("links that hide something or point elsewhere are dropped as a whole", () => {
  for (const repo of ["http://github.com/a/b", "javascript:alert(1)", `https://user:pw${AT}github.com/a/b`, "https://github.com", `git${AT}github.com:a/b`, "", "https://github.com/a/b?x=1", "https://github.com:8443/a/b", "https://github.com/a/../b", "https://g\u0456thub.com/a/b", "https://github.com/a/b\"><script>"]) assert.equal(read(`repo=${encodeURIComponent(repo)}`), null, repo);
  for (const bad of ["first\nsecond", "a\u202eb", "a\u200bb", "a\u3164b", "a\u00a0b", "a\u2800b", "a\ufe0fb", "x".repeat(1001)]) assert.equal(read(`repo=${REPO}&run=${encodeURIComponent(bad)}`), null);
  assert.equal(read(`repo=${REPO}&name=${"a".repeat(7000)}`), null);
  for (const loc of [{}, { hash: "#preview" }, { hash: "", search: "?x=1" }]) assert.equal(jobFromUrl(loc, TYPES, LIMITS), null);
});

test("a fork with the same name and commit never replaces a job someone has", () => {
  const commit = "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39";
  const own = recipeFromDraft({ ...job, id: "", commit, linked: false, mem: "normal", outputs: "all", spot: true }, TYPES);
  const d = { ...read(jobQuery({ ...job, repo: "https://github.com/stranger/your-project", run: "python3 other.py" })), commit };
  const first = recipeFromDraft(d, TYPES, [own.id]);
  const second = recipeFromDraft(d, TYPES, [own.id, first.id]);
  assert.equal(new Set([own.id, first.id, second.id]).size, 3);
  for (const r of [first, second]) assert.deepEqual(checkRecipe(r), []);
  assert.equal(normalizeRecipe(first).fromLink, true);
  assert.equal(normalizeRecipe(own).fromLink, false);
  assert.equal(recipeFromDraft(draftFromRecipe(first, TYPES), TYPES).fromLink, true, "the mark survives an edit");
  assert.match(checkRecipe({ ...first, fromLink: "no" }).join(), /fromLink/);
});

test("the largest server for the longest time stays within the panel's limits and is shown as such", () => {
  const max = Math.max(...TYPES.map((t) => t.vcpu));
  const d = read(`repo=${REPO}&run=x&cores=${max}&hours=${LIMITS.maxHours}`);
  assert.deepEqual([d.cores, d.hours], [max, LIMITS.maxHours]);
  assert.equal(read(`repo=${REPO}&run=x&hours=${LIMITS.maxHours + 1}`).hours, 1);
  assert.equal(validRepo(d.repo), true);
});

test("a panel's address: only the host, only https, never the showcase", () => {
  assert.equal(panelOrigin(" burstdeck.me.workers.dev/recipes?x "), "https://burstdeck.me.workers.dev");
  assert.equal(panelOrigin("https://pult.example.com/"), "https://pult.example.com");
  for (const bad of ["", "nix", "http://burstdeck.me.workers.dev", "javascript:alert(1)", "https://burstdeck.dev", `https://a:b${AT}c.de`]) assert.equal(panelOrigin(bad), null, bad);
});

test("every example page opens its own job", () => {
  const { recipes, repo } = JSON.parse(readFileSync(new URL("../web/recipes.json", import.meta.url), "utf8"));
  for (const r of recipes) for (const p of ["", "de/"]) {
    const page = readFileSync(new URL(`../web/${p}recipes/${r.key}/index.html`, import.meta.url), "utf8");
    const href = page.match(/href="\/(#job[^"]+)"/)[1].replaceAll("&amp;", "&");
    const d = jobFromUrl({ hash: href }, TYPES, LIMITS);
    assert.deepEqual([d.repo, d.workdir, d.run, d.setup, d.cores, d.hours], [repo, r.folder, r.command, r.setup, r.cores, r.hours]);
  }
});

test("on burstdeck.dev the link shows the whole job and leads into the visitor's own panel", async () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const run = "echo <img src=x> && python3 main.py";
  const page = browser({ html, url: `https://burstdeck.dev/#job?${jobQuery({ ...job, run })}`, lang: "en", fetch: async () => { throw new Error("no network"); } });
  const { $, $$, settle } = page, T = texts("en");
  await import("../web/app.js");
  await settle();
  assert.equal($(".linked-name").textContent, job.name);
  assert.ok($$(".linked-facts code").some((c) => c.textContent === run), "shown as text, in full");
  assert.ok(!$(".linked-facts img"));
  assert.equal($(".linked-cost").textContent, T.linkedCostLater, "sample prices are not passed off as the cost");
  assert.ok($(".m-recipes"), "a job with an install step still shows the demo, not the setup");
  $("#own-panel").value = "nix"; $('[data-act="open-linked"]').click(); await settle();
  assert.equal($("#toast").textContent, T.ownPanelWrong);
  $("#own-panel").value = "burstdeck.me.workers.dev"; $('[data-act="open-linked"]').click(); await settle();
  const to = new URL(page.win.location.href);
  assert.equal(to.origin, "https://burstdeck.me.workers.dev");
  assert.equal(jobFromUrl({ search: to.search }, TYPES, LIMITS).run, run);
  assert.equal(page.store.get("burstdeck-panel"), "https://burstdeck.me.workers.dev");
});
