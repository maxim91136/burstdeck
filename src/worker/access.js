// Cloudflare Access in front of the panel. The panel checks the Access token itself and stays closed
// (fail-closed) when Access is not configured: better shut than open.
import { fromB64url } from "./oidc.js";

let cache = { at: 0, team: null, keys: null };

/** Keys are kept for an hour. A token signed with a key not in the list (Cloudflare rotates them) asks again, at most once a minute. */
async function teamKeys(team, fetchFn, nowMs, kid) {
  const age = nowMs - cache.at;
  if (cache.keys && cache.team === team && age < (cache.keys.some((k) => k.kid === kid) ? 3600_000 : 60_000)) return cache.keys;
  const r = await fetchFn(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("Access keys unavailable");
  cache = { at: nowMs, team, keys: (await r.json()).keys };
  return cache.keys;
}
/** The team name alone, also when the whole team address was pasted. */
export const teamName = (v) => String(v || "").trim().toLowerCase().replace(/^https:\/\//, "").replace(/(\.cloudflareaccess\.com)?\/*$/, "");
export const resetAccessCache = () => { cache = { at: 0, team: null, keys: null }; };

/** Returns null when the request is allowed, otherwise the reason (English, shown to the person). */
export async function checkAccess(request, env, { fetch: fetchFn = fetch, now = () => new Date() } = {}) {
  if (!env.ACCESS_TEAM || !env.ACCESS_AUD) return "Panel is locked: Cloudflare Access is not configured.";
  const team = teamName(env.ACCESS_TEAM), wantAud = String(env.ACCESS_AUD).trim();
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return "No Access token.";
  const parts = token.split(".");
  if (parts.length !== 3) return "Malformed Access token.";
  let head, claims, signature;
  try {
    head = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[1])));
    signature = fromB64url(parts[2]);
  } catch { return "Malformed Access token."; }
  if (head.alg !== "RS256") return "Access token: wrong algorithm.";
  let keys;
  try { keys = await teamKeys(team, fetchFn, now().getTime(), head.kid); } catch { return "Access keys unavailable."; }
  const jwk = keys.find((k) => k.kid === head.kid);
  if (!jwk) return "Access token: unknown key.";
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return "Access token: bad signature.";
  if (claims.iss !== `https://${team}.cloudflareaccess.com`) return "Access token: wrong issuer.";
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(wantAud)) return "Access token: wrong audience.";
  if (!claims.exp || claims.exp < Math.floor(now().getTime() / 1000)) return "Access token expired.";
  return null;
}
