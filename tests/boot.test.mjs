// Runs the real server/boot.sh in a sandbox: every system command (shutdown, aws, iptables, …) is a stub that
// records its call, Git is real against a local repository, and "S3" is a folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { renderUserData } from "../src/shared/userdata.js";
import { RECIPE_EXAMPLE } from "../src/shared/recipe.js";

const STUBS = {
  shutdown: 'echo "shutdown $*" >> "$CALLS"',
  "apt-get": 'echo "apt-get $*" >> "$CALLS"',
  snap: 'echo "snap $*" >> "$CALLS"',
  iptables: 'echo "iptables $*" >> "$CALLS"',
  useradd: 'echo "useradd $*" >> "$CALLS"',
  chown: "exit 0",
  id: "exit 0",
  // runuser -u runner -- env -i ... bash -c CMD  ->  run the part after "--"
  runuser: 'echo "runuser $1 $2" >> "$CALLS"; while [ "$1" != "--" ]; do shift; done; shift; exec "$@"',
  aws: `echo "aws $*" >> "$CALLS"
[ "$1" = "--version" ] && exit 0
if [ "$1 $2" = "s3 cp" ]; then
  case "$3" in
    s3://*) src="\${3#s3://}"; [ -f "$S3/$src" ] || exit 1; cp "$S3/$src" "$4" ;;
    *) key="\${4#s3://}"; mkdir -p "$S3/$(dirname "$key")"; cp "$3" "$S3/$key" ;;
  esac
fi`,
  curl: `for a in "$@"; do last="$a"; done
case "$last" in
  */api/token) printf tok ;;
  */spot/instance-action) if [ -f "$SPOT_FLAG" ]; then printf 200; else printf 404; fi ;;
esac`,
};

function sandbox({ files, recipe: patch = {}, env = {}, timeout = 60_000, privateCode = null }) {
  const dir = mkdtempSync(join(tmpdir(), "bd-boot-"));
  const bin = join(dir, "bin"); mkdirSync(bin);
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755);
  }
  // A real Git repository, reachable under an https URL through url.insteadOf.
  const src = join(dir, "src"); mkdirSync(src);
  const git = (...a) => execFileSync("git", ["-C", src, ...a], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).toString().trim();
  git("init", "-q");
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(src, p, ".."), { recursive: true }); writeFileSync(join(src, p), c); }
  git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "x");
  const commit = git("rev-parse", "HEAD");
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(gitconfig, `[url "file://${src}"]\n\tinsteadOf = https://example.test/demo/repo\n[uploadpack]\n\tallowAnySHA1InWant = true\n[protocol "file"]\n\tallow = always\n`);

  const recipe = { ...RECIPE_EXAMPLE, repo: "https://example.test/demo/repo", commit, setup: "", run: "true", outputs: ["results/**"], ...patch };
  const runnerHome = join(dir, "runner"); mkdirSync(runnerHome);
  const script = join(dir, "boot.sh");
  let code;
  if (privateCode) {
    // Like GitHub's archive: everything inside one folder owner-repo-sha/, no .git.
    const key = `code/run0001abc-${"c".repeat(32)}.tar.gz`;
    const s3dir = join(dir, "s3/bd-results/code"); mkdirSync(s3dir, { recursive: true });
    const archive = join(dir, "s3/bd-results", key);
    execFileSync("tar", ["-czf", archive, "--exclude=.git", "--transform", "s,^src,you-secret-sim-abc1234,", "-C", dir, "src"]);
    const sha = execFileSync("sha256sum", [archive]).toString().split(" ")[0];
    code = { key, sha256: privateCode.sha256 || sha };
    Object.assign(recipe, { repo: "https://github.com/you/secret-sim", private: true });
  }
  writeFileSync(script, renderUserData({ recipe, runId: "run0001abc", bucket: "bd-results", region: "eu-north-1", code }));
  const r = spawnSync("bash", [script], {
    timeout,
    env: {
      PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, HOME: dir, GIT_CONFIG_GLOBAL: gitconfig,
      CALLS: join(dir, "calls"), S3: join(dir, "s3"), SPOT_FLAG: join(dir, "spot"),
      BURSTDECK_HOME: join(dir, "home"), BURSTDECK_RUNNER_HOME: runnerHome, BURSTDECK_LOG: join(dir, "log"), BURSTDECK_IMDS: "http://imds.invalid",
      BURSTDECK_TICK: "1", BURSTDECK_SAVE_EVERY: "2", ...env,
    },
  });
  const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
  const calls = read(join(dir, "calls")).trim().split("\n");
  const statusFile = join(dir, "s3/bd-results/runs/run0001abc/status.json");
  return {
    dir, r, commit, calls, log: read(join(dir, "log")),
    status: existsSync(statusFile) ? JSON.parse(read(statusFile)) : null,
    results: join(dir, "s3/bd-results/runs/run0001abc/results.tar.gz"),
  };
}

