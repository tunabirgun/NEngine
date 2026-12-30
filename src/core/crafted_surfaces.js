/** Periodic surface fields. Colour is sRGB, relief is in millimetres. */
import { ease, hash2, lerp, smoothNoise2, tau } from './math.js';

const fract = x => x - Math.floor(x);
const edge = x => Math.min(fract(x), 1 - fract(x));
const wrap = (i, n) => ((i % n) + n) % n;
const noise = (u, v, cols, rows, seed) => smoothNoise2(u, v, cols, rows, seed) - 0.5;

function travertine(u, v) {
  // Vein-cut bedding, with pockets concentrated in the softer bands.
  const bed = v + 0.045 * noise(u, v, 3, 3, 501) + 0.012 * noise(u, v, 7, 5, 502);
  const band = noise(u, bed, 3, 19, 503);
  const vein = noise(u, bed, 7, 66, 504);
  const pore = ease(0.26, 0.49, noise(u, bed, 101, 91, 505) + 0.34 * band + 0.18 * vein);
  const relief = 0.22 * vein - 1.2 * pore;
  return { tone: 27 * band + 15 * vein - 33 * pore, relief, ao: 1 - 0.34 * pore, rough: 0.74 + 0.16 * pore };
}

function terracotta(u, v) {
  // Four half-staggered courses. Only the exposed lap is visible.
  const y = v * 4 + 0.5, row = wrap(Math.floor(y), 4);
  const x = u * 4 + 0.25 + (row % 2) / 2;
  const side = ease(0, 0.025, edge(x));
  const toe = ease(0, 0.042, edge(y));
  const face = toe * side;
  const arc = 4 * fract(x) * (1 - fract(x));
  const kiln = hash2(wrap(Math.floor(x), 4), row, 511) - 0.5;
  const wash = noise(u, v, 15, 11, 512);
  const lip = (1 - fract(y)) * toe;
  return {
    tone: 20 * kiln + 11 * wash + 8 * arc - 38 * (1 - face) - 12 * fract(y) ** 5,
    relief: face * (1.5 + 2.3 * arc) + 3.5 * lip + 0.3 * wash,
    ao: 0.56 + 0.44 * face, rough: 0.92 - 0.20 * face + 0.05 * kiln,
  };
}

function flutedGlass(u) {
  // Sixteen vertical reeds in 192 mm. Narrow valleys separate the rounded crowns.
  const t = 2 * fract(u * 16 + 0.5) - 1;
  const crown = Math.sqrt(1 - t * t);
  return { tone: (crown - 0.75) * 26, relief: 1.9 * crown, rough: 0.04 + 0.075 * (1 - crown) };
}

function herringboneOak(u, v) {
  // Rotate into 70 mm squares. Ten diagonals alternate five-square blocks.
  // Hash each block's wrapped starting cell so grain follows it across repeats.
  const p = (u + v) * 10, q = (v - u) * 10;
  const i = Math.floor(p), j = Math.floor(q), k = wrap(i - j, 10);
  const alongX = k < 5;
  const x0 = alongX ? i - k : i, y0 = alongX ? j : j - (9 - k);
  const s = (alongX ? p - x0 : q - y0) / 5;
  const t = alongX ? q - y0 : p - x0;
  const id = wrap(x0, 10) + 10 * wrap(y0, 10);
  const plank = hash2(id, 0, 521) - 0.5;
  const heart = t + 0.065 * noise(s, t, 2, 3, 530 + id);
  const fibre = noise(s, heart, 3, 21, 630 + id);
  const ring = Math.sin(tau * (heart * 8 + 0.34 * noise(s, t, 3, 2, 730 + id)));
  const bevel = ease(0, 0.046, Math.min(5 * edge(s), edge(t)));
  return {
    tone: 35 * plank + 14 * fibre + 3 * ring - 43 * (1 - bevel),
    relief: 0.88 * bevel + 0.18 * fibre + 0.04 * ring,
    ao: 0.7 + 0.3 * bevel, rough: 0.72 - 0.23 * bevel + 0.09 * plank,
  };
}

function verdigris(u, v) {
  const streak = noise(u, v, 39, 5, 841);
  const fleck = noise(u, v, 74, 66, 842);
  const scale = noise(u, v, 5, 5, 843) + 0.46 * noise(u, v, 16, 16, 844);
  const oxide = ease(-0.31, 0.07, scale + 0.36 * streak + 0.31 * fleck);
  return {
    tone: 31 * scale + 14 * streak + 18 * fleck, relief: 0.33 * oxide + 0.27 * fleck,
    accent: 1 - oxide, metal: 1 - oxide, rough: lerp(0.35, 0.77, oxide),
  };
}

function zellige(u, v) {
  const x = u * 5 + 0.5 + 0.016 * noise(u, v, 6, 32, 851);
  const y = v * 5 + 0.5 + 0.016 * noise(u, v, 32, 6, 852);
  const col = wrap(Math.floor(x), 5), row = wrap(Math.floor(y), 5);
  const kiln = hash2(col, row, 853) - 0.5;
  const facet = (fract(x) - 0.5) * (hash2(col, row, 854) - 0.5)
    + (fract(y) - 0.5) * (hash2(col, row, 855) - 0.5);
  const d = Math.min(edge(x), edge(y));
  const glaze = ease(0.005, 0.018, d);
  const bevel = ease(0, 0.049, d);
  const ripple = noise(u, v, 16, 16, 856) + 0.15 * noise(u, v, 48, 48, 857);
  return {
    tone: (35 * kiln + 13 * ripple - 11 * (1 - bevel)) * glaze,
    relief: bevel * (1.95 + 0.83 * kiln + 2.1 * facet + 0.51 * ripple),
    accent: 1 - glaze, ao: glaze, rough: lerp(0.91, 0.27 + 0.09 * kiln, glaze),
  };
}

export const CRAFTED_SURFACES = Object.freeze({
  travertine: { tile: [0.96, 0.48], pixels: [384, 192], sample: travertine },
  terracotta: { tile: [0.66, 0.4], pixels: [320, 192], sample: terracotta },
  flutedGlass: { tile: [0.192, 0.096], pixels: [256, 8], sample: flutedGlass },
  herringboneOak: { tile: [0.7 * Math.SQRT2, 0.7 * Math.SQRT2], pixels: [512, 512], sample: herringboneOak },
  verdigris: { tile: [0.6, 0.6], pixels: [256, 256], sample: verdigris, accent: '#A36947' },
  zellige: { tile: [0.5, 0.5], pixels: [320, 320], sample: zellige, accent: '#BDAF95' },
});
