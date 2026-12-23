// Cloudflare glue: one Durable Object holds the deck (state, signing key, decisions), the Worker routes
// requests to it. The watchdog runs on the Durable Object's own alarm: every 5 minutes while a run is
// waiting or active, every 6 hours otherwise (a sweep for stray servers). No cron trigger needed.
// All logic lives in deck.js and router.js.
import { DurableObject } from "cloudflare:workers";
import { Deck } from "./deck.js";
import { handle, invoke } from "./router.js";

export class DeckObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.deck = new Deck({ storage: ctx.storage, env });
  }
  async invoke(method, ...args) {
    const r = await invoke(this.deck, method, args);
    if (method !== "discovery" && method !== "jwks") await this.arm(false);
    return r;
  }
  async alarm() {
    const r = await invoke(this.deck, "reconcile", []);
    if (!r.ok) console.error("reconcile", r.message, r.extra);
    else if (r.value?.problems) console.error("reconcile", JSON.stringify(r.value.problems));
    await this.arm(true);
  }
  async arm(fromAlarm) {
    const w = await this.deck.watch();
    if (!w) return;
    const want = Date.now() + (w === "soon" ? SOON_MS : IDLE_MS);
    const current = await this.ctx.storage.getAlarm();
    if (fromAlarm || current == null || current > want) await this.ctx.storage.setAlarm(want);
  }
}

const SOON_MS = 5 * 60_000;
const IDLE_MS = 6 * 3600_000;

const stub = (env) => env.DECK.get(env.DECK.idFromName("deck"));

// The same security headers as web/_headers, for everything the Worker answers itself (/api, /.well-known).
export const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests",
  "cross-origin-opener-policy": "same-origin",
};

export default {
  async fetch(request, env) {
    const res = (await handle(request, env, { deck: stub(env) })) || (await env.ASSETS.fetch(request));
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    return out;
  },
};
