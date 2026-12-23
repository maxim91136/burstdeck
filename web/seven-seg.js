// Seven-segment digits, drawn as SVG.
import { esc } from "./logic.js";

const SEGS = { 0: "abcdef", 1: "bc", 2: "abged", 3: "abgcd", 4: "fgbc", 5: "afgcd", 6: "afgedc", 7: "abc", 8: "abcdefg", 9: "abcdfg", "-": "g", " ": "" };
const SW = 3.6, G = 0.7;
const H = (x1, x2, y) => `${x1},${y} ${x1 + SW / 2},${y - SW / 2} ${x2 - SW / 2},${y - SW / 2} ${x2},${y} ${x2 - SW / 2},${y + SW / 2} ${x1 + SW / 2},${y + SW / 2}`;
const V = (x, y1, y2) => `${x},${y1} ${x + SW / 2},${y1 + SW / 2} ${x + SW / 2},${y2 - SW / 2} ${x},${y2} ${x - SW / 2},${y2 - SW / 2} ${x - SW / 2},${y1 + SW / 2}`;
const SHAPE = {
  a: H(2 + G, 18 - G, 2), g: H(2 + G, 18 - G, 18), d: H(2 + G, 18 - G, 34),
  f: V(2, 2 + G, 18 - G), b: V(18, 2 + G, 18 - G), e: V(2, 18 + G, 34 - G), c: V(18, 18 + G, 34 - G),
};
/** "8.04" -> an SVG of lit and unlit segments. `cells` pads with dark digits on the left, like a real display. */
export function sevenSeg(text, { cells = 0, label = "" } = {}) {
  const chars = [];
  for (const ch of String(text)) {
    if (ch === "." && chars.length) chars[chars.length - 1].dot = true;
    else chars.push({ ch, dot: false });
  }
  while (chars.length < cells) chars.unshift({ ch: " ", dot: false });
  const W = chars.length * 24;
  const body = chars.map(({ ch, dot }, i) => {
    const on = SEGS[ch] ?? "";
    const segs = Object.entries(SHAPE).map(([k, p]) => `<polygon class="${on.includes(k) ? "on" : "off"}" points="${p}"/>`).join("");
    return `<g transform="translate(${i * 24 + 2} 1) skewX(-6)">${segs}<circle class="${dot ? "on" : "off"}" cx="21.5" cy="34" r="2"/></g>`;
  }).join("");
  return `<svg class="seg" viewBox="0 0 ${W + 4} 38" role="img" aria-label="${esc(label || text)}">${body}</svg>`;
}
