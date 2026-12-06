// The panel's click handler is one big switch. A case must never fall through by accident into the next one:
// "Get the price" once fell into "reject" because a comment swallowed its break. Every case that does work
// ends with break, return or throw before the next case, and no line comment hides code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
const lines = src.split("\n");

test("no line comment swallows code after a statement", () => {
  for (const [i, line] of lines.entries()) {
    const at = line.indexOf("// ");
    if (at < 0 || /["'`]/.test(line.slice(0, at).replace(/"[^"]*"|'[^']*'|`[^`]*`/g, ""))) continue; // "//" inside a string
    const comment = line.slice(at);
    assert.doesNotMatch(comment, /\b(break|return|toast|await|open\.set)\b[^a-z]*[;(]/, `web/app.js:${i + 1} hides code in a comment: ${line.trim()}`);
  }
});

test("no case falls through into the next one", () => {
  const caseLine = /^\s*case "([a-z-]+)":/;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(caseLine);
    if (!m) continue;
    // Find where this case ends: the next case or default at the same indent, or the closing of the switch.
    const indent = lines[i].match(/^\s*/)[0];
    let j = i + 1;
    while (j < lines.length && !(lines[j].startsWith(indent) && /^\s*(case "|default:)/.test(lines[j]) && lines[j].match(/^\s*/)[0] === indent) && !(lines[j].match(/^\s*/)[0].length < indent.length && /^\s*}/.test(lines[j]))) j++;
    const body = lines.slice(i, j).join("\n").replace(/\/\/.*$/gm, "").trim();
    const empty = body.replace(caseLine, "").trim() === ""; // stacked labels share one body on purpose
    if (empty) continue;
    assert.match(body, /(break|return|throw[^;]*);\s*(})?\s*$/, `case "${m[1]}" (web/app.js:${i + 1}) does not end with break, return or throw`);
  }
});

test("“Get the price” only asks for a price: it never rejects, and it ends in its own break", () => {
  const i = lines.findIndex((l) => /^\s*case "request":/.test(l));
  assert.ok(i > 0, "case request exists");
  let j = i + 1;
  while (!/^\s*case "/.test(lines[j])) j++;
  const body = lines.slice(i, j).join("\n").replace(/\/\/.*$/gm, "");
  assert.match(body, /api\("runs", \{ recipeId: id, market: "spot" \}\)/);
  assert.match(body, /T\.priceReady\)?; break;/);
  assert.doesNotMatch(body, /reject/);
});

test("texts: no key at the start of a line is defined twice in one language (a later one silently wins)", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../web/i18n.js", import.meta.url), "utf8");
  const blocks = src.split(/\n  (?:de|en): \{/).slice(1);
  assert.equal(blocks.length, 2, "found the language blocks");
  for (const b of blocks) {
    const seen = new Set(), twice = [];
    for (const m of b.matchAll(/^ {4}([a-zA-Z][a-zA-Z0-9]*): /gm)) (seen.has(m[1]) ? twice.push(m[1]) : seen.add(m[1]));
    assert.deepEqual(twice, [], "defined twice");
  }
});
