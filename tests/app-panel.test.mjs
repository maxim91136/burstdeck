// The page as a real panel, end to end: web/app.js talks through the real router to the real Deck, and that one to
// the fake AWS. From the empty panel to a downloaded result, and what happens when something goes wrong.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { browser, FakeEvent } from "./helpers/mini-dom.mjs";
import { FakeAws, Clock, MemoryStorage, CONNECTION_PANEL_BUDGET, CONNECTION, PANEL } from "./helpers/fake-aws.mjs";
import { Deck } from "../src/worker/deck.js";
import { handle, invoke } from "../src/worker/router.js";
import { texts } from "../web/i18n.js";

const T = texts("en");
const clock = new Clock(new Date().toISOString());
const holder = {};
const deck = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: PANEL }, fetch: (u, i) => holder.aws.fetch(u, i), now: clock.now });
const aws = holder.aws = new FakeAws({ deck, clock });
aws.repos["/maxim91136/burstdeck-examples"] = { head: "c".repeat(40), branch: "main", files: ["run.py"] };
let offline = false;
const viaRouter = (path, init) => {
  if (offline) return Promise.reject(new TypeError("Failed to fetch"));
  const request = new Request(new URL(path, PANEL), { ...init, ...(init?.body && { duplex: "half" }) });
  return handle(request, { PANEL_URL: PANEL }, { deck: { invoke: (m, ...a) => invoke(deck, m, a) }, access: async () => null });
};
const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
// Opened through a job link: it waits filled in until the panel is connected.
const page = browser({ html, url: `${PANEL}/?job=${encodeURIComponent("repo=https://github.com/maxim91136/burstdeck-examples&name=From a link&run=python3 run.py&dir=pi&cores=2")}`, lang: "en-US", calm: false, fetch: viaRouter });
globalThis.XMLHttpRequest = class {
  constructor() { this.upload = {}; this.headers = {}; }
  open(method, url) { this.method = method; this.url = url; }
  setRequestHeader(k, v) { this.headers[k] = v; }
  async send(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.upload.onprogress({ lengthComputable: true, loaded: 1, total: 2 });
    try {
      const r = await page.win.fetch(this.url, { method: this.method, headers: { ...this.headers, "content-length": String(bytes.length) }, body: bytes });
      this.status = r.status; this.responseText = await r.text(); this.onload();
    } catch { this.onerror(); }
  }
};
const { $, $$, tick, settle } = page;
await import("../web/app.js");
await settle();

const act = async (sel) => { const b = $(sel); assert.ok(b, `${sel} is on the page`); b.click(); await settle(); };
const toast = () => $("#toast").textContent;
const later = async () => { for (const [f] of page.timers.every) f(); await settle(); };
const approve = async () => {
  await act('.ticket [data-act="arm"]');
  $(".redbutton").dispatchEvent(new FakeEvent("pointerdown"));
  tick(0); tick(1100); await settle();
};

test("an empty panel leads through the connection: address to copy, a wrong line is explained, then connected", async () => {
  assert.equal($("#preview-note").hidden, true, "no demo note on a real panel");
  assert.equal($(".m-setup code").textContent, PANEL);
  await act('[data-act="copy"]');
  assert.equal(page.win.copied, PANEL);
  $("#connection").value = "region=nowhere";
  await act('[data-act="connect"]');
  assert.match(toast(), /PanelConnection/);
  $("#connection").value = CONNECTION_PANEL_BUDGET;
  await act('[data-act="connect"]');
  assert.equal(toast(), T.connected);
  assert.ok(!$(".m-setup"));
});

