#!/bin/bash
shutdown -h +__MINUTES__ "Burstdeck: hard time limit reached" # FIRST LINE OF WORK. Never move anything above it.
# Burstdeck boot script. Passed to the server as EC2 user data; the panel fills in the two placeholders.
#
# The server is started with "shutdown behavior: terminate", so every shutdown deletes it.
# Safety, in this order:
#   1. The hard limit above is set before anything else can fail.
#   2. The job runs as an unprivileged user that cannot reach the instance metadata service,
#      so the job itself never holds AWS credentials.
#   3. Results, progress and the log are saved to S3 every 5 minutes, at once when AWS announces a
#      Spot interruption, when the server is stopped from outside, and 5 minutes before the hard limit.
#   4. Any failure saves what exists and shuts down. A server never waits idle.
# The panel also checks every few minutes and terminates any Burstdeck server that is past its limit.

MINUTES=__MINUTES__
SPEC_B64="__SPEC__"
HOME_DIR="${BURSTDECK_HOME:-/opt/burstdeck}"
LOG="${BURSTDECK_LOG:-/var/log/burstdeck.log}"
IMDS="${BURSTDECK_IMDS:-http://169.254.169.254}"
SAVE_EVERY="${BURSTDECK_SAVE_EVERY:-300}"
LIVE_EVERY="${BURSTDECK_LIVE_EVERY:-20}" # seconds between two live views of the job output (a tiny file, not the results)
TICK="${BURSTDECK_TICK:-10}"
RUNNER_HOME="${BURSTDECK_RUNNER_HOME:-/home/runner}"
# The BURSTDECK_* variables above exist only for the tests (tests/boot.test.mjs); on a real server none is set.

exec >> "$LOG" 2>&1
set -u
export DEBIAN_FRONTEND=noninteractive
STARTED=$(date +%s)
DEADLINE=$((STARTED + ${BURSTDECK_LIMIT_SECONDS:-$((MINUTES * 60))} - ${BURSTDECK_GRACE:-300}))
mkdir -p "$HOME_DIR"
cd "$HOME_DIR" || exit 1

