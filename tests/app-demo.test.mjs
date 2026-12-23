// The page itself (web/app.js) as the public demo on burstdeck.dev, in a small stand-in for the browser.
// A visitor's way through it: price, cover, red button, running; plus new, edited and deleted jobs and files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { browser, FakeEvent } from "./helpers/mini-dom.mjs";
import { texts } from "../web/i18n.js";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const page = browser({ html, url: "https://burstdeck.dev/", lang: "de-DE", fetch: async (u) => { throw new Error(`the demo must not ask the network: ${u}`); } });
const { $, $$, settle, tick, win } = page;
let T = texts("de");
await import("../web/app.js");
await settle();

const act = async (sel) => { const b = $(sel); assert.ok(b, `${sel} is on the page`); b.click(); await settle(); };
const toast = () => $("#toast").textContent;
const job = (id) => `[data-act="request"][data-id="${id}"]`;
const module = (key) => $(`details[data-key="${key}"]`);

test("first look: German, Kristall, clearly a demo, the ticket before the install guide", () => {
  assert.equal(page.doc.documentElement.lang, "de");
  assert.equal(page.doc.documentElement.dataset.skin, "kristall");
  assert.equal($("#preview-note").hidden, false);
  assert.match($("#lab-status").textContent, /Beispiel/);
  const order = $$(".console details.module").map((d) => d.dataset.key);
  assert.ok(order.indexOf("tour") < order.indexOf("wait") && order.indexOf("wait") < order.indexOf("install"), order.join(" "));
  assert.equal(module("install").open, false, "on a phone the guide is folded, so the page stays short");
  assert.ok($$(".sample-tag").length > 4, "every sample is marked");
});

test("price, cover, hold: exactly this way a run starts, and letting go early starts nothing", async () => {
  await act(job("estimate-pi"));
  assert.equal(toast(), T.demoPriceReady);
  const ticket = page.doc.scrolledTo;
  assert.match(ticket.textContent, /π schätzen/);
  const id = ticket.dataset.id;
  const red = () => $(`.redbutton[data-id="${id}"]`);
  red().dispatchEvent(new FakeEvent("pointerdown"));
  tick(2000);
  assert.ok($(`.ticket[data-id="${id}"]`), "with the cover closed the button does nothing");
  await act(`.ticket[data-id="${id}"] [data-act="arm"]`);
  red().dispatchEvent(new FakeEvent("pointerdown"));
  tick(500); red().dispatchEvent(new FakeEvent("pointerup")); tick(1500); await settle();
  assert.ok($(`.ticket[data-id="${id}"]`), "half a second is not an approval");
  red().dispatchEvent(new FakeEvent("pointerdown"));
  tick(0); tick(1100); await settle();
  assert.equal(toast(), T.demoApproved);
  assert.ok(!$(`.ticket[data-id="${id}"]`));
  assert.ok($(`details[data-key="run:${id}"]`), "now it is under Running");
});

test("stopping a run asks once more", async () => {
  const run = $$(".m-run .run").length;
  const first = $(".m-run .run"); first.querySelector("summary").click();
  const id = first.dataset.key.slice(4);
  const stop = `[data-act="stop"][data-id="${id}"]`;
  await act(stop);
  assert.equal($(stop).textContent, T.stopSure);
  tick(6000);
  assert.equal($(stop).textContent, T.stop, "without a second tap the question goes away");
  await act(stop); await act(stop);
  assert.equal(toast(), T.stopping);
  assert.equal($$(".m-run .run").length, run - 1);
});

test("keyboard and screen readers: the same decision in words", async () => {
  await act('.m-wait [data-act="arm"]');
  const red = $(".m-wait .redbutton");
  red.dispatchEvent(new FakeEvent("keydown", { key: "Enter" }));
  assert.equal($(".confirm").getAttribute("role"), "group");
  await act('[data-confirm="no"]');
  assert.ok(!$(".confirm"));
  await act('.m-wait [data-act="arm"]');
  tick(9000);
  assert.equal($(".m-wait .housing").dataset.armed, undefined, "the cover falls shut again by itself");
  await act('.m-wait [data-act="arm"]');
  $(".m-wait .redbutton").click({ detail: 0 });
  await act('[data-confirm="yes"]');
  assert.equal(toast(), T.demoApproved);
  assert.equal(module("wait"), null, "nothing waits any more");
});

