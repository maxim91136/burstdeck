import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRecipe, normalizeRecipe, RECIPE_EXAMPLE, validRepo } from "../src/shared/recipe.js";

const ok = { ...RECIPE_EXAMPLE };
const AT = "@"; // keeps the secret scanner from reading test URLs as mail addresses
const problems = (patch) => checkRecipe({ ...ok, ...patch });

test("the example recipe is valid and normalizes to the same values", () => {
  assert.deepEqual(checkRecipe(ok), []);
  assert.deepEqual(normalizeRecipe(ok), { ...ok });
});

test("commit must be a full hash, never a branch", () => {
  for (const c of ["main", "HEAD", "0123abc", "0123456789ABCDEF0123456789ABCDEF01234567", ""]) assert.ok(problems({ commit: c }).length, c);
  assert.deepEqual(problems({ commit: "a".repeat(64) }), []);
});

test("repo: public https only, no credentials, ports, queries or tricks", () => {
  for (const u of [
    "http://github.com/a/b", "https://user:pw" + AT + "github.com/a/b", "https://token" + AT + "github.com/a/b",
    "https://github.com:8443/a/b", "https://github.com/a/b?x=1", "https://github.com/a/b#x",
    "https://github.com/a", "ssh://git" + AT + "github.com/a/b", "file:///etc/passwd", "https://localhost/a/b",
    "https://github.com/a/../b", "https://github.com/a/b c", "https://10.0.0.1/a/b",
  ]) assert.equal(validRepo(u), false, u);
  for (const u of ["https://github.com/a/b", "https://gitlab.com/group/sub/repo.git", "https://codeberg.org/x/y"]) assert.equal(validRepo(u), true, u);
});

test("paths stay inside the working folder", () => {
  for (const o of ["/etc/passwd", "../x", "a/../../b", "a//b", "a/", "~/x", "a b", "$(id)"]) assert.ok(problems({ outputs: [o] }).length, o);
  assert.ok(problems({ outputs: [] }).length);
  assert.ok(problems({ outputs: Array(21).fill("a") }).length);
  assert.ok(problems({ progressFile: "logs/*.txt" }).length, "no globs in progressFile");
  assert.ok(problems({ workdir: "../.." }).length);
  assert.deepEqual(problems({ outputs: ["out/**/*.csv", "a.json"], workdir: "sub/dir", progressFile: "logs/p.txt" }), []);
});

test("commands: plain text only, size-limited", () => {
  assert.ok(problems({ run: "" }).length);
  assert.ok(problems({ run: "echo \u0000" }).length);
  assert.ok(problems({ run: "echo \u001b[31m" }).length);
  assert.ok(problems({ run: "a\r\nb" }).length);
  assert.ok(problems({ run: "x".repeat(4001) }).length);
  assert.deepEqual(problems({ run: "make -j\"$(nproc)\"\n\tpython3 run.py 'quoted; stuff'" }), []);
  assert.deepEqual(problems({ setup: "" }), []);
});

test("server, market, hours and disk come from the catalog limits", () => {
  assert.ok(problems({ type: "p5.48xlarge" }).length);
  assert.ok(problems({ market: "reserved" }).length);
  for (const h of [0, 73, 1.5, "2"]) assert.ok(problems({ hours: h }).length, String(h));
  for (const d of [7, 1001, "16"]) assert.ok(problems({ diskGiB: d }).length, String(d));
});

test("unknown fields and bad ids are rejected", () => {
  assert.ok(problems({ secret: "x" }).length);
  assert.ok(problems({ id: "Hello World" }).length);
  assert.ok(problems({ name: "two\nlines" }).length);
  assert.deepEqual(checkRecipe(null), ["Recipe must be a JSON object."]);
});
