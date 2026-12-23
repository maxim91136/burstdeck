// The demo computes: approve a job, the browser takes over from the server, the run ends with a receipt and a file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { browser, FakeEvent } from "./helpers/mini-dom.mjs";
import { texts } from "../web/i18n.js";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const page = browser({ html, url: "https://burstdeck.dev/", lang: "en-US", wide: true, fetch: async (u) => { throw new Error(`the demo must not ask the network: ${u}`); } });
const { $, $$, settle, tick } = page;
const T = texts("en");
const workers = [], files = [];
globalThis.Worker = class { constructor(url, o) { assert.deepEqual([url, o.type], ["pi-worker.js", "module"]); workers.push(this); } postMessage() {} terminate() { this.gone = true; } };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => " #fff" });
globalThis.URL.createObjectURL = (b) => { files.push(b); return "blob:x"; };
globalThis.URL.revokeObjectURL = () => {};
await import("../web/app.js");
await settle();

const act = async (sel) => { const b = $(sel); assert.ok(b, `${sel} is on the page`); b.click(); await settle(); };
const toast = () => $("#toast").textContent;
const approve = async (id) => {
  await act(`.ticket[data-id="${id}"] [data-act="arm"]`);
  $(`.redbutton[data-id="${id}"]`).dispatchEvent(new FakeEvent("pointerdown"));
  tick(0); tick(1100); await settle();
};
const price = async (job) => { await act(`[data-act="request"][data-id="${job}"]`); return page.doc.scrolledTo.dataset.id; };
const report = (points, inside) => workers.filter((w) => !w.gone).forEach((w) => w.onmessage({ data: { points, inside, dots: new Float32Array(2) } }));

test("an approved job is computed by the browser: boots, counts live, ends with a receipt and a real file", async () => {
  const id = await price("estimate-pi");
  await approve(id);
  assert.equal(toast(), T.demoComputes);
  assert.match($(".pi-head").textContent, /takes over/);
  assert.equal(workers.length, 0, "nothing computes yet");
  tick(2600); await settle();
  assert.ok(workers.length >= 1 && workers.length <= 8);
  assert.equal($(".pi-head").textContent, T.piHead);
  tick(1000); report(1_000_000, 785_398);
  assert.match($(".pi-value svg").getAttribute("aria-label"), /3\.141592/);
  assert.match($(".pi-right").textContent, /^6 decimal places right/);
  await act('[data-act="lang"][data-lang="de"]');
  assert.equal($(".pi-head").textContent, texts("de").piHead, "the picture stays, the words change");
  await act('[data-act="lang"][data-lang="en"]');
  tick(12_000); report(1_000_000, 785_398); await settle();
  assert.ok(workers.every((w) => w.gone));
  assert.equal(toast(), T.demoDone(6));
  const slip = $(".receipt[open] .slip").textContent;
  assert.match(slip, /π ≈ 3\.141592/); assert.match(slip, new RegExp(T.rcNoServer));
  await act(`[data-act="result"][data-id="${id}"][data-file="results"]`);
  assert.deepEqual(JSON.parse(await files[0].text()), { pi_estimate: 3.141592, points: 3_000_000, cores: 2, seconds: 13 });
  await act(`[data-act="result"][data-id="${id}"][data-file="log"]`);
  assert.equal(files.length, 2);
  await act('.receipt[open] [data-act="copy"]');
  assert.match(page.win.copied, /^Burstdeck, Run receipt\nJob: Estimate π\n/);
});

test("the same job can run again and the first result stays; stopping early keeps what was counted", async () => {
  const before = $$(".receipt").length, first = workers.length;
  const id = await price("estimate-pi");
  await approve(id); tick(2600); await settle();
  assert.ok(workers.length > first);
  tick(3000); report(1000, 785);
  await act(`[data-act="stop"][data-id="${id}"]`); await act(`[data-act="stop"][data-id="${id}"]`);
  assert.ok(workers.every((w) => w.gone));
  assert.equal($$(".receipt").length, before + 1);
});

test("a sample job without code says that π stands in for it; stopped while booting, nothing is left", async () => {
  await approve("smpl0001aaaa");
  assert.ok($(".m-run").textContent.includes(T.piInstead));
  const n = workers.length;
  await act('[data-act="stop"][data-id="smpl0001aaaa"]'); await act('[data-act="stop"][data-id="smpl0001aaaa"]');
  tick(5000); await settle();
  assert.equal(workers.length, n);
  assert.ok(!$(".pi"));
});

test("a browser that refuses the worker: the page says so and the run is gone", async () => {
  const id = await price("estimate-pi");
  await approve(id); tick(2600); await settle();
  workers.at(-1).onerror(); await settle();
  assert.equal(toast(), T.demoFailed);
  assert.ok(!$(`#pi-${id}`));
});