test("a new job from an example, then priced, compared, moved to another region and rejected", async () => {
  module("form").open = true;
  await act('[data-act="template"][data-key="primes"]');
  assert.equal($("#rf-name").value, T.templates.primes);
  await act('[data-act="draft"][data-field="hours"][data-value="4"]');
  await act('[data-act="draft"][data-field="mem"][data-value="more"]');
  $("#rf-name").value = "Meine Primzahlen";
  await act('[data-act="save-recipe"]');
  assert.equal(toast(), T.recipeSaved);
  const mine = $$(".m-recipes .rows li").find((li) => li.textContent.includes("Meine Primzahlen"));
  assert.match(mine.textContent, /32 Kerne, 128 GB/);
  mine.querySelector('[data-act="request"]').click(); await settle();
  const price = () => $(".ticket .digits, .ticket-price").textContent;
  const spot = price();
  await act('.ticket [data-act="market"][data-market="on-demand"]');
  assert.ok($(".ticket"), spot);
  await act('.ticket [data-act="region"]');
  await act('.ticket [data-act="reject"]');
  assert.equal(toast(), T.demoRejected);
  assert.ok(!$(".ticket"));
});

test("editing a job changes it in place; an unchecked new link is not saved", async () => {
  const jobs = $$(".m-recipes .rows li").length;
  const edit = $$('[data-act="edit-job"]').at(-1);
  const id = edit.dataset.id;
  edit.click(); await settle();
  assert.match($("#recipe-form").closest("details").querySelector("summary").textContent, /Job bearbeiten/);
  $("#rf-name").value = "Umbenannt"; $("#rf-repo").value = "https://github.com/you/other";
  await act('[data-act="save-recipe"]');
  assert.equal(toast(), T.checkFirst);
  await act('[data-act="inspect"]');
  assert.equal(toast(), T.demoChecked); // the demo has not read anyone's code and says so
  await act('[data-act="save-recipe"]');
  assert.equal(toast(), T.editSaved);
  assert.equal($$(".m-recipes .rows li").length, jobs);
  assert.ok($(job(id)).closest("li").textContent.includes("Umbenannt"));
  await act(`[data-act="edit-job"][data-id="${id}"]`);
  await act('[data-act="edit-cancel"]');
  assert.equal(module("form").open, false);
  const del = `[data-act="delete-job"][data-id="${id}"]`;
  await act(del); await act(del);
  assert.equal($(job(id)), null);
});

