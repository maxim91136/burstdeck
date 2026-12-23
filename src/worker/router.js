// HTTP routes of the panel. Kept apart from the Cloudflare glue (index.js) so the tests can run it in Node.
//
// Public:  /.well-known/openid-configuration and /.well-known/jwks.json (AWS must read them without login)
//          /api/health (says which setting is missing or malformed, nothing else)
// Private: everything else under /api, behind Cloudflare Access, checked here again (fail-closed).
// Writes need the header x-burstdeck: 1 and, if the browser sends one, an Origin equal to the panel.
import { checkAccess, teamName } from "./access.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
export const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });

const FORM = {
  PANEL_URL: (v) => /^https:\/\/[a-z0-9.-]+\/*$/.test(v),
  ACCESS_TEAM: (v) => /^[a-z0-9-]+$/.test(teamName(v)),
  ACCESS_AUD: (v) => /^[0-9a-f]{64}$/.test(v),
};

const ROUTES = [
  ["GET", /^\/api\/state$/, "state", () => []],
  ["POST", /^\/api\/connect$/, "connect", (b) => [b.connection]],
  ["POST", /^\/api\/recipes$/, "saveRecipe", (b) => [b]],
  ["POST", /^\/api\/recipes\/([a-z0-9-]+)\/delete$/, "deleteRecipe", (b, m) => [m[1]]],
  ["POST", /^\/api\/runs\/clear$/, "clearRuns", () => []],
  ["POST", /^\/api\/runs\/([a-z0-9]+)\/remove$/, "removeRun", (b, m) => [m[1]]],
  ["POST", /^\/api\/runs$/, "request", (b) => [b.recipeId, typeof b.market === "string" ? b.market : undefined]],
  ["POST", /^\/api\/runs\/([a-z0-9]+)\/approve$/, "approve", (b, m) => [m[1], b.terms, typeof b.githubToken === "string" ? b.githubToken : undefined]],
  ["POST", /^\/api\/runs\/([a-z0-9]+)\/reject$/, "reject", (b, m) => [m[1]]],
  ["POST", /^\/api\/runs\/([a-z0-9]+)\/requote$/, "requote", (b, m) => [m[1], typeof b.region === "string" ? b.region : undefined, typeof b.market === "string" ? b.market : undefined]],
  ["POST", /^\/api\/runs\/([a-z0-9]+)\/stop$/, "stop", (b, m) => [m[1]]],
  ["POST", /^\/api\/check$/, "setupCheck", () => []],
  ["POST", /^\/api\/board$/, "priceBoard", () => []],
  ["POST", /^\/api\/spend$/, "spend", (b) => [{ force: b.force === true }]],
  ["POST", /^\/api\/budget$/, "budget", () => []],
  ["POST", /^\/api\/budget\/create$/, "budgetCreate", (b) => [{ usd: b.usd, email: b.email }]],
  ["POST", /^\/api\/budget\/change$/, "budgetChange", (b) => [{ usd: b.usd, email: b.email, confirmRaise: b.confirmRaise === true }]],
  ["POST", /^\/api\/inspect$/, "inspect", (b) => [b.repo, { private: b.private === true, token: typeof b.githubToken === "string" ? b.githubToken : undefined }]],
  ["POST", /^\/api\/runs\/([a-z0-9]+)\/live$/, "live", (b, m) => [m[1]]],
  ["POST", /^\/api\/runs\/([a-z0-9]+)\/result$/, "resultLink", (b, m) => [m[1], b.file]],
];

/** deck: { invoke(method, ...args) -> {ok, value} | {ok:false, status, message, extra} } */
/**
 * Addresses the panel may be used from: PANEL_URL (also the OIDC issuer AWS trusts, so it never changes
 * without a step in AWS) plus any in PANEL_ORIGINS, comma-separated, e.g. a custom domain behind the same
 * Cloudflare Access. Only plain https origins count; anything else is ignored.
 */
export function panelOrigins(env) {
  return [env.PANEL_URL, ...String(env.PANEL_ORIGINS || "").split(",")]
    .map((o) => String(o || "").trim().replace(/\/+$/, ""))
    .filter((o) => /^https:\/\/[a-z0-9.-]+$/.test(o));
}

export async function handle(request, env, { deck, access = checkAccess, accessOpts } = {}) {
  const url = new URL(request.url);
  const p = url.pathname;

  if (request.method === "GET" && p === "/.well-known/openid-configuration") return answer(await deck.invoke("discovery"), { "cache-control": "public, max-age=300" });
  if (request.method === "GET" && p === "/.well-known/jwks.json") return answer(await deck.invoke("jwks"), { "cache-control": "public, max-age=300" });
  if (request.method === "GET" && p === "/api/health") {
    const missing = ["PANEL_URL", "ACCESS_TEAM", "ACCESS_AUD"].filter((k) => !env[k]);
    // Filled in, but not in the form it has to have (names only, never the values).
    const wrong = Object.entries(FORM).filter(([k, ok]) => env[k] && !ok(String(env[k]).trim())).map(([k]) => k);
    return json({ ok: !missing.length && !wrong.length, missing, ...(wrong.length && { wrong }) });
  }
  if (!p.startsWith("/api/")) return null; // static files

  const denied = await access(request, env, accessOpts);
  if (denied) return json({ error: denied }, 403);

  if (request.method !== "GET") {
    if (request.headers.get("x-burstdeck") !== "1") return json({ error: "Missing panel header." }, 403);
    const origin = request.headers.get("origin");
    if (origin && env.PANEL_URL && !panelOrigins(env).includes(origin)) return json({ error: "Wrong origin." }, 403);
    // Input files: the raw bytes of one file, streamed through to the bucket; the name in the path.
    const up = p.match(/^\/api\/runs\/([a-z0-9]+)\/inputs\/([A-Za-z0-9._%-]+)$/);
    let upName = "";
    try { upName = up ? decodeURIComponent(up[2]) : ""; } catch { return json({ error: "Invalid file name." }, 400); }
    if (up && request.method === "PUT") {
      if ((request.headers.get("content-type") || "").split(";")[0] !== "application/octet-stream") return json({ error: "Send the file as application/octet-stream." }, 415);
      const bytes = Number(request.headers.get("content-length"));
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || !request.body) return json({ error: "The file size is missing." }, 411);
      return answer(await deck.invoke("uploadInput", up[1], upName, bytes, request.body));
    }
    if (up && request.method === "DELETE") return answer(await deck.invoke("removeInput", up[1], upName));
    if ((request.headers.get("content-type") || "").split(";")[0] !== "application/json") return json({ error: "Send JSON." }, 415);
  }

  for (const [method, re, name, args] of ROUTES) {
    const m = p.match(re);
    if (!m || method !== request.method) continue;
    let body = {};
    if (method === "POST") {
      const text = await request.text();
      if (text.length > 64_000) return json({ error: "Request too large." }, 413);
      try { body = text ? JSON.parse(text) : {}; } catch { return json({ error: "Invalid JSON." }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid JSON." }, 400);
    }
    return answer(await deck.invoke(name, ...args(body, m)));
  }
  return json({ error: "Not found." }, 404);
}

function answer(r, headers = {}) {
  if (r.ok) return json(r.value, 200, headers);
  return json({ error: r.message, ...r.extra }, r.status || 500);
}

/** Wraps a Deck so every call returns a plain result (errors do not survive Durable Object RPC intact). */
export const ALLOWED = new Set(["discovery", "jwks", ...ROUTES.map((r) => r[2]), "reconcile", "uploadInput", "removeInput"]);
export async function invoke(deckInstance, method, args) {
  if (!ALLOWED.has(method)) return { ok: false, status: 404, message: "Unknown action." };
  try {
    return { ok: true, value: await deckInstance[method](...args) };
  } catch (e) {
    if (e.status) return { ok: false, status: e.status, message: e.message, extra: e.extra || {} };
    console.error(method, e);
    return { ok: false, status: 502, message: "Something went wrong talking to AWS. Nothing new was started.", extra: { detail: String(e.message || e).slice(0, 300) } };
  }
}
