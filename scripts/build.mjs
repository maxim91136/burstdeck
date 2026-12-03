// Generates files that are derived from the catalog, so the type list lives in one place only.
//   node scripts/build.mjs          write the generated files
//   node scripts/build.mjs --check  fail if a generated file is out of date (runs in npm test and CI)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export async function outputs() {
  const files = {};
  const gen = await import("./generators.mjs").catch((e) => (e.code === "ERR_MODULE_NOT_FOUND" ? null : Promise.reject(e)));
  if (gen) Object.assign(files, await gen.generate());
  return files;
}

const check = process.argv.includes("--check");
const files = await outputs();
let stale = 0;
for (const [rel, content] of Object.entries(files)) {
  const p = join(ROOT, rel);
  const current = existsSync(p) ? readFileSync(p, "utf8") : null;
  if (current === content) continue;
  if (check) { console.error(`out of date: ${rel} (run npm run build)`); stale++; continue; }
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  console.log(`wrote ${rel}`);
}
if (stale) process.exit(1);
if (check) console.log(`build: ${Object.keys(files).length} generated file(s) up to date`);
