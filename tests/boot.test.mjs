import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { packUserData } from "../src/worker/aws.js";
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
  systemctl: 'echo "systemctl $*" >> "$CALLS"',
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

function sandbox({ files, recipe: patch = {}, env = {}, timeout = 60_000, privateCode = null, inputs = null, manifestSha = null, linkInputs = false, stubs = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "bd-boot-"));
  const bin = join(dir, "bin"); mkdirSync(bin);
  for (const [name, body] of Object.entries({ ...STUBS, ...stubs })) {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755);
  }
  // A real Git repository, reachable under an https URL through url.insteadOf.
  const src = join(dir, "src"); mkdirSync(src);
  const git = (...a) => execFileSync("git", ["-C", src, ...a], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).toString().trim();
  git("init", "-q");
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(src, p, ".."), { recursive: true }); writeFileSync(join(src, p), c); }
  if (linkInputs) execFileSync("ln", ["-s", "/nonexistent/target", join(src, "inputs")]); // a dangling link, not -e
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
  let inputsRef;
  if (inputs) {
    // Like the panel: each file under this run's prefix, then the list with name, size and checksum.
    const prefix = `inputs/run0001abc-${"d".repeat(32)}`;
    mkdirSync(join(dir, "s3/bd-results", prefix), { recursive: true });
    const list = Object.entries(inputs).map(([name, content]) => {
      const key = `${prefix}/${name}`;
      writeFileSync(join(dir, "s3/bd-results", key), content);
      return { name, bytes: Buffer.byteLength(content), sha256: createHash("sha256").update(content).digest("hex"), key };
    });
    const manifest = JSON.stringify({ files: list });
    writeFileSync(join(dir, "s3/bd-results", prefix, ".manifest.json"), manifest);
    inputsRef = { key: `${prefix}/.manifest.json`, sha256: manifestSha || createHash("sha256").update(manifest).digest("hex") };
  }
  writeFileSync(script, renderUserData({ recipe, runId: "run0001abc", bucket: "bd-results", region: "eu-north-1", code, inputs: inputsRef }));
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
    live: read(join(dir, "s3/bd-results/runs/run0001abc/live.txt")),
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