test("the job from the link is filled in, shown in full, and only counts once it is checked and saved", async () => {
  assert.ok($(".linked-note").textContent.includes(T.linkedWarn));
  assert.equal($("#rf-run").value, "python3 run.py");
  assert.equal(Object.keys(await deck.storage.get("recipes") || {}).length, 0, "nothing is stored by opening a link");
  await act('[data-act="inspect"]');
  assert.equal($("#rf-name").value, "From a link");
  await act('[data-act="save-recipe"]');
  assert.equal(toast(), T.recipeSaved);
  assert.ok(!$(".linked-note"));
  assert.ok($(".m-recipes .rows").textContent.includes(T.fromLink), "it stays marked in the list");
  await act('.rows [data-act="request"]');
  assert.ok($(".ticket .linked-note").textContent.includes(T.linkedTicket));
  assert.ok($(".ticket .linked-note").textContent.includes("python3 run.py"), "the ticket shows the command next to the price");
  assert.ok($(".ticket .digits"));
  await act('.ticket [data-act="reject"]');
  await act('[data-act="remove-run"]'); await act('[data-act="remove-run"]');
  await act('[data-act="edit-job"]');
  await act('.rf-share [data-act="copy"]');
  assert.match(page.win.copied, /^https:\/\/burstdeck\.dev\/#job\?repo=/);
  await act('[data-act="edit-cancel"]');
  await act('[data-act="delete-job"]'); await act('[data-act="delete-job"]');
});

test("a first job from the examples: saved, priced, a file added, approved, running, live output, result", async () => {
  await act('[data-act="start-form"]');
  await act('[data-act="template"][data-key="pi"]');
  await act('[data-act="draft"][data-field="cores"][data-value="2"]');
  await act('[data-act="save-recipe"]');
  assert.equal(toast(), T.recipeSaved);
  await act('[data-act="request"]');
  assert.equal(toast(), T.priceReady);
  assert.match($(".ticket").textContent, /Estimate π/);
  const input = $(".in-file");
  input.files = [{ name: "a.csv", size: 5, arrayBuffer: async () => new TextEncoder().encode("1,2,3").buffer }];
  input.dispatchEvent(new FakeEvent("change")); await settle();
  assert.equal(toast(), T.inputsDone(1));
  await approve();
  assert.equal(toast(), T.approved);
  assert.equal(aws.instances.size, 1);

  const run = Object.values(await deck.storage.get("runs"))[0];
  aws.advance(); aws.report(run.id, "running", { progress: "round 3/20" });
  aws.s3.set(`bd-results/runs/${run.id}/live.txt`, "round 3 <b>of</b> 20\n");
  await deck.reconcile(); await later();
  $(".m-run .run summary").click(); await later();
  assert.equal($("pre.live").textContent, "round 3 <b>of</b> 20\n", "job output is text, never markup");
  assert.match($(".run-progress").textContent, /round 3\/20/);

  aws.report(run.id, "done", { exitCode: 0 }); aws.s3.set(`bd-results/runs/${run.id}/results.tar.gz`, "x");
  aws.selfShutdown(run.instanceId); await deck.reconcile(); aws.advance(); await deck.reconcile(); await later();
  assert.ok(!$(".m-run .run"));
  const slip = $(".receipt .slip").textContent;
  for (const word of [T.rcGone, T.rcNote, "c7a", "Stockholm", T.rcTime]) assert.ok(slip.includes(word), `the receipt names ${word}`);
  await act('[data-act="result"][data-file="results"]');
  assert.match(page.opened[0][0], /results\.tar\.gz\?.*X-Amz-Signature=/);
});

test("a start AWS refuses is explained on the page, with the way to more quota", async () => {
  aws.fail.RunInstances = { code: "VcpuLimitExceeded", message: "quota" };
  await act('[data-act="request"]');
  await approve();
  assert.match(toast(), /quota/i);
  assert.equal($("#toast").getAttribute("role"), "alert");
  $('details[data-key="past"]').open = true;
  assert.ok($$(".fail-why a").some((a) => a.href.includes("servicequotas")));
  aws.fail = {};
});

test("an old price renews itself when the page looks again; unstarted entries can be cleared together", async () => {
  await act('[data-act="request"]');
  await act('.ticket [data-act="reject"]');
  await act('[data-act="clear-runs"]'); await act('[data-act="clear-runs"]');
  assert.equal(toast(), T.runsCleared(2));
  await act('[data-act="request"]');
  const id = $(".ticket").dataset.id;
  const runs = await deck.storage.get("runs");
  runs[id].quotedAt = new Date(Date.now() - 11 * 60_000).toISOString();
  await deck.storage.put("runs", runs);
  await later();
  assert.ok(Date.now() - Date.parse((await deck.storage.get("runs"))[id].quotedAt) < 60_000);
  await act('.ticket [data-act="reject"]');
});

test("prices, month cost and budget are read only on a tap", async () => {
  await act('[data-act="board"]');
  assert.ok($$(".fam-group").length > 0);
  await act('[data-act="spend"]');
  assert.match($(".strip .money").textContent, /credits/i);
  $('details[data-key="budget"]').open = true;
  await act('[data-act="budget-read"]');
  assert.match($(".m-budget").textContent, /20/);
  aws.budget = { ...aws.budget, limit: 230 }; // changed in AWS meanwhile
  await act('.m-budget [data-act="budget-read"]');
  assert.match($(".m-budget").textContent, /230/);
  aws.budget = { ...aws.budget, limit: 20 };
  await act('.m-budget [data-act="budget-read"]');
});

test("a job from a link names what it may cost before anything is asked for: the dearest server, 72 hours", async () => {
  const recipes = await deck.storage.get("recipes");
  const ranked = (await deck.storage.get("cache")).board.ranked;
  const dear = ranked.reduce((a, b) => (Number(b.usdPerHour) > Number(a.usdPerHour) ? b : a));
  const top = { ...Object.values(recipes)[0], id: "link-big-4f1c2a", name: "Big", type: dear.type, hours: 72, fromLink: true };
  await deck.storage.put("recipes", { ...recipes, [top.id]: top });
  await later();
  await act(`[data-act="edit-job"][data-id="${top.id}"]`);
  assert.ok($(".linked-cost").textContent.includes(new Intl.NumberFormat("en", { style: "currency", currency: "USD" }).format(Math.ceil(Number(dear.usdPerHour) * 7200) / 100)));
  await act('[data-act="edit-cancel"]');
  await deck.storage.put("recipes", recipes);
  await later();
});

test("without a connection the last state stays, with its age; back online the note goes", async () => {
  offline = true; await later();
  const note = $(".conn-lost");
  assert.equal(note.hidden, false);
  note.querySelector("button").click();
  assert.equal(page.win.location.reloaded, true);
  assert.ok($(".m-recipes"), "nothing disappears");
  offline = false; page.doc.dispatchEvent(new FakeEvent("visibilitychange")); await settle();
  assert.equal(note.hidden, true);
});

test("other servers of the account appear once the watch role is on; a newer connection line is taken over", async () => {
  aws.watchRole = true;
  aws.instances.set("i-lab", { id: "i-lab", region: "eu-north-1", type: "c7a.large", state: "running", launchTime: clock.now().toISOString(), tags: { Name: "lab" }, spot: false });
  clock.add(120_000); await later();
  assert.match($(".m-others").textContent, /lab/);
  await deck.connect(CONNECTION); await later();
  assert.ok($(".m-budget"));
});
