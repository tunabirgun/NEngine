/**
 * NEngine Weathering of Painted Sheets
 *
 *   weatherSheet(sheet, [['sun', 0.5], ['runs', 0.4], ['chips', 0.4], ['threads', 0.6]], { nails, seed })
 *
 * One function and a list of effects, laid over a finished sheet in the order given. Every effect is a pure
 * function of position and seed. Amounts run from 0 to 1.
 *
 *   sun        colours bleach to a chalky tone, reds most and blues least, more on the side that faces the sun
 *   runs       water stands under the top edge and runs down in thin dirty lines; dirt gathers at the foot
 *   scratches  a few fine lines down to the primer
 *   chips      paint or enamel gone to the metal at the nails, the corners and the edges, with a rusty rim
 *   breaks     larger pieces broken out of the edge
 *   threads    thin threads of rust that run down from the nails
 *   specks     small flecks of paint, gold or film gone everywhere, more towards the foot
 *   lifting    cut film shrunk and lifted from the ends of the sheet
 */

import { rgb, mix, step, noise, fbm, stream } from './raster.js';

const { min, max, exp, hypot, abs, cos, sin, round, PI } = Math;
const toward = (c, t, a) => [mix(c[0], t[0], a), mix(c[1], t[1], a), mix(c[2], t[2], a)];

const EFFECTS = {
  sun(s, a, o, k) {
    s.adjust((u, v, c) => {
      const red = max(0, c[0] - max(c[1], c[2])) / 255, q = o.side === 'left' ? 1 - u / s.w : u / s.w;
      return toward(c, [226, 214, 192], a * (0.13 + 0.3 * red) * (0.55 + 0.6 * q) * (0.75 + 0.5 * fbm(u * 3, v * 4, k)));
    });
  },
  runs(s, a, o, k) {
    s.adjust((u, v, c) => {
      const line = step(0.66, 0.9, noise(u * 15, v * 0.6, k + 3)) * exp(-v / (s.h * 0.6)), foot = step(0.8, 1, v / s.h) * noise(u * 7, v * 9, k + 4), q = a * (0.2 + 0.4 * a) * (0.6 * line + 0.4 * foot);
      return q > 0.01 ? toward(c, o.dirt, q) : null;
    });
  },
  scratches(s, a, o, k) {
    const r = stream(k + 17);
    for (let i = 0; i < round(5 * a); i++) { const x = r.range(0.1, 0.9) * s.w, y = r.range(0.15, 0.85) * s.h, l = r.range(0.04, 0.13), t = r.range(-0.5, 0.5); s.line([[x, y], [x + l * cos(t), y + l * sin(t)]], 0.0016, o.primer, { alpha: 0.5 }); }
  },
  chips(s, a, o, k) {
    s.adjust((u, v, c) => {
      const e = min(u, s.w - u, v, s.h - v), corner = hypot(min(u, s.w - u), min(v, s.h - v));
      let near = 0.4 * exp(-e / (0.002 + 0.004 * a)) + 0.44 * exp(-corner / (0.012 + 0.03 * a)) + 0.24 * exp(-e / (0.006 + 0.022 * a * a)) * step(0.56, 0.8, noise(u * 9, v * 9, k + 8));
      for (const [x, y] of o.nails) near = max(near, 0.62 * exp(-hypot(u - x, v - y) / (0.008 + 0.018 * a * a)));
      const n = 0.62 * fbm(u * 46, v * 46, k + 7) + near * (0.55 + 0.75 * a) * min(1, a * 4), gone = step(0.74, 0.77, n), edge = step(0.69, 0.74, n) * (1 - gone) * 0.8;
      if (gone + edge < 0.01) return null;
      const p = toward(c, o.rim, edge), g = 22 * (noise(u * 90, v * 90, k) - 0.5);
      return toward(p, [o.metal[0] + g, o.metal[1] + g, o.metal[2] + g], gone);
    });
  },
  breaks(s, a, o, k) {
    const r = stream(k + 29);
    for (let i = 0; i < round(14 * a); i++) {
      const across = r() < 0.78, at = r(), low = r() < 0.62, x = across ? at * s.w : low ? 0 : s.w, y = across ? (low ? s.h : 0) : at * s.h, p = r.range(0.006, 0.013 + 0.012 * a), q = p * r.range(0.35, 0.7);
      const ring = Array.from({ length: 13 }, (_, j) => { const t = (j / 13) * 2 * PI, m = r.range(0.65, 1.25); return [x + (across ? p : q) * m * cos(t), y + (across ? q : p) * m * sin(t)]; });
      if (o.keepOff && x > o.keepOff[0] && x < o.keepOff[0] + o.keepOff[2] && y > o.keepOff[1] && y < o.keepOff[1] + o.keepOff[3]) continue;
      for (const [f, tone] of [[1.22, o.primer], [1, o.rim], [0.66, o.metal]]) s.fill([ring.map(([m, n]) => [x + (m - x) * f, y + (n - y) * f])], tone);
    }
  },
  threads(s, a, o, k) {
    const r = stream(k + 41), list = [];
    for (const [x, y] of o.nails) for (let i = 0; i < 2 + (r() > 0.5); i++) list.push([x + r.range(-0.006, 0.006), y + 0.004, min(s.h - y, (y > s.h * 0.6 ? 0.3 : 1) * r.range(0.05, 0.15) * (0.4 + 1.3 * a)), r.range(0.0011, 0.0021) * (0.7 + 1.2 * a * a), r.range(0, 9)]);
    s.adjust((u, v, c) => {
      let q = 0;
      for (const [x, y, l, w, n] of list) { const d = v - y; if (d < 0 || d > l || abs(u - x) > 0.012) continue; q = max(q, exp(-(((u - x - 0.0035 * (noise(v * 38, n, k) - 0.5)) / w) ** 2)) * (1 - (d / l) ** 1.6)); }
      q *= min(1, 3 * a) * (0.45 + 0.45 * a);
      return q > 0.01 ? toward(c, [122, 62, 30], q) : null;
    });
  },
  specks(s, a, o, k) {
    s.adjust((u, v, c) => { const q = step(0.79, 0.82, fbm(u * 42, v * 42, k + 9) + 0.12 * a * exp(-(s.h - v) / 0.03) - 0.06 * (1 - a)); return q > 0.01 ? toward(c, o.under, q) : null; });
  },
  lifting(s, a, o, k) {
    s.adjust((u, v, c) => { const q = step(0.86, 0.88, fbm(u * 24, v * 24, k + 3) + (0.1 + 0.25 * a) * exp(-min(u, s.w - u) / 0.012) - 0.05 * (1 - a)); return q > 0.01 ? toward(c, o.under, q) : null; });
  },
};
export const WEATHER_EFFECTS = Object.freeze(Object.keys(EFFECTS));

