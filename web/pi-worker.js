// One core of the demo's computation: throws points and reports about ten times a second, until it is ended.
import { random, throwPoints } from "./pi.js";

self.onmessage = ({ data: { seed, keep } }) => {
  const next = random(seed);
  let size = 500_000;
  const round = () => {
    const began = performance.now();
    const { inside, dots } = throwPoints(next, size, keep);
    self.postMessage({ points: size, inside, dots });
    // As many points as fit into a tenth of a second on this machine.
    const ms = Math.max(1, performance.now() - began);
    size = Math.round(Math.min(size * 2, Math.max(100_000, (size * 100) / ms)));
    setTimeout(round, 0);
  };
  round();
};
