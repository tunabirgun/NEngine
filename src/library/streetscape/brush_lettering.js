/**
 * NEngine Brush Lettering
 *
 * Letters built the way a sign painter builds them: from strokes of a brush, not from a font.
 *
 *   strokeCaps('BAKERY', { hand: 'quick', cap: 0.2 })   upright capitals, one flat-brush stroke per limb
 *   strokeScript('Bakery', { cap: 0.2 })                joined writing, thick on the way down and thin on the way up
 *
 * Both return a line `{ width, cap, strokes }` in metres with the baseline at v = 0, v downwards and u from 0.
 * `brushStrokes` paints it with the marks of the bristles, `sweepShade` lays a block shade behind it and
 * `strokeContours` gives plain outlines. Accents, dots and cedillas are strokes of their own and are set from
 * the Unicode decomposition of a letter, so every language written with A to Z and marks is covered.
 */

import { stream, noise, shade, blend, area, ellipse } from './raster.js';

const { cos, sin, hypot, max, min, abs, ceil, sign } = Math;

/** Corners of a polyline turned into short curves of radius r. */
function bend(p, r, n = 6) {
  const out = [p[0]];
  for (let i = 1; i < p.length - 1; i++) {
    const [ax, ay] = p[i - 1], [bx, by] = p[i], [cx, cy] = p[i + 1];
    const before = hypot(bx - ax, by - ay), after = hypot(cx - bx, cy - by), q = min(r, before / 2, after / 2);
    const s = [bx + ((ax - bx) * q) / before, by + ((ay - by) * q) / before], e = [bx + ((cx - bx) * q) / after, by + ((cy - by) * q) / after];
    for (let k = 0; k <= n; k++) { const t = k / n, a = 1 - t; out.push([a * a * s[0] + 2 * a * t * bx + t * t * e[0], a * a * s[1] + 2 * a * t * by + t * t * e[1]]); }
  }
  out.push(p[p.length - 1]);
  return out;
}

/** Smooth line through points. */
export function through(p, n = 10) {
  const out = [];
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[max(0, i - 1)], b = p[i], c = p[i + 1], d = p[min(p.length - 1, i + 2)];
    for (let k = 0; k < n; k++) {
      const t = k / n, f = (j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      out.push([f(0), f(1)]);
    }
  }
  return [...out, p[p.length - 1]];
}

/**
 * The hands of six painters. All lengths are shares of the height of a capital.
 *
 *   W      width between the outer centre lines of a letter such as H
 *   s      width of the brush
 *   r      radius of the shoulders
 *   slant  lean of the uprights
 *   dance  unevenness: 0 ruled, 1 a practised hand at speed, 2 somebody who seldom paints letters
 *   gap    space between two letters
 *   flatA  A with a flat top instead of a point
 */
const hands = {
  quick: { W: 0.42, s: 0.2, r: 0.15, slant: 0.05, dance: 0.9, gap: 0.17 },
  square: { W: 0.46, s: 0.19, r: 0.12, slant: 0, dance: 0.25, gap: 0.16 },
  narrow: { W: 0.29, s: 0.15, r: 0.13, slant: 0, dance: 0.15, gap: 0.135 },
  wide: { W: 0.72, s: 0.2, r: 0.3, slant: 0, dance: 0.1, gap: 0.17, flatA: true },
  leaning: { W: 0.38, s: 0.17, r: 0.14, slant: 0.2, dance: 0.4, gap: 0.16 },
  homemade: { W: 0.44, s: 0.13, r: 0.22, slant: 0.03, dance: 2.2, gap: 0.2 },
};
/** Keys of the painters' hands; `script` is the joined writing. */
export const HAND_KEYS = Object.freeze([...Object.keys(hands), 'script']);

/** Adds a hand for `strokeCaps`; numbers as in the built-in ones. */
export function registerHand(key, numbers) {
  if (Object.hasOwn(hands, key) || key === 'script') throw new RangeError(`registerHand: "${key}" exists already`);
  const h = { ...hands.square, ...numbers };
  for (const [k, lo, hi] of [['W', 0.15, 1.5], ['s', 0.04, 0.4], ['r', 0, 1], ['slant', -0.6, 0.6], ['dance', 0, 4], ['gap', 0.02, 1]]) if (!(h[k] >= lo && h[k] <= hi)) throw new RangeError(`registerHand: ${k} must lie within ${lo} and ${hi} (got ${h[k]})`);
  hands[key] = h;
  return key;
}
export function handOf(key) {
  if (!Object.hasOwn(hands, key)) throw new RangeError(`lettering: unknown hand "${key}" (expected ${Object.keys(hands).join(', ')} or script)`);
  return hands[key];
}

/**
 * Capitals, figures and signs as centre lines: [advance, parts], y upwards, capital height 1, o the numbers of a hand.
 * A part is a list of points, `{ dot: [x, y] }`, or `{ l: points, k: share of the brush }`.
 */