const tarList = (f) => execFileSync("tar", ["-tzf", f]).toString().trim().split("\n").sort();

test("a successful run: hard limit first, job isolated, results saved, then shutdown", () => {
  const s = sandbox({
    files: { "job.sh": "mkdir -p results/deep\necho 41 > results/a.txt\necho 42 > results/deep/b.txt\necho 'step 2/2' > progress.txt\n" },
    recipe: { run: "bash job.sh", progressFile: "progress.txt", hours: 3 },
  });
  assert.equal(s.r.status, 0, s.log);
  assert.equal(s.calls[0], 'shutdown -h +180 Burstdeck: hard time limit reached', "the hard limit is the very first call");
  assert.ok(s.calls.some((c) => c === "iptables -A OUTPUT -m owner --uid-owner runner -d 169.254.169.254 -j REJECT"));
  assert.ok(s.calls.some((c) => c.startsWith("runuser -u runner")), "the job runs as the unprivileged user");
  assert.equal(s.calls.at(-1), "shutdown -h now Burstdeck: done");
  assert.equal(s.status.phase, "done");
  assert.equal(s.status.exitCode, 0);
  assert.equal(s.status.commit, s.commit);
  assert.equal(s.status.progress, "step 2/2");
  assert.deepEqual(tarList(s.results), ["results/a.txt", "results/deep/b.txt"]);
});

test("a failing job is reported with its exit code and still saves and shuts down", () => {
  const s = sandbox({ files: { "x.txt": "x" }, recipe: { run: "mkdir -p results; echo partial > results/p.txt; exit 3" } });
  assert.equal(s.status.phase, "failed");
  assert.equal(s.status.exitCode, 3);
  assert.deepEqual(tarList(s.results), ["results/p.txt"]);
  assert.equal(s.calls.at(-1), "shutdown -h now Burstdeck: failed");
});

test("a commit that is not in the repository never runs anything", () => {
  const s = sandbox({ files: { "x.txt": "x" }, recipe: { commit: "f".repeat(40), run: "touch /tmp/should-not-exist-bd" } });
  assert.equal(s.status.phase, "failed");
  assert.match(s.status.detail, /commit|fetch/);
  assert.ok(!s.calls.some((c) => c.startsWith("runuser")));
  assert.equal(s.calls[0].startsWith("shutdown -h +60 "), true);
  assert.equal(s.calls.at(-1), "shutdown -h now Burstdeck: failed");
});

test("a failing setup stops before the job", () => {
  const s = sandbox({ files: { "x.txt": "x" }, recipe: { setup: "exit 1", run: "true" } });
  assert.equal(s.status.phase, "failed");
  assert.equal(s.status.detail, "setup command failed");
  assert.ok(!s.calls.some((c) => c.startsWith("runuser")));
});

test("the soft deadline stops the job, saves and shuts down", () => {
  const s = sandbox({
    files: { "x.txt": "x" }, recipe: { run: "mkdir -p results; echo early > results/e.txt; sleep 30" },
    env: { BURSTDECK_LIMIT_SECONDS: "3", BURSTDECK_GRACE: "0" },
  });
  assert.equal(s.status.phase, "timeout");
  assert.deepEqual(tarList(s.results), ["results/e.txt"]);
  assert.equal(s.calls.at(-1), "shutdown -h now Burstdeck: timeout");
});

test("a Spot interruption notice saves at once", () => {
  const dirFlag = mkdtempSync(join(tmpdir(), "bd-flag-"));
  // The flag is created by the job itself, so the notice arrives while the job runs.
  const s = sandbox({
    files: { "x.txt": "x" },
    recipe: { run: `mkdir -p results; echo s > results/s.txt; touch "${dirFlag}/spot"; sleep 3` },
    env: { SPOT_FLAG: join(dirFlag, "spot"), BURSTDECK_SAVE_EVERY: "1000" },
  });
  assert.match(s.log, /spot interruption announced/);
  assert.equal(s.status.phase, "done", "the job finished before AWS took the server back");
});

