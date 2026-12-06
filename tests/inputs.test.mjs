// Input files: checked in the browser and again in the panel, streamed into the bucket under this run's own
// prefix, bound to the approval, listed in a manifest the server checks file by file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Deck } from "../src/worker/deck.js";
import { RECIPE_EXAMPLE } from "../src/shared/recipe.js";
import { checkInputs, suggestInputName, validInputName, diskNeededGiB, INPUT_LIMITS } from "../src/shared/inputs.js";
import { FakeAws, Clock, MemoryStorage, CONNECTION, PANEL } from "./helpers/fake-aws.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const MB = 1024 * 1024;
const body = (bytes) => new Response(bytes).body;

test("names and limits: the message names the file and the limit", () => {
  for (const ok of ["data.csv", "Messung_2026-12-05.parquet", "a", "x.tar.gz"]) assert.equal(validInputName(ok), true, ok);
  for (const bad of ["", ".hidden", "../x", "a/b", "a..b", "Größe.csv", "with space.txt", "x".repeat(101)]) assert.equal(validInputName(bad), false, bad);
  assert.equal(suggestInputName("Größe Messung.csv"), "Grosse_Messung.csv");
  assert.equal(suggestInputName("../../etc/passwd"), "passwd");
  assert.equal(suggestInputName(".env"), "env");
  assert.deepEqual(checkInputs([], [{ name: "big.csv", bytes: 240 * MB }]), [{ name: "big.csv", problem: "fileTooLarge", bytes: 240 * MB }]);
  const many = Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.bin`, bytes: 1 }));
  assert.deepEqual(checkInputs([], many).map((p) => p.problem), ["tooMany"]);
  const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.bin`, bytes: 99 * MB }));
  assert.deepEqual(checkInputs([], eleven).map((p) => p.problem), ["totalTooLarge"]);
  assert.deepEqual(checkInputs([{ name: "a.bin", bytes: 90 * MB }], [{ name: "a.bin", bytes: 10 }]), [], "same name replaces");
  assert.equal(diskNeededGiB([{ bytes: 1024 }]), 5, "a small file fits on the usual 8 GB");
  assert.equal(diskNeededGiB([{ bytes: 2 * 1024 ** 3 }]), 8);
  assert.equal(diskNeededGiB([{ bytes: 1024 ** 3 }, { bytes: 1024 ** 3 + 1 }]), 9, "rounds up");
});

async function setup() {
  const clock = new Clock();
  const storage = new MemoryStorage();
  const holder = {};
  const deck = new Deck({ storage, env: { PANEL_URL: PANEL }, fetch: (u, i) => holder.aws.fetch(u, i), now: clock.now });
  holder.aws = new FakeAws({ deck, clock });
  await deck.connect(CONNECTION);
  await deck.saveRecipe({ ...RECIPE_EXAMPLE, id: "calc" });
  const run = await deck.request("calc");
  return { deck, aws: holder.aws, clock, run };
}

test("upload: into this run's prefix, checksum recorded, terms change, removing deletes the object", async () => {
  const { deck, aws, run } = await setup();
  const data = new TextEncoder().encode("a,b\n1,2\n");
  const r = await deck.uploadInput(run.id, "data.csv", data.length, body(data));
  const f = r.inputs[0];
  assert.match(f.key, new RegExp(`^inputs/${run.id}-[0-9a-f]{32}/data\\.csv$`));
  assert.equal(f.sha256, sha(data));
  assert.deepEqual([...aws.s3.get(`bd-results/${f.key}`)], [...data]);
  assert.notEqual(r.terms, run.terms, "approval terms include the file");
  assert.match(r.terms, /inputs=data\.csv:8:/);
  await assert.rejects(deck.approve(run.id, run.terms), (e) => e.status === 409, "the old terms no longer approve");

  const again = await deck.uploadInput(run.id, "more.bin", 3, body(new Uint8Array([1, 2, 3])));
  assert.equal(again.inputs[1].key.split("/")[1], f.key.split("/")[1], "same prefix for every file of a run");
  const gone = await deck.removeInput(run.id, "data.csv");
  assert.deepEqual(gone.inputs.map((x) => x.name), ["more.bin"]);
  assert.equal(aws.s3.has(`bd-results/${f.key}`), false);
});