const CAPS = {
  A: (o, m) => { const A = o.W * 1.16; return [A, o.flatA ? [bend([[0, 0], [A * 0.24, m.t], [A * 0.76, m.t], [A, 0]], 0.1), [[A * 0.12, 0.3], [A * 0.88, 0.3]]] : [[[0, 0], [A * 0.47, 1]], [[A * 0.53, 1], [A, 0]], [[A * 0.17, 0.29], [A * 0.83, 0.29]]]]; },
  B: (o, m) => [o.W, [m.V(0), m.bow(m.t, m.mid, o.W * 0.93), m.bow(m.mid, m.b)]],
  C: (o, m) => [o.W, [m.R([[o.W, 0.7], [o.W, m.t], [0, m.t], [0, m.b], [o.W, m.b], [o.W, 0.3]])]],
  D: (o, m) => [o.W, [m.V(0), m.bow(m.t, m.b)]],
  E: (o, m) => [o.W * 0.86, [m.V(0), [[0, m.t], [o.W * 0.86, m.t]], [[0, m.mid], [o.W * 0.74, m.mid]], [[0, m.b], [o.W * 0.9, m.b]]]],
  F: (o, m) => [o.W * 0.82, [m.V(0), [[0, m.t], [o.W * 0.86, m.t]], [[0, m.mid - 0.03], [o.W * 0.72, m.mid - 0.03]]]],
  G: (o, m) => [o.W, [m.R([[o.W, 0.72], [o.W, m.t], [0, m.t], [0, m.b], [o.W, m.b], [o.W, 0.44], [o.W * 0.52, 0.44]])]],
  H: (o, m) => [o.W, [m.V(0), m.V(o.W), [[0, m.mid], [o.W, m.mid]]]],
  I: (o, m) => [0, [m.V(0)]],
  J: (o, m) => [o.W * 0.8, [m.R([[o.W * 0.8, 1], [o.W * 0.8, m.b], [0, m.b], [0, 0.28]])]],
  K: (o, m) => [o.W, [m.V(0), [[o.W * 1.02, 1], [o.s * 0.2, 0.4]], [[o.W * 0.3, 0.58], [o.W * 1.06, 0]]]],
  L: (o, m) => [o.W * 0.8, [m.V(0), [[0, m.b], [o.W * 0.84, m.b]]]],
  M: (o, m) => { const M = o.W * 1.42; return [M, [m.V(0), m.V(M), [[o.s * 0.1, 0.98], [M / 2, 0.26]], [[M / 2, 0.26], [M - o.s * 0.1, 0.98]]]]; },
  N: (o, m) => { const N = o.W * 1.06; return [N, [m.V(0), m.V(N), [[o.s * 0.12, 0.98], [N - o.s * 0.12, 0.02]]]]; },
  O: (o, m) => [o.W, [m.ring]],
  P: (o, m) => [o.W, [m.V(0), m.bow(m.t, 0.42)]],
  Q: (o, m) => [o.W, [m.ring, [[o.W * 0.56, 0.3], [o.W * 1.12, -0.04]]]],
  R: (o, m) => [o.W, [m.V(0), m.bow(m.t, 0.46), [[o.W * 0.42, 0.46], [o.W * 1.04, 0]]]],
  S: (o, m) => [o.W, [m.R([[o.W, 0.74], [o.W, m.t], [0, m.t], [0, m.mid + 0.02], [o.W, m.mid - 0.02], [o.W, m.b], [0, m.b], [0, 0.26]])]],
  T: (o, m) => [o.W * 1.02, [m.V(o.W * 0.51), [[-o.s * 0.2, m.t], [o.W * 1.02 + o.s * 0.2, m.t]]]],
  U: (o, m) => [o.W, [m.R([[0, 1], [0, m.b], [o.W, m.b], [o.W, 1]])]],
  V: (o) => { const A = o.W * 1.16; return [A, [[[0, 1], [A / 2, 0.02]], [[A / 2, 0.02], [A, 1]]]]; },
  W: (o) => { const A = o.W * 1.72; return [A, [[[0, 1], [A * 0.27, 0.02]], [[A * 0.27, 0.02], [A * 0.5, 0.86]], [[A * 0.5, 0.86], [A * 0.73, 0.02]], [[A * 0.73, 0.02], [A, 1]]]]; },
  X: (o) => { const A = o.W * 1.1; return [A, [[[0, 1], [A, 0]], [[A, 1], [0, 0]]]]; },
  Y: (o, m) => { const A = o.W * 1.16; return [A, [[[0, 1], [A / 2, 0.42]], [[A, 1], [A / 2, 0.42]], m.V(A / 2, 0, 0.46)]]; },
  Z: (o, m) => [o.W, [[[0, m.t], [o.W, m.t]], [[o.W * 0.8, m.t], [o.W * 0.2, m.b]], [[0, m.b], [o.W, m.b]]]],
  0: (o, m) => [o.W * 0.92, [m.R([[o.W * 0.46, m.t], [o.W * 0.92, m.t], [o.W * 0.92, m.b], [0, m.b], [0, m.t], [o.W * 0.46, m.t]])]],
  1: (o, m) => [o.W * 0.3, [m.V(o.W * 0.3), [[-o.W * 0.14, 0.7], [o.W * 0.26, 0.88]]]],
  2: (o, m) => [o.W, [m.R([[0, 0.7], [0, m.t], [o.W, m.t], [o.W, 0.56], [0, m.b + 0.02]]), [[-o.s * 0.1, m.b], [o.W, m.b]]]],
  3: (o, m) => [o.W, [m.R([[0, 0.74], [0, m.t], [o.W * 0.95, m.t], [o.W * 0.95, m.mid], [o.W * 0.4, m.mid]]), m.R([[o.W * 0.4, m.mid], [o.W, m.mid], [o.W, m.b], [0, m.b], [0, 0.26]])]],
  4: (o, m) => [o.W, [[[o.W * 0.62, 1], [0, 0.3]], [[0, 0.3], [o.W * 1.12, 0.3]], m.V(o.W * 0.72, 0, 0.62)]],
  5: (o, m) => [o.W, [[[0.02, m.t], [o.W, m.t]], [[0.02, m.t], [0.02, 0.52]], m.R([[0.02, 0.58], [o.W, 0.58], [o.W, m.b], [0, m.b], [0, 0.24]])]],
  6: (o, m) => [o.W, [m.R([[o.W * 0.95, 0.78], [o.W * 0.95, m.t], [0, m.t], [0, m.b], [o.W, m.b], [o.W, 0.55], [0, 0.55]])]],
  7: (o, m) => [o.W, [[[0, m.t], [o.W, m.t]], [[o.W, m.t], [o.W * 0.3, 0]]]],
  8: (o, m) => { const W = o.W, H = W / 2; return [W, [m.R([[H, m.t], [W * 0.95, m.t], [W * 0.95, m.mid], [W * 0.05, m.mid], [W * 0.05, m.t], [H, m.t]]), m.R([[H, m.mid], [W, m.mid], [W, m.b], [0, m.b], [0, m.mid], [H, m.mid]])]]; },
  9: (o, m) => [o.W, [m.R([[o.W * 0.05, 0.22], [o.W * 0.05, m.b], [o.W, m.b], [o.W, m.t], [0, m.t], [0, 0.45], [o.W, 0.45]])]],
  '.': (o) => [0, [{ dot: [0, o.s * 0.45] }]],
  ':': (o) => [0, [{ dot: [0, o.s * 0.5] }, { dot: [0, 0.55] }]],
  '·': () => [0, [{ dot: [0, 0.5] }]],
  ',': (o) => [0, [{ l: [[o.s * 0.1, o.s * 0.4], [-o.s * 0.3, -o.s * 0.8]], k: 0.7 }]],
  "'": (o) => [0, [{ l: [[o.s * 0.1, 1], [-o.s * 0.15, 0.74]], k: 0.75 }]],
  '!': (o, m) => [0, [m.V(0, 0.32, 1), { dot: [0, o.s * 0.45] }]],
  '?': (o, m) => [o.W * 0.9, [m.R([[0, 0.74], [0, m.t], [o.W * 0.9, m.t], [o.W * 0.9, 0.54], [o.W * 0.45, 0.5], [o.W * 0.45, 0.32]]), { dot: [o.W * 0.45, o.s * 0.45] }]],
  '-': (o, m) => [o.W * 0.55, [[[0, m.mid], [o.W * 0.55, m.mid]]]],
  '+': (o, m) => [o.W * 0.9, [[[0, 0.48], [o.W * 0.9, 0.48]], m.V(o.W * 0.45, 0.48 - o.W * 0.45, 0.48 + o.W * 0.45)]],
  '/': (o) => [o.W * 0.7, [[[0, 0], [o.W * 0.7, 1]]]],
  '%': (o) => { const W = o.W * 1.5, q = o.W * 0.2, c = (x, y) => ({ l: ellipse(x, y, q, q * 1.15, 14)[0].concat([[x + q, y]]), k: 0.62 }); return [W, [{ l: [[W * 0.2, 0], [W * 0.8, 1]], k: 0.7 }, c(q, 0.74), c(W - q, 0.26)]]; },
  '&': (o, m) => { const W = o.W * 1.12; return [W, [m.R([[W, 0], [W * 0.14, 0.7], [W * 0.14, m.t], [W * 0.74, m.t], [W * 0.74, 0.64], [0, 0.42], [0, m.b], [W * 0.7, m.b], [W * 0.98, 0.42]])]]; },
  '(': (o) => [o.W * 0.34, [through([[o.W * 0.34, 1.02], [0, 0.72], [0, 0.26], [o.W * 0.34, -0.04]], 6)]],
  ')': (o) => [o.W * 0.34, [through([[0, 1.02], [o.W * 0.34, 0.72], [o.W * 0.34, 0.26], [0, -0.04]], 6)]],
  '₺': (o, m) => { const W = o.W * 1.02; return [W, [m.R([[W * 0.26, 1], [W * 0.26, m.b], [W * 0.62, m.b], [W, 0.4]]), { l: [[-W * 0.08, 0.36], [W * 0.74, 0.56]], k: 0.5 }, { l: [[-W * 0.08, 0.58], [W * 0.74, 0.78]], k: 0.5 }]]; },
  '€': (o, m) => [o.W, [m.R([[o.W, 0.74], [o.W, m.t], [0, m.t], [0, m.b], [o.W, m.b], [o.W, 0.26]]), { l: [[-o.W * 0.28, 0.41], [o.W * 0.6, 0.41]], k: 0.6 }, { l: [[-o.W * 0.28, 0.6], [o.W * 0.6, 0.6]], k: 0.6 }]],
  ' ': (o) => [o.W * 0.42, []],
};
const FIGURES = new Set('0123456789.:·,\'!?-+/%&()₺€');