test("stopping from outside (SIGTERM at shutdown) saves first", () => {
  const s = sandbox({ files: { "x.txt": "x" }, recipe: { run: "mkdir -p results; echo t > results/t.txt; sleep 30" }, timeout: 4000 });
  assert.equal(s.status.phase, "stopped");
  assert.deepEqual(tarList(s.results), ["results/t.txt"]);
});

test("user data refuses a template where the hard limit is not first", () => {
  const recipe = { ...RECIPE_EXAMPLE };
  assert.throws(() => renderUserData({ recipe, runId: "run0001abc", bucket: "b-1x", region: "eu-north-1", template: "#!/bin/bash\necho hi\nshutdown -h +__MINUTES__ x\nM=__MINUTES__\n__SPEC__" }), /first command/);
  assert.throws(() => renderUserData({ recipe, runId: "RUN", bucket: "b-1x", region: "eu-north-1" }), /run id/);
  assert.throws(() => renderUserData({ recipe, runId: "run0001abc", bucket: "B", region: "eu-north-1" }), /bucket/);
  assert.throws(() => renderUserData({ recipe: { ...recipe, commit: "main" }, runId: "run0001abc", bucket: "b-1x", region: "eu-north-1" }), /recipe/);
});

test("user data stays under 16 KB even with the longest allowed commands", () => {
  const recipe = { ...RECIPE_EXAMPLE, setup: "s".repeat(2000), run: "r".repeat(2000), outputs: Array(20).fill("a/".repeat(60) + "x") };
  const u = renderUserData({ recipe, runId: "run0001abc", bucket: "b-1x", region: "eu-north-1" });
  assert.ok(u.length <= 16 * 1024, String(u.length));
  assert.ok(!u.includes("__SPEC__") && !u.includes("__MINUTES__"));
});

test('outputs "**" saves exactly what the job created or changed, nothing from the repository itself', () => {
  const s = sandbox({
    files: { "data/input.csv": "1,2,3\n", "keep.txt": "old\n", "job.sh": "sleep 1\nmkdir -p out\necho done > out/result.txt\necho new >> keep.txt\n" },
    recipe: { run: "bash job.sh", outputs: ["**"] },
  });
  assert.equal(s.status.phase, "done", s.log);
  assert.deepEqual(tarList(s.results), ["keep.txt", "out/result.txt"]);
});

test("private code: fetched from the bucket by name, checked, unpacked without the GitHub folder, no Git, version in BURSTDECK_COMMIT", () => {
  const s = sandbox({
    files: { "job.sh": "mkdir -p results\necho \"$BURSTDECK_COMMIT\" > results/version.txt\ncat data/in.txt > results/copy.txt\n", "data/in.txt": "secret 7\n" },
    recipe: { run: "bash job.sh" },
    privateCode: {},
  });
  assert.equal(s.r.status, 0, s.log);
  assert.equal(s.status.phase, "done", s.log);
  assert.equal(s.status.commit, s.commit, "the approved commit is reported");
  assert.ok(s.calls.some((c) => c.startsWith(`aws s3 cp s3://bd-results/code/run0001abc-${"c".repeat(32)}.tar.gz code.tar.gz`)));
  assert.ok(!s.calls.some((c) => c.startsWith("git ")), "no Git for private code");
  const out = join(s.dir, "x"); mkdirSync(out);
  execFileSync("tar", ["-xzf", s.results, "-C", out]);
  assert.equal(readFileSync(join(out, "results/version.txt"), "utf8").trim(), s.commit);
  assert.equal(readFileSync(join(out, "results/copy.txt"), "utf8"), "secret 7\n");
});

test("private code: a wrong checksum stops before anything runs", () => {
  const s = sandbox({ files: { "job.sh": "touch ran\n" }, recipe: { run: "bash job.sh" }, privateCode: { sha256: "0".repeat(64) } });
  assert.equal(s.status.phase, "failed", s.log);
  assert.match(s.status.detail, /does not match its checksum/);
  assert.ok(s.calls.some((c) => c.startsWith("shutdown -h now")));
  assert.equal(existsSync(join(s.dir, "home/repo/ran")), false, "the job never ran");
});
