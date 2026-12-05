// Builds the EC2 user data from server/boot.sh. Only two placeholders are filled:
//   __MINUTES__  a validated integer
//   __SPEC__     base64 of a JSON object (base64 has no quote, dollar or backtick, so nothing can escape the string)
import { checkRecipe, normalizeRecipe } from "./recipe.js";
import { BOOT } from "./boot-template.generated.js";

export const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
export const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
export const RUN_ID = /^[a-z0-9]{8,40}$/;

const b64 = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

export const CODE_KEY = /^code\/[a-z0-9]{8,40}-[0-9a-f]{32}\.tar\.gz$/;
export const INPUTS_MANIFEST = /^inputs\/[a-z0-9]{8,40}-[0-9a-f]{32}\/\.manifest\.json$/;

export function renderUserData({ recipe, runId, bucket, region, code, inputs, template = BOOT }) {
  const problems = checkRecipe(recipe);
  if (problems.length) throw new Error(`invalid recipe: ${problems.join(" ")}`);
  if (!RUN_ID.test(runId)) throw new Error("invalid run id");
  if (!BUCKET.test(bucket)) throw new Error("invalid bucket");
  if (!REGION.test(region)) throw new Error("invalid region");
  const r = normalizeRecipe(recipe);
  if (r.private && !(code && CODE_KEY.test(code.key) && /^[0-9a-f]{64}$/.test(code.sha256))) throw new Error("private code: archive key and checksum missing");
  // Input files: only the manifest's name and its checksum; the list itself sits in the bucket (start data max 16 KB).
  if (inputs && !(INPUTS_MANIFEST.test(inputs.key) && /^[0-9a-f]{64}$/.test(inputs.sha256))) throw new Error("input files: manifest key and checksum missing");
  const spec = { runId, bucket, region, repo: r.repo, commit: r.commit, workdir: r.workdir, setup: r.setup, run: r.run, outputs: r.outputs, progressFile: r.progressFile,
    ...(r.private && { codeKey: code.key, codeSha256: code.sha256 }),
    ...(inputs && { inputsKey: inputs.key, inputsSha256: inputs.sha256 }) };
  const minutes = r.hours * 60;
  const lines = template.split("\n");
  if (!lines[1].startsWith("shutdown -h +__MINUTES__ ")) throw new Error("boot.sh: the hard limit must be the first command");
  if (template.split("__MINUTES__").length !== 3 || template.split("__SPEC__").length !== 2) throw new Error("boot.sh: unexpected placeholders");
  const out = template.replaceAll("__MINUTES__", String(minutes)).replace("__SPEC__", b64(JSON.stringify(spec)));
  // EC2 takes at most 16 KB of user data. It goes out gzip-compressed (cloud-init unpacks it, see packUserData);
  // this only stops something absurd before compression.
  if (out.length > 64 * 1024) throw new Error(`user data too large (${out.length} bytes)`);
  return out;
}
