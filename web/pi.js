// The job the demo really computes, in the visitor's own browser: π from random points, the same method as the
// public example (burstdeck-examples/pi). A point in the square falls into the circle with probability π/4.
// Nothing leaves the browser. The workers do the counting (pi-worker.js), this file adds up and draws.

/** Small, fast random numbers (xoshiro128**), 32 bits at a time. Same seed, same points. */
export function random(seed) {
  const s = new Uint32Array(4);
  let z = seed >>> 0;
  for (let i = 0; i < 4; i++) { // SplitMix32 spreads one number over the four
    z = (z + 0x9e3779b9) >>> 0;
    let t = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    t = Math.imul(t ^ (t >>> 15), 0x735a2d97);
    s[i] = t ^ (t >>> 15);
  }
  let [a, b, c, d] = s;
  return () => { // signed 32 bits
    const m = Math.imul(b, 5), r = Math.imul((m << 7) | (m >>> 25), 9), t = b << 9;
    c ^= a; d ^= b; b ^= c; a ^= d; c ^= t; d = (d << 11) | (d >>> 21);
    return r | 0;
  };
}

/** Throws `points` points. Returns how many fell into the circle, and the first few points for the picture. */
export function throwPoints(next, points, keep = 0) {
  let inside = 0;
  const dots = new Float32Array(keep * 2);
  for (let i = 0; i < points; i++) {
    const x = next() * 2 ** -31, y = next() * 2 ** -31; // -1 to 1
    if (x * x + y * y <= 1) inside++;
    if (i < keep) { dots[2 * i] = x; dots[2 * i + 1] = y; }
  }
  return { inside, dots };
}

/** How many digits after "3." are right (the estimate cut off, not rounded). */
export function rightDigits(value, shown = 6) {
  const a = value.toFixed(10), b = Math.PI.toFixed(10);
  let n = 0;
  while (n < shown + 2 && a[n] === b[n]) n++;
  return Math.max(0, n - 2);
}

/** The usual error of such an estimate (one standard deviation): 4 · √(p(1−p)/n) with p = π/4. */
export const usualError = (points) => 4 * Math.sqrt((Math.PI / 4) * (1 - Math.PI / 4) / points);

/** One computation on `cores` workers. `onChange` hears every report, `onDone` the end. */
export class PiRun {
  constructor({ cores, seconds, makeWorker, now = () => performance.now(), seed = () => crypto.getRandomValues(new Uint32Array(1))[0], onChange = () => {}, onDone = () => {}, onError = () => {} }) {
    Object.assign(this, { cores, seconds, now, onChange, onDone, onError, points: 0, inside: 0, ended: false });
    this.began = now(); this.lasted = 0;
    this.workers = Array.from({ length: cores }, () => {
      const w = makeWorker();
      w.onmessage = (e) => this.take(e.data);
      w.onerror = () => { if (!this.ended) { this.close(); this.onError(); } };
      w.postMessage({ seed: seed(), keep: Math.ceil(160 / cores) });
      return w;
    });
  }

  get pi() { return this.points ? (4 * this.inside) / this.points : NaN; }
  get elapsed() { return this.ended ? this.lasted : (this.now() - this.began) / 1000; }
  get perSecond() { return this.points / Math.max(0.001, this.elapsed); }

  take({ points, inside, dots }) {
    if (this.ended) return;
    this.points += points; this.inside += inside;
    this.onChange(this, dots);
    if (this.elapsed >= this.seconds) this.stop();
  }

  close() { this.lasted = (this.now() - this.began) / 1000; this.ended = true; for (const w of this.workers) w.terminate(); }

  stop() { if (this.ended) return; this.close(); this.onDone(this); }

  /** The result file, with the same fields as the example's results/pi.json. */
  result() { return { pi_estimate: this.pi, points: this.points, cores: this.cores, seconds: Math.round(this.lasted * 10) / 10 }; }
}

/** Draws points into the square: inside the circle in one colour, outside in the other. */
export function drawDots(ctx, size, dots, [inside, outside]) {
  const r = size / 2, dot = Math.max(1.5, size / 200);
  for (let i = 0; i < dots.length; i += 2) {
    const x = dots[i], y = dots[i + 1];
    ctx.fillStyle = x * x + y * y <= 1 ? inside : outside;
    ctx.fillRect(r + x * r - dot / 2, r + y * r - dot / 2, dot, dot);
  }
}