/** Lines a letter is made of, for the numbers of one hand: t and b the centres of the top and foot stroke, mid the waist. */
const measuresOf = (o) => {
  const t = 1 - o.s / 2, b = o.s / 2, W = o.W, mid = 0.52, R = (p) => bend(p, o.r);
  return { t, b, mid, R, V: (x, y0 = 0, y1 = 1) => [[x, y0], [x, y1]], bow: (y1, y0, w = W) => R([[0, y1], [w, y1], [w, y0], [0, y0]]), ring: R([[W / 2, t], [W, t], [W, b], [0, b], [0, t], [W / 2, t]]) };
};

/** Marks above and below a letter; x its middle, y the top of its ink, s the brush, low where the letter meets the baseline. */
const MARKS = {
  '\u0300': (x, y, s) => [{ l: [[x - s * 0.55, y + s * 1.35], [x + s * 0.35, y + s * 0.5]], k: 0.6 }],
  '\u0301': (x, y, s) => [{ l: [[x + s * 0.55, y + s * 1.35], [x - s * 0.35, y + s * 0.5]], k: 0.6 }],
  '\u0302': (x, y, s) => [{ l: [[x - s * 0.95, y + s * 0.5], [x, y + s * 1.25], [x + s * 0.95, y + s * 0.5]], k: 0.5 }],
  '\u0303': (x, y, s) => [{ l: through([[x - s, y + s * 0.62], [x - s * 0.45, y + s * 1.05], [x + s * 0.4, y + s * 0.65], [x + s, y + s * 1.1]], 5), k: 0.5 }],
  '\u0304': (x, y, s) => [{ l: [[x - s, y + s * 0.8], [x + s, y + s * 0.8]], k: 0.5 }],
  '\u0306': (x, y, s) => [{ l: through([[x - s * 0.95, y + s * 1.3], [x - s * 0.5, y + s * 0.78], [x + s * 0.5, y + s * 0.78], [x + s * 0.95, y + s * 1.3]], 5), k: 0.58 }],
  '\u0307': (x, y, s) => [{ dot: [x, y + s * 0.9] }],
  '\u0308': (x, y, s) => [{ dot: [x - s * 0.85, y + s * 0.9] }, { dot: [x + s * 0.85, y + s * 0.9] }],
  '\u030A': (x, y, s) => [{ l: ellipse(x, y + s * 0.95, s * 0.5, s * 0.5, 14)[0].concat([[x + s * 0.5, y + s * 0.95]]), k: 0.36 }],
  '\u030B': (x, y, s) => [-0.55, 0.55].map((q) => ({ l: [[x + s * (q + 0.4), y + s * 1.35], [x + s * (q - 0.3), y + s * 0.5]], k: 0.5 })),
  '\u030C': (x, y, s) => [{ l: [[x - s * 0.95, y + s * 1.25], [x, y + s * 0.5], [x + s * 0.95, y + s * 1.25]], k: 0.5 }],
  '\u0326': (x, y, s, low) => [{ l: [[low + s * 0.15, -s * 0.55], [low - s * 0.25, -s * 1.35]], k: 0.6 }],
  '\u0327': (x, y, s, low) => [{ l: through([[low, 0.02], [low + s * 0.02, -s * 0.5], [low + s * 0.5, -s * 0.8], [low + s * 0.1, -s * 1.3], [low - s * 0.7, -s * 1.2]], 5), k: 0.5 }],
  '\u0328': (x, y, s, low) => [{ l: through([[low + s * 0.6, 0.02], [low + s * 0.2, -s * 0.6], [low + s * 0.5, -s * 1.15], [low + s, -s * 1.0]], 5), k: 0.5 }],
};
const ROOF = new Set(['\u0302', '\u0303', '\u0304', '\u0306', '\u0308', '\u030B', '\u030C']);
const partsOf = (ch) => { const [base, ...marks] = ch.normalize('NFD'); return { base, marks: marks.filter((m) => !Object.hasOwn(MARKS, m)).length ? null : marks }; };