SPEC=$(printf '%s' "$SPEC_B64" | base64 -d)
spec() { python3 -c 'import json,sys
v = json.loads(sys.argv[1]).get(sys.argv[2], "")
print("\n".join(v) if isinstance(v, list) else v)' "$SPEC" "$1"; }

RUN_ID=$(spec runId)
BUCKET=$(spec bucket)
REGION=$(spec region)
REPO=$(spec repo)
COMMIT=$(spec commit)
WORKDIR=$(spec workdir)
PROGRESS=$(spec progressFile)
CODE_KEY=$(spec codeKey)       # private code: the archive the panel put into the bucket for this run only
CODE_SHA256=$(spec codeSha256) # and its checksum
INPUTS_KEY=$(spec inputsKey)       # input files: the list (manifest) the panel put next to them in the bucket
INPUTS_SHA256=$(spec inputsSha256) # and the checksum of that list
spec setup > setup.sh
spec run > run.sh
spec outputs > outputs.txt
DEST="s3://$BUCKET/runs/$RUN_ID"
AWS=aws
PHASE=booting
EXIT_CODE=""
DETAIL=""

log() { echo "$(date -u +%FT%TZ) $*"; }

# --- status for the panel ---------------------------------------------------------------------------
status_json() {
  local progress=""
  [ -n "$PROGRESS" ] && [ -f "repo/$WORKDIR/$PROGRESS" ] && progress=$(tail -n 1 "repo/$WORKDIR/$PROGRESS" | cut -c1-200)
  python3 -c 'import json,sys,time
a = sys.argv[1:]
print(json.dumps({"runId": a[0], "phase": a[1], "exitCode": int(a[2]) if a[2] else None, "detail": a[3],
  "progress": a[4], "commit": a[5], "startedAt": int(a[6]), "updatedAt": int(time.time())}))' \
    "$RUN_ID" "$PHASE" "$EXIT_CODE" "$DETAIL" "$progress" "$(git -C repo rev-parse HEAD 2>/dev/null || { [ -n "$CODE_KEY" ] && echo "$COMMIT"; })" "$STARTED"
}

save() {
  # Results first, then status: the panel never shows "done" before the results are there.
  if [ -d "repo/$WORKDIR" ] && [ -s outputs.txt ]; then
    ( cd "repo/$WORKDIR" && python3 - "$HOME_DIR/outputs.txt" "$HOME_DIR/.run-started" "$INPUTS_KEY" > "$HOME_DIR/files.txt" <<'PY'
import glob, os, sys
# One name per NUL byte: a file name may hold spaces, line breaks or a leading dash. Files that disappear while
# the list is made (the job is still running) are left out.
seen = set()
def add(p):
    if os.path.isfile(p) and not os.path.islink(p) and p not in seen:
        seen.add(p); sys.stdout.buffer.write(os.fsencode(p) + b"\0")
def newer(p, since):
    try: return not os.path.islink(p) and os.path.getmtime(p) > since
    except OSError: return False
since = os.path.getmtime(sys.argv[2]) if os.path.exists(sys.argv[2]) else None
for pattern in open(sys.argv[1]).read().split("\n"):
    if pattern == "**":
        # "**" alone means: everything the job created or changed (newer than its start), .git left out.
        if since is None: continue
        for root, dirs, files in os.walk("."):
            # Uploaded input files are not results: they are already in your bucket.
            dirs[:] = [d for d in dirs if d != ".git" and not (root == "." and d == "inputs" and sys.argv[3])]
            for f in files:
                p = os.path.normpath(os.path.join(root, f))
                if newer(p, since): add(p)
        continue
    for p in glob.glob(pattern, recursive=True) if pattern else []:
        add(p)
PY
    )
    if [ -s files.txt ]; then
      # The job may still be writing. A file that grows (tar's code 1) or disappears must not cost the others.
      tar -czf results.tar.gz -C "repo/$WORKDIR" --ignore-failed-read --warning=no-file-changed --null --verbatim-files-from -T files.txt
      if [ $? -le 1 ]; then $AWS s3 cp results.tar.gz "$DEST/results.tar.gz" --only-show-errors --region "$REGION"
      else log "could not pack the results"; fi
    fi
  fi
  tail -c 1000000 "$LOG" > log.txt; $AWS s3 cp log.txt "$DEST/log.txt" --only-show-errors --region "$REGION"
  live_save
  status_json > status.json; $AWS s3 cp status.json "$DEST/status.json" --only-show-errors --region "$REGION"
}

# What the job itself prints, last 30 lines, at most 6000 bytes, for the panel's live view. The job's output goes
# into the log from the moment LIVE_FROM is set; the panel shows the file as plain text, never as markup.
LIVE_FROM=0
live_save() {
  [ "$LIVE_FROM" -gt 0 ] || return 0
  tail -c +"$LIVE_FROM" "$LOG" | tail -n 30 | cut -c1-300 | tail -c 6000 > live.txt
  $AWS s3 cp live.txt "$DEST/live.txt" --only-show-errors --region "$REGION"
}

finish() { # finish <phase> <exit code> <detail>
  PHASE=$1; EXIT_CODE=$2; DETAIL=$3
  log "finish: $PHASE ($DETAIL)"
  save
  shutdown -h now "Burstdeck: $PHASE"
  exit 0
}

meta_token() { curl -s -X PUT "$IMDS/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600"; }
spot_interruption() {
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H "X-aws-ec2-metadata-token: $(meta_token)" "$IMDS/latest/meta-data/spot/instance-action")" = "200" ]
}

log "Burstdeck run $RUN_ID, commit $COMMIT, hard limit $MINUTES min"

