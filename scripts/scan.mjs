// Fails if the repository contains anything that looks like a secret, an AWS account ID or a personal address.
// The repo will be public one day; this runs before every push (npm test) and in CI.
//
// Usage: node scripts/scan.mjs [root]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = new Set([".git", "node_modules", ".wrangler"]);
const SKIP_EXT = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|otf|mp4|webm|m4a|mp3)$/i;

// Values that are public on purpose. Each one says why.
export const ALLOWED = new Map([
  ["099720109477", "Canonical's public AWS account (owner of the official Ubuntu images)"],
  ["AKIDEXAMPLE", "AWS documentation example key used in the SigV4 test vectors"],
  ["AKIAIOSFODNN7EXAMPLE", "AWS documentation example key used in the S3 presigned URL example"],
  ["wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "AWS documentation example secret used in the S3 presigned URL example"],
  ["wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "AWS documentation example secret used in the SigV4 test vectors"],
  ["noreply@anthropic.com", "commit co-author address, not personal"],
  ["github_pat_TESTTOKEN0123456789abcdefABCDEF", "made-up GitHub token for the tests of private code, not a real one"],
  ["kontakt@burstdeck.dev", "public contact address for \"Report a problem\", chosen by the project"],
  ["123456789012", "AWS documentation placeholder account"],
  ["111122223333", "AWS documentation placeholder account"],
]);

export const RULES = [
  { name: "AWS access key", re: /\b(AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b/g },
  { name: "AWS secret key", re: /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g, near: /secret|aws_secret|SecretAccessKey/i },
  { name: "AWS account ID", re: /(?<![\d.])\d{12}(?![\d.])/g },
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "GitHub token", re: /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g },
  { name: "Cloudflare token", re: /\b[A-Za-z0-9_-]{40}\b/g, near: /cloudflare|CF_API|api[_-]?token/i },
  { name: "email address", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
];

// Example addresses that are fine everywhere.
const EXAMPLE_MAIL = /@(example\.(com|org|net)|users\.noreply\.github\.com)$/i;

export function scanText(text, file = "") {
  const hits = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.near && !rule.near.test(line)) continue;
      for (const m of line.matchAll(rule.re)) {
        const v = m[0];
        if (ALLOWED.has(v)) continue;
        if (rule.name === "email address" && EXAMPLE_MAIL.test(v)) continue;
        if (rule.name === "AWS secret key" && /^[a-f0-9]{40}$/.test(v)) continue; // git hashes
        if (rule.name === "Cloudflare token" && /^[a-f0-9]{40}$/.test(v)) continue;
        hits.push({ file, line: i + 1, rule: rule.name, value: v.slice(0, 6) + "…" });
      }
    }
  });
  return hits;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) yield* walk(p);
    else if (!SKIP_EXT.test(name) && s.size < 2_000_000) yield p;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
  const hits = [];
  for (const f of walk(root)) hits.push(...scanText(readFileSync(f, "utf8"), relative(root, f)));
  if (hits.length) {
    for (const h of hits) console.error(`${h.file}:${h.line}  ${h.rule}  ${h.value}`);
    console.error(`\nscan: ${hits.length} finding(s). Remove them or, if public on purpose, add them to ALLOWED with a reason.`);
    process.exit(1);
  }
  console.log("scan: clean");
}