/** Adds an effect: draw(sheet, amount, options, seed). */
export function registerWeather(key, draw) {
  if (Object.hasOwn(EFFECTS, key)) throw new RangeError(`registerWeather: "${key}" exists already`);
  if (typeof draw !== 'function') throw new RangeError(`registerWeather: "${key}" needs a function (sheet, amount, options, seed)`);
  EFFECTS[key] = draw;
  return key;
}

/**
 * effects: [[key, amount], ...].
 *
 *   nails    [[u, v]] fixings on the sheet, where chips start and rust runs from
 *   side     'left' or 'right': the side that faces the sun
 *   metal, rim, primer, under, dirt  colours of the bare metal, its rusty rim, the primer, the ground under gold or film, and dirt
 *   keepOff  [u, v, w, h] field that `breaks` leaves alone
 */
export function weatherSheet(sheet, effects, { seed = 1, nails = [], side = 'right', metal = '#5B3A28', rim = '#8A4A25', primer = '#CFC7B4', under = '#26262A', dirt = '#4A3E30', keepOff = null } = {}) {
  const o = { nails, side, metal: rgb(metal), rim: rgb(rim), primer: rgb(primer), under: rgb(under), dirt: rgb(dirt), keepOff };
  for (const [key, amount] of effects) {
    if (!Object.hasOwn(EFFECTS, key)) throw new RangeError(`weatherSheet: unknown effect "${key}" (expected ${Object.keys(EFFECTS).join(', ')})`);
    if (!(amount >= 0 && amount <= 1)) throw new RangeError(`weatherSheet: ${key} must lie within 0 and 1 (got ${amount})`);
    if (amount) EFFECTS[key](sheet, amount, o, seed + 61);
  }
  return sheet;
}

/** List of effects for a painted or enamelled sheet from the result of `evalAgeing`. */
export const weatherOf = ({ bleach = 0, flake = 0, dirt = 0, rust = 0 }) => [['sun', bleach], ['runs', dirt], ['scratches', flake], ['chips', flake * 0.8], ['breaks', flake * 0.7], ['threads', rust]];