# --- tools --------------------------------------------------------------------------------------------
PHASE=installing
# Ubuntu updates itself right after the first start and holds the package lock meanwhile. Not on this server; and
# every apt-get, also one in the setup command, waits for the lock instead of failing.
systemctl stop apt-daily.timer apt-daily-upgrade.timer
echo 'DPkg::Lock::Timeout "300";' > apt.conf; export APT_CONFIG="$HOME_DIR/apt.conf"
apt-get update -q && apt-get install -y -q git curl ca-certificates python3 tar
if ! command -v aws > /dev/null 2>&1; then snap install aws-cli --classic && AWS=/snap/bin/aws; fi
if ! $AWS --version > /dev/null 2>&1; then log "AWS CLI missing, cannot save results. Stopping."; shutdown -h now; exit 1; fi
save

# The job user: no sudo, and no route to the metadata service (so no AWS credentials).
id runner > /dev/null 2>&1 || useradd --create-home --shell /bin/bash runner
iptables -A OUTPUT -m owner --uid-owner runner -d 169.254.169.254 -j REJECT || finish failed "" "could not isolate the job from instance credentials"
as_runner() { runuser -u runner -- env -i HOME="$RUNNER_HOME" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 BURSTDECK_COMMIT="$COMMIT" ${BURSTDECK_INPUTS:+BURSTDECK_INPUTS="$BURSTDECK_INPUTS"} bash -c "$1"; }
export BURSTDECK_COMMIT="$COMMIT" # the approved version, for scripts (an archive of private code has no .git)

# --- code at exactly the approved commit ------------------------------------------------------------
PHASE=cloning; save
if [ -n "$CODE_KEY" ]; then
  # Private code: the panel fetched exactly this commit from GitHub and put it here under a name nobody can
  # guess. The server never sees a token. The checksum proves these are the bytes the panel received.
  $AWS s3 cp "s3://$BUCKET/$CODE_KEY" code.tar.gz --region "$REGION" --only-show-errors || finish failed "" "could not fetch the private code from the bucket"
  [ "$(sha256sum code.tar.gz | cut -d' ' -f1)" = "$CODE_SHA256" ] || finish failed "" "the private code does not match its checksum"
  mkdir -p repo
  # GitHub puts everything into one folder owner-repo-sha/; no owners, modes or setuid bits from the archive.
  tar -xzf code.tar.gz -C repo --strip-components=1 --no-same-owner --no-same-permissions || finish failed "" "could not unpack the private code"
  rm -f code.tar.gz
else
  mkdir -p repo && git -C repo init -q && git -C repo remote add origin "$REPO"
  if ! git -C repo fetch -q --depth 1 origin "$COMMIT"; then
    git -C repo fetch -q origin || finish failed "" "could not fetch the repository"
  fi
  git -C repo -c advice.detachedHead=false checkout -q "$COMMIT" || finish failed "" "commit not found in the repository"
  [ "$(git -C repo rev-parse HEAD)" = "$COMMIT" ] || finish failed "" "checked-out commit differs from the approved one"
fi
[ -d "repo/$WORKDIR" ] || finish failed "" "workdir does not exist at this commit"
if [ -n "$INPUTS_KEY" ] && { [ -e "repo/$WORKDIR/inputs" ] || [ -L "repo/$WORKDIR/inputs" ]; }; then
  finish failed "" "the repository already has something called inputs; rename it, uploaded files go there"
fi
chown -R runner:runner repo

# --- setup (root, may install packages) --------------------------------------------------------------
if [ -s setup.sh ]; then
  PHASE=setup; save
  ( cd "repo/$WORKDIR" && bash "$HOME_DIR/setup.sh" ) || finish failed "" "setup command failed"
  chown -R runner:runner repo
fi

