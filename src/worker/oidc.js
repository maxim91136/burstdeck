// The panel as an OpenID Connect identity provider for AWS.
//
// AWS trusts tokens signed with this key (set up by the CloudFormation template). The key pair is created
// inside the panel's Durable Object on first use and never leaves it; no person ever handles it.
// Tokens live 5 minutes. A start token carries the approved run, server type and region as session tags,
// and the start role only allows a launch that matches all three.
import { AUDIENCE, SUB } from "../../infra/constants.js";

const enc = new TextEncoder();
export const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (o) => b64url(enc.encode(JSON.stringify(o)));
export const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

const ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
export const TOKEN_SECONDS = 300;

export async function createKey() {
  const pair = await crypto.subtle.generateKey({ ...ALG, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"]);
  const priv = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const kid = b64url(await crypto.subtle.digest("SHA-256", enc.encode(pub.n))).slice(0, 16);
  return { kid, private: priv, public: { kty: pub.kty, n: pub.n, e: pub.e, kid, alg: "RS256", use: "sig" } };
}

export function discovery(issuer) {
  return {
    issuer,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    response_types_supported: ["id_token"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    claims_supported: ["sub", "aud", "exp", "iat", "iss", "https://aws.amazon.com/tags"],
  };
}

export const jwks = (key) => ({ keys: [key.public] });

/** kind: "start" (needs run and type) or "control". */
export async function mintToken(key, { issuer, kind, run, type, region, now }) {
  if (!SUB[kind]) throw new Error(`unknown token kind ${kind}`);
  if (kind === "start" && (!run || !type || !region)) throw new Error("a start token needs the approved run, type and region");
  const iat = Math.floor(now.getTime() / 1000);
  const payload = {
    iss: issuer, sub: SUB[kind], aud: AUDIENCE, iat, nbf: iat - 30, exp: iat + TOKEN_SECONDS,
    jti: b64url(crypto.getRandomValues(new Uint8Array(12))),
    ...(kind === "start" && { "https://aws.amazon.com/tags": { principal_tags: { run: [run], type: [type], region: [region] }, transitive_tag_keys: [] } }),
  };
  const head = b64urlJson({ alg: "RS256", typ: "JWT", kid: key.kid });
  const body = b64urlJson(payload);
  const k = await crypto.subtle.importKey("jwk", key.private, ALG, false, ["sign"]);
  const sig = await crypto.subtle.sign(ALG, k, enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

/** Verifies a token against a JWKS (used by the tests' fake STS, which plays AWS). */
export async function verifyToken(token, keys, { issuer, now }) {
  const [h, p, s] = token.split(".");
  const head = JSON.parse(new TextDecoder().decode(fromB64url(h)));
  const jwk = keys.find((k) => k.kid === head.kid);
  if (!jwk || head.alg !== "RS256") return null;
  const key = await crypto.subtle.importKey("jwk", jwk, ALG, false, ["verify"]);
  if (!(await crypto.subtle.verify(ALG, key, fromB64url(s), enc.encode(`${h}.${p}`)))) return null;
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(p)));
  const t = Math.floor(now.getTime() / 1000);
  if (claims.iss !== issuer || claims.aud !== AUDIENCE || claims.exp < t || claims.nbf > t) return null;
  return claims;
}