test("upload: refused when the name, size or state is wrong, and when the stack is older", async () => {
  const { deck, aws, run } = await setup();
  await assert.rejects(deck.uploadInput(run.id, "../x", 3, body(new Uint8Array(3))), (e) => e.status === 400 && /not a usable file name/.test(e.message));
  await assert.rejects(deck.uploadInput(run.id, "big.bin", 101 * MB, body(new Uint8Array(1))), (e) => e.status === 400 && /At most 100 MB per file/.test(e.message));
  await assert.rejects(deck.uploadInput(run.id, "short.bin", 10, body(new Uint8Array(4))), (e) => e.status === 400 && /incomplete/.test(e.message));
  await assert.rejects(deck.uploadInput(run.id, "long.bin", 2, body(new Uint8Array(4))), (e) => e.status === 400 && /larger than announced/.test(e.message));
  const policiesOf = aws.policiesOf.bind(aws);
  aws.policiesOf = (s) => policiesOf(s).map((p) => ({ ...p, Statement: p.Statement.filter((st) => st.Sid !== "InputsOfThisRunOnly") }));
  await assert.rejects(deck.uploadInput(run.id, "a.bin", 1, body(new Uint8Array(1))), (e) => e.status === 409 && /older than input files/.test(e.message));
  aws.policiesOf = policiesOf;
  await deck.reject(run.id);
  await assert.rejects(deck.uploadInput(run.id, "a.bin", 1, body(new Uint8Array(1))), (e) => e.status === 409);
});

test("approval: the server gets the manifest's name and checksum; the manifest lists every file", async () => {
  const { deck, aws, run } = await setup();
  const a = new TextEncoder().encode("1,2,3\n");
  const b = new Uint8Array(5 * MB).fill(7); // more than one 16 MB part? no: one part; size checked by HEAD
  await deck.uploadInput(run.id, "a.csv", a.length, body(a));
  const r = await deck.uploadInput(run.id, "b.bin", b.length, body(b));
  const launched = await deck.approve(run.id, r.terms);
  assert.equal(launched.state, "starting", launched.error);
  const inst = [...aws.instances.values()][0];
  const spec = JSON.parse(Buffer.from(inst.userData.match(/SPEC_B64="([A-Za-z0-9+/=]+)"/)[1], "base64").toString());
  assert.match(spec.inputsKey, new RegExp(`^inputs/${run.id}-[0-9a-f]{32}/\\.manifest\\.json$`));
  const manifest = aws.s3.get(`bd-results/${spec.inputsKey}`);
  assert.equal(spec.inputsSha256, sha(manifest));
  assert.deepEqual(JSON.parse(Buffer.from(manifest).toString()).files.map((f) => [f.name, f.bytes, f.sha256]), [["a.csv", a.length, sha(a)], ["b.bin", b.length, sha(b)]]);
  assert.equal(aws.calls.filter((c) => c === "s3:LIST").length, 1, "one listing checks every file before the start");
  assert.equal(aws.calls.filter((c) => c === "s3:HEAD").length, 0);
});

test("approval: a missing file, an old upload or a small disk stop before anything starts", async () => {
  const { deck, aws, clock, run } = await setup();
  const a = new TextEncoder().encode("x");
  let r = await deck.uploadInput(run.id, "a.csv", 1, body(a));
  aws.s3.delete(`bd-results/${r.inputs[0].key}`);
  const failed = await deck.approve(run.id, r.terms);
  assert.equal(failed.state, "launch_failed");
  assert.match(failed.error, /a\.csv is no longer in your bucket/);
  assert.equal(aws.instances.size, 0);

  const s2 = await setup();
  r = await s2.deck.uploadInput(s2.run.id, "a.csv", 1, body(a));
  s2.clock.add((INPUT_LIMITS.staleHours + 1) * 3600_000);
  r = await s2.deck.requote(s2.run.id); // a fresh price; the file is still old
  await assert.rejects(s2.deck.approve(s2.run.id, r.terms), (e) => e.status === 409 && /more than 60 hours ago/.test(e.message));
  assert.equal((await s2.deck.state()).runs[0].state, "requested", "nothing taken");
  void clock;
});

test("the heaviest start (100 MB private code + 20 files) stays far below Cloudflare's 50 subrequests", async () => {
  const clock = new Clock();
  const holder = {};
  let n = 0;
  const deck = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: PANEL }, fetch: (u, i) => { n++; return holder.aws.fetch(u, i); }, now: clock.now });
  holder.aws = new FakeAws({ deck, clock });
  holder.aws.github.tarball = new Uint8Array(100 * MB - 10).fill(1);
  await deck.connect(CONNECTION);
  await deck.saveRecipe({ ...RECIPE_EXAMPLE, id: "secret", repo: "https://github.com/you/secret-sim", commit: "a".repeat(40), private: true });
  let run = await deck.request("secret");
  for (let i = 0; i < INPUT_LIMITS.maxFiles; i++) run = await deck.uploadInput(run.id, `f${i}.csv`, 3, body(new Uint8Array([1, 2, 3])));
  n = 0;
  const r = await deck.approve(run.id, run.terms, holder.aws.github.token);
  assert.equal(r.state, "starting", r.error);
  assert.ok(n <= 30, `${n} subrequests for one approval`);
});