# --- input files (after setup, so nothing hands them to the job user) --------------------------------
if [ -n "$INPUTS_KEY" ]; then
  PHASE=inputs; save
  $AWS s3 cp "s3://$BUCKET/$INPUTS_KEY" inputs.json --region "$REGION" --only-show-errors || finish failed "" "could not fetch the list of input files"
  [ "$(sha256sum inputs.json | cut -d' ' -f1)" = "$INPUTS_SHA256" ] || finish failed "" "the list of input files does not match its checksum"
  IN="repo/$WORKDIR/inputs"
  # -L as well: a dangling link is not -e, and mkdir must never follow one.
  { [ -e "$IN" ] || [ -L "$IN" ]; } && finish failed "" "setup created something called inputs; uploaded files go there"
  mkdir "$IN"
  # name, key, checksum per line; names were checked by the panel and are checked again here.
  python3 -c 'import json,re,sys
for f in json.load(open(sys.argv[1]))["files"]:
    assert re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}", f["name"]) and ".." not in f["name"]
    assert re.fullmatch(r"inputs/[a-z0-9]{8,40}-[0-9a-f]{32}/[A-Za-z0-9._-]+", f["key"]) and re.fullmatch(r"[0-9a-f]{64}", f["sha256"])
    print(f["name"], f["key"], f["sha256"])' inputs.json > inputs.txt || finish failed "" "the list of input files is not valid"
  while read -r name key sum; do
    $AWS s3 cp "s3://$BUCKET/$key" "$IN/$name" --region "$REGION" --only-show-errors || finish failed "" "could not fetch input file $name"
    [ "$(sha256sum "$IN/$name" | cut -d' ' -f1)" = "$sum" ] || finish failed "" "input file $name does not match its checksum"
  done < inputs.txt
  # Readable for the job, not changeable: owner root, group runner, no write for anyone but root.
  chown -R root:runner "$IN" && chmod 0550 "$IN" && chmod 0440 "$IN"/* || finish failed "" "could not protect the input files"
  BURSTDECK_INPUTS="$(cd "$IN" && pwd)"; export BURSTDECK_INPUTS
  log "input files: $(wc -l < inputs.txt) ready in inputs/, read only, checksums match: $(cut -d' ' -f1 inputs.txt | tr '\n' ' ')"
fi

# --- the job ----------------------------------------------------------------------------------------
PHASE=running; save
touch "$HOME_DIR/.run-started"
LIVE_FROM=$(( $(wc -c < "$LOG") + 1 ))
cp run.sh "$RUNNER_HOME/.burstdeck-run.sh" && chown runner:runner "$RUNNER_HOME/.burstdeck-run.sh" || finish failed "" "could not hand the job to the job user"
as_runner "cd '$HOME_DIR/repo/$WORKDIR' && exec bash '$RUNNER_HOME/.burstdeck-run.sh'" &
JOB=$!
stopped() {
  log "stopped from outside"; kill -INT "$JOB" 2>/dev/null; sleep "$TICK"
  # After a Spot notice it is AWS that ends the server; the reason stays "interrupted".
  if [ "$PHASE" = interrupted ]; then finish interrupted "" "$DETAIL"; else finish stopped "" "stopped from outside"; fi
}
trap stopped TERM

ELAPSED=0
while kill -0 "$JOB" 2>/dev/null; do
  sleep "$TICK"; ELAPSED=$((ELAPSED + TICK))
  if spot_interruption; then
    log "spot interruption announced"; PHASE=interrupted; DETAIL="AWS reclaimed the Spot server"; save; sleep $((TICK * 6)); continue
  fi
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    log "hard limit in 5 minutes"; kill -INT "$JOB" 2>/dev/null; sleep 20; kill "$JOB" 2>/dev/null
    finish timeout "" "hard limit of $MINUTES minutes reached"
  fi
  [ $((ELAPSED % LIVE_EVERY)) -eq 0 ] && live_save
  [ $((ELAPSED % SAVE_EVERY)) -eq 0 ] && save
done
wait "$JOB"; RC=$?
if [ "$RC" -eq 0 ]; then finish "done" "$RC" "finished"; else finish failed "$RC" "job exited with code $RC"; fi
