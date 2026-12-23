// A small stand-in for the browser, for tests only: enough DOM to run web/app.js in Node, so the page's own
// flows are tested (and counted) without a dependency. Not a browser: no layout, no styles.
const REFLECT = ["id", "href", "src", "alt", "type", "lang", "target", "rel", "title", "placeholder", "name", "role", "poster"];
const VOID = new Set(["img", "input", "br", "meta", "link", "hr", "source"]);
const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": "\u00a0" };
const decode = (s) => s.replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (e) => ENTITIES[e]);
const kebab = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = true; this.detail = 0; Object.assign(this, init); this.defaultPrevented = false; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

class Node {
  constructor(doc) { this.ownerDocument = doc; this.parentNode = null; this.nodes = []; this.listeners = {}; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.nodes.filter((n) => n.nodeType === 1); }
  get textContent() { return this.nodes.map((n) => n.textContent).join(""); }
  set textContent(t) { this.replaceChildren(); if (t) this.append(String(t)); }
  insert(node, ref) {
    const n = node?.nodeType ? node : new Text(this.ownerDocument, String(node));
    if (n.parentNode) n.remove();
    const i = ref ? this.nodes.indexOf(ref) : this.nodes.length;
    this.nodes.splice(i, 0, n);
    n.parentNode = this;
  }
  append(...list) { for (const n of list) this.insert(n, null); }
  prepend(...list) { const ref = this.nodes[0]; for (const n of list) this.insert(n, ref); }
  before(...list) { for (const n of list) this.parentNode.insert(n, this); }
  after(...list) { const p = this.parentNode, ref = p.nodes[p.nodes.indexOf(this) + 1]; for (const n of list) p.insert(n, ref); }
  replaceChildren(...list) { for (const n of this.nodes) n.parentNode = null; this.nodes = []; this.append(...list); }
  remove() { const p = this.parentNode; if (p) { p.nodes.splice(p.nodes.indexOf(this), 1); this.parentNode = null; } }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  addEventListener(type, f) { (this.listeners[type] ||= []).push(f); }
  removeEventListener(type, f) { this.listeners[type] = (this.listeners[type] || []).filter((x) => x !== f); }
  dispatchEvent(ev) {
    ev.target ||= this;
    const path = [];
    for (let x = this; x; x = x.parentNode) path.push(x);
    path.push(globalThis.window);
    for (const x of ev.bubbles ? path : [this]) {
      ev.currentTarget = x;
      for (const f of [...(x.listeners?.[ev.type] || [])]) f.call(x, ev);
      if (ev.stopped) break;
    }
    return !ev.defaultPrevented;
  }
  * walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  querySelectorAll(sel) { const list = parseSelector(sel); return [...this.walk()].filter((e) => list.some((s) => matches(e, s, this))); }
  querySelector(sel) { const list = parseSelector(sel); for (const e of this.walk()) if (list.some((s) => matches(e, s, this))) return e; return null; }
}

class Text extends Node {
  constructor(doc, t) { super(doc); this.nodeType = 3; this.data = t; }
  get textContent() { return this.data; }
}

