// Private GitHub repositories, read with a token the person gives right when it is needed.
//
// The token is only ever a function argument here: it is not stored, not logged, and every error message is
// built from fixed text, so it cannot leak into one. It goes to api.github.com and nowhere else; the archive
// download that GitHub redirects to runs without it.
import { githubRepo } from "../shared/recipe.js";
import { PROBES, suggest, RepoError } from "./repo.js";

const API = "https://api.github.com";
export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024; // source code; large data belongs in input files
const TOKEN = /^(gh[pousr]_[A-Za-z0-9_]{20,255}|github_pat_[A-Za-z0-9_]{20,255})$/;

export const validToken = (t) => typeof t === "string" && TOKEN.test(t.trim());

function headers(token) {
  return {
    authorization: `Bearer ${token.trim()}`, accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28", "user-agent": "burstdeck",
  };
}

async function api(fetchFn, path, token) {
  let r;
  try { r = await fetchFn(`${API}${path}`, { headers: headers(token), redirect: "manual" }); }
  catch { throw new RepoError("GitHub could not be reached."); }
  if (r.status === 401) throw new RepoError("GitHub rejected the token. It may have expired; create a new one.");
  if (r.status === 403 || r.status === 404) throw new RepoError("GitHub does not show this repository with this token. Check the address and that the token may read this repository (Contents: Read).");
  if (!r.ok) throw new RepoError(`GitHub answered with HTTP ${r.status}.`);
  return r.json();
}

/** Like inspectRepo for public code: the current commit of the default branch and suggestions. */
export async function inspectPrivate(fetchFn, repo, token) {
  const gh = githubRepo(String(repo || "").trim());
  if (!gh) throw new RepoError("Private repositories work on github.com only, for example https://github.com/you/your-project");
  if (!validToken(token)) throw new RepoError("That does not look like a GitHub token (it starts with github_pat_ or ghp_).");
  const path = `/repos/${gh.owner}/${gh.name}`;
  const info = await api(fetchFn, path, token);
  const branch = String(info.default_branch || "");
  if (!branch) throw new RepoError("The repository is empty or has no default branch.");
  const head = await api(fetchFn, `${path}/commits/${encodeURIComponent(branch)}`, token);
  const commit = String(head.sha || "");
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new RepoError("GitHub returned no commit for the default branch.");
  const list = await api(fetchFn, `${path}/contents?ref=${commit}`, token);
  const files = Array.isArray(list) ? list.filter((f) => f.type === "file" && PROBES.includes(f.name)).map((f) => f.name) : [];
  return { repo: `https://github.com/${gh.owner}/${gh.name}`, commit, branch, files, name: gh.name.replace(/[-_]+/g, " ").slice(0, 80), private: true, ...suggest(files) };
}

/**
 * The archive of exactly this commit, as a stream. GitHub answers with a redirect to a short-lived download
 * address; that second request goes out without the token.
 */
export async function fetchArchive(fetchFn, repo, commit, token) {
  const gh = githubRepo(repo);
  if (!gh) throw new RepoError("Private repositories work on github.com only.");
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new RepoError("Only a full commit hash can be fetched, never a branch.");
  if (!validToken(token)) throw new RepoError("A GitHub token is needed to start a job from a private repository.");
  let r;
  try { r = await fetchFn(`${API}/repos/${gh.owner}/${gh.name}/tarball/${commit}`, { headers: headers(token), redirect: "manual" }); }
  catch { throw new RepoError("GitHub could not be reached."); }
  if (r.status === 401) throw new RepoError("GitHub rejected the token. It may have expired; create a new one.");
  if (r.status === 403 || r.status === 404) throw new RepoError("GitHub does not show this commit with this token.");
  if (r.status !== 302 && r.status !== 301 && r.status !== 307) throw new RepoError(`GitHub answered with HTTP ${r.status} instead of a download.`);
  const to = r.headers.get("location") || "";
  let u;
  try { u = new URL(to); } catch { throw new RepoError("GitHub sent an unusable download address."); }
  if (u.protocol !== "https:" || u.hostname !== "codeload.github.com") throw new RepoError("GitHub sent the download to an unexpected address.");
  let d;
  try { d = await fetchFn(u.toString(), { headers: { "user-agent": "burstdeck" }, redirect: "error" }); }
  catch { throw new RepoError("The download from GitHub failed."); }
  if (!d.ok || !d.body) throw new RepoError(`The download from GitHub answered with HTTP ${d.status}.`);
  const size = Number(d.headers.get("content-length"));
  if (size > MAX_ARCHIVE_BYTES) throw new RepoError(`The code is larger than ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB. Large data belongs in input files, not in the repository.`);
  return d.body;
}
