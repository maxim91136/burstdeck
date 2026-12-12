/* global ReadableStream */
// Private code: the token is used once and never kept, the archive of exactly the approved commit lands in the
// bucket under an unguessable name, and the server gets only that name and the checksum.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Deck } from "../src/worker/deck.js";
import { Sha256 } from "../src/worker/sha256.js";
import { uploadArchive } from "../src/worker/aws.js";
import { inspectPrivate, fetchArchive, validToken } from "../src/worker/github.js";
import { RepoError } from "../src/worker/repo.js";
import { checkRecipe, githubRepo, RECIPE_EXAMPLE } from "../src/shared/recipe.js";
import { renderUserData } from "../src/shared/userdata.js";
import { FakeAws, Clock, MemoryStorage, CONNECTION, PANEL } from "./helpers/fake-aws.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const stream = (bytes, chunk = 3) => new ReadableStream({
  start(c) { for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.slice(i, i + chunk)); c.close(); },
});

test("SHA-256 in pieces matches the standard vectors and Node's own hash", () => {
  assert.equal(new Sha256().hex(), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(new Sha256().update(new TextEncoder().encode("abc")).hex(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const big = new Uint8Array(1_000_000).fill(0x61);
  assert.equal(new Sha256().update(big).hex(), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  for (const len of [55, 56, 63, 64, 65, 127, 128, 1000]) {
    const b = Uint8Array.from({ length: len }, (_, i) => (i * 7) & 255);
    const h = new Sha256();
    for (let i = 0; i < b.length; i += 13) h.update(b.slice(i, i + 13));
    assert.equal(h.hex(), sha(b), `length ${len}`);
  }
});

test("recipes: private only for github.com, never with a token inside", () => {
  assert.deepEqual(githubRepo("https://github.com/you/secret-sim"), { owner: "you", name: "secret-sim" });
  assert.equal(githubRepo("https://gitlab.com/you/x"), null);
  assert.deepEqual(checkRecipe({ ...RECIPE_EXAMPLE, repo: "https://github.com/you/x", private: true }), []);
  assert.match(checkRecipe({ ...RECIPE_EXAMPLE, repo: "https://gitlab.com/you/x", private: true }).join(), /github\.com only/);
  assert.match(checkRecipe({ ...RECIPE_EXAMPLE, private: "yes" }).join(), /private: true or false/);
  assert.match(checkRecipe({ ...RECIPE_EXAMPLE, token: "x" }).join(), /Unknown field "token"/);
});

function s3Fake() {
  const holder = {};
  const aws = new FakeAws({ deck: { jwks: async () => ({ keys: [] }) }, clock: new Clock() });
  holder.aws = aws;
  aws.policiesOf = () => [{ Statement: [{ Effect: "Allow", Action: "*", Resource: "*" }] }];
  aws.session = () => ({ role: "start", ctx: {} });
  const ctx = { fetch: (u, i) => aws.fetch(u, i), now: () => new Date("2026-12-05T12:00:00Z") };
  const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "x", sessionToken: "t" };
  return { aws, ctx, creds };
}

test("upload: a small archive is one PUT, a large one goes in parts; the checksum covers every byte", async () => {
  const { aws, ctx, creds } = s3Fake();
  const small = Uint8Array.from({ length: 40 }, (_, i) => i);
  aws.calls.length = 0;
  const r2 = await uploadArchive(ctx, creds, "eu-north-1", "bd-results", "code/run1-b.tar.gz", stream(small), { maxBytes: 1000, hash: new Sha256(), partBytes: 64 });
  assert.deepEqual(aws.calls, ["s3:PUT"], "one PUT when it fits into one part");
  assert.deepEqual([...aws.s3.get("bd-results/code/run1-b.tar.gz")], [...small]);
  assert.equal(r2.sha256, sha(small));

  aws.calls.length = 0;
  const big = Uint8Array.from({ length: 100 }, (_, i) => (i * 31) & 255);
  const r3 = await uploadArchive(ctx, creds, "eu-north-1", "bd-results", "code/run1-c.tar.gz", stream(big, 7), { maxBytes: 1000, hash: new Sha256(), partBytes: 32 });
  assert.deepEqual(aws.calls, ["s3:POST:start", "s3:PUT:part", "s3:PUT:part", "s3:PUT:part", "s3:PUT:part", "s3:POST:complete"]);
  assert.deepEqual([...aws.s3.get("bd-results/code/run1-c.tar.gz")], [...big]);
  assert.equal(r3.sha256, sha(big));
  assert.equal(r3.bytes, 100);
});

test("upload: too large or a failing part aborts the upload and leaves no object", async () => {
  const { aws, ctx, creds } = s3Fake();
  const big = new Uint8Array(100);
  await assert.rejects(uploadArchive(ctx, creds, "eu-north-1", "bd-results", "code/x-1.tar.gz", stream(big, 10), { maxBytes: 50, hash: new Sha256(), partBytes: 32 }), (e) => e.code === "TooLarge");
  assert.ok(aws.calls.includes("s3:DELETE:abort"), "the started upload is aborted");
  assert.equal(aws.s3.has("bd-results/code/x-1.tar.gz"), false);
  aws.calls.length = 0;
  aws.failPart = 2;
  await assert.rejects(uploadArchive(ctx, creds, "eu-north-1", "bd-results", "code/x-2.tar.gz", stream(big, 10), { maxBytes: 1000, hash: new Sha256(), partBytes: 32 }));
  assert.ok(aws.calls.includes("s3:DELETE:abort"));
  assert.equal(aws.s3.has("bd-results/code/x-2.tar.gz"), false);
  assert.equal(aws.uploads.size, 0);
});

test("GitHub: the token goes only to api.github.com; the download runs without it; errors never show it", async () => {
  const aws = new FakeAws({ deck: {}, clock: new Clock() });
  const f = (u, i) => aws.fetch(u, i);
  const T = aws.github.token;
  assert.equal(validToken(T), true);
  assert.equal(validToken("hunter2"), false);
  const info = await inspectPrivate(f, "https://github.com/you/secret-sim", T);
  assert.equal(info.commit, "a".repeat(40));
  assert.equal(info.private, true);
  assert.equal(info.run, "python3 run.py");
  assert.match(info.setup, /requirements\.txt/);

  const body = await fetchArchive(f, "https://github.com/you/secret-sim", "a".repeat(40), T);
  assert.deepEqual([...new Uint8Array(await new Response(body).arrayBuffer())], [...aws.github.tarball]);
  const load = aws.githubSeen.find((x) => x.host === "codeload.github.com");
  assert.equal(load.auth, null, "no token to the download host");
  assert.ok(aws.githubSeen.filter((x) => x.host === "api.github.com").every((x) => x.auth === `Bearer ${T}`));

  const wrong = "github_pat_" + "WRONG".repeat(5); // built, so the secret scan does not take it for a real token
  await assert.rejects(inspectPrivate(f, "https://github.com/you/secret-sim", wrong), (e) => e instanceof RepoError && /rejected the token/.test(e.message) && !e.message.includes(wrong));
  await assert.rejects(fetchArchive(f, "https://github.com/you/secret-sim", "main", T), /full commit hash/);
  aws.github.redirect = "https://evil.example/steal";
  await assert.rejects(fetchArchive(f, "https://github.com/you/secret-sim", "a".repeat(40), T), /unexpected address/);
  assert.ok(!aws.githubSeen.some((x) => x.host === "evil.example"));
});

test("user data: a private job carries only the archive name and checksum, and refuses to start without them", () => {
  const recipe = { ...RECIPE_EXAMPLE, repo: "https://github.com/you/secret-sim", private: true };
  const code = { key: `code/run0001abc-${"0".repeat(32)}.tar.gz`, sha256: "f".repeat(64) };
  const ud = renderUserData({ recipe, runId: "run0001abc", bucket: "bd-results", region: "eu-north-1", code });
  const spec = JSON.parse(Buffer.from(ud.match(/SPEC_B64="([A-Za-z0-9+/=]+)"/)[1], "base64").toString());
  assert.equal(spec.codeKey, code.key);
  assert.equal(spec.codeSha256, code.sha256);
  assert.throws(() => renderUserData({ recipe, runId: "run0001abc", bucket: "bd-results", region: "eu-north-1" }), /archive key and checksum/);
  assert.throws(() => renderUserData({ recipe, runId: "run0001abc", bucket: "bd-results", region: "eu-north-1", code: { ...code, key: "code/../runs/x.tar.gz" } }), /archive key/);
  const pub = JSON.parse(Buffer.from(renderUserData({ recipe: RECIPE_EXAMPLE, runId: "run0001abc", bucket: "bd-results", region: "eu-north-1" }).match(/SPEC_B64="([^"]+)"/)[1], "base64").toString());
  assert.equal(pub.codeKey, undefined);
});

async function privateDeck() {
  const clock = new Clock();
  const storage = new MemoryStorage();
  const holder = {};
  const deck = new Deck({ storage, env: { PANEL_URL: PANEL }, fetch: (u, i) => holder.aws.fetch(u, i), now: clock.now });
  holder.aws = new FakeAws({ deck, clock });
  await deck.connect(CONNECTION);
  await deck.saveRecipe({ ...RECIPE_EXAMPLE, id: "secret", repo: "https://github.com/you/secret-sim", commit: "a".repeat(40), private: true });
  return { deck, aws: holder.aws, storage };
}

test("approval of a private job: without a token nothing is taken; with it the code is in the bucket and the token nowhere", async () => {
  const { deck, aws, storage } = await privateDeck();
  const T = aws.github.token;
  const run = await deck.request("secret");
  await assert.rejects(deck.approve(run.id, run.terms), (e) => e.status === 400 && e.extra?.needsToken === true);
  assert.equal((await deck.state()).runs[0].state, "requested", "still waiting, nothing taken");

  const launched = await deck.approve(run.id, run.terms, T);
  assert.equal(launched.state, "starting", launched.error);
  assert.match(launched.code.key, new RegExp(`^code/${run.id}-[0-9a-f]{32}\\.tar\\.gz$`));
  assert.equal(launched.code.sha256, sha(aws.github.tarball));
  assert.deepEqual([...aws.s3.get(`bd-results/${launched.code.key}`)], [...aws.github.tarball]);
  const inst = [...aws.instances.values()][0];
  const spec = JSON.parse(Buffer.from(inst.userData.match(/SPEC_B64="([A-Za-z0-9+/=]+)"/)[1], "base64").toString());
  assert.equal(spec.codeKey, launched.code.key);
  assert.equal(spec.codeSha256, launched.code.sha256);
  assert.ok(!inst.userData.includes(T) && !JSON.stringify(spec).includes("github_pat"), "no token in the server's start data");
  assert.ok(!JSON.stringify([...storage.map.entries()]).includes(T), "no token in the panel's storage");
  assert.ok(!JSON.stringify(await deck.state()).includes(T), "no token in what the page sees");
});

test("approval of a private job on an old stack: a clear message to update, no server", async () => {
  const { deck, aws } = await privateDeck();
  const policiesOf = aws.policiesOf.bind(aws);
  aws.policiesOf = (s) => policiesOf(s).map((p) => ({ ...p, Statement: p.Statement.filter((st) => st.Sid !== "PutCodeOfThisRunOnly") }));
  const run = await deck.request("secret");
  const r = await deck.approve(run.id, run.terms, aws.github.token);
  assert.equal(r.state, "launch_failed");
  assert.match(r.error, /older than private code: update it in CloudFormation/);
  assert.equal(aws.instances.size, 0);
});

test("inspect a private repository through the panel", async () => {
  const { deck, aws } = await privateDeck();
  const info = await deck.inspect("https://github.com/you/secret-sim", { private: true, token: aws.github.token });
  assert.equal(info.commit, "a".repeat(40));
  await assert.rejects(deck.inspect("https://github.com/you/secret-sim", { private: true, token: "nope" }), (e) => e.status === 400 && /GitHub token/.test(e.message));
});

test("setup check: says when the stack is older than private code", async () => {
  const { deck, aws } = await privateDeck();
  let c = await deck.setupCheck();
  assert.equal(c.checks.find((x) => x.id === "private-code").ok, true, JSON.stringify(c.checks));
  const policiesOf = aws.policiesOf.bind(aws);
  aws.policiesOf = (s) => policiesOf(s).map((p) => ({ ...p, Statement: p.Statement.filter((st) => st.Sid !== "PutCodeOfThisRunOnly") }));
  c = await deck.setupCheck();
  assert.match(c.checks.find((x) => x.id === "private-code").detail, /Only needed for private repositories/);
});

test("setup check: says when the stack is older than input files", async () => {
  const { deck, aws } = await privateDeck();
  let c = await deck.setupCheck();
  assert.equal(c.checks.find((x) => x.id === "input-files").ok, true, JSON.stringify(c.checks));
  assert.equal(aws.uploads.size, 0, "the probe uploads were aborted");
  assert.ok(![...aws.s3.keys()].some((k) => /\/(inputs|code)\/check/.test(k)), "the check left nothing in the bucket");
  const policiesOf = aws.policiesOf.bind(aws);
  aws.policiesOf = (s) => policiesOf(s).map((p) => ({ ...p, Statement: p.Statement.filter((st) => st.Sid !== "InputsOfThisRunOnly") }));
  c = await deck.setupCheck();
  assert.match(c.checks.find((x) => x.id === "input-files").detail, /Only needed for input files/);
});

test("upload: one chunk larger than several parts is split correctly", async () => {
  const { aws, ctx, creds } = s3Fake();
  const big = Uint8Array.from({ length: 100 }, (_, i) => (i * 13) & 255);
  const r = await uploadArchive(ctx, creds, "eu-north-1", "bd-results", "code/run1-d.tar.gz", stream(big, 100), { maxBytes: 1000, hash: new Sha256(), partBytes: 32 });
  assert.deepEqual([...aws.s3.get("bd-results/code/run1-d.tar.gz")], [...big]);
  assert.equal(r.sha256, sha(big));
  const exact = new Uint8Array(64).fill(5); // exactly two parts, nothing after
  aws.calls.length = 0;
  await uploadArchive(ctx, creds, "eu-north-1", "bd-results", "code/run1-e.tar.gz", stream(exact, 64), { maxBytes: 1000, hash: new Sha256(), partBytes: 32 });
  assert.deepEqual([...aws.s3.get("bd-results/code/run1-e.tar.gz")], [...exact]);
});