class Element extends Node {
  constructor(doc, tag) {
    super(doc);
    this.nodeType = 1; this.localName = tag.toLowerCase(); this.tagName = tag.toUpperCase(); this.attrs = new Map();
    this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    this.dataset = new Proxy({}, {
      get: (_, k) => this.getAttribute(kebab(k)) ?? undefined,
      set: (_, k, v) => { this.setAttribute(kebab(k), v); return true; },
      deleteProperty: (_, k) => { this.removeAttribute(kebab(k)); return true; },
    });
    this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; this.files = [];
    if (tag === "video") Object.assign(this, { paused: true, currentTime: 0, duration: 0 });
  }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  removeAttribute(n) { this.attrs.delete(n); }
  hasAttribute(n) { return this.attrs.has(n); }
  toggleAttribute(n, on) { if (on) this.setAttribute(n, ""); else this.removeAttribute(n); }
  get className() { return this.getAttribute("class") || ""; }
  set className(v) { this.setAttribute("class", v); }
  get classList() {
    const get = () => this.className.split(/\s+/).filter(Boolean), set = (l) => { this.className = [...new Set(l)].join(" "); };
    return {
      add: (...c) => set([...get(), ...c]), remove: (...c) => set(get().filter((x) => !c.includes(x))), contains: (c) => get().includes(c),
      toggle: (c, on = !get().includes(c)) => { set(on ? [...get(), c] : get().filter((x) => x !== c)); return on; },
    };
  }
  get innerHTML() { return this.markup || ""; }
  set innerHTML(h) { this.replaceChildren(); this.markup = String(h); parseHTML(this.ownerDocument, this.markup, this); }
  // Form fields: the attribute is the start value, what a test types wins.
  get value() {
    if (this.typed !== undefined) return this.typed;
    if (this.localName === "textarea") return this.textContent;
    if (this.localName === "select") return (this.querySelector("option[selected]") || this.querySelector("option"))?.value ?? "";
    return this.getAttribute("value") ?? "";
  }
  set value(v) { this.typed = String(v); }
  closest(sel) { const list = parseSelector(sel); for (let x = this; x?.nodeType === 1; x = x.parentNode) if (list.some((s) => matches(x, s, null))) return x; return null; }
  matches(sel) { return parseSelector(sel).some((s) => matches(this, s, null)); }
  click(init = {}) {
    if (this.disabled) return;
    if (this.localName === "input" && this.getAttribute("type") === "checkbox") this.checked = !this.checked;
    if (this.localName === "summary" && this.parentElement?.localName === "details") this.parentElement.open = !this.parentElement.open;
    this.dispatchEvent(new FakeEvent("click", { detail: 1, ...init }));
  }
  [Symbol.for("nodejs.util.inspect.custom")]() { return `<${this.tagName?.toLowerCase()}>`; } // a failed assertion prints the tag, not the whole tree
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  scrollIntoView() { this.ownerDocument.scrolledTo = this; }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() { /* tests call oncanplaythrough themselves */ }
}
for (const n of REFLECT) Object.defineProperty(Element.prototype, n, { get() { return this.getAttribute(n) ?? ""; }, set(v) { this.setAttribute(n, v); } });
for (const n of ["hidden", "disabled", "checked"]) Object.defineProperty(Element.prototype, n, { get() { return this.hasAttribute(n); }, set(v) { this.toggleAttribute(n, Boolean(v)); } });
Object.defineProperty(Element.prototype, "open", {
  get() { return this.hasAttribute("open"); },
  set(v) { const was = this.open; this.toggleAttribute("open", Boolean(v)); if (was !== this.open) this.dispatchEvent(new FakeEvent("toggle", { bubbles: false })); },
});

export class FakeDocument extends Node {
  constructor() {
    super(null);
    this.ownerDocument = this; this.nodeType = 9; this.hidden = false; this.title = "";
    this.documentElement = this.createElement("html"); this.append(this.documentElement);
    this.body = this.createElement("body"); this.documentElement.append(this.body); this.activeElement = this.body;
  }
  createElement(tag) { return new Element(this, tag); }
  getElementById(id) { return [...this.walk()].find((e) => e.id === id) || null; }
}

