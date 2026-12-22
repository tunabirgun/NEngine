/**
 * NEngine Trade Emblems
 *
 * Small original marks for shop signs, drawn as contours: one main tone, one second tone and the
 * ground showing through.
 */

import { ellipse, strokePath, rectPath, roundRect, move, area } from './raster.js';
import { setText } from './lettering.js';

const T = Math.PI * 2;
const line = (pts, w) => strokePath(pts, w);
const curve = (p, n = 12) => { // smooth line through control points
  const out = [];
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)];
    for (let k = 0; k < n; k++) {
      const t = k / n, f = (j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      out.push([f(0), f(1)]);
    }
  }
  return [...out, p[p.length - 1]];
};
const shape = (p, n = 8) => { const c = curve([...p, p[0]], n); return [area(c) < 0 ? c.reverse() : c]; };
const flip = (cs) => cs.map((c) => c.map(([x, y]) => [-x, y]).reverse());

const marks = {
  loaf: () => [
    { tone: 'a', contours: shape([[-0.46, 0.12], [-0.42, -0.12], [-0.2, -0.24], [0.2, -0.24], [0.42, -0.12], [0.46, 0.12], [0.36, 0.22], [-0.36, 0.22]]) },
    { tone: 'c', contours: [-0.24, 0, 0.24].flatMap((x) => line(curve([[x - 0.07, 0.04], [x, -0.06], [x + 0.05, -0.17]], 5), 0.045)) },
  ],
  scissors: () => [
    { tone: 'a', contours: [...line([[-0.17, 0.2], [0.26, -0.44]], 0.075), ...line([[0.17, 0.2], [-0.26, -0.44]], 0.075), ...line(ellipse(-0.23, 0.32, 0.13, 0.13, 18)[0].concat([[-0.1, 0.32]]), 0.06), ...line(ellipse(0.23, 0.32, 0.13, 0.13, 18)[0].concat([[0.36, 0.32]]), 0.06)] },
    { tone: 'c', contours: ellipse(0, -0.055, 0.028, 0.028, 10) },
  ],
  teaGlass: () => [
    { tone: 'a', contours: shape([[-0.2, -0.4], [-0.16, -0.18], [-0.11, -0.02], [-0.19, 0.16], [-0.14, 0.3], [0.14, 0.3], [0.19, 0.16], [0.11, -0.02], [0.16, -0.18], [0.2, -0.4]]) },
    { tone: 'c', contours: rectPath(-0.145, -0.34, 0.29, 0.07) },
    { tone: 'a', contours: ellipse(0, 0.38, 0.36, 0.055, 24) },
  ],
  needle: () => [
    { tone: 'a', contours: line([[-0.34, 0.4], [0.3, -0.34]], 0.05) },
    { tone: 'c', contours: line([[0.21, -0.235], [0.27, -0.305]], 0.018) },
    { tone: 'b', contours: line(curve([[0.24, -0.27], [0.4, -0.05], [0.16, 0.14], [0.02, -0.12], [-0.24, -0.3], [-0.4, -0.1], [-0.2, 0.06]], 8), 0.032) },
  ],
  key: () => [
    { tone: 'a', contours: [...line(ellipse(-0.27, 0, 0.14, 0.14, 20)[0].concat([[-0.13, 0]]), 0.075), ...rectPath(-0.12, -0.035, 0.56, 0.07), ...rectPath(0.22, 0, 0.065, 0.17), ...rectPath(0.36, 0, 0.065, 0.13)] },
  ],
  fish: () => [
    { tone: 'a', contours: [...shape([[-0.44, 0], [-0.2, -0.17], [0.1, -0.13], [0.27, 0], [0.1, 0.13], [-0.2, 0.17]]), ...shape([[0.2, 0], [0.45, -0.19], [0.38, 0], [0.45, 0.19]], 4)] },
    { tone: 'c', contours: [...ellipse(-0.31, -0.03, 0.026, 0.026, 10), ...line(curve([[-0.18, -0.12], [-0.13, 0], [-0.18, 0.12]], 5), 0.026)] },
  ],
  wheat: () => {
    const c = line(curve([[0, 0.46], [0.02, 0.1], [0, -0.3]], 6), 0.035);
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) c.push(...move(ellipse(0, 0, 0.05, 0.11, 14), s * 0.095, 0.1 - i * 0.14, 1, s * 0.55));
    c.push(...ellipse(0, -0.39, 0.045, 0.1, 14));
    return [{ tone: 'a', contours: c }];
  },
  comb: () => [
    { tone: 'a', contours: [...roundRect(-0.42, -0.2, 0.84, 0.15, 0.05), ...Array.from({ length: 11 }, (_, i) => rectPath(-0.4 + i * 0.0755, -0.08, 0.042, i < 1 || i > 9 ? 0.32 : 0.28)[0])] },
  ],
  pot: () => [
    { tone: 'a', contours: [...roundRect(-0.3, 0, 0.6, 0.34, 0.1), ...roundRect(-0.35, -0.08, 0.7, 0.06, 0.02), ...line([[-0.3, 0.1], [-0.43, 0.1]], 0.06), ...line([[0.3, 0.1], [0.43, 0.1]], 0.06)] },
    { tone: 'b', contours: [-0.13, 0.13].flatMap((x) => line(curve([[x, -0.16], [x + 0.06, -0.24], [x - 0.04, -0.33], [x + 0.03, -0.43]], 6), 0.04)) },
  ],
  boot: () => [
    { tone: 'a', contours: shape([[-0.2, -0.42], [0.1, -0.42], [0.09, -0.05], [0.2, 0.06], [0.4, 0.13], [0.42, 0.26], [-0.22, 0.26]], 6) },
    { tone: 'b', contours: [...rectPath(-0.24, 0.27, 0.68, 0.06), ...rectPath(-0.24, 0.31, 0.18, 0.09)] },
    { tone: 'c', contours: [-0.28, -0.19, -0.1].flatMap((y) => line([[0, y], [0.1, y + 0.01]], 0.026)) },
  ],
  crescentPastry: () => [
    { tone: 'a', contours: shape([[-0.42, 0.2], [-0.36, -0.12], [-0.12, -0.3], [0.12, -0.3], [0.36, -0.12], [0.42, 0.2], [0.3, 0.2], [0.16, 0.02], [-0.16, 0.02], [-0.3, 0.2]], 6) },
    { tone: 'c', contours: [[-0.27, 0.0, -0.33, -0.14], [-0.1, 0.01, -0.13, -0.3], [0.1, 0.01, 0.13, -0.3], [0.27, 0.0, 0.33, -0.14]].flatMap(([a, b, c, d]) => line([[a, b], [c, d]], 0.024)) },
  ],
  cat: () => [
    { tone: 'a', contours: [...shape([[-0.2, 0.42], [-0.24, 0.12], [-0.13, -0.08], [0.1, -0.06], [0.2, 0.16], [0.18, 0.42]], 6), ...ellipse(-0.08, -0.2, 0.15, 0.135, 20), [[-0.22, -0.24], [-0.2, -0.43], [-0.08, -0.32]], [[-0.04, -0.33], [0.07, -0.42], [0.07, -0.22]], ...line(curve([[0.14, 0.38], [0.36, 0.34], [0.38, 0.12], [0.3, 0.02]], 6), 0.065)] },
  ],
  apple: () => [
    { tone: 'a', contours: shape([[0, -0.16], [0.2, -0.22], [0.34, -0.04], [0.26, 0.26], [0.1, 0.38], [0, 0.34], [-0.1, 0.38], [-0.26, 0.26], [-0.34, -0.04], [-0.2, -0.22]], 5) },
    { tone: 'b', contours: [...line([[0, -0.16], [0.03, -0.36]], 0.04), ...move(ellipse(0, 0, 0.12, 0.05, 14), 0.15, -0.34, 1, -0.4)] },
  ],
  thimble: () => [
    { tone: 'a', contours: [...shape([[-0.2, 0.28], [-0.16, -0.18], [-0.08, -0.32], [0.08, -0.32], [0.16, -0.18], [0.2, 0.28]], 5), ...rectPath(-0.24, 0.28, 0.48, 0.09)] },
    { tone: 'c', contours: [-0.16, -0.04, 0.08].flatMap((y, i) => [-0.09, 0, 0.09].flatMap((x) => ellipse(x + (i % 2 ? 0.02 : -0.02), y, 0.02, 0.02, 8))) },
  ],
  teapot: () => [ // two-storey kettle and pot
    { tone: 'a', contours: [...roundRect(-0.24, 0.04, 0.48, 0.34, 0.12), ...roundRect(-0.16, -0.22, 0.32, 0.24, 0.09), ...rectPath(-0.05, -0.3, 0.1, 0.06), ...line(curve([[0.2, 0.26], [0.36, 0.14], [0.4, 0.02]], 5), 0.06), ...line(curve([[0.14, -0.08], [0.26, -0.14], [0.3, -0.22]], 5), 0.045), ...line(curve([[-0.22, 0.1], [-0.4, 0.14], [-0.38, 0.3], [-0.22, 0.3]], 5), 0.05), ...line(curve([[-0.15, -0.17], [-0.29, -0.15], [-0.28, -0.03], [-0.15, -0.02]], 5), 0.04)] },
    { tone: 'c', contours: line([[-0.2, 0.03], [0.2, 0.03]], 0.018) },
  ],
  hat: () => [
    { tone: 'a', contours: [...ellipse(0, 0.2, 0.44, 0.1, 30), ...shape([[-0.25, 0.18], [-0.22, -0.18], [-0.1, -0.26], [0, -0.2], [0.1, -0.26], [0.22, -0.18], [0.25, 0.18]], 5)] },
    { tone: 'b', contours: rectPath(-0.245, 0.04, 0.49, 0.09) },
  ],
  umbrella: () => [
    { tone: 'a', contours: [...shape([[-0.44, 0.02], [-0.3, -0.24], [0, -0.36], [0.3, -0.24], [0.44, 0.02], [0.3, -0.05], [0.15, 0.02], [0, -0.05], [-0.15, 0.02], [-0.3, -0.05]], 5), ...line(curve([[0, -0.4], [0, 0.32], [0.07, 0.42], [0.15, 0.34]], 6), 0.045)] },
  ],
  clock: () => [
    { tone: 'a', contours: ellipse(0, 0, 0.42, 0.42, 40) },
    { tone: 'c', contours: [ellipse(0, 0, 0.35, 0.35, 40)[0]] },
    { tone: 'a', contours: [...line([[0, 0.02], [0, -0.24]], 0.05), ...line([[0, 0], [0.17, 0.09]], 0.05), ...[0, 1, 2, 3].flatMap((i) => ellipse(0.29 * Math.cos((i * T) / 4), 0.29 * Math.sin((i * T) / 4), 0.026, 0.026, 8))] },
  ],
  spool: () => [
    { tone: 'a', contours: [...roundRect(-0.26, -0.38, 0.52, 0.12, 0.03), ...roundRect(-0.26, 0.26, 0.52, 0.12, 0.03), ...rectPath(-0.13, -0.28, 0.26, 0.56)] },
    { tone: 'b', contours: [-0.2, -0.1, 0, 0.1, 0.2].flatMap((y) => line([[-0.19, y + 0.025], [0.19, y - 0.025]], 0.07)) },
  ],
  hammer: () => [
    { tone: 'a', contours: [...move(rectPath(-0.045, -0.2, 0.09, 0.66), 0, 0, 1, 0.6), ...move(shape([[-0.24, -0.3], [0.1, -0.31], [0.25, -0.24], [0.1, -0.17], [-0.24, -0.16]], 4), 0, 0, 1, 0.6)] },
  ],
  bird: () => [
    { tone: 'a', contours: [...shape([[-0.42, 0.04], [-0.26, -0.12], [-0.06, -0.08], [0.12, 0.02], [0.44, 0.1], [0.1, 0.2], [-0.14, 0.2], [-0.3, 0.08]], 6), ...shape([[-0.08, -0.04], [0.06, -0.36], [0.24, -0.4], [0.16, 0.04]], 5)] },
    { tone: 'c', contours: ellipse(-0.27, -0.02, 0.022, 0.022, 8) },
  ],
  lemon: () => [
    { tone: 'a', contours: [...move(ellipse(0, 0, 0.36, 0.25, 30), 0, 0.04, 1, -0.35), ...move(ellipse(0, 0, 0.08, 0.06, 12), 0.34, -0.09, 1, -0.35)] },
    { tone: 'b', contours: move(shape([[0, 0], [0.14, -0.1], [0.32, -0.08], [0.2, 0.05]], 5), -0.3, -0.2) },
  ],
  pretzel: () => [
    { tone: 'a', contours: line(curve([[-0.23, 0.23], [-0.1, 0.13], [0.03, -0.02], [0.09, -0.18], [0.24, -0.31], [0.41, -0.2], [0.4, 0.03], [0.24, 0.25], [0, 0.33], [-0.24, 0.25], [-0.4, 0.03], [-0.41, -0.2], [-0.24, -0.31], [-0.09, -0.18], [-0.03, -0.02], [0.1, 0.13], [0.23, 0.23]], 7), 0.08) },
  ],
  tankard: () => [
    { tone: 'a', contours: [...roundRect(-0.26, -0.18, 0.4, 0.56, 0.05), ...line(curve([[0.12, -0.08], [0.36, -0.08], [0.36, 0.24], [0.12, 0.26]], 7), 0.07)] },
    { tone: 'b', contours: [...ellipse(-0.18, -0.22, 0.11, 0.09, 14), ...ellipse(-0.04, -0.27, 0.13, 0.1, 14), ...ellipse(0.09, -0.21, 0.09, 0.08, 14)] },
  ],
  wave: () => [
    { tone: 'a', contours: [-0.16, 0.04, 0.24].flatMap((y) => line(curve([[-0.42, y], [-0.27, y - 0.11], [-0.14, y], [0, y - 0.11], [0.14, y], [0.27, y - 0.11], [0.42, y]], 5), 0.06)) },
  ],
};
export const EMBLEM_KEYS = Object.freeze(Object.keys(marks));

