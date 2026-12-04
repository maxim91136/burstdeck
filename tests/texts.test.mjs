// The panel's words: German and English say the same things, and the sample data only uses what the texts know.
import { test } from "node:test";
import assert from "node:assert/strict";
import { texts, LANGS, pickLang, saveLang } from "../web/i18n.js";
import { GUIDE, REGION_NAMES } from "../web/guide.js";

const shape = (v) => (typeof v === "function" ? `fn${v.length}` : Array.isArray(v) ? `array${v.length}` : v && typeof v === "object" ? `object:${Object.keys(v).sort().join(",")}` : typeof v);

test("German and English have the same keys, of the same kind", () => {
  const [de, en] = LANGS.map(texts);
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  for (const k of Object.keys(en)) assert.equal(shape(de[k]), shape(en[k]), `key ${k}`);
});

test("no text is empty or left with a placeholder", () => {
  for (const lang of LANGS) {
    for (const [k, v] of Object.entries(texts(lang))) {
      if (typeof v === "string") { assert.ok(v.trim(), `${lang}.${k} is empty`); assert.doesNotMatch(v, /undefined|TODO|\{\{/, `${lang}.${k}`); }
    }
  }
});

test("an unknown language falls back to English", () => {
  assert.equal(texts("fr"), texts("en"));
});

test("the guide has the same sections in both languages, each with a heading and text", () => {
  assert.equal(GUIDE.de.length, GUIDE.en.length);
  for (const lang of LANGS) for (const s of GUIDE[lang]) {
    assert.ok(s.h?.trim());
    assert.ok(Array.isArray(s.p) && s.p.length && s.p.every((x) => typeof x === "string" && x.trim()));
  }
});

test("region names exist for the same regions in both languages", () => {
  assert.deepEqual(Object.keys(REGION_NAMES.de).sort(), Object.keys(REGION_NAMES.en).sort());
});

test("language: a saved choice wins, otherwise the device language decides, blocked storage is fine", () => {
  const store = new Map();
  const g = globalThis;
  const keep = { localStorage: Object.getOwnPropertyDescriptor(g, "localStorage"), navigator: Object.getOwnPropertyDescriptor(g, "navigator") };
  const set = (k, v) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  try {
    set("localStorage", { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
    set("navigator", { languages: ["de-AT", "en"] });
    assert.equal(pickLang(), "de");
    set("navigator", { languages: ["fr-FR"], language: "fr-FR" });
    assert.equal(pickLang(), "en");
    saveLang("de");
    assert.equal(pickLang(), "de");
    set("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
    assert.doesNotThrow(() => saveLang("en"));
    assert.equal(pickLang(), "en");
  } finally {
    for (const [k, d] of Object.entries(keep)) d ? Object.defineProperty(g, k, d) : delete g[k];
  }
});

test("sample data: every state and region it shows has words in both languages", async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: { hash: "#preview" }, configurable: true });
  try {
    const { SAMPLE } = await import("../web/sample.js");
    for (const lang of LANGS) {
      const s = SAMPLE(new Date("2026-12-04T12:00:00Z"), lang);
      const T = texts(lang);
      assert.equal(s.configured, true);
      for (const r of s.runs) {
        assert.ok(T.states[r.state], `${lang}: no words for state ${r.state}`);
        assert.ok(r.sample, "sample runs are marked as samples");
      }
      for (const code of s.regions) assert.ok(REGION_NAMES[lang][code], `${lang}: no name for ${code}`);
    }
  } finally {
    had ? Object.defineProperty(globalThis, "location", had) : delete globalThis.location;
  }
});
