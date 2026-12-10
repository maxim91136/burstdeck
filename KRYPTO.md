# Crypto inventory

Where Burstdeck uses cryptography, and how it stands against the post-quantum deadlines (RSA and elliptic curves deprecated from 2030, disallowed from 2035: NIST IR 8547). Status: 10 December 2026, from reading the code and templates in this repository. No key values, no account IDs here.

Rule of thumb used: symmetric crypto and hashes with 256 bit (AES-256, SHA-256, HMAC-SHA-256) count as quantum-safe enough. RSA, ECDSA, Ed25519 and ECDH do not.

| Place (file or service) | Method | Purpose | Quantum-safe? | Plan until 2030 |
|---|---|---|---|---|
| `src/worker/oidc.js` (`createKey`, `mintToken`) | RSA-2048, RS256 (RSASSA-PKCS1-v1_5 + SHA-256), WebCrypto | The panel signs short-lived OIDC tokens (JWT) that AWS accepts for starting and controlling servers | No (RSA) | Depends on AWS: IAM OIDC providers only accept RSA keys for now. Watch AWS announcements; switch the signing algorithm when AWS supports a post-quantum or newer one. Tokens are short-lived, so a later switch is cheap. |
| `src/worker/oidc.js` (`kid`) | SHA-256 | Key identifier derived from the public key | Yes | none needed |
| `src/worker/oidc.js` (`jti`), `src/worker/deck.js` (random ids, archive keys) | `crypto.getRandomValues` | Random token ids, run ids, unguessable S3 key parts | Yes (randomness; 96 to 128 bit) | none needed |
| `src/worker/oidc.js` (`verifyToken`) | RS256 verify | Only used by the tests' fake AWS (STS) | No (RSA), test only | follows the signing change above |
| `src/worker/access.js` | RS256 verify of the Cloudflare Access JWT, keys fetched from the Access certs endpoint | Panel only opens for people Cloudflare Access let in; closed when Access is not configured | No (RSA, Cloudflare's choice) | Depends on Cloudflare. Nothing to change in our code except accepting the algorithm Cloudflare moves to; check at each Access change. |
| `src/worker/sigv4.js` | HMAC-SHA-256, SHA-256 (AWS Signature V4), WebCrypto | Signing AWS API calls (EC2, S3, STS, budgets) and S3 presigned download links, with temporary credentials from the OIDC login | Yes (symmetric, 256 bit) | none needed |
| `src/worker/sha256.js`, `src/worker/aws.js` (`uploadArchive`) | SHA-256, streamed | Checksum of private-code archives and input files while uploading | Yes | none needed |
| `server/boot.sh` (`sha256sum`) | SHA-256 | The server checks that private code, the input list and each input file match the checksums the panel recorded | Yes | none needed |
| `src/shared/userdata.js`, `src/shared/catalog.js` | SHA-256 values (format checks, run fingerprint) | Carries and validates checksums | Yes | none needed |
| `infra/template.mjs` (CloudFormation, `burstdeck.json`) | AWS IAM OIDC provider for the panel address; trust only for the panel's issuer and fixed audience | GitHub-free, key-free login of the panel to the user's AWS account | Depends on AWS (RSA JWT, see first row) | see first row |
| `infra/template.mjs` (S3 bucket) | SSE-S3, AES-256 at rest; bucket policy `TlsOnly` | Results, private code archives and inputs are encrypted at rest; plain HTTP is denied | Yes (AES-256) | none needed |
| `web/_headers`, `src/worker/index.js` | HTTPS via Cloudflare (TLS), HSTS (2 years), CSP `upgrade-insecure-requests` | Transport to the panel | No for today's key exchange; depends on Cloudflare | Cloudflare already rolls out hybrid post-quantum key exchange in TLS. Nothing to do on our side; keep the site behind Cloudflare. |
| Calls to AWS, GitHub (`api.github.com`, `codeload.github.com`) | HTTPS (TLS) | API access, code download | Depends on the provider | provider-side; nothing to change here |
| `src/worker/github.js` | GitHub token (fine-grained or classic) given by the person for one private-repo job | Fetch private code once | n/a (a bearer secret, not a method) | Held only as a function argument: not stored, not logged. Shown here for completeness. |
| `.github/workflows/*.yml` | Actions pinned by commit SHA (SHA-1 git object id) | Pin third-party actions to an exact commit | Not a security hash we choose; git's own id | none needed (GitHub moves git to SHA-256 on its own schedule) |
| Durable Object storage (`deck.js`, key `"key"`) | The panel's private RSA signing key, stored as JWK | Signs the tokens above | No (RSA) | Protected by Cloudflare's storage; rotates with the algorithm change above. |

## Summary

- 16 places listed.
- 5 are marked "No" (RSA token signing, its test verify, Cloudflare Access RS256, TLS key exchange, the stored RSA key) and 2 more depend on AWS or the provider. All of it hangs on AWS or Cloudflare; none can be fixed alone today, the plan is to follow them.
- Own code uses no MD5, SHA-1, DES or RC4 for security purposes. Nothing needed fixing immediately.
- No keys, secrets or tokens are kept in this repository (checked on every push by `scripts/scan.mjs`).
