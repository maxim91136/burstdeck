// Recipes: what to run, where from, on which server, for how long at most.
//
// A recipe never contains secrets. The code comes from a Git repository at a fixed commit, so the person
// approves exactly the code that will run. A private GitHub repository is read with a token the person gives
// at the moment it is needed; the token is never part of a recipe. The commands run as an unprivileged user.
import { getType, LIMITS, MARKETS } from "./catalog.js";

export const RECIPE_EXAMPLE = Object.freeze({
  id: "hello",
  name: "Hello, cores",
  repo: "https://github.com/example/hello-cores",
  commit: "0123456789abcdef0123456789abcdef01234567",
  setup: "sudo apt-get install -y python3",
  run: "python3 main.py --threads \"$(nproc)\"",
  workdir: ".",
  outputs: ["results/**", "summary.json"],
  progressFile: "progress.txt",
  type: "c7a.large",
  market: "on-demand",
  hours: 1,
  diskGiB: 16,
  private: false,
  fromLink: false,
});

/** owner and name of a github.com repository, or null. Private repositories are GitHub only for now. */
export function githubRepo(url) {
  const m = typeof url === "string" && url.match(/^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(\.git)?$/);
  return m && m[2] !== "." && m[2] !== ".." ? { owner: m[1], name: m[2] } : null;
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const PATH_PART = /^[A-Za-z0-9._*-]+$/;
const MAX_CMD = 2000; // setup + run must fit into the 16 KB EC2 user data together with the boot script
const MAX_OUTPUTS = 20;

function relPath(p, { glob }) {
  if (typeof p !== "string" || !p || p.length > 200) return false;
  if (p === ".") return true;
  if (p.startsWith("/") || p.endsWith("/")) return false;
  return p.split("/").every((part) => part !== ".." && part !== "." && PATH_PART.test(part) && (glob || !part.includes("*")));
}

export function validRepo(url) {
  if (typeof url !== "string" || url.length > 300) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.port) return false;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname)) return false;
  return /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)+$/.test(u.pathname) && !u.pathname.split("/").includes("..");
}

function command(s, required) {
  if (s === undefined || s === "") return !required;
  if (typeof s !== "string" || s.length > MAX_CMD) return false;
  // Printable text, tabs and newlines only: no NUL, no terminal escapes, no carriage returns.
  return !/[\u0000-\u0008\u000B-\u001F\u007F]/.test(s);
}

/** Returns a list of human-readable problems (English). Empty list = valid. */
export function checkRecipe(r) {
  const p = [];
  if (!r || typeof r !== "object" || Array.isArray(r)) return ["Recipe must be a JSON object."];
  const known = new Set(Object.keys(RECIPE_EXAMPLE));
  for (const k of Object.keys(r)) if (!known.has(k)) p.push(`Unknown field "${k}".`);
  if (!ID.test(r.id ?? "")) p.push("id: lowercase letters, digits and dashes, up to 40 characters.");
  if (typeof r.name !== "string" || !r.name.trim() || r.name.length > 80) p.push("name: 1 to 80 characters.");
  else if (!command(r.name, true) || r.name.includes("\n")) p.push("name: a single line of plain text.");
  if (!validRepo(r.repo)) p.push("repo: an https Git URL without user, password, port or query.");
  if (r.private !== undefined && typeof r.private !== "boolean") p.push("private: true or false.");
  else if (r.private && !githubRepo(r.repo)) p.push("private: private repositories work on github.com only, for example https://github.com/you/your-project");
  if (r.fromLink !== undefined && typeof r.fromLink !== "boolean") p.push("fromLink: true or false.");
  if (!COMMIT.test(r.commit ?? "")) p.push("commit: the full commit hash (40 or 64 hex characters). Branch names are not allowed, so you approve exactly the code that runs.");
  if (!command(r.setup, false)) p.push(`setup: plain text, up to ${MAX_CMD} characters.`);
  if (!command(r.run, true)) p.push(`run: required, plain text, up to ${MAX_CMD} characters.`);
  if (r.workdir !== undefined && !relPath(r.workdir, { glob: false })) p.push("workdir: a relative folder inside the repository.");
  if (!Array.isArray(r.outputs) || r.outputs.length < 1 || r.outputs.length > MAX_OUTPUTS || !r.outputs.every((o) => relPath(o, { glob: true })))
    p.push(`outputs: 1 to ${MAX_OUTPUTS} relative paths or globs inside the working folder.`);
  if (r.progressFile !== undefined && !relPath(r.progressFile, { glob: false })) p.push("progressFile: a relative file path.");
  if (!getType(r.type)) p.push(`type: not in the catalog (${r.type}).`);
  if (!MARKETS.includes(r.market)) p.push(`market: one of ${MARKETS.join(", ")}.`);
  if (!Number.isInteger(r.hours) || r.hours < 1 || r.hours > LIMITS.maxHours) p.push(`hours: a whole number from 1 to ${LIMITS.maxHours}.`);
  if (!Number.isInteger(r.diskGiB) || r.diskGiB < LIMITS.minDiskGiB || r.diskGiB > LIMITS.maxDiskGiB)
    p.push(`diskGiB: a whole number from ${LIMITS.minDiskGiB} to ${LIMITS.maxDiskGiB}.`);
  return p;
}

/** Keep only known fields with defaults filled in. Call after checkRecipe returned no problems. */
export function normalizeRecipe(r) {
  return {
    id: r.id, name: r.name.trim(), repo: r.repo, commit: r.commit,
    setup: r.setup || "", run: r.run, workdir: r.workdir || ".",
    outputs: [...r.outputs], progressFile: r.progressFile || "",
    type: r.type, market: r.market, hours: r.hours, diskGiB: r.diskGiB, private: r.private === true,
    fromLink: r.fromLink === true, // filled in by a link someone passed on: every approval says so
  };
}
