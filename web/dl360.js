/* Dreier-Labs-360-Siegel im Fuß der Seite. Einheitlich für alle Projekte von Dreier Labs (Vorgabe: dreierlabs, audit/MARKE.md).
   Kein Tracking, keine fremde Verbindung: Das Siegelbild liegt als /dl360.svg auf dieser Seite und wird einmal täglich
   von einem GitHub-Workflow (.github/workflows/dl360.yml) mit dreierlabs.com abgeglichen. Der Link führt zur Zeile der Seite
   auf dreierlabs.com/audit. Datei unverändert übernehmen; die Adresse steht im Script-Tag (data-domain), ein eigener Ort im Fuß optional in data-ziel. */
(function () {
  "use strict";
  var d = document, s = d.currentScript, dom = (s && s.getAttribute("data-domain")) || location.hostname.replace(/^www\./, "");
  function en() { return (d.documentElement.lang || "de").slice(0, 2) === "en"; }
  function ziel() {
    var sel = s && s.getAttribute("data-ziel");  /* eigener Ort im Fuß, falls die Seite kein <footer> hat */
    if (sel && d.querySelector(sel)) return d.querySelector(sel);
    var f = d.querySelector("footer");
    if (f) return f;
    var a = d.querySelector('a[href*="dreierlabs.com/datenschutz"],a[href*="dreierlabs.com/impressum"]');
    return a ? a.parentElement : null;
  }
  function text(a) {
    var e = en();
    a.href = "https://dreierlabs.com/" + (e ? "en/" : "") + "audit/#dl360-" + dom;
    a.lastChild.textContent = e ? "Dreier Labs 360 Seal ↗" : "Dreier-Labs-360-Siegel ↗";
    a.title = e ? "Dreier Labs 360 Seal: current result on dreierlabs.com" : "Dreier-Labs-360-Siegel: aktueller Stand auf dreierlabs.com";
  }
  function bau() {
    var vorh = d.getElementById("dl360-marke");
    if (vorh) { text(vorh); return; }
    var z = ziel(); if (!z) return;
    var box = d.createElement("div"), a = d.createElement("a"), i = d.createElement("img"), t = d.createElement("span");
    box.style.cssText = "display:block;margin:12px 0 0";
    a.id = "dl360-marke"; a.rel = "noopener";
    a.style.cssText = "display:inline-flex;align-items:center;gap:10px;min-height:44px;color:inherit;text-decoration:underline;text-underline-offset:3px";
    i.src = "/dl360.svg"; i.width = 44; i.height = 44; i.alt = ""; i.decoding = "async"; i.style.cssText = "width:44px;height:44px;flex:none";
    a.appendChild(i); a.appendChild(t); box.appendChild(a); z.appendChild(box); text(a);
  }
  var wartet = false;
  function spaeter() { if (wartet) return; wartet = true; (window.requestAnimationFrame || setTimeout)(function () { wartet = false; bau(); }); }
  bau();
  /* Manche Seiten bauen den Fuß per Skript neu (Sprachwechsel): dann wieder anhängen und die Sprache nachziehen. */
  new MutationObserver(spaeter).observe(d.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["lang"] });
})();