/** Pairs whose open sides are pushed together, as share of the capital height. */
const PAIRS = [[/^(L[TVYO]|A[VYTCUW]|[VYTW][AO]|F[AI]|R[YTV]|K[OA]|[DO][YA]|Y[OAE])$/, 0.07], [/^[LTVYPW]I$/, 0.075], [/^E[SCOG]$/, 0.075], [/^[EFLCK][A-Z]$/, 0.035]];

/** Characters of `text` that a hand cannot write. */
export function missingStrokes(hand, text) {
  if (hand !== 'script') handOf(hand);
  const table = hand === 'script' ? SCRIPT : CAPS;
  return [...new Set(text.normalize('NFC'))].filter((ch) => { const { base, marks } = partsOf(ch); return !marks || !(Object.hasOwn(table, base) || (hand === 'script' && FIGURES.has(base))); });
}
const refuse = (hand, text) => { const lost = missingStrokes(hand, text); if (lost.length) throw new RangeError(`lettering: hand "${hand}" cannot write ${lost.map((c) => `"${c}" (U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`).join(', ')}`); };

/** Fits a line into `width`, bends and lifts its baseline and turns shares into metres. */
function finish(strokes, w, cap, { width = 0, fill = false, rise = 0, arch = 0 }) {
  const q = width ? min(fill ? 1.4 : 1, width / (w * cap)) : 1, W = w * cap * q;
  for (const s of strokes) {
    s.width = s.w * cap * (0.5 + 0.5 * q);
    s.pts = s.pts.map(([x, y]) => { const u = x * cap * q; return [u, y * cap - (rise * u) / W - arch * (1 - ((2 * u) / W - 1) ** 2)]; });
  }
  return { width: W, cap, strokes };
}

/**
 * One line of capitals.
 *
 *   hand    key of a painter's hand; any of its numbers can be given beside it
 *   cap     height of a capital, m
 *   width   greatest width, m: the line is squeezed into it; with `fill` it is also widened towards it, as painters do
 *   size    (i, n) => scale of a single letter, for a big first letter or letters that grow
 *   rise    lift of the baseline from start to end, m; arch: its rise in the middle, m
 *   dotInside  the dot of İ stays within the height of the capitals, over a shorter stem (default true)
 */
export function strokeCaps(text, { hand = 'square', cap = 0.1, width = 0, fill = false, seed = 1, size = null, rise = 0, arch = 0, dotInside = true, ...own } = {}) {
  refuse(hand, text);
  const o = { ...handOf(hand), ...own }, m = measuresOf(o), r = stream(seed + 31), strokes = [], chars = [...text.normalize('NFC')];
  let pen = 0;
  chars.forEach((ch, i) => {
    const { base, marks } = partsOf(ch), [w, body] = CAPS[base](o, m), low = ch === 'İ' && dotInside;
    const parts = (low ? [m.V(0, 0, 1 - o.s * 1.35), { dot: [0, 1 - o.s * 0.46], mark: true }] : [...body, ...marks.flatMap((q) => MARKS[q](w / 2, 1, o.s, w / 2).map((p) => ({ ...p, mark: true, joined: q === '\u0327' || q === '\u0328' })))]);
    const k = (size ? size(i, chars.length) : 1) * (1 + o.dance * r.range(-0.022, 0.022)), sw = o.s * (1 + o.dance * r.range(-0.05, 0.05));
    const roof = low || !marks.some((q) => ROOF.has(q)) ? 0 : max(0, 2.7 * o.s - w - o.s - o.gap); // a wide mark on a narrow letter needs room
    pen += roof / 2;
    const turn = o.dance * r.range(-0.018, 0.018), lift = o.dance * r.range(-0.012, 0.012), x0 = pen + (sw * k) / 2;
    const at = ([x, y]) => { const X = x * k, Y = y * k; return [x0 + X * cos(turn) - Y * sin(turn) + o.slant * Y, -(X * sin(turn) + Y * cos(turn) + lift)]; };
    for (const p of parts) {
      const tag = { i, ...(p.mark ? { mark: true, joined: !!p.joined } : {}) };
      if (p.dot) { const [x, y] = p.dot; strokes.push({ pts: [at([x - 0.04 * sw, y - sw * 0.44]), at([x + 0.04 * sw, y + sw * 0.44])], w: sw * k * 1.02, ...tag }); continue; }
      const q = p.l ?? p, e = q[q.length - 1], cut = (y) => !p.l && (y < 0.05 || y > 0.95);
      strokes.push({ pts: q.map(at), w: sw * k * (p.k ?? 1), level: [cut(q[0][1]), cut(e[1])], ...tag });
    }
    const next = chars[i + 1] ? partsOf(chars[i + 1]).base : '';
    pen += (w + sw) * k + o.gap * (ch === ' ' || next === ' ' ? 0.7 : 1) * (1 + o.dance * r.range(-0.16, 0.16)) + (ch === ' ' ? 0.06 : 0) + roof / 2;
    pen -= PAIRS.find(([test]) => test.test(base + next))?.[1] ?? 0;
  });
  return finish(strokes, pen - o.gap, cap, { width, fill, rise, arch });
}

/**
 * Joined writing: [advance, ...strokes], y upwards, capital 1, small letters 0.5. A letter leaves at a height of 0.13
 * (b, o, v and w at 0.38) just inside the next one, so that any two of them join. `top` is the middle of a mark above.
 */
const SCRIPT = {
  a: [0.52, [[0.4, 0.4], [0.3, 0.5], [0.12, 0.44], [0.04, 0.22], [0.12, 0.03], [0.26, 0.08], [0.4, 0.34]], [[0.42, 0.51], [0.37, 0.2], [0.42, 0.02], [0.56, 0.13]]],
  b: [0.46, [[0, 0.1], [0.2, 0.55], [0.26, 0.92], [0.17, 0.98], [0.1, 0.7], [0.07, 0.2], [0.17, 0.01], [0.32, 0.12], [0.34, 0.4], [0.3, 0.44], [0.36, 0.36], [0.5, 0.38]]],
  c: [0.4, [[0.36, 0.39], [0.3, 0.49], [0.15, 0.45], [0.05, 0.22], [0.14, 0.02], [0.28, 0.02], [0.44, 0.13]]],
  d: [0.54, [[0.4, 0.4], [0.28, 0.5], [0.1, 0.42], [0.04, 0.2], [0.13, 0.02], [0.28, 0.1], [0.42, 0.4]], [[0.5, 1], [0.4, 0.3], [0.43, 0.03], [0.58, 0.13]]],
  e: [0.4, [[0, 0.13], [0.18, 0.2], [0.32, 0.36], [0.25, 0.51], [0.1, 0.4], [0.06, 0.16], [0.18, 0.01], [0.3, 0.03], [0.44, 0.13]]],
  f: [0.36, [[0, 0.12], [0.2, 0.52], [0.31, 0.88], [0.23, 1], [0.15, 0.74], [0.08, 0.1], [0.03, -0.26], [0.1, -0.36], [0.17, -0.2], [0.12, 0.01], [0.24, 0.03], [0.4, 0.13]]],
  g: [0.52, [[0.4, 0.4], [0.3, 0.5], [0.12, 0.44], [0.04, 0.22], [0.12, 0.03], [0.26, 0.08], [0.4, 0.36]], [[0.42, 0.51], [0.36, 0.06], [0.26, -0.3], [0.1, -0.4], [0.03, -0.27], [0.2, -0.1], [0.56, 0.13]]],
  h: [0.52, [[0, 0.1], [0.2, 0.55], [0.26, 0.92], [0.17, 0.98], [0.1, 0.6], [0.04, 0]], [[0.06, 0.2], [0.2, 0.45], [0.33, 0.46], [0.32, 0.16], [0.4, 0.01], [0.56, 0.13]]],
  ı: [0.28, [[0, 0.12], [0.12, 0.5]], [[0.13, 0.51], [0.07, 0.16], [0.14, 0.01], [0.32, 0.13]]],
  ȷ: [0.3, [[0, 0.12], [0.14, 0.5]], [[0.15, 0.51], [0.1, 0.08], [0, -0.3], [-0.14, -0.4], [-0.21, -0.28], [-0.04, -0.1], [0.34, 0.13]]],
  k: [0.48, [[0, 0.1], [0.2, 0.55], [0.26, 0.92], [0.17, 0.98], [0.1, 0.6], [0.04, 0]], [[0.08, 0.22], [0.28, 0.48], [0.34, 0.38], [0.14, 0.24], [0.28, 0.14], [0.36, 0.01], [0.52, 0.13]]],
  l: [0.3, [[0, 0.12], [0.2, 0.52], [0.29, 0.9], [0.2, 1], [0.11, 0.72], [0.07, 0.22], [0.15, 0.01], [0.34, 0.13]]],
  m: [0.78, [[0, 0.4], [0.07, 0.5], [0.08, 0.36], [0.03, 0]], [[0.05, 0.2], [0.18, 0.46], [0.3, 0.44], [0.27, 0]], [[0.29, 0.2], [0.43, 0.46], [0.56, 0.45], [0.55, 0.15], [0.64, 0.01], [0.82, 0.13]]],
  n: [0.52, [[0, 0.4], [0.07, 0.5], [0.08, 0.36], [0.03, 0]], [[0.05, 0.2], [0.19, 0.46], [0.32, 0.46], [0.31, 0.16], [0.39, 0.01], [0.56, 0.13]]],
  o: [0.44, [[0.28, 0.48], [0.12, 0.46], [0.04, 0.2], [0.14, 0.01], [0.32, 0.12], [0.35, 0.36], [0.27, 0.5], [0.24, 0.4], [0.34, 0.34], [0.48, 0.38]]],
  p: [0.5, [[0, 0.12], [0.13, 0.5]], [[0.14, 0.52], [0.07, 0.1], [0, -0.4]], [[0.06, 0.16], [0.19, 0.44], [0.33, 0.47], [0.39, 0.26], [0.3, 0.05], [0.16, 0.03]], [[0.2, 0.03], [0.36, 0.02], [0.54, 0.13]]],
  q: [0.52, [[0.4, 0.4], [0.3, 0.5], [0.12, 0.44], [0.04, 0.22], [0.12, 0.03], [0.26, 0.08], [0.4, 0.36]], [[0.42, 0.51], [0.36, 0.1], [0.29, -0.4]], [[0.33, -0.1], [0.42, 0.02], [0.56, 0.13]]],
  r: [0.47, [[0, 0.12], [0.1, 0.44], [0.16, 0.56]], [[0.13, 0.52], [0.2, 0.47], [0.32, 0.48], [0.27, 0.2], [0.32, 0.01], [0.51, 0.14]]],
  s: [0.4, [[0, 0.12], [0.2, 0.4], [0.3, 0.51]], [[0.33, 0.4], [0.27, 0.5], [0.16, 0.46], [0.16, 0.34], [0.27, 0.22], [0.27, 0.07], [0.15, 0], [0.03, 0.07]], [[0.18, 0.01], [0.32, 0.02], [0.44, 0.13]]],
  t: [0.32, [[0, 0.12], [0.18, 0.6], [0.2, 0.84], [0.11, 0.4], [0.08, 0.12], [0.17, 0.01], [0.36, 0.13]], { l: [[0.02, 0.56], [0.36, 0.6]], k: 0.6 }],
  u: [0.54, [[0, 0.42], [0.08, 0.5], [0.05, 0.18], [0.14, 0.01], [0.28, 0.12], [0.4, 0.42]], [[0.42, 0.51], [0.37, 0.18], [0.44, 0.01], [0.58, 0.13]]],
  v: [0.44, [[0, 0.42], [0.08, 0.5], [0.09, 0.28], [0.15, 0.02], [0.28, 0.16], [0.37, 0.42], [0.33, 0.52], [0.34, 0.4], [0.48, 0.38]]],
  w: [0.66, [[0, 0.42], [0.08, 0.5], [0.07, 0.22], [0.14, 0.02], [0.26, 0.14], [0.34, 0.42]], [[0.35, 0.49], [0.34, 0.2], [0.4, 0.02], [0.52, 0.16], [0.59, 0.42], [0.55, 0.52], [0.56, 0.4], [0.7, 0.38]]],
  x: [0.46, [[0, 0.4], [0.09, 0.5], [0.17, 0.4], [0.24, 0.12], [0.33, 0.01], [0.5, 0.13]], [[0.4, 0.5], [0.22, 0.26], [0.03, 0.01]]],
  y: [0.5, [[0, 0.42], [0.08, 0.5], [0.05, 0.2], [0.14, 0.03], [0.28, 0.14], [0.39, 0.42]], [[0.41, 0.51], [0.35, 0.06], [0.24, -0.3], [0.08, -0.4], [0.02, -0.27], [0.2, -0.1], [0.54, 0.13]]],
  z: [0.44, [[0, 0.4], [0.1, 0.49], [0.32, 0.46], [0.1, 0.06], [0.2, 0.05], [0.3, 0], [0.48, 0.13]]],
  ' ': [0.26],
  A: [0.78, [[-0.1, 0.16], [0, 0], [0.14, 0.18], [0.34, 0.74], [0.46, 1]], [[0.47, 1], [0.45, 0.5], [0.49, 0.08], [0.6, 0], [0.82, 0.13]], { l: [[0.15, 0.34], [0.5, 0.38]], k: 0.55 }],
  B: [0.66, [[0.22, 0.92], [0.15, 0.5], [0.04, 0.02]], [[-0.02, 0.76], [0.1, 0.95], [0.38, 1], [0.54, 0.8], [0.42, 0.58], [0.24, 0.52], [0.46, 0.48], [0.6, 0.26], [0.46, 0.03], [0.22, 0], [0.02, 0.12]]],
  C: [0.62, [[0.54, 0.78], [0.5, 0.95], [0.32, 0.95], [0.09, 0.62], [0.06, 0.24], [0.22, 0], [0.44, 0.03], [0.66, 0.16]]],
  D: [0.74, [[0.26, 0.9], [0.18, 0.5], [0.08, 0.1], [0, 0.06], [0.1, 0.1], [0.34, 0], [0.6, 0.16], [0.68, 0.54], [0.5, 0.9], [0.2, 0.98], [-0.02, 0.84], [0.04, 0.72]]],
  E: [0.58, [[0.52, 0.82], [0.44, 0.97], [0.24, 0.93], [0.19, 0.72], [0.36, 0.55], [0.14, 0.46], [0.04, 0.22], [0.18, 0.01], [0.4, 0.02], [0.62, 0.14]]],
  F: [0.6, [[-0.02, 0.78], [0.1, 0.94], [0.36, 0.92], [0.68, 1]], [[0.38, 0.93], [0.3, 0.5], [0.2, 0.1], [0.05, 0], [-0.08, 0.12]], { l: [[0.14, 0.5], [0.5, 0.54]], k: 0.6 }],
  G: [0.7, [[0.54, 0.8], [0.5, 0.96], [0.3, 0.94], [0.08, 0.62], [0.06, 0.26], [0.2, 0.02], [0.42, 0.1], [0.55, 0.44]], [[0.56, 0.48], [0.51, 0.1], [0.4, -0.24], [0.22, -0.34], [0.14, -0.2], [0.4, 0], [0.74, 0.13]]],
  H: [0.82, [[-0.06, 0.78], [0.08, 0.97], [0.2, 0.94], [0.14, 0.5], [0.05, 0.06], [-0.1, 0.02]], [[0.68, 1], [0.57, 0.5], [0.54, 0.1], [0.64, 0], [0.86, 0.13]], { l: [[0.1, 0.44], [0.34, 0.5], [0.6, 0.5]], k: 0.6 }],
  I: [0.42, [[-0.02, 0.82], [0.1, 0.95], [0.26, 0.94], [0.46, 1]], [[0.28, 0.95], [0.21, 0.5], [0.13, 0.1], [0.02, 0.01], [-0.1, 0.1]], [[0.07, 0.03], [0.24, 0], [0.46, 0.13]]],
  J: [0.5, [[0.06, 0.82], [0.2, 0.97], [0.42, 0.98]], [[0.44, 1], [0.36, 0.4], [0.26, -0.14], [0.08, -0.32], [-0.06, -0.19], [0.14, -0.03], [0.54, 0.13]]],
  K: [0.66, [[0.02, 0.86], [0.12, 0.98], [0.24, 0.94], [0.16, 0.5], [0.06, 0.08], [-0.08, 0.02]], [[0.68, 1.02], [0.48, 0.86], [0.18, 0.5]], [[0.2, 0.5], [0.36, 0.44], [0.44, 0.12], [0.56, 0], [0.72, 0.13]]],
  L: [0.6, [[0.06, 0.74], [0.2, 0.98], [0.33, 0.9], [0.25, 0.5], [0.14, 0.1], [0, 0.04], [0.1, 0.12], [0.36, 0], [0.64, 0.13]]],
  M: [0.92, [[-0.12, 0.14], [0.02, 0], [0.14, 0.24], [0.26, 0.92], [0.3, 0.98]], [[0.3, 1], [0.34, 0.5], [0.4, 0.12]], [[0.4, 0.12], [0.58, 0.66], [0.72, 0.98]], [[0.73, 1], [0.7, 0.4], [0.72, 0.06], [0.8, 0], [0.96, 0.13]]],
  N: [0.8, [[-0.08, 0.1], [0.02, 0], [0.14, 0.24], [0.26, 0.98]], [[0.27, 0.98], [0.44, 0.4], [0.54, 0.02]], [[0.54, 0.02], [0.66, 0.6], [0.78, 0.96], [0.9, 0.98]]],
  O: [0.74, [[0.42, 0.98], [0.16, 0.86], [0.04, 0.44], [0.2, 0.02], [0.48, 0.08], [0.66, 0.5], [0.56, 0.9], [0.38, 0.98], [0.32, 0.84], [0.52, 0.76], [0.76, 0.84]]],
  P: [0.6, [[0.24, 0.9], [0.15, 0.46], [0.04, 0]], [[-0.02, 0.74], [0.1, 0.94], [0.4, 0.99], [0.58, 0.78], [0.46, 0.5], [0.2, 0.44]]],
  Q: [0.78, [[0.42, 0.98], [0.16, 0.86], [0.04, 0.44], [0.2, 0.02], [0.48, 0.08], [0.66, 0.5], [0.58, 0.88], [0.4, 0.98]], [[0.26, 0.2], [0.42, 0.16], [0.58, -0.08], [0.84, 0.04]]],
  R: [0.68, [[0.24, 0.9], [0.15, 0.46], [0.04, 0]], [[-0.02, 0.74], [0.1, 0.94], [0.4, 0.99], [0.56, 0.78], [0.44, 0.52], [0.2, 0.46]], [[0.24, 0.47], [0.38, 0.4], [0.46, 0.1], [0.56, 0], [0.72, 0.13]]],
  S: [0.56, [[0.56, 0.84], [0.44, 0.98], [0.24, 0.92], [0.2, 0.7], [0.4, 0.46], [0.44, 0.2], [0.26, 0.01], [0.02, 0.1], [0.06, 0.24]]],
  T: [0.56, [[-0.02, 0.78], [0.1, 0.94], [0.36, 0.92], [0.72, 1]], [[0.38, 0.93], [0.29, 0.5], [0.22, 0.12], [0.32, 0], [0.58, 0.13]]],
  U: [0.78, [[-0.04, 0.8], [0.07, 0.98], [0.15, 0.88], [0.1, 0.36], [0.2, 0.02], [0.42, 0.14], [0.6, 0.7]], [[0.65, 1], [0.56, 0.4], [0.62, 0.01], [0.82, 0.13]]],
  V: [0.66, [[-0.04, 0.8], [0.08, 0.98], [0.18, 0.84], [0.2, 0.4], [0.25, 0]], [[0.25, 0], [0.46, 0.5], [0.6, 0.92], [0.76, 1]]],
  W: [0.98, [[-0.04, 0.8], [0.08, 0.98], [0.17, 0.84], [0.17, 0.4], [0.21, 0]], [[0.21, 0], [0.38, 0.5], [0.52, 0.92]], [[0.53, 0.92], [0.5, 0.4], [0.53, 0]], [[0.53, 0], [0.76, 0.5], [0.9, 0.92], [1.06, 1]]],
  X: [0.72, [[-0.02, 0.82], [0.12, 0.98], [0.24, 0.84], [0.4, 0.3], [0.52, 0.01], [0.76, 0.13]], [[0.68, 1], [0.5, 0.82], [0.18, 0.18], [0.04, 0], [-0.08, 0.08]]],
  Y: [0.7, [[-0.04, 0.8], [0.07, 0.98], [0.15, 0.88], [0.14, 0.58], [0.26, 0.44], [0.42, 0.56], [0.57, 0.9]], [[0.6, 1], [0.5, 0.5], [0.38, -0.1], [0.2, -0.33], [0.06, -0.2], [0.28, -0.02], [0.74, 0.13]]],
  Z: [0.66, [[0.02, 0.78], [0.12, 0.95], [0.36, 0.91], [0.6, 0.98], [0.34, 0.5], [0.04, 0.03]], [[0.04, 0.03], [0.22, 0.09], [0.44, 0], [0.7, 0.13]], { l: [[0.18, 0.5], [0.52, 0.54]], k: 0.55 }],
};
// i and j are their dotless forms with a dot, so that í, ï and î lose it
SCRIPT.i = SCRIPT.ı; SCRIPT.j = SCRIPT.ȷ;
const TOP = { a: 0.28, c: 0.24, e: 0.2, g: 0.28, i: 0.13, j: 0.15, n: 0.22, o: 0.2, r: 0.2, s: 0.22, u: 0.24, y: 0.24, z: 0.22, w: 0.32, A: 0.46, I: 0.28, J: 0.4, G: 0.32, O: 0.42, U: 0.36, C: 0.34, S: 0.36, E: 0.32, N: 0.5, Z: 0.34, Y: 0.36 };
const FOOT = { c: 0.18, s: 0.16, C: 0.28, S: 0.26, a: 0.42, e: 0.24, t: 0.17, T: 0.3 };
const TALL = new Set('bdfhklt'), HIGH = new Set('bovw');

/**
 * Joined brush writing. heavy and fine: width of the brush on the way down and up, shares of the capital height; tight: spacing;
 * slant: lean; the other options as in `strokeCaps`. Figures and signs are written with the same lean.
 */
export function strokeScript(text, { cap = 0.2, slant = 0.26, heavy = 0.17, fine = 0.055, tight = 1, dance = 0.5, width = 0, fill = false, rise = 0, arch = 0, seed = 1 } = {}) {
  refuse('script', text);
  const strokes = [], r = stream(seed + 57), figure = { W: 0.36, s: heavy * 0.72, r: 0.2, slant: 0, dance: 0, gap: 0.09 }, m = measuresOf(figure);
  let pen = 0, high = false;
  for (const [i, ch] of [...text.normalize('NFC')].entries()) {
    const { base, marks } = partsOf(ch), own = Object.hasOwn(SCRIPT, base), k = 1 + dance * r.range(-0.02, 0.02), [advance, ...lines] = own ? SCRIPT[base] : [CAPS[base](figure, m)[0], ...CAPS[base](figure, m)[1]];
    const x0 = pen + (own ? 0 : 0.1), tall = own ? 1 : 0.86, at = ([x, y]) => [x0 + x * tight * tall + slant * y * k * tall, -y * k * tall];
    const small = own && base === base.toLowerCase(), top = small ? (TALL.has(base) ? 1 : 0.52) : 1.05, x = TOP[base] ?? advance / 2, low = FOOT[base] ?? advance / 2;
    const dotted = (base === 'i' || base === 'j') && !marks.length ? ['\u0307'] : marks;
    if (high && small && lines.length && lines[0][0][0] === 0 && lines[0][0][1] < 0.2) lines[0] = [[0.02, 0.38], ...lines[0].slice(1)]; // taken up where b, o, v and w leave
    high = HIGH.has(base);
    const parts = [...lines.map((p) => (Array.isArray(p) ? { l: p } : p)), ...dotted.flatMap((q) => MARKS[q](x, top, heavy * 0.86, low).map((p) => ({ ...p, mark: true, joined: q === '\u0327' || q === '\u0328' })))];
    for (const p of parts) {
      const tag = { i, round: true, ...(p.mark ? { mark: true, joined: !!p.joined } : {}) };
      if (p.dot) strokes.push({ pts: [at([p.dot[0] - 0.015, p.dot[1] + 0.035]), at([p.dot[0] + 0.015, p.dot[1] - 0.035])], w: heavy * 0.9, ...tag });
      else if (own && !p.mark) strokes.push({ pts: through(p.l.map(at), 9), w: heavy * (p.k ?? 1), press: true, ...tag });
      else strokes.push({ pts: p.l.map(at), w: (own ? heavy : figure.s) * (p.k ?? 1), ...tag });
    }
    pen += own ? advance * tight : (advance + figure.s) * tall + 0.12 * (i ? 0.5 : 1) + figure.gap;
  }
  const t = finish(strokes, pen + slant * 0.4, cap, { width, fill, rise, arch });
  for (const s of t.strokes) if (s.press) s.fine = fine * cap;
  return t;
}

/** One line in any hand: `strokeScript` for `script`, `strokeCaps` for the others. */
export const strokeLine = (text, { hand = 'square', ...o } = {}) => (hand === 'script' ? strokeScript(text, o) : strokeCaps(text, { hand, ...o }));

/** Width of a stroke at each of its points: joined writing presses on the way down. */
export function strokeWidths(s) {
  const n = s.pts.length;
  if (!s.press) return s.pts.map(() => s.width);
  let w = s.pts.map((_, i) => { const a = s.pts[max(0, i - 1)], b = s.pts[min(n - 1, i + 1)], l = hypot(b[0] - a[0], b[1] - a[1]) || 1e-9, down = (b[1] - a[1]) / l; return s.fine + (s.width - s.fine) * max(0, 0.18 + 0.82 * down) ** 0.9; });
  for (let k = 0; k < 5; k++) w = w.map((v, i) => (w[max(0, i - 1)] + 2 * v + w[min(n - 1, i + 1)]) / 4);
  return w.map((v, i) => v * min(1, 0.45 + 0.2 * min(i, n - 1 - i)));
}

/** Band round a centre line: one piece per step, all turning the same way, so that overlaps stay filled. */
function ribbon(pts, widths, { shift = 0, share = 1, round = false, grow = 0, level = null } = {}) {
  const n = pts.length, N = pts.map((_, i) => { const a = pts[max(0, i - 1)], b = pts[min(n - 1, i + 1)], l = hypot(b[0] - a[0], b[1] - a[1]) || 1e-9; return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]; });
  const P = pts.map(([x, y], i) => [x + N[i][0] * shift * widths[i], y + N[i][1] * shift * widths[i]]), out = [];
  if (grow && !round) for (const [e, f] of [[0, 1], [n - 1, n - 2]]) { const l = hypot(P[e][0] - P[f][0], P[e][1] - P[f][1]) || 1e-9; P[e] = [P[e][0] + ((P[e][0] - P[f][0]) / l) * grow, P[e][1] + ((P[e][1] - P[f][1]) / l) * grow]; }
  const onLine = (c, e, f) => { // slides an end corner along the stroke onto the line where the stroke ends
    const dx = pts[e][0] - pts[f][0], dy = pts[e][1] - pts[f][1], l = hypot(dx, dy) || 1e-9, y = pts[e][1] + sign(dy) * grow;
    return abs(dy / l) < 0.35 ? c : [c[0] + ((y - c[1]) * dx) / dy, y];
  };
  for (let i = 0; i < n - 1; i++) {
    const side = (j, d) => { const h = (widths[j] * share) / 2 + grow; return [P[j][0] + N[j][0] * h * d, P[j][1] + N[j][1] * h * d]; }, q = [side(i, 1), side(i, -1), side(i + 1, -1), side(i + 1, 1)];
    if (level?.[0] && i === 0) { q[0] = onLine(q[0], 0, 1); q[1] = onLine(q[1], 0, 1); }
    if (level?.[1] && i === n - 2) { q[2] = onLine(q[2], n - 1, n - 2); q[3] = onLine(q[3], n - 1, n - 2); }
    out.push(area(q) < 0 ? q.reverse() : q);
  }
  if (round) for (const i of [0, n - 1]) { const h = (widths[i] * share) / 2 + grow; if (h > 1e-5) out.push(ellipse(P[i][0], P[i][1], h, h, 10)[0]); }
  return out;
}
const put = (contours, u, v) => contours.map((c) => c.map(([x, y]) => [x + u, y + v]));

