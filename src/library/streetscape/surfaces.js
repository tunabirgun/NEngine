/**
 * NEngine Ground and Wall Surfaces
 *
 * Paving, road and masonry as pure functions of position in metres. `surfaceMaterial(key, options)`
 * gives `at(u, v)` as `[r, g, b]` and `at.cell(u, v)`, the centre of the stone, brick or slab under a
 * point, so that repairs can end on whole units. `registerSurface` adds a local material.
 */

import { hash2 } from '../../core/math.js';
import { rgb, mix, step, noise, fbm, clamp01 } from './raster.js';

const lay = (joint, unit, k, grain) => [mix(joint[0], unit[0], k) + grain, mix(joint[1], unit[1], k) + grain, mix(joint[2], unit[2], k) + grain];
const turned = (angle) => { const c = Math.cos(angle), s = Math.sin(angle); return [(u, v) => [u * c + v * s, v * c - u * s], (p, q) => [p * c - q * s, p * s + q * c]]; };

/**
 * Courses of units with half (or random) offset. Units wander a little in size, corners are rounded.
 * settle: metres by which courses have sunk or crept, in places only. arc: { lane, rise } lays the courses in segments of a circle, lane by lane.
 */
function coursed({ unit = [0.11, 0.1], joint = 0.012, tone, jointTone, vary = 26, warm = 8, offset = 0.5, angle = 0, wander = 0.2, settle = 0, arc = null, seed = 1, round = 0.3, moss = 0, light = 0, lightTone = '#D9D5C8' }) {
  const [fwd, back] = turned(angle), T = rgb(tone), J = rgb(jointTone), L = rgb(lightTone), M = [92, 104, 66];
  const creep = (p, q0) => (settle ? settle * 2 * (noise(p * 0.9, q0 * 0.7, seed + 31) - 0.5) * step(0.4, 0.75, noise(p * 0.5, q0 * 0.5, seed + 33)) + settle * 0.35 * (noise(p * 4.5, 1, seed + 37) - 0.5) : 0) - (arc ? arc.rise * (1 - (2 * (((p / arc.lane) % 1 + 1) % 1) - 1) ** 2) : 0);
  const find = (u, v) => {
    let [p, q] = fwd(u, v);
    q += creep(p, q);
    const row = Math.floor(q / unit[1]), shift = row * offset + wander * hash2(row, 5, seed), x = p / unit[0] + shift, col = Math.floor(x);
    const a = wander * 0.5 * (hash2(col, row, seed + 1) - 0.5), b = wander * 0.5 * (hash2(col + 1, row, seed + 1) - 0.5);
    const cell = x - col < a ? col - 1 : x - col > 1 + b ? col + 1 : col;
    const lo = cell + wander * 0.5 * (hash2(cell, row, seed + 1) - 0.5), hi = cell + 1 + wander * 0.5 * (hash2(cell + 1, row, seed + 1) - 0.5);
    return { row, cell, dx: Math.min(x - lo, hi - x) * unit[0], dy: Math.min(q - row * unit[1], (row + 1) * unit[1] - q), cx: ((lo + hi) / 2 - shift) * unit[0], cy: (row + 0.5) * unit[1], p, q };
  };
  const at = (u, v) => {
    const c = find(u, v), r = Math.min(unit[0], unit[1]) * round, e = c.dx < r && c.dy < r ? r - Math.hypot(r - c.dx, r - c.dy) : Math.min(c.dx, c.dy);
    const k = step(joint * 0.35, joint * 0.35 + 0.007, e - joint * 0.25 * noise(u * 60, v * 60, seed));
    const n = (hash2(c.cell, c.row, seed + 2) - 0.5) * vary, w = (hash2(c.cell, c.row, seed + 3) - 0.5) * warm;
    const isLight = light && hash2(c.cell, c.row, seed + 4) < light, b = isLight ? L : T;
    const crown = 5 * step(0, 0.03, e), g = (noise(u * 70, v * 70, seed + 5) - 0.5) * 9;
    const m = moss * step(0.45, 0.7, fbm(u * 1.4, v * 1.4, seed + 6)), jt = [mix(J[0], M[0], m), mix(J[1], M[1], m), mix(J[2], M[2], m)];
    return lay(jt, [b[0] + n * (isLight ? 0.4 : 1) + w + crown, b[1] + n * (isLight ? 0.4 : 1) + crown, b[2] + n * (isLight ? 0.4 : 1) - w + crown], k, g * (0.4 + 0.6 * k));
  };
  at.cell = (u, v) => { const c = find(u, v); return back(c.cx, c.cy - creep(c.p, c.cy)); };
  at.key = (u, v) => { const c = find(u, v); return [c.cell, c.row]; };
  return at;
}

