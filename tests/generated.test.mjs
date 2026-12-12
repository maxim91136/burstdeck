// Generated files: the copies the page loads are exactly what the generators make from their sources (same check as `npm run build --check`, here in the test run).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generate } from "../scripts/generators.mjs";
import * as shared from "../src/shared/inputs.js";
import * as page from "../web/inputs.generated.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("every generated file on disk equals the generator's output", async () => {
  const files = await generate();
  assert.ok(Object.keys(files).length >= 6);
  for (const [rel, content] of Object.entries(files)) assert.equal(readFileSync(ROOT + rel, "utf8"), content, rel);
});

test("the page's input check behaves like the panel's (same limits, same answers)", () => {
  assert.deepEqual(Object.keys(page).sort(), Object.keys(shared).sort());
  assert.deepEqual(page.INPUT_LIMITS, shared.INPUT_LIMITS);
  for (const n of ["data.csv", "../x", "Größe Messung.csv", ".env", "a/b", "x".repeat(101)]) {
    assert.equal(page.validInputName(n), shared.validInputName(n), n);
    assert.equal(page.suggestInputName(n), shared.suggestInputName(n), n);
  }
  const MB = 1024 * 1024;
  const files = [{ name: "a.csv", bytes: 10 }, { name: "a.csv", bytes: 0 }, { name: "big.bin", bytes: 200 * MB }, { name: "../x", bytes: 1 }];
  const many = Array.from({ length: 25 }, (_, i) => ({ name: `f${i}.bin`, bytes: 90 * MB }));
  for (const [ex, inc] of [[[], files], [[], files.slice(0, 1)], [files.slice(0, 1), many]]) assert.deepEqual(page.checkInputs(ex, inc), shared.checkInputs(ex, inc));
  for (const inp of [[], [{ bytes: 1 }], [{ bytes: 5 * 1024 ** 3 }]]) assert.equal(page.diskNeededGiB(inp), shared.diskNeededGiB(inp));
  for (const n of ["a.zip", "a.csv"]) assert.equal(page.isPacked(n), shared.isPacked(n));
  const f = { uploadedAt: "2026-12-01T00:00:00Z" };
  for (const now of [Date.parse("2026-12-01T10:00:00Z"), Date.parse("2026-12-05T00:00:00Z")]) assert.equal(page.inputStale(f, now), shared.inputStale(f, now));
});

test("build --check: everything up to date", async () => {
  const argv = process.argv;
  const log = console.log; const out = [];
  process.argv = [...argv, "--check"]; console.log = (m) => out.push(m);
  try { await import("../scripts/build.mjs"); } finally { process.argv = argv; console.log = log; }
  assert.match(out.join("\n"), /up to date/);
});
