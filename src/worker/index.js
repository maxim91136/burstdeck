// Cloudflare glue: one Durable Object holds the deck (state, signing key, decisions), the Worker routes
// requests to it and wakes it every 5 minutes for the watchdog. All logic lives in deck.js and router.js.
import { DurableObject } from "cloudflare:workers";
import { Deck } from "./deck.js";
import { handle, invoke } from "./router.js";

export class DeckObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.deck = new Deck({ storage: ctx.storage, env });
  }
  invoke(method, ...args) {
    return invoke(this.deck, method, args);
  }
}

const stub = (env) => env.DECK.get(env.DECK.idFromName("deck"));

const SECURITY_HEADERS = {
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export default {
  async fetch(request, env) {
    const res = (await handle(request, env, { deck: stub(env) })) || (await env.ASSETS.fetch(request));
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    return out;
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(stub(env).invoke("reconcile").then((r) => { if (!r.ok) console.error("reconcile", r.message, r.extra); }));
  },
};