/** Selectors: comma lists, descendant, child (>), :scope and :not(), with tag, #id, .class and [attr="v"] parts. */
const cache = new Map();
function parseSelector(sel) {
  if (!cache.has(sel)) {
    cache.set(sel, sel.split(/,(?![^("]*[)"])/).map((one) => {
      const steps = []; let rel = " ";
      for (const t of one.trim().replace(/\s*>\s*/g, " > ").match(/(?:"[^"]*"|\S)+/g)) {
        if (t === ">") { rel = ">"; continue; }
        steps.push({ rel, part: parsePart(t) }); rel = " ";
      }
      return steps;
    }));
  }
  return cache.get(sel);
}
function parsePart(t) {
  const p = { attrs: [], classes: [], not: [] };
  const re = /^([a-z][\w-]*)|:scope|:not\(([^)]*)\)|#((?:\\.|[\w-])+)|\.([\w-]+)|\[([\w-]+)(?:=["']?((?:\\.|[^"'\\\]])*)["']?)?\]/gi;
  const plain = (s) => s?.replace(/\\(.)/g, "$1");
  for (const m of t.matchAll(re)) {
    if (m[0] === ":scope") p.scope = true;
    else if (m[1]) p.tag = m[1].toLowerCase();
    else if (m[2]) p.not.push(parsePart(m[2]));
    else if (m[3]) p.attrs.push(["id", plain(m[3])]);
    else if (m[4]) p.classes.push(m[4]);
    else p.attrs.push([m[5], plain(m[6])]);
  }
  return p;
}
const fits = (e, p, root) => (p.scope ? e === root : e?.nodeType === 1) && (!p.tag || e.localName === p.tag) && p.classes.every((c) => e.classList.contains(c))
  && p.attrs.every(([n, v]) => (v === undefined ? e.hasAttribute(n) : e.getAttribute(n) === v)) && !p.not.some((x) => fits(e, x, root));
function matches(e, steps, root, i = steps.length - 1) {
  if (!fits(e, steps[i].part, root)) return false;
  if (i === 0) return true;
  if (steps[i].rel === ">") return Boolean(e.parentNode) && matches(e.parentNode, steps, root, i - 1);
  for (let x = e.parentNode; x; x = x.parentNode) if (matches(x, steps, root, i - 1)) return true;
  return false;
}

export function parseHTML(doc, source, into) {
  const stack = [into];
  const re = /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  for (const m of source.matchAll(re)) {
    const top = stack.at(-1);
    if (m[1]) { while (stack.length > 1 && stack.pop().localName !== m[1].toLowerCase()); continue; }
    if (m[4]) { top.append(decode(m[4])); continue; }
    if (!m[2]) continue;
    const e = doc.createElement(m[2]);
    for (const a of m[3].matchAll(/([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) e.setAttribute(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ""));
    top.append(e);
    if (!m[3].endsWith("/") && !VOID.has(e.localName)) stack.push(e);
  }
}

/** The page of web/index.html at `url`, with the browser's globals around it. Timers run only through tick(). */
export function browser({ html, url, lang = "en", wide = false, calm = true, saved = {}, fetch }) {
  const doc = new FakeDocument();
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)[1];
  const store = new Map(Object.entries(saved));
  const u = new URL(url);
  const timers = { every: [], once: new Map(), frames: [] };
  let clock = 1000, n = 0; // a page is never at 0 when somebody touches it
  const media = (q) => ({ matches: q.includes("min-width") ? wide : q.includes("reduce") ? calm : false, handlers: [], addEventListener(_, f) { this.handlers.push(f); } });
  const queries = new Map();
  const opened = [];
  // What the page waits for outside of its own code: requests and checksums. settle() waits for both.
  let busy = 0;
  const counted = (f) => async (...a) => { busy++; try { return await f(...a); } finally { busy--; } };
  crypto.subtle.digest = counted(crypto.subtle.constructor.prototype.digest.bind(crypto.subtle));
  const win = {
    document: doc, listeners: {}, addEventListener: Node.prototype.addEventListener, scrollY: 0, scrollTo() {}, innerWidth: wide ? 1440 : 390, innerHeight: 844,
    location: { href: u.href, hostname: u.hostname, origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, reload() { this.reloaded = true; } },
    navigator: { languages: [lang], language: lang, userAgent: "test", vibrate: () => true, clipboard: { writeText: async (t) => { win.copied = t; } } },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    matchMedia: (q) => { if (!queries.has(q)) queries.set(q, media(q)); return queries.get(q); },
    open: (...a) => { opened.push(a); }, CSS: { escape: (s) => String(s).replace(/([^\w-])/g, "\\$1") },
    DOMParser: class { parseFromString(h) { const d = new FakeDocument(); parseHTML(d, h, d.body); return d; } },
    setInterval: (f, ms) => { timers.every.push([f, ms]); return ++n; },
    setTimeout: (f, ms = 0) => { timers.once.set(++n, [f, clock + ms]); return n; },
    clearTimeout: (id) => { timers.once.delete(id); },
    requestAnimationFrame: (f) => { timers.frames.push(f); return ++n; }, cancelAnimationFrame: () => { timers.frames = []; },
    fetch: counted(fetch),
  };
  win.performance = { now: () => clock };
  for (const [k, v] of Object.entries(win)) if (k !== "listeners" && k !== "addEventListener") Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  parseHTML(doc, body, doc.body);
  for (const e of [...doc.querySelectorAll("noscript"), ...doc.querySelectorAll("script")]) e.remove(); // the test loads app.js itself
  return {
    doc, win, store, opened, timers, queries,
    $: (s) => doc.querySelector(s), $$: (s) => doc.querySelectorAll(s),
    /** Until the page has asked everything it wanted to and drawn the answers. */
    settle: async () => { do for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); while (busy); },
    /** Moves the page's clock: due timeouts run, then one animation frame. */
    tick(ms) {
      clock += ms;
      for (const [id, [f, at]] of [...timers.once]) if (at <= clock) { timers.once.delete(id); f(); }
      const due = timers.frames; timers.frames = [];
      for (const f of due) f(clock);
    },
  };
}
