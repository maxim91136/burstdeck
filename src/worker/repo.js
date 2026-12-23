// Reads a public Git repository the way Git itself does (no API key, no rate limit of an API): the current
// commit of its default branch, and for GitHub a few well-known files to suggest how to install and run it.
// Nothing here is guessed silently: every suggestion is shown to the person, who can change it.
import { validRepo } from "../shared/recipe.js";

export const PROBES = ["run.sh", "main.py", "run.py", "app.py", "requirements.txt", "pyproject.toml", "package.json", "Cargo.toml", "go.mod", "Makefile"];

export class RepoError extends Error {}

/** The default branch and its commit, from Git's own "smart HTTP" advertisement. */
export async function headCommit(fetchFn, repo) {
  const base = repo.replace(/\.git$/, "");
  let r;
  try { r = await fetchFn(`${base}.git/info/refs?service=git-upload-pack`, { headers: { "user-agent": "git/2.43.0 (burstdeck)" }, redirect: "follow" }); }
  catch { throw new RepoError("The repository could not be reached."); }
  if (r.status === 401 || r.status === 403 || r.status === 404) throw new RepoError("This repository is not public, or the address is wrong. Burstdeck can only use code anyone can open without logging in.");
  if (!r.ok) throw new RepoError(`The repository answered with HTTP ${r.status}.`);
  const text = await r.text();
  const head = text.match(/([0-9a-f]{40}|[0-9a-f]{64}) HEAD\0([^\n]*)/);
  if (!head) throw new RepoError("The repository is empty or has no default branch.");
  const branch = (head[2].match(/symref=HEAD:refs\/heads\/(\S+)/) || [])[1] || null;
  return { base, commit: head[1], branch };
}

/** Which of the well-known files exist at this commit (GitHub only; other hosts return []). */
export async function probeFiles(fetchFn, base, commit) {
  const m = base.match(/^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (!m) return [];
  const found = await Promise.all(PROBES.map(async (f) => {
    try { const r = await fetchFn(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/${commit}/${f}`, { method: "HEAD" }); return r.ok ? f : null; }
    catch { return null; }
  }));
  return found.filter(Boolean);
}

/** Install and run suggestions from the files found. Setup runs as root on Ubuntu 24.04, the job as a plain user. */
export function suggest(files) {
  const has = (f) => files.includes(f);
  const setup = [];
  if (has("requirements.txt")) setup.push("apt-get install -y -q python3-pip && pip3 install --break-system-packages -r requirements.txt");
  else if (has("pyproject.toml")) setup.push("apt-get install -y -q python3-pip && pip3 install --break-system-packages .");
  if (has("package.json")) setup.push("apt-get install -y -q nodejs npm && npm install");
  if (has("Cargo.toml")) setup.push("apt-get install -y -q cargo");
  if (has("go.mod")) setup.push("apt-get install -y -q golang-go");
  const run = has("run.sh") ? "bash run.sh"
    : has("main.py") ? "python3 main.py"
    : has("run.py") ? "python3 run.py"
    : has("app.py") ? "python3 app.py"
    : has("package.json") ? "npm start"
    : has("Cargo.toml") ? "cargo run --release"
    : has("go.mod") ? "go run ."
    : has("Makefile") ? "make"
    : "";
  if (run === "make") setup.push("apt-get install -y -q build-essential"); // Ubuntu's server image has no make
  return { setup: setup.join(" && "), run };
}

export async function inspectRepo(fetchFn, repo) {
  if (!validRepo(repo)) throw new RepoError("That does not look like a public https Git address, for example https://github.com/you/your-project");
  const { base, commit, branch } = await headCommit(fetchFn, repo);
  const files = await probeFiles(fetchFn, base, commit);
  const name = base.split("/").pop().replace(/[-_]+/g, " ").slice(0, 80);
  return { repo: base, commit, branch, files, name, ...suggest(files) };
}
