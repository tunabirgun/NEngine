/**
 * NEngine Ways of Laying Stone
 *
 * Each way is a function of a point on the ground, in metres measured along the surface. It fills `at` with the stone
 * under the point: its number `i`, `j`, the distance `e` to its edge, its middle `x`, `z` and its full area `a`.
 */

import { hash2 } from '../../core/math.js';
import { clamp01, noise, step } from './raster.js';

const { floor, abs, min, max, hypot, sin, cos, sqrt, round, PI } = Math;

export const at = { i: 0, j: 0, e: 0, x: 0, z: 0, a: 0 };
/** Distance to the edge of a block with rounded corners. */
const corner = (dx, dy, r) => (dx < r && dy < r ? r - hypot(r - dx, r - dy) : min(dx, dy));
/** Turns a way of laying by `angle` about (ox, oz). */
function turned(angle, ox, oz, lay) {
  const c = cos(angle);
  const s = sin(angle);
  return (x, z) => {
    const a = x - ox;
    const b = z - oz;
    lay(a * c + b * s, b * c - a * s);
    const { x: p, z: q } = at;
    at.x = p * c - q * s + ox;
    at.z = p * s + q * c + oz;
    return at;
  };
}

/**
 * Rows of blocks along local x. `l`, `w`: length and width; `vary`: how much lengths differ, 0 to 0.6; `rowVary`: the same
 * for the rows; `bond`: shift from row to row; `sway`: metres by which rows wander.
 */
function rows({ l = 0.17, w = 0.09, vary = 0.3, rowVary = 0.1, bond = 0.5, sway = 0, angle = 0, ox = 0, oz = 0, corner: r = 0.012, seed = 1 } = {}) {
  const edge = (j) => (j + rowVary * (hash2(j, 1, seed) - 0.5)) * w;
  return turned(angle, ox, oz, (p, q0) => {
    const q = q0 + (sway ? sway * 2 * (noise(p * 0.8, q0 * 0.6, seed + 3) - 0.5) : 0);
    let j = floor(q / w);
    if (q < edge(j)) j--;
    else if (q >= edge(j + 1)) j++;
    const shift = (j * bond + vary * hash2(j, 2, seed)) * l;
    const cut = (i) => (i + vary * (hash2(i, j, seed + 5) - 0.5)) * l + shift;
    let i = floor((p - shift) / l);
    if (p < cut(i)) i--;
    else if (p >= cut(i + 1)) i++;
    const [x0, x1, y0, y1] = [cut(i), cut(i + 1), edge(j), edge(j + 1)];
    at.i = i;
    at.j = j;
    at.e = corner(min(p - x0, x1 - p), min(q - y0, y1 - q), r);
    at.x = (x0 + x1) / 2;
    at.z = (y0 + y1) / 2 - (q - q0);
    at.a = (x1 - x0) * (y1 - y0);
  });
}

/** Small setts in segments of a circle, lane beside lane; at the flanks of an arc there is less room, so the smaller setts lie there. `s`: size of a sett; `lane`: width of a lane; `rise`: height of the arc. */
function arcs({ s = 0.1, lane = 1.2, rise = 0.24, vary = 0.22, angle = 0, ox = 0, oz = 0, corner: r = 0.016, seed = 1 } = {}) {
  const n = round((lane * 1.12) / s);
  return turned(angle, ox, oz, (p, q) => {
    const k = floor(p / lane);
    const t = (p / lane - k) * 2 - 1;
    const slope = (-4 * rise * t) / lane;
    const g = sqrt(1 + slope * slope);
    const y = q + rise * (1 - t * t);
    const j = floor(y / s);
    const across = p - ((y - (j + 0.5) * s) * slope) / (g * g);
    const u = clamp01(across / lane - k) * n + (j & 1 ? 0.5 : 0) + 0.1 * s * (hash2(j, k, seed) - 0.5);
    const lo = (i) => i + vary * (hash2(i + k * 97, j, seed + 5) - 0.5);
    let i = floor(u);
    if (u < lo(i)) i--;
    else if (u >= lo(i + 1)) i++;
    const unit = (lane / n) * g;
    const [a, b] = [lo(i), lo(i + 1)];
    const side = min(p - k * lane, (k + 1) * lane - p) * 0.8 + 0.002;
    at.i = i + k * 97;
    at.j = j;
    at.e = corner(min((u - a) * unit, (b - u) * unit, side), min((y - j * s) / g, ((j + 1) * s - y) / g), r);
    const tc = clamp01(((a + b) / 2 - (j & 1 ? 0.5 : 0)) / n) * 2 - 1;
    at.x = (k + (tc + 1) / 2) * lane;
    at.z = (j + 0.5) * s - rise * (1 - tc * tc);
    at.a = ((b - a) * unit * s) / g;
  });
}