/** Adds a mark: a function returning `[{ tone: 'a'|'b'|'c', contours }]` in a unit box centred on 0, 0 with v downwards. */
export function registerEmblem(key, draw) {
  if (Object.hasOwn(marks, key)) throw new RangeError(`registerEmblem: "${key}" exists already`);
  if (typeof draw !== 'function') throw new RangeError(`registerEmblem: "${key}" needs a drawing function`);
  marks[key] = draw;
  return key;
}

/** Initials in a roundel. */
export function roundel(letters, face = 'roman') {
  const t = setText(face, letters, { cap: 0.34 });
  return [
    { tone: 'a', contours: ellipse(0, 0, 0.48, 0.48, 44) },
    { tone: 'c', contours: [ellipse(0, 0, 0.42, 0.42, 44)[0], ellipse(0, 0, 0.395, 0.395, 44)[0].reverse()] },
    { tone: 'c', contours: move(t.contours, -t.width / 2, 0.17) },
  ];
}

/** Draws a mark on a sheet. tones: { a, b, c } colours; c defaults to the ground colour. */
export function drawEmblem(sheet, mark, u, v, size, tones, opts) {
  const layers = typeof mark === 'string' ? marks[mark]?.() : mark;
  if (!layers) throw new RangeError(`drawEmblem: unknown mark "${mark}"`);
  for (const l of layers) sheet.fill(move(l.contours, u, v, size), tones[l.tone] ?? tones.a, opts);
}
