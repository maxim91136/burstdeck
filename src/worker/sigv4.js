// AWS Signature Version 4 with Web Crypto only (runs in Cloudflare Workers and Node 20+).
// Verified against the examples in the AWS documentation (tests/sigv4.test.mjs).
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(data) {
  return hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
}
async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? enc.encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

// RFC 3986: encode everything except unreserved characters.
export const uriEncode = (s, keepSlash = false) => {
  const e = encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return keepSlash ? e.replace(/%2F/g, "/") : e;
};

export async function signingKey(secret, date, region, service) {
  const kDate = await hmac("AWS4" + secret, date);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

/**
 * Signs a request. Returns the headers to send (including authorization).
 * { method, url, headers, body, region, service, credentials: {accessKeyId, secretAccessKey, sessionToken?}, now: Date }
 */
export async function sign({ method, url, headers = {}, body = "", region, service, credentials, now = new Date(), unsignedPayload = false }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = unsignedPayload ? "UNSIGNED-PAYLOAD" : await sha256Hex(body);
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")])) };
  h.host = u.host;
  h["x-amz-date"] = amzDate;
  if (service === "s3") h["x-amz-content-sha256"] = payloadHash;
  if (credentials.sessionToken) h["x-amz-security-token"] = credentials.sessionToken;
  const names = Object.keys(h).sort();
  const canonicalHeaders = names.map((n) => `${n}:${h[n]}\n`).join("");
  const signedHeaders = names.join(";");
  const query = [...u.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join("&");
  const path = service === "s3" ? u.pathname : u.pathname.split("/").map((p) => uriEncode(decodeURIComponent(p))).join("/");
  const canonicalRequest = [method, path || "/", query, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const signature = hex(await hmac(await signingKey(credentials.secretAccessKey, date, region, service), stringToSign));
  h.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  delete h.host; // fetch sets it
  return { headers: h, canonicalRequest, stringToSign, signature };
}

/**
 * A presigned GET URL (query-string authentication): lets a browser download one object for `expires`
 * seconds without any key. Verified against the example in the S3 documentation (tests/sigv4.test.mjs).
 */
export async function presignGet({ url, region, service = "s3", credentials, now = new Date(), expires = 300 }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${region}/${service}/aws4_request`;
  const q = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${credentials.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": "host",
    ...(credentials.sessionToken && { "X-Amz-Security-Token": credentials.sessionToken }),
  };
  const query = Object.entries(q).map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonicalRequest = ["GET", u.pathname, query, `host:${u.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const signature = hex(await hmac(await signingKey(credentials.secretAccessKey, date, region, service), stringToSign));
  return `${u.origin}${u.pathname}?${query}&X-Amz-Signature=${signature}`;
}