/** Plain outlines of a line at (u, v); `grow` makes it bolder by that many metres, for a contour behind the letters. */
export const strokeContours = (line, u = 0, v = 0, grow = 0) => put(line.strokes.flatMap((s) => ribbon(s.pts, strokeWidths(s), { round: s.round, grow, level: s.level })), u, v);

/** Block shade swept from the letters towards (dx, dy) in metres. `from` above 0 leaves ground between letter and shade. */
export function sweepShade(sheet, line, u, v, colour, { dx = -0.012, dy = 0.012, from = 0, alpha = 1, keep = null, grow = 0 } = {}) {
  const n = max(2, ceil(hypot(dx, dy) * sheet.ppm * 0.9)), c = [];
  for (let k = 0; k <= n; k++) { const q = from + ((1 - from) * k) / n; c.push(...strokeContours(line, u + dx * q, v + dy * q, grow)); }
  return sheet.fill(c, colour, { alpha, keep });
}

/** Paints a line with a loaded flat brush: lanes of thick and thin paint along every stroke. grain 0 gives an even coat. */
export function brushStrokes(sheet, line, u, v, colour, { grain = 1, dry = 0.35, lanes = 6, thin = null, keep = null, seed = 1 } = {}) {
  sheet.text(strokeContours(line, u, v), colour, { alpha: 0.985, keep });
  if (!grain) return line;
  const r = stream(seed + 5), light = thin ?? blend(colour, '#EFE8D6', 0.45);
  for (let set = 0; set < 3; set++) for (let k = 0; k < lanes; k++) {
    const c = [], lift = r.range(-1, 1);
    line.strokes.forEach((s, i) => { if (i % 3 === set) c.push(...ribbon(s.pts, strokeWidths(s), { shift: (k + 0.5) / lanes - 0.5 + r.range(-0.05, 0.05), share: 1.15 / lanes, level: s.level })); });
    sheet.fill(put(c, u, v), lift > 0.35 ? light : shade(colour, lift * 16 * grain), { alpha: lift > 0.35 ? dry * grain * lift : 0.5, keep: (x, y) => (keep ? keep(x, y) : 1) * (0.35 + 0.65 * noise(x * 26 + k * 7, y * 26, seed + set)) });
  }
  return line;
}

/** Ink of a line above and below its baseline, marks included: [top, foot], v downwards. */
export function strokeReach(line, grow = 0) {
  let lo = 0, hi = 0;
  for (const c of strokeContours(line, 0, 0, grow)) for (const [, y] of c) { lo = min(lo, y); hi = max(hi, y); }
  return [lo, hi];
}