/** Blocks twice as long as wide, in herringbone. */
function herringbone({ w = 0.1, angle = PI / 4, ox = 0, oz = 0, corner: r = 0.004 } = {}) {
  return turned(angle, ox, oz, (p, q) => {
    const [i, j] = [floor(p / w), floor(q / w)];
    const k = (((i - j) % 4) + 4) % 4;
    const flat = k < 2;
    const [x0, y0] = [flat ? i - k : i, flat ? j : k === 2 ? j - 1 : j];
    const [L, W] = flat ? [2 * w, w] : [w, 2 * w];
    at.i = x0 + (flat ? 0 : 5000);
    at.j = y0;
    at.e = corner(min(p - x0 * w, x0 * w + L - p), min(q - y0 * w, y0 * w + W - q), r);
    at.x = x0 * w + L / 2;
    at.z = y0 * w + W / 2;
    at.a = 2 * w * w;
  });
}

/** Interlocking blocks with zigzag long sides. */
function zigzag({ l = 0.225, w = 0.1125, amp = 0.021, angle = 0, ox = 0, oz = 0 } = {}) {
  const g = 1 / sqrt(1 + ((amp * 4) / l) ** 2 * 2);
  return turned(angle, ox, oz, (p, q0) => {
    const u = ((((p / l) * 2) % 1) + 1) % 1;
    const q = q0 + amp * (step(0.12, 0.88, abs(u - 0.5) * 2) - 0.5);
    const j = floor(q / w);
    const shift = j & 1 ? 0.5 : 0;
    const x = p / l + shift;
    const i = floor(x);
    at.i = i;
    at.j = j;
    at.e = min(min(x - i, i + 1 - x) * l, min(q - j * w, (j + 1) * w - q) * g);
    at.x = (i + 0.5 - shift) * l;
    at.z = (j + 0.5) * w;
    at.a = l * w;
  });
}

/** Broken slabs fitted together as they came. `s`: usual size. */
function offcuts({ s = 0.22, angle = 0, ox = 0, oz = 0, seed = 1 } = {}) {
  const px = (i, j) => (i + 0.15 + 0.7 * hash2(i, j, seed)) * s;
  const py = (i, j) => (j + 0.15 + 0.7 * hash2(i, j, seed + 1)) * s;
  return turned(angle, ox, oz, (p, q) => {
    const [ci, cj] = [floor(p / s), floor(q / s)];
    let best = Infinity;
    let [bi, bj] = [0, 0];
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        const d = (p - px(i, j)) ** 2 + (q - py(i, j)) ** 2;
        if (d < best) [best, bi, bj] = [d, i, j];
      }
    }
    const [cx, cy] = [px(bi, bj), py(bi, bj)];
    let e = Infinity;
    for (let i = bi - 2; i <= bi + 2; i++) {
      for (let j = bj - 2; j <= bj + 2; j++) {
        if (i === bi && j === bj) continue;
        const [a, b] = [px(i, j), py(i, j)];
        e = min(e, ((p - a) ** 2 + (q - b) ** 2 - best) / (2 * hypot(a - cx, b - cy)));
      }
    }
    at.i = bi;
    at.j = bj;
    at.e = e;
    at.x = cx;
    at.z = cy;
    at.a = s * s;
  });
}

/** Setts in rings round a cover at (x, z). `r`: inner radius; `s`: depth of a ring. */
function rings({ x = 0, z = 0, r = 0.3, s = 0.11, seed = 1 } = {}) {
  return (px, pz) => {
    const [dx, dz] = [px - x, pz - z];
    const d = hypot(dx, dz);
    const j = max(0, floor((d - r) / s));
    const middle = r + (j + 0.5) * s;
    const n = round((2 * PI * middle) / (s * 0.98));
    const t = (Math.atan2(dz, dx) / (2 * PI) + 1 + hash2(j, 1, seed)) * n;
    const i = floor(t);
    at.i = ((i % n) + n) % n;
    at.j = j;
    at.e = corner((min(t - i, i + 1 - t) * 2 * PI * d) / n, d < r ? 1 : min(d - r - j * s, r + (j + 1) * s - d), 0.014);
    const a = ((i + 0.5) / n - 1 - hash2(j, 1, seed)) * 2 * PI;
    at.x = x + middle * cos(a);
    at.z = z + middle * sin(a);
    at.a = s * s;
    return at;
  };
}

/** Ways of laying: `make(options)`, the first year each was used (1952 for interlocking blocks is documented, the rest is assumed), and the usual size of a stone as `[length, width]` in metres. */
export const LAYINGS = Object.freeze({
  rows: { make: rows, from: -3000, size: (o) => [o.l ?? 0.17, o.w ?? 0.09] },
  slabs: { make: (o) => rows({ l: 0.3, w: 0.3, vary: 0, rowVary: 0, bond: 0, corner: 0.003, ...o }), from: -3000, size: (o) => [o.l ?? 0.3, o.w ?? 0.3] },
  arcs: { make: arcs, from: 1800, size: (o) => [o.s ?? 0.1, o.s ?? 0.1] },
  herringbone: { make: herringbone, from: -100, size: (o) => [2 * (o.w ?? 0.1), o.w ?? 0.1] },
  zigzag: { make: zigzag, from: 1952, size: (o) => [o.l ?? 0.225, o.w ?? 0.1125] },
  offcuts: { make: offcuts, from: -3000, size: (o) => [o.s ?? 0.22, o.s ?? 0.22] },
  rings: { make: rings, from: 1800, size: (o) => [o.s ?? 0.11, o.s ?? 0.11] },
});