test("user data stays under 16 KB even with the longest allowed commands", async () => {
  const recipe = { ...RECIPE_EXAMPLE, setup: "s".repeat(2000), run: "r".repeat(2000), outputs: Array(20).fill("a/".repeat(60) + "x") };
  const u = renderUserData({ recipe, runId: "run0001abc", bucket: "b-1x", region: "eu-north-1",
    code: { key: `code/run0001abc-${"0".repeat(32)}.tar.gz`, sha256: "f".repeat(64) }, inputs: { key: `inputs/run0001abc-${"0".repeat(32)}/.manifest.json`, sha256: "e".repeat(64) } });
  // EC2 counts the bytes it receives: gzip-compressed (cloud-init unpacks them).
  const packed = Buffer.from(await packUserData(u), "base64");
  assert.ok(packed.length <= 12 * 1024, `compressed ${packed.length} bytes: keep room below 16 KB`);
  assert.equal(gunzipSync(packed).toString(), u, "unpacks to exactly the script");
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

test("input files: fetched by the manifest, checked, read-only for the job, not saved again as results", () => {
  const s = sandbox({
    files: { "job.sh": 'mkdir -p results\ncat inputs/a.csv > results/copy.csv\nls inputs > results/list.txt\necho "$BURSTDECK_INPUTS" > results/where.txt\n( echo x >> inputs/a.csv ) 2>/dev/null && echo writable > results/write.txt\ntrue\n' },
    recipe: { run: "bash job.sh", outputs: ["**"] },
    inputs: { "a.csv": "1,2,3\n", "b.bin": "zz" },
  });
  assert.equal(s.status.phase, "done", s.log);
  assert.ok(s.calls.some((c) => c.startsWith(`aws s3 cp s3://bd-results/inputs/run0001abc-${"d".repeat(32)}/.manifest.json inputs.json`)));
  assert.match(s.log, /input files: 2 ready in inputs\/, read only, checksums match: a\.csv b\.bin/, "the log says the files arrived");
  const out = join(s.dir, "x"); mkdirSync(out);
  execFileSync("tar", ["-xzf", s.results, "-C", out]);
  assert.equal(readFileSync(join(out, "results/copy.csv"), "utf8"), "1,2,3\n");
  assert.equal(readFileSync(join(out, "results/list.txt"), "utf8"), "a.csv\nb.bin\n");
  assert.match(readFileSync(join(out, "results/where.txt"), "utf8"), /repo\/\.\/inputs\n$|repo\/inputs\n$/);
  if (process.getuid?.() !== 0) assert.equal(existsSync(join(out, "results/write.txt")), false, "the job cannot change an input file");
  assert.equal(existsSync(join(out, "inputs/a.csv")), false, "inputs are not results");
});

test("input files: a wrong checksum or an inputs/ folder in the repository stops before the job runs", () => {
  const bad = sandbox({ files: { "job.sh": "touch ran\n" }, recipe: { run: "bash job.sh" }, inputs: { "a.csv": "1" }, manifestSha: "0".repeat(64) });
  assert.equal(bad.status.phase, "failed", bad.log);
  assert.match(bad.status.detail, /list of input files does not match its checksum/);
  const clash = sandbox({ files: { "job.sh": "touch ran\n", "inputs/old.txt": "x" }, recipe: { run: "bash job.sh" }, inputs: { "a.csv": "1" } });
  assert.equal(clash.status.phase, "failed", clash.log);
  assert.match(clash.status.detail, /already has something called inputs/);
});

test("input files: a link called inputs in the repository also stops the run, and mkdir never follows it", () => {
  const s = sandbox({ files: { "job.sh": "true\n" }, recipe: { run: "bash job.sh" }, inputs: { "a.csv": "1" }, linkInputs: true });
  assert.equal(s.status.phase, "failed", s.log);
  assert.match(s.status.detail, /already has something called inputs/);
});

test("user data starts with the script header at byte 0, also after packing", async () => {
  const u = renderUserData({ recipe: RECIPE_EXAMPLE, runId: "run0001abc", bucket: "b-1x", region: "eu-north-1" });
  assert.ok(u.startsWith("#!/bin/bash\n"), JSON.stringify(u.slice(0, 20)));
  assert.ok(gunzipSync(Buffer.from(await packUserData(u), "base64")).subarray(0, 12).equals(Buffer.from("#!/bin/bash\n")), "no BOM, no blank line");
});

test("live view: the job's own last lines go to the bucket as a small file, without the boot lines", () => {
  const s = sandbox({
    files: { "job.sh": "for i in $(seq 1 60); do echo \"line $i\"; done\nhead -c 500 /dev/zero | tr '\\0' x; echo\nsleep 3\necho 'last line'\n" },
    recipe: { run: "bash job.sh", hours: 3 },
    env: { BURSTDECK_LIVE_EVERY: "1" },
  });
  assert.equal(s.r.status, 0, s.log);
  const lines = s.live.trimEnd().split("\n");
  assert.ok(lines.length <= 30, "at most 30 lines");
  assert.ok(lines.includes("last line"), "the job's last line is there (the boot's own closing line may follow)");
  assert.ok(lines.every((l) => l.length <= 300), "long lines are cut");
  assert.ok(!s.live.includes("Burstdeck run run0001abc"), "the boot lines before the job are not part of it");
  assert.ok(!s.live.includes("line 1\n"), "only the last lines");
  assert.ok(s.calls.filter((c) => c.includes("live.txt")).length >= 2, "refreshed while the job runs");
});

test("results are saved while the job still writes: a growing or vanished file costs only itself, odd names are fine", () => {
  // tar as it behaves on a busy server: one listed file is gone when it packs, another one grew (exit code 1).
  const tar = 'case "$1" in -czf) rm -f repo/./results/gone.txt; /usr/bin/env -i /bin/tar "$@"; rc=$?; [ "$rc" -gt 1 ] && exit "$rc"; exit 1 ;; *) exec /bin/tar "$@" ;; esac';
  const s = sandbox({
    files: { "job.sh": "mkdir -p results\necho a > results/a.txt\necho b > results/gone.txt\necho c > './--weird name.txt'\necho d > $'results/two\\nlines.txt'\n" },
    recipe: { run: "bash job.sh", outputs: ["**"] },
    stubs: { tar },
  });
  assert.equal(s.status.phase, "done", s.log);
  const names = execFileSync("tar", ["-tzf", s.results, "--quoting-style=literal"]).toString();
  for (const n of ["results/a.txt", "--weird name.txt", "results/two\nlines.txt"]) assert.ok(names.includes(n), `${n} is missing in ${names}`);
  assert.ok(!names.includes("gone.txt"));
});

test("a Spot notice stays the reason, even when AWS then shuts the server down", () => {
  const s = sandbox({
    files: { "job.sh": "mkdir -p results; echo half > results/p.txt; sleep 30\n" }, recipe: { run: "bash job.sh" },
    env: { SPOT_FLAG: new URL(import.meta.url).pathname },
    stubs: { aws: `${STUBS.aws}\n[ "$3" = status.json ] && grep -q '"interrupted"' status.json && [ ! -e termed ] && touch termed && kill -TERM "$PPID"\nexit 0` },
  });
  assert.equal(s.status.phase, "interrupted", s.log);
  assert.match(s.status.detail, /reclaimed/);
  assert.deepEqual(tarList(s.results), ["results/p.txt"]);
  assert.equal(s.calls.at(-1), "shutdown -h now Burstdeck: interrupted");
});

test("Ubuntu's own updates cannot make an install fail: timers off, apt waits for its lock", () => {
  const s = sandbox({ files: { "x.txt": "x" }, recipe: { setup: 'cp "$APT_CONFIG" seen.conf', run: "mkdir results; cp seen.conf results/" } });
  assert.equal(s.status.phase, "done", s.log);
  assert.ok(s.calls.indexOf("systemctl stop apt-daily.timer apt-daily-upgrade.timer") < s.calls.findIndex((c) => c.startsWith("apt-get")));
  assert.match(execFileSync("tar", ["-xzOf", s.results, "results/seen.conf"]).toString(), /DPkg::Lock::Timeout "300";/);
});
