// What the demo shows while the visitor's browser computes: the points, the estimate and the machine's real numbers.
// The element outlives redraws of the page (app.js puts it back in its place), so the picture never starts over.
import { drawDots, rightDigits, usualError } from "./pi.js";

const SIDE = 480; // canvas pixels; the style sheet sets the size on the page
const DRAW_MS = 160; // numbers change about six times a second, readable and light

export class PiView {
  constructor({ words, seg, big, theme }) {
    Object.assign(this, { words, seg, big, theme, last: 0 });
    this.el = document.createElement("div");
    this.el.className = "pi";
    this.el.innerHTML = `<canvas class="pi-dots" width="${SIDE}" height="${SIDE}" role="img"></canvas>
      <div class="pi-side"><p class="pi-head"></p><p class="pi-value digits"></p><p class="pi-right"></p>
      <dl class="pi-facts"><dt></dt><dd></dd><dt></dt><dd></dd><dt></dt><dd></dd></dl><p class="pi-note"></p></div>`;
    this.$ = (s) => this.el.querySelector(s);
    this.ctx = this.$("canvas").getContext?.("2d") || null;
    this.label();
  }

  /** Every word in the page's current language. */
  label() {
    const T = this.words(), run = this.run;
    this.$("canvas").setAttribute("aria-label", T.piPicture);
    this.$(".pi-head").textContent = run ? T.piHead : T.piWait;
    const dt = this.el.querySelectorAll("dt");
    [T.piPoints, T.piSpeed, T.piCores].forEach((t, i) => { dt[i].textContent = t; });
    this.$(".pi-note").textContent = T.piNote;
    this.show(run);
  }

  start(run) { this.run = run; this.label(); }

  /** A worker's report: dots at once, the numbers at a readable pace. */
  report(run, dots) {
    if (this.ctx && dots) drawDots(this.ctx, SIDE, dots, this.theme());
    const now = run.now();
    if (now - this.last < DRAW_MS && !run.ended) return;
    this.last = now;
    this.show(run);
  }

  show(run) {
    const T = this.words(), dd = this.el.querySelectorAll("dd");
    const value = run?.points ? run.pi.toFixed(6) : "-.------";
    this.$(".pi-value").innerHTML = this.seg(value, { label: run?.points ? `π ≈ ${value}` : T.piWait });
    this.$(".pi-right").textContent = run?.points ? T.piRight(rightDigits(run.pi), usualError(run.points)) : " ";
    dd[0].textContent = run?.points ? this.big(run.points) : "0";
    dd[1].textContent = run?.points ? T.piPerSecond(this.big(run.perSecond)) : "0";
    dd[2].textContent = run ? String(run.cores) : "0";
  }
}
