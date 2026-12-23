// Every message the panel can show has a German version: the test takes them out of the panel's code, fills
// in sample values, and checks that a rule fits. A new English message without German fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deMessage } from "../web/errors-de.js";

const FILES = ["src/worker/deck.js", "src/worker/github.js", "src/worker/repo.js", "src/worker/router.js", "src/shared/recipe.js", "src/worker/access.js"];
// Not messages: commands the panel suggests for setup, and internal checks that never reach a person.
const NOT_MESSAGES = [/^apt-get /, /^evaluator:/, /^user data /, /^input files: manifest/, /^private code: /];

/** A template literal or string from the source, with each ${…} (also nested ones) replaced by a sample value. */
function samples() {
  const out = [];
  for (const f of FILES) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    const starts = /(new (?:DeckError|RepoError)\(\s*(?:\d+,\s*)?|return |\|\| |json\(\{ error: |problems?\.push\(|p\.push\(|add\([^,]+, (?:true|false|[a-z/.(), ]+?), |throw new Error\()(["`])/g;
    for (const m of src.matchAll(starts)) {
      const q = m[2];
      let i = m.index + m[0].length, depth = 0, text = "";
      for (; i < src.length; i++) {
        const c = src[i];
        if (c === "\\") { text += src[i + 1]; i++; continue; }
        if (q === "`" && c === "$" && src[i + 1] === "{" && depth === 0) { depth = 1; i++; text += "7"; continue; }
        if (depth > 0) { if (c === "{") depth++; else if (c === "}") depth--; else if (c === "`") { const end = src.indexOf("`", i + 1); i = end; } continue; }
        if (c === q) break;
        text += c;
      }
      if (/[a-z] [a-z]/i.test(text) && text.length > 10 && !NOT_MESSAGES.some((re) => re.test(text))) out.push({ file: f, text });
    }
  }
  return out;
}

test("every message of the panel has a German version", () => {
  const all = samples();
  assert.ok(all.length > 100, `found ${all.length} messages`);
  const missing = all.filter(({ text }) => deMessage(text) === text && text !== "ok").map(({ file, text }) => `${file}: ${text}`);
  assert.deepEqual(missing, []);
});

test("every reason the server gives for the end of a job has a German version", () => {
  const boot = readFileSync(new URL("../server/boot.sh", import.meta.url), "utf8");
  // Written out in place, or kept in DETAIL first and passed on as "$DETAIL".
  const reasons = [...boot.matchAll(/(?:finish [a-z]+ "[^"]*" |DETAIL=)"([^"]+)"/g)].map((m) => m[1]).filter((r) => r !== "$DETAIL").map((r) => r.replace(/\$[A-Za-z_]+/g, "7"));
  assert.ok(reasons.length >= 15, `found ${reasons.length}`);
  assert.deepEqual(reasons.filter((r) => deMessage(r) === r), []);
});

test("German messages keep the values the panel filled in", () => {
  assert.equal(deMessage("GitHub answered with HTTP 502."), "GitHub hat mit HTTP 502 geantwortet.");
  assert.equal(deMessage("messung.csv has 240.0 MB. At most 100 MB per file."), "messung.csv hat 240.0 MB. Höchstens 100 MB je Datei.");
  assert.equal(deMessage("AWS: Throttling: Rate exceeded"), "AWS meldet: Throttling: Rate exceeded");
  assert.equal(deMessage("something new"), "something new", "unknown stays English rather than wrong");
});