test("input files in the demo: checked against the limits, read only in the browser", async () => {
  await act(job($('[data-act="edit-job"]').dataset.id)); // a job without a run of its own
  const id = $(".ticket").dataset.id;
  const choose = async (files) => { const i = $(".in-file"); i.files = files; i.dispatchEvent(new FakeEvent("change")); await settle(); };
  const file = (name, text) => ({ name, size: text.length, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
  await choose([file("schlechter name.csv", "1")]);
  assert.match($(".in-error").textContent, /schlechter-name\.csv|schlechter_name\.csv/);
  await choose([file("leer.csv", "")]);
  assert.match($(".in-error").textContent, /leer/);
  await choose([{ name: "big.bin", size: 200 * 1024 ** 2 }]);
  assert.match($(".in-error").textContent, /200\.0 MB/);
  await choose([file("daten.csv", "1,2,3"), file("mehr.zip", "x")]);
  assert.equal(toast(), T.inputsDone(2));
  assert.match($(".ticket-inputs").textContent, /Entpacken/);
  await act('[data-act="rm-input"][data-name="mehr.zip"]');
  assert.equal($$('[data-act="rm-input"]').length, 1);
  // dropped on the box: taken; dropped elsewhere: caught, with a hint
  const dt = { types: ["Files"], files: [file("drop.csv", "9")] };
  const over = new FakeEvent("dragover", { dataTransfer: dt }); $(".ticket-inputs h4").dispatchEvent(over);
  assert.equal(dt.dropEffect, "copy");
  $(".ticket-inputs h4").dispatchEvent(new FakeEvent("drop", { dataTransfer: dt })); await settle();
  assert.equal($$('[data-act="rm-input"]').length, 2);
  page.doc.body.dispatchEvent(new FakeEvent("drop", { dataTransfer: dt }));
  assert.equal(toast(), T.inputsDropElsewhere);
  win.document.body.dispatchEvent(new FakeEvent("dragleave"));
  assert.ok(id);
});

test("past runs: older ones behind a tap, taken off the list after a second tap", async () => {
  const n = $$('[data-act="remove-run"]').length;
  const b = $$('[data-act="remove-run"]')[0]; const sel = `[data-act="remove-run"][data-id="${b.dataset.id}"]`;
  await act('[data-act="result"]');
  assert.equal(toast(), T.notInPreview);
  await act(sel); await act(sel);
  assert.equal(toast(), T.runRemoved);
  assert.equal($$('[data-act="remove-run"]').length, n - 1);
});

test("the private repository box keeps a token only in the tab, never in the page or in storage", async () => {
  module("form").open = true;
  $("#rf-private").click(); await settle();
  await act('[data-act="use-token"]');
  assert.equal(toast(), T.tokenEmpty);
  $("input.token-in").value = "any text";
  $("input.token-in").dispatchEvent(new FakeEvent("keydown", { key: "Enter" })); await settle();
  assert.equal(toast(), T.tokenTaken);
  assert.ok(!$("#main").innerHTML.includes("any text"));
  assert.ok(![...page.store.values()].some((v) => v.includes("any text")));
  await act('[data-act="forget-token"]');
  assert.equal(toast(), T.tokenForgotten);
});

test("guide, rights and price board open from their buttons", async () => {
  await act('#accounts [data-act="open-guide"][data-part="2"]');
  assert.equal(module("guide:2").open, true);
  const why = $("details.acct-why"); why.open = true;
  page.doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
  assert.equal(why.open, false);
  await act('[data-act="use-type"]');
  assert.match(toast(), /im neuen Job eingetragen/);
  const report = $("a.report"); report.dispatchEvent(new FakeEvent("focusin"));
  assert.match(decodeURIComponent(report.href), /Seite: https:\/\/burstdeck\.dev\//);
});

test("language and style switch at once and are remembered", async () => {
  await act('[data-act="lang"][data-lang="en"]');
  T = texts("en");
  assert.equal(page.doc.documentElement.lang, "en");
  assert.match(module("tour").textContent, /Demo in 4 steps/i);
  await act('[data-act="skin"][data-skin="bauhaus"]');
  assert.equal(page.doc.documentElement.dataset.skin, "bauhaus");
  assert.equal(page.store.get("burstdeck-skin"), "bauhaus");
  assert.ok([...page.store.values()].includes("en"));
  assert.match($(".lab-film").src, /bauhaus/);
});

test("film and sound: two copies take turns, the sound is off until asked for", async () => {
  const [a, b] = $$(".lab-film");
  a.oncanplaythrough(); b.oncanplaythrough();
  assert.ok($("#window").classList.contains("has-film"));
  a.duration = 10; a.currentTime = 9.8; a.paused = false;
  tick(16); await settle();
  assert.equal(b.paused, false, "the second copy takes over before the first one ends");
  tick(700);
  assert.equal(a.paused, true);
  const log = [];
  const param = { value: 0, linearRampToValueAtTime: (v) => log.push(v), cancelScheduledValues() {}, setValueAtTime() {} };
  win.AudioContext = class { constructor() { this.currentTime = 0; } createGain() { return { gain: param, connect() {} }; } createBufferSource() { return { connect() {}, start() { log.push("start"); } }; } async decodeAudioData() { return {}; } close() { log.push("closed"); } };
  globalThis.fetch = async () => ({ arrayBuffer: async () => new ArrayBuffer(8) });
  $("#sound").click(); await settle();
  assert.equal($("#sound").getAttribute("aria-pressed"), "true");
  assert.deepEqual(log, ["start", 0.6]);
  await act('[data-act="skin"][data-skin="nacht"]');
  $("#sound").click(); await settle(); tick(600);
  assert.equal(log.filter((x) => x === "closed").length, 2, "one sound per style, and off means off");
  $(".lab-film").onerror();
  assert.equal($("#window").classList.contains("has-film"), false);
});

test("pulling down at the top refreshes", async () => {
  const touch = (type, y) => page.doc.body.dispatchEvent(new FakeEvent(type, { touches: [{ clientY: y }] }));
  touch("touchstart", 0); touch("touchmove", 20); touch("touchend"); await settle();
  assert.equal($(".sr-only").textContent, "", "a small pull does nothing");
  touch("touchstart", 0); touch("touchmove", 400);
  assert.ok($(".ptr").classList.contains("ptr-ready"));
  touch("touchend"); await settle(); tick(500); await settle(); tick(300);
  assert.equal($(".sr-only").textContent, T.pullDone);
});

test("on a wide screen the form opens across both columns", async () => {
  const q = page.queries.get("(min-width: 900px)");
  q.matches = true; for (const f of q.handlers) f();
  assert.ok($(".recipe-form-stub"));
  assert.equal(module("install").open, true);
  await act('[data-act="toggle-form"]');
  assert.ok($(".form-wide #recipe-form"));
  assert.equal($$(".module.fill").length, 2, "one card per column closes the outline");
});
