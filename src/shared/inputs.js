// Input files: data a run needs that does not belong in Git. Used by the panel and the page alike, so the
// browser can say "too large" before a single byte leaves the machine.

export const INPUT_LIMITS = {
  maxFileBytes: 100 * 1024 * 1024, // Cloudflare takes at most 100 MB per request on the free plan
  maxFiles: 20,
  maxTotalBytes: 1024 * 1024 * 1024,
  staleHours: 60, // the bucket deletes after 3 days (rounded to midnight UTC); the panel stops trusting a file earlier
  baseGiB: 4, // Ubuntu itself, the code and a little room to work
};

const NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;

/** A file name the server may write into inputs/: letters, digits, . _ -, no folder, no hidden file. */
export const validInputName = (name) => typeof name === "string" && NAME.test(name) && !name.includes("..");

/** A name that would pass, for the message that explains why the original does not. */
export function suggestInputName(name) {
  const base = String(name).split(/[\\/]/).pop().replace(/ß/g, "ss").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_").replace(/\.{2,}/g, ".").replace(/^[._]+/, "").slice(0, 100);
  return validInputName(base) ? base : "data.bin";
}

export const isPacked = (name) => /\.(zip|tar|tgz|gz|bz2|xz|zst|7z)$/i.test(name);

/**
 * Checks a planned set of files: what is already there plus what comes. Returns problems in plain words, each
 * naming the file and the limit. `files`: [{ name, bytes }]. A name that is already there replaces it.
 */
export function checkInputs(existing, incoming) {
  const p = [];
  const byName = new Map((existing || []).map((f) => [f.name, f]));
  for (const f of incoming) {
    if (!validInputName(f.name)) p.push({ name: f.name, problem: "name", suggest: suggestInputName(f.name) });
    else if (f.bytes > INPUT_LIMITS.maxFileBytes) p.push({ name: f.name, problem: "fileTooLarge", bytes: f.bytes });
    else if (f.bytes === 0) p.push({ name: f.name, problem: "empty" });
    byName.set(f.name, f);
  }
  const all = [...byName.values()];
  if (all.length > INPUT_LIMITS.maxFiles) p.push({ problem: "tooMany", count: all.length });
  const total = all.reduce((a, f) => a + f.bytes, 0);
  if (total > INPUT_LIMITS.maxTotalBytes) p.push({ problem: "totalTooLarge", bytes: total });
  return p;
}

/**
 * The smallest disk that holds Ubuntu, the code and the files, with as much room again as the files take
 * (for unpacking or a copy). Grows with the files: a 1 KB file fits on the usual 8 GB, 2 GB of files need 8 GB.
 */
export function diskNeededGiB(inputs) {
  const bytes = (inputs || []).reduce((a, f) => a + f.bytes, 0);
  return Math.ceil(INPUT_LIMITS.baseGiB + 2 * bytes / 1024 ** 3);
}

/** True when a file was put in the bucket so long ago that it may be gone by the time the server fetches it. */
export const inputStale = (f, now) => now - Date.parse(f.uploadedAt) > INPUT_LIMITS.staleHours * 3600_000;