const plain = (tone, seed, { broad = 14, fine = 10, scale = 2.2, streak = 0 } = {}) => {
  const T = rgb(tone);
  const at = (u, v) => { const n = (fbm(u * scale, v * scale, seed) - 0.5) * broad * 2 + (noise(u * 95, v * 95, seed + 1) - 0.5) * fine + (streak ? (noise(u * 60, v * 5, seed + 2) - 0.5) * streak : 0); return [T[0] + n, T[1] + n, T[2] + n * 0.95]; };
  at.cell = (u, v) => [u, v];
  return at;
};

const surfaces = {
  // ground
  basalt: (o = {}) => coursed({ unit: [0.13, 0.115], joint: 0.02, tone: '#6E716E', jointTone: '#45423A', vary: 34, moss: 0.4, round: 0.36, wander: 0.5, settle: 0.05, ...o }),
  granite: (o = {}) => coursed({ unit: [0.11, 0.1], joint: 0.013, tone: '#9C9D92', jointTone: '#5C5A50', settle: 0.035, wander: 0.34, moss: 0.35, ...o }),
  cubes: (o = {}) => coursed({ unit: [0.085, 0.085], joint: 0.009, tone: '#85867F', jointTone: '#5A584F', vary: 20, settle: 0.02, wander: 0.26, light: 0.05, moss: 0, ...o }),
  interlock: (o = {}) => { // zigzag concrete block
    const { tone = '#A09D94', jointTone = '#6B685F', seed = 1, angle = 0, second = null, secondShare = 0 } = o, [fwd, back] = turned(angle), T = rgb(tone), J = rgb(jointTone), Q = second && rgb(second), W = 0.225, H = 0.1125;
    const find = (u, v) => { const [p, q0] = fwd(u, v), tri = Math.abs(((p / H) % 2 + 2) % 2 - 1), q = q0 + 0.022 * step(0.25, 0.75, tri), row = Math.floor(q / H), x = p / W + (row % 2) * 0.5, col = Math.floor(x); return { row, col, dx: Math.min(x - col, col + 1 - x) * W, dy: Math.min(q - row * H, (row + 1) * H - q), cx: (col + 0.5 - (row % 2) * 0.5) * W, cy: (row + 0.4) * H }; };
    const at = (u, v) => { const c = find(u, v), b = Q && hash2(c.col, c.row, seed + 8) < secondShare ? Q : T, n = (hash2(c.col, c.row, seed) - 0.5) * 15 + (noise(u * 80, v * 80, seed) - 0.5) * 8; return lay(J, [b[0] + n, b[1] + n, b[2] + n], step(0.002, 0.008, Math.min(c.dx, c.dy)), 0); };
    at.cell = (u, v) => { const c = find(u, v); return back(c.cx, c.cy); };
    return at;
  },
  paver: (o = {}) => coursed({ unit: [0.2, 0.1], joint: 0.007, tone: '#7B5449', jointTone: '#4A413A', vary: 26, warm: 12, wander: 0, round: 0.05, ...o }),
  brickOnEdge: (o = {}) => coursed({ unit: [0.065, 0.21], joint: 0.012, tone: '#85503F', jointTone: '#857D70', vary: 32, wander: 0.1, round: 0.06, ...o }),
  slabs: (o = {}) => coursed({ unit: [0.3, 0.3], joint: 0.008, tone: '#A7A398', jointTone: '#67635A', vary: 18, offset: 0, wander: 0, round: 0.03, ...o }),
  asphalt: ({ years = 8, seed = 1, tone } = {}) => { // black when laid, greys as the binder wears off the stone
    const k = clamp01(years / 25), base = tone ? rgb(tone) : [mix(44, 104, k), mix(43, 101, k), mix(43, 95, k)], at = (u, v) => { const n = (fbm(u * 3, v * 3, seed) - 0.5) * 16, g = noise(u * 85, v * 85, seed + 1), s = 14 * step(0.62, 0.92, g) * (0.7 + k) - 8 * step(0.35, 0.1, g) + n; return [base[0] + s, base[1] + s, base[2] + s]; };
    at.cell = (u, v) => [u, v];
    return at;
  },
  concrete: ({ years = 10, seed = 1, tone } = {}) => plain(tone ?? [mix(176, 134, clamp01(years / 40)), mix(172, 129, clamp01(years / 40)), mix(160, 116, clamp01(years / 40))], seed, { broad: 15, streak: 7 }),
  marble: ({ seed = 1, tone = '#D3CFC4' } = {}) => { const p = plain(tone, seed, { broad: 7, fine: 4 }); const at = (u, v) => { const c = p(u, v), w = Math.abs(Math.sin(u * 9 + 5 * v + 3.4 * fbm(u * 5, v * 5, seed + 3))), d = w < 0.13 ? -34 * (1 - w / 0.13) : 0; return [c[0] + d, c[1] + d, c[2] + d * 0.85]; }; at.cell = (u, v) => [u, v]; return at; },
  tactile: ({ seed = 1, tone = '#C79A2E', bars = true } = {}) => { // yellow guiding tiles, 0.3 m
    const T = rgb(tone), at = (u, v) => { const x = ((u % 0.3) + 0.3) % 0.3, y = ((v % 0.3) + 0.3) % 0.3, j = Math.min(x, y, 0.3 - x, 0.3 - y), r = bars ? Math.abs(((y / 0.075) % 1) - 0.5) < 0.24 && x > 0.025 && x < 0.275 : Math.hypot(((x / 0.06) % 1) - 0.5, ((y / 0.06) % 1) - 0.5) < 0.3, n = (hash2(Math.floor(u / 0.3), Math.floor(v / 0.3), seed) - 0.5) * 26 + (noise(u * 60, v * 60, seed) - 0.5) * 8, k = j < 0.005 ? -70 : r ? 13 : -10; return [T[0] + n + k, T[1] + n + k, T[2] + n * 0.6 + k * 0.6]; };
    at.cell = (u, v) => [(Math.floor(u / 0.3) + 0.5) * 0.3, (Math.floor(v / 0.3) + 0.5) * 0.3];
    return at;
  },
  // walls
  thinBrick: (o = {}) => coursed({ unit: [0.27, 0.068], joint: 0.032, tone: '#7F4E40', jointTone: '#968A78', vary: 34, warm: 12, wander: 0.5, round: 0.2, ...o }),
  redBrick: (o = {}) => coursed({ unit: [0.235, 0.077], joint: 0.013, tone: '#884B3A', jointTone: '#8E8475', vary: 30, warm: 10, wander: 0.05, round: 0.05, ...o }),
  hollowBlock: ({ seed = 1, tone = '#A5644A', onSide = 0 } = {}) => { // clay block, scored face, fat grey mortar; whole courses laid on their side show the holes
    const b = coursed({ unit: [0.255, 0.2], joint: 0.024, tone, jointTone: '#8F897D', vary: 28, wander: 0.08, round: 0.03, seed }), at = (u, v) => {
      const c = b(u, v), [cx, cy] = b.cell(u, v), x = u - cx, y = v - cy, side = hash2(3, Math.round(cy * 40), seed + 6) < onSide;
      if (Math.abs(x) > 0.105 || Math.abs(y) > 0.08) return c;
      const d = side ? (Math.abs(((x + 0.105) / 0.052) % 1 - 0.5) < 0.32 && Math.abs(((y + 0.08) / 0.053) % 1 - 0.5) < 0.32 ? -78 : 5) : Math.abs(((y + 0.08) / 0.027) % 1 - 0.5) < 0.14 ? -19 : 0;
      return [c[0] + d, c[1] + d * 0.8, c[2] + d * 0.7];
    };
    at.cell = b.cell; at.key = b.key; return at;
  },
  briquette: (o = {}) => coursed({ unit: [0.4, 0.2], joint: 0.014, tone: '#98958B', jointTone: '#77736A', vary: 17, warm: 4, wander: 0.03, round: 0.02, ...o }),
  banded: ({ seed = 1 } = {}) => { // stone courses between three of thin brick
    const brick = surfaces.thinBrick({ seed }), stone = coursed({ unit: [0.31, 0.17], joint: 0.028, tone: '#A89C84', jointTone: '#968B78', vary: 26, wander: 0.5, round: 0.25, seed: seed + 5 }), at = (u, v) => { const k = ((v % 0.374) + 0.374) % 0.374; return k < 0.204 ? brick(u, Math.floor(v / 0.374) * 0.204 + k) : stone(u, Math.floor(v / 0.374) * 0.17 + k - 0.204); };
    at.cell = (u, v) => [u, v]; return at;
  },
  render: ({ tone = '#C9858A', seed = 1, trowel = 6 } = {}) => { const p = plain(tone, seed, { broad: 13, fine: 5, scale: 1.7 }); const at = (u, v) => { const c = p(u, v), w = 2.4 * noise(u * 0.8, v * 0.8, seed + 8), a = (noise((u * Math.cos(w) + v * Math.sin(w)) * 2.6, (v * Math.cos(w) - u * Math.sin(w)) * 26, seed + 9) - 0.5) * trowel * (0.3 + 0.8 * step(0.45, 0.75, noise(u * 1.8, v * 1.8, seed + 10))); // float strokes that change direction from one reach to the next
      return [c[0] + a, c[1] + a, c[2] + a]; }; at.cell = (u, v) => [u, v]; return at; },
  cement: ({ years = 12, seed = 1 } = {}) => surfaces.render({ tone: [mix(168, 132, clamp01(years / 40)), mix(163, 126, clamp01(years / 40)), mix(150, 113, clamp01(years / 40))], seed, trowel: 9 }),
  timber: ({ tone = '#6B4C37', seed = 1 } = {}) => { const T = rgb(tone), at = (u, v) => { const n = (noise(u * 2.4, v * 55, seed) - 0.5) * 28, j = ((v % 0.16) + 0.16) % 0.16 < 0.008 ? -30 : 0; return [T[0] + n + j, T[1] + n * 0.85 + j, T[2] + n * 0.7 + j]; }; at.cell = (u, v) => [u, v]; return at; },
  // regional paving
  mosaic: (o = {}) => { // small limestone cubes with a dark pattern: 'waves' or 'bands'
    const { pattern = 'waves', dark = '#3A3835', period = 1.1, ...rest } = o, light = coursed({ unit: [0.058, 0.058], joint: 0.007, tone: '#CFCABB', jointTone: '#8B8677', vary: 18, warm: 5, wander: 0.5, settle: 0.012, round: 0.3, ...rest }), D = rgb(dark);
    const on = (u, v) => { const q = v / period + (pattern === 'waves' ? 0.28 * Math.sin((u / period) * Math.PI) : 0); return ((q % 1) + 1) % 1 < 0.42; };
    const at = (u, v) => { const c = light(u, v), [a, b] = light.cell(u, v); return on(a, b) && c[0] > 150 ? [D[0] + (c[0] - 205) * 0.8, D[1] + (c[1] - 200) * 0.8, D[2] + (c[2] - 185) * 0.8] : c; };
    at.cell = light.cell; at.key = light.key; return at;
  },
  flagstone: (o = {}) => coursed({ unit: [0.74, 0.5], joint: 0.012, tone: '#A29A86', jointTone: '#5E594D', vary: 22, warm: 12, wander: 0.6, round: 0.02, ...o }),
  clinker: (o = {}) => coursed({ unit: [0.22, 0.056], joint: 0.006, tone: '#7C4A3C', jointTone: '#4D443C', vary: 32, warm: 14, wander: 0.05, round: 0.04, ...o }),
};
export const SURFACE_KEYS = Object.freeze(Object.keys(surfaces));

/** Adds a surface: a function of its options returning `at(u, v)` with `at.cell(u, v)`. */
export function registerSurface(key, make) {
  if (Object.hasOwn(surfaces, key)) throw new RangeError(`registerSurface: "${key}" exists already`);
  const at = make({ seed: 1 });
  if (typeof at !== 'function' || typeof at.cell !== 'function') throw new RangeError(`registerSurface: "${key}" must return at(u, v) with at.cell(u, v)`);
  surfaces[key] = make;
  return key;
}
export function surfaceMaterial(key, options) {
  if (!Object.hasOwn(surfaces, key)) throw new RangeError(`surfaceMaterial: unknown surface "${key}" (expected ${Object.keys(surfaces).join(', ')})`);
  return surfaces[key](options);
}
