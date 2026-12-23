// The demo's computation: honest random points, honest counting, one end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { random, throwPoints, rightDigits, usualError, PiRun, drawDots } from "../web/pi.js";

test("the estimate is as close to π as chance allows, for several seeds, and repeatable", () => {
  const n = 2_000_000;
  for (const seed of [0, 1, 42, 0xffffffff]) {
    const pi = (4 * throwPoints(random(seed), n).inside) / n;
    assert.ok(Math.abs(pi - Math.PI) < 5 * usualError(n), `seed ${seed}: ${pi}`);
  }
  assert.equal(throwPoints(random(5), 1000).inside, throwPoints(random(5), 1000).inside);
  assert.notEqual(random(1)(), random(2)());
});

test("random numbers fill all 32 bits evenly", () => {
  const next = random(3), ones = new Array(32).fill(0), n = 20_000;
  for (let i = 0; i < n; i++) { const v = next(); for (let b = 0; b < 32; b++) ones[b] += (v >>> b) & 1; }
  for (const [b, c] of ones.entries()) assert.ok(Math.abs(c / n - 0.5) < 0.02, `bit ${b}: ${c / n}`);
});

test("only the first points are kept for the picture, inside and outside in their own colour", () => {
  const { dots } = throwPoints(random(9), 5000, 50);
  assert.equal(dots.length, 100);
  assert.ok(dots.every((v) => v >= -1 && v < 1));
  const used = [];
  const ctx = { set fillStyle(c) { used.push(c); }, fillRect(x, y) { assert.ok(x > -2 && x < 102 && y > -2 && y < 102); } };
  drawDots(ctx, 100, new Float32Array([0, 0, 0.99, 0.99]), ["in", "out"]);
  assert.deepEqual(used, ["in", "out"]);
});

test("right digits are counted cut off, not rounded", () => {
  assert.equal(rightDigits(3.141592), 6);
  assert.equal(rightDigits(3.1416), 3);
  assert.equal(rightDigits(3.2), 0);
  assert.equal(rightDigits(2.9), 0);
  assert.equal(rightDigits(4), 0);
});

const setup = (extra = {}) => {
  const made = [], heard = [], done = [];
  let clock = 0;
  const run = new PiRun({ cores: 2, seconds: 10, now: () => clock, seed: () => made.length, makeWorker: () => { const w = { postMessage(m) { this.told = m; }, terminate() { this.gone = true; } }; made.push(w); return w; },
    onChange: (r) => heard.push(r.points), onDone: (r) => done.push(r), ...extra });
  return { run, made, heard, done, at: (ms) => { clock = ms; } };
};

test("a computation adds up every core, ends on time and ends every worker; late reports do not count", () => {
  const { run, made, heard, done, at } = setup();
  assert.ok(Number.isNaN(run.pi));
  assert.notEqual(made[0].told.seed, made[1].told.seed, "every core throws its own points");
  at(1000); made[0].onmessage({ data: { points: 1000, inside: 780 } });
  at(2000); made[1].onmessage({ data: { points: 1000, inside: 790 } });
  assert.deepEqual(heard, [1000, 2000]);
  assert.equal(run.perSecond, 1000);
  at(10_040); made[0].onmessage({ data: { points: 2000, inside: 1570 } });
  assert.equal(done.length, 1);
  assert.ok(made.every((w) => w.gone));
  made[1].onmessage({ data: { points: 1000, inside: 1000 } });
  run.stop();
  assert.equal(done.length, 1);
  assert.deepEqual(run.result(), { pi_estimate: 3.14, points: 4000, cores: 2, seconds: 10 });
});

test("a worker that cannot start ends the computation once, with an error", () => {
  let errors = 0;
  const { made, done } = setup({ onError: () => errors++ });
  made[0].onerror(); made[1].onerror();
  assert.equal(errors, 1);
  assert.equal(done.length, 0);
  assert.ok(made.every((w) => w.gone));
});

test("the worker reports in rounds and fits their size to the machine", async (t) => {
  const sent = [];
  const rounds = [];
  globalThis.self = { postMessage: (m) => sent.push(m) };
  t.mock.method(globalThis, "setTimeout", (f) => rounds.push(f));
  let clock = 0;
  t.mock.method(performance, "now", () => (clock += 50)); // half of the wanted tenth of a second
  await import("../web/pi-worker.js");
  globalThis.self.onmessage({ data: { seed: 1, keep: 10 } });
  rounds.shift()();
  delete globalThis.self;
  assert.equal(sent.length, 2);
  assert.equal(sent[1].points, 2 * sent[0].points);
  assert.equal(sent[0].dots.length, 20);
  assert.ok(Math.abs((4 * sent[1].inside) / sent[1].points - Math.PI) < 0.01);
});
