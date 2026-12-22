/**
 * Stairs, platforms, railings, roofs, and the walks and porches composed from other parts.
 */

import { STAIR_LIMITS, TATAMI, stairPlan } from './rules.js';
import { bar, beam, block, blockOn, concat, move, plate, profileX, shell, slab, softBlock, sweep, turned, openingCurve, wallPieces } from './geometry.js';
import { begin, finish, oneOf, positive, seen } from './parts.js';
import { createArcade, createColonnade, createEntablature, createPediment } from './structure.js';
import { createVault } from './vaults.js';

const PI = Math.PI;
const { sin, cos, abs, min, max, round, hypot, tan } = Math;
const lerp = (a, b, t) => a + (b - a) * t;
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// ── Platforms and stairs ─────────────────────────────────────────────────────

/**
 * Stepped platform whose top measures `width` by `depth` at `info.topY`. `faces` is `all` or
 * `front`; `cls` takes its rise and going from `STAIR_LIMITS` (`temple` for a crepidoma).
 */
export function createStylobate(K, parent, opts = {}) {
  const { width = 6, depth = 3, steps = 3, cls = 'temple', faces = 'all', joints = 1.3 } = opts;
  positive('createStylobate', { width, depth, steps });
  const lim = oneOf(STAIR_LIMITS, cls, 'createStylobate', 'stair class');
  const rise = opts.rise ?? (lim.rise[0] + lim.rise[1]) / 2;
  const going = opts.going ?? lim.going[0] + 0.02;
  const p = begin(K, parent, 'Stylobate', opts);
  const stone = opts.material ?? 'limestone';
  const treads = [];
  for (let i = 0; i < steps; i++) {
    const out = (steps - 1 - i) * going;
    const x = width / 2 + (faces === 'all' ? out : 0);
    const z0 = -depth / 2 - (faces === 'all' ? out : 0), z1 = depth / 2 + out;
    const y0 = i * rise - (i ? 0.004 : 0), y1 = (i + 1) * rise;
    // Long blocks with fine joints, set out from the middle of the front.
    const n = joints ? max(1, round((2 * x) / joints)) : 1;
    p.add(stone, concat(...range(n, (k) => softBlock(-x + (2 * x * k) / n + 0.002, -x + (2 * x * (k + 1)) / n - 0.002, y0, y1, z0, z1, 0.014))), `step.${i}`);
    treads.push({ minX: -x, maxX: x, minZ: z0, maxZ: z1, y: y1 });
  }
  if (steps > 1) p.record({ kind: 'stair', cls, rise, going, steps });
  return finish(p, 'stair.stylobate', { width, depth, steps, rise, going, topY: steps * rise, height: steps * rise, treads });
}

/** Low platform with a projecting nosing; `material` decides whether it reads as stone or timber. */
export function createDais(K, parent, opts = {}) {
  const { width = 3, depth = 1.8, height = 0.18, nosing = 0.03 } = opts;
  positive('createDais', { width, depth, height });
  const p = begin(K, parent, 'Dais', opts);
  const m = opts.material ?? 'oak';
  const lip = min(0.05, height * 0.4);
  p.add(m, block(-width / 2 + nosing, width / 2 - nosing, 0, height - lip + 0.002, -depth / 2, depth / 2 - nosing), 'riser');
  p.add(m, softBlock(-width / 2, width / 2, height - lip, height, -depth / 2, depth / 2, 0.012), 'top');
  return finish(p, 'stair.dais', { width, depth, height, topY: height, treads: [{ minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2, y: height }] });
}

/**
 * Flight climbing toward -Z from z = 0. `straight`, or `winder`, which turns a right angle to
 * the left through three tapered steps; its going is measured on the walking line.
 */
export function createStair(K, parent, opts = {}) {
  const { type = 'straight', width = 1.1, height = 1.6, cls = type === 'winder' ? 'private' : 'general', solid = true } = opts;
  positive('createStair', { width, height });
  const plan = stairPlan(height, { cls, steps: opts.steps, going: opts.going });
  const { steps, rise, going } = plan;
  const p = begin(K, parent, 'Stair', opts);
  const m = opts.material ?? 'limestone';
  const treads = [];
  const lip = 0.022;
  const w = width / 2;
  if (type === 'straight') {
    const L = steps * going;
    for (let i = 0; i < steps; i++) {
      const y = (i + 1) * rise, z1 = -i * going, z0 = solid ? -L : z1 - going;
      if (solid) p.add(m, block(-w, w, i * rise - (i ? 0.002 : 0), y - 0.042, z0, z1), 'riser');
      p.add(m, softBlock(-w - 0.012, w + 0.012, y - 0.045, y, z1 - going - (i < steps - 1 ? 0.01 : 0), z1 + lip, 0.01), 'tread');
      treads.push({ minX: -w, maxX: w, minZ: z1 - going, maxZ: z1, y });
    }
    if (!solid) p.add(m, concat(...[-1, 1].map((s) => beam([s * (w - 0.05), -0.02, 0.02], [s * (w - 0.05), height - rise * 0.6, -L + 0.02], 0.07, 0.24))), 'string');
    p.record({ kind: 'stair', cls, rise, going, steps });
    return finish(p, 'stair.straight', { type, width, height, steps, rise, going, run: L, topY: height, treads });
  }
  if (type !== 'winder') throw new RangeError(`createStair: unknown type "${type}" (expected one of: straight, winder)`);
  const turn = 3;
  if (steps < turn + 2) throw new RangeError('createStair: a winder needs at least five steps');
  const lower = Math.ceil((steps - turn) / 2);
  const zt = -lower * going;
  const add = (poly, i, box) => {
    const y = (i + 1) * rise;
    p.add(m, slab(poly, 0, y - 0.042), 'riser');
    p.add(m, slab(poly.map(([a, b]) => { const cx = poly.reduce((s, q) => s + q[0], 0) / poly.length, cz = poly.reduce((s, q) => s + q[1], 0) / poly.length; const d = hypot(a - cx, b - cz); return [a + ((a - cx) / d) * 0.014, b + ((b - cz) / d) * 0.014]; }), y - 0.045, y), 'tread');
    treads.push({ ...box, y, polygon: poly });
  };
  for (let i = 0; i < lower; i++) add([[-w, -(i + 1) * going], [w, -(i + 1) * going], [w, -i * going], [-w, -i * going]], i, { minX: -w, maxX: w, minZ: -(i + 1) * going, maxZ: -i * going });
  // Winders fan round the newel at the inner corner of the square landing.
  const c = [-w, zt];
  const edge = (a) => { const t = tan(a); return a <= PI / 4 ? [w, zt - width * t] : [-w + width / t, zt - width]; };
  for (let k = 0; k < turn; k++) {
    const a0 = ((PI / 2) * k) / turn, a1 = ((PI / 2) * (k + 1)) / turn;
    const p1 = a1 > PI / 2 - 1e-6 ? [-w, zt - width] : edge(a1);
    const poly = [c, edge(a0), ...(a0 < PI / 4 - 1e-6 && a1 > PI / 4 + 1e-6 ? [[w, zt - width]] : []), p1];
    add(poly, lower + k, { minX: -w, maxX: w, minZ: zt - width, maxZ: zt });
  }
  for (let i = lower + turn; i < steps; i++) {
    const q = i - lower - turn;
    const x1 = -w - q * going, x0 = x1 - going;
    add([[x0, zt - width], [x1, zt - width], [x1, zt], [x0, zt]], i, { minX: x0, maxX: x1, minZ: zt - width, maxZ: zt });
  }
  p.add(m, move(turned([[0.07, 0], [0.07, height + 0.92], [0.1, height + 0.96], [0.075, height + 1.05], [0.02, height + 1.08]], 16), c[0], 0, c[1]), 'newel');
  const line = (width / 2) * (PI / 2 / turn);
  p.record({ kind: 'stair', cls, rise, going, steps });
  p.record({ kind: 'stair', cls, rise, going: line, steps });
  return finish(p, 'stair.winder', { type, width, height, steps, rise, going, walkGoing: line, topY: height, treads });
}

// ── Railings ─────────────────────────────────────────────────────────────────

const RAILS = {
  classical(p, L, h, m) {
    const base = 0.13, top = 0.12, H = h - base - top;
    const n = max(2, round(L / 0.24));
    const vase = [[0.075, 0], [0.075, 0.07], [0.045, 0.1], [0.05, 0.14], [0.085, 0.3], [0.078, 0.42], [0.044, 0.62], [0.036, 0.76], [0.056, 0.8], [0.036, 0.84], [0.042, 0.91], [0.07, 0.94], [0.07, 1]];
    p.add(m, concat(softBlock(-L / 2, L / 2, 0, base, -0.13, 0.13, 0.015), softBlock(-L / 2, L / 2, h - top, h, -0.145, 0.145, 0.025)), 'rails');
    p.add(m, concat(...[-1, 1].map((s) => softBlock(s * (L / 2 - 0.12) - 0.12, s * (L / 2 - 0.12) + 0.12, base - 0.004, h - top + 0.004, -0.12, 0.12, 0.012))), 'dies');
    const inner = L - 0.48;
    if (inner > 0.2) p.add(m, concat(...range(max(1, round(inner / 0.2)), (i, q = max(1, round(inner / 0.2))) => turned(vase.map(([r, y]) => [r, base - 0.003 + y * (H + 0.006)]), 18, -inner / 2 + (inner * (i + 0.5)) / q))), 'balusters');
    return n;
  },
  gothic(p, L, h, m) {
    const n = max(1, round(L / 0.44)), w = L / n;
    const c = openingCurve({ w: w - 0.1, profile: 'equilateral', segments: 14 });
    const lights = range(n, (i) => ({ x: -L / 2 + w * (i + 0.5), y: 0.1, w: w - 0.1, h: max(c.rise + 0.02, h - 0.26), profile: 'equilateral', segments: 14 }));
    wallPieces({ width: L, height: h - 0.1, thickness: 0.13, openings: lights }).forEach((s) => p.add(m, move(s, 0, 0.05, 0.065), 'tracery'));
    p.add(m, concat(softBlock(-L / 2, L / 2, 0, 0.1, -0.12, 0.12, 0.02), softBlock(-L / 2, L / 2, h - 0.1, h, -0.11, 0.11, 0.03)), 'rails');
  },
  iron(p, L, h, m) {
    const n = max(2, round(L / 0.125));
    const rail = (y, r) => blockOn(0, y - r, 0, L, 2 * r, 0.045);
    const spears = range(n + 1, (i) => { const x = lerp(-L / 2 + 0.02, L / 2 - 0.02, i / n); const thick = i % 8 === 0 || i === n; return concat(bar([x, 0, 0], [x, h - (thick ? 0.02 : 0.08), 0], thick ? 0.018 : 0.0095, 8), turned([[0.006, h - 0.1], [0.024, h - 0.055], [0.004, h + (thick ? 0.05 : 0)]], 8, x)); });
    p.add(m, concat(rail(0.1, 0.012), rail(h - 0.16, 0.014), rail(h - 0.3, 0.01), ...spears), 'railing');
  },
  japanese(p, L, h, m) {
    const e = L / 2 + 0.16;
    const lift = (t) => 0.1 * max(0, abs(t) - 0.78) ** 2 * 20;
    const top = range(25, (i) => { const t = -1 + i / 12; return [t * e, h - 0.03 + lift(t), 0]; });
    const oct = range(10, (i) => [0.034 * cos((PI / 5) * i), 0.034 * sin((PI / 5) * i)]);
    const n = max(1, round(L / 0.95));
    p.add(m, concat(sweep(top, oct, [0, 0, 1]), softBlock(-L / 2 - 0.1, L / 2 + 0.1, h * 0.52, h * 0.52 + 0.045, -0.03, 0.03, 0.006), softBlock(-L / 2 - 0.05, L / 2 + 0.05, 0.03, 0.11, -0.045, 0.045, 0.008),
      ...range(n + 1, (i) => blockOn(lerp(-L / 2, L / 2, i / n), 0, 0, 0.075, h - 0.045, 0.07))), 'railing');
  },
  glass(p, L, h, m) {
    const n = max(1, round(L / 1.2)), w = L / n;
    p.add('clearGlass', concat(...range(n, (i) => blockOn(-L / 2 + w * (i + 0.5), 0.06, 0, w - 0.02, h - 0.1, 0.018))), 'panes');
    p.add(m, concat(blockOn(0, 0, 0, L, 0.1, 0.07), bar([-L / 2, h - 0.02, 0], [L / 2, h - 0.02, 0], 0.024, 14)), 'rails');
  },
};
export const RAIL_STYLES = Object.freeze({
  classical: { variant: 'rail.classical', material: 'limestone', height: 0.92 },
  gothic: { variant: 'rail.gothic', material: 'limestone', height: 0.98 },
  iron: { variant: 'rail.iron', material: 'iron', height: 1.02 },
  japanese: { variant: 'rail.japanese', material: 'cypress', height: 0.62 },
  glass: { variant: 'rail.glass', material: 'steel', height: 1.08 },
});

/** Railing of `length` along X in the manner of an era; see `RAIL_STYLES`. */
export function createBalustrade(K, parent, opts = {}) {
  const { style = 'classical', length = 2.4 } = opts;
  const spec = oneOf(RAIL_STYLES, style, 'createBalustrade', 'style');
  const height = opts.height ?? spec.height;
  positive('createBalustrade', { length, height });
  const p = begin(K, parent, 'Balustrade', opts);
  RAILS[style](p, length, height, opts.material ?? spec.material);
  return finish(p, spec.variant, { style, length, height, topY: height });
}

// ── Roofs ────────────────────────────────────────────────────────────────────

// Sheet laid on a slope from eave to ridge: `at(u, v)` gives its underside, `t` its thickness.
const sheet = (at, t, nu = 1, nv = 1) => shell(nu, nv, at, (u, v) => { const p = at(u, v); return [p[0], p[1] + t, p[2]]; });

const ROOFS = {
  gable(p, W, D, o, cut) {
    const half = D / 2 + o.eave, rise = half * tan(o.pitch), s = 0.12;
    const wood = o.wood, n = max(2, round(W / 0.62));
    const sides = [-1, 1];
    for (const k of sides) {
      p.add(wood, concat(...range(n + 1, (i) => { const x = lerp(-W / 2 + s / 2, W / 2 - s / 2, i / n); return beam([x, 0, k * half], [x, rise, 0.02 * k], s, s * 1.3); })), 'rafters');
      if (cut && k > 0) continue;
      const lift = s * 0.75 / cos(o.pitch);
      p.add(o.cover, sheet((u, v) => [(u - 0.5) * (W + 0.3), lift + rise * v, k * half * (1 - v)], 0.06), 'cover');
      if (o.tiles) p.add(o.cover, concat(...range(max(3, round(W / 0.36)), (i, q = max(3, round(W / 0.36))) => { const x = -W / 2 + (W * (i + 0.5)) / q; return bar([x, lift + 0.055, k * (half + 0.03)], [x, rise + lift + 0.05, 0.05 * k], 0.055, 8); })), 'tiles');
    }
    p.add(wood, softBlock(-W / 2 - 0.1, W / 2 + 0.1, rise - s * 1.1, rise + s * 0.7, -s * 0.55, s * 0.55, 0.012), 'ridge');
    p.add(wood, concat(...sides.map((k) => softBlock(-W / 2 - 0.05, W / 2 + 0.05, o.eave * tan(o.pitch) - s * 1.6, o.eave * tan(o.pitch) - s * 0.4, k * D / 2 - s * 0.6, k * D / 2 + s * 0.6, 0.012))), 'plates');
    return rise + 0.2;
  },
  lean_to(p, W, D, o, cut) {
    // One slope falling from the back wall to an eave on the +Z side.
    const rise = D * tan(o.pitch), over = o.eave, s = 0.13, n = max(2, round(W / 0.62));
    const z1 = D / 2 + over, y1 = -over * tan(o.pitch);
    p.add(o.wood, concat(...range(n + 1, (i) => { const x = lerp(-W / 2 + s / 2, W / 2 - s / 2, i / n); return beam([x, y1 + s * 0.7, z1], [x, rise + s * 0.7, -D / 2], s, s * 1.3); })), 'rafters');
    p.add(o.wood, softBlock(-W / 2 + 0.002, W / 2 - 0.002, rise - s * 0.6, rise + s * 0.3, -D / 2 + 0.01, -D / 2 + s, 0.01), 'plate');
    const lift = s * 1.42 / cos(o.pitch), v0 = cut ? 0.86 : 0;
    p.add(o.cover, sheet((u, v) => { const k = lerp(v0, 1, v); return [(u - 0.5) * (W + (cut ? 0 : 0.2)), lerp(y1, rise, k) + lift, lerp(z1, -D / 2, k)]; }, 0.06), 'cover');
    return rise + lift + 0.06;
  },
  hipped(p, W, D, o, cut) {
    const w = W / 2 + o.eave, d = D / 2 + o.eave, m = min(w, d), rise = m * tan(o.pitch);
    const rx = w - m, rz = d - m;
    const slopes = {
      back: (u, v) => [lerp(-w + (w - rx) * v, w - (w - rx) * v, u), rise * v, -d + (d - rz) * v], front: (u, v) => [lerp(-w + (w - rx) * v, w - (w - rx) * v, u), rise * v, d - (d - rz) * v],
      left: (u, v) => [-w + (w - rx) * v, rise * v, lerp(-d + (d - rz) * v, d - (d - rz) * v, u)], right: (u, v) => [w - (w - rx) * v, rise * v, lerp(-d + (d - rz) * v, d - (d - rz) * v, u)],
    };
    for (const [k, at] of Object.entries(slopes)) {
      if (!(cut && (k === 'front' || k === 'right'))) p.add(o.cover, sheet((u, v) => { const q = at(u, v); return [q[0], q[1] + 0.07, q[2]]; }, 0.07), `cover.${k}`);
      const n = max(3, round((k === 'back' || k === 'front' ? 2 * w : 2 * d) / 0.7));
      p.add(o.wood, concat(...range(n - 1, (i) => {
        const u = (i + 1) / n;
        // Jack rafters stop where they meet the hip.
        const a = at(u, 0), end = at(0.5, 1);
        const across = k === 'back' || k === 'front';
        const run = across ? d - rz : w - rx;
        const reach = min(1, (across ? w - abs(a[0]) : d - abs(a[2])) / run);
        const b = across ? [a[0], rise * reach, Math.sign(a[2]) * (d - run * reach)] : [Math.sign(a[0]) * (w - run * reach), rise * reach, a[2]];
        return hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 0.25 && end ? beam(a, b, 0.09, 0.13) : null;
      }).filter(Boolean)), `rafters.${k}`);
    }
    const hips = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => beam([a * w, 0.015, b * d], [a * rx, rise + 0.015, b * rz], 0.14, 0.19));
    if (rx > 0.05 || rz > 0.05) hips.push(beam([-rx - 0.02, rise + 0.05, -rz], [rx + 0.02, rise + 0.05, rz], 0.14, 0.2));
    p.add(o.wood, concat(...hips), 'hips');
    return rise + 0.2;
  },
  curved_eave(p, W, D, o, cut) {
    // Concave slopes that steepen to the ridge, with the eave line swept up at the corners.
    const w = W / 2 + o.eave, d = D / 2 + o.eave, rise = d * tan(o.pitch) * 1.12, ridge = max(w * 0.5, w - d * 0.78);
    const drop = (v) => rise * (0.62 * v + 0.38 * v ** 2.3);
    const sweepUp = (u, v) => 0.62 * o.eave * abs(2 * u - 1) ** 3.4 * (1 - v) ** 1.6;
    const flare = (u, v) => 0.14 * o.eave * abs(2 * u - 1) ** 5 * (1 - v) ** 2;
    const long = (k) => (u, v) => [(2 * u - 1) * (lerp(w, ridge, v) + flare(u, v)), drop(v) + sweepUp(u, v), k * (d * (1 - v) + flare(u, v))];
    const short = (k) => (u, v) => [k * (lerp(w, ridge, v) + flare(u, v)), drop(v) + sweepUp(u, v), (2 * u - 1) * (d * (1 - v) + flare(u, v))];
    const faces = { back: long(-1), left: short(-1), front: long(1), right: short(1) };
    for (const [k, at] of Object.entries(faces)) {
      const off = cut && (k === 'front' || k === 'right');
      const along = k === 'back' || k === 'front';
      const n = max(6, round((along ? 2 * w : 2 * d) / 0.32));
      if (!off) {
        p.add(o.cover, sheet(at, 0.08, 24, 10), `cover.${k}`, { crease: 0.8 });
        // Rolls of cover tiles run up the slope and end at the hip.
        const rolls = range(n, (i) => {
          const u = (i + 0.5) / n;
          const x = (2 * u - 1) * (along ? w : d);
          const top = along ? min(1, abs(x) <= ridge ? 1 : (w - abs(x)) / (w - ridge)) : 1 - abs(x) / d;
          if (top < 0.12) return null;
          const path = range(9, (j) => { const v = (top * j) / 8; const half = along ? lerp(w, ridge, v) : d * (1 - v); const q = at(half > 1e-3 ? min(1, max(0, 0.5 + x / (2 * half))) : 0.5, v); return [q[0], q[1] + 0.085, q[2]]; });
          return sweep(path, range(7, (a) => [0.05 * cos((2 * PI * a) / 7), 0.05 * sin((2 * PI * a) / 7)]), along ? [1, 0, 0] : [0, 0, 1]);
        }).filter(Boolean);
        p.add(o.cover, concat(...rolls), `rolls.${k}`);
      }
      const rafters = range(n * 2, (i) => { const u = (i + 0.5) / (n * 2); const a = at(u, 0.015), b = at(u, off ? 0.3 : 0.34); return beam([a[0], a[1] - 0.055, a[2]], [b[0], b[1] - 0.055, b[2]], 0.065, 0.085); });
      p.add(o.wood, concat(...rafters), `rafters.${k}`);
    }
    const ridgeLine = [];
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) ridgeLine.push(sweep(range(13, (i) => { const v = i / 12; const q = long(b)(a < 0 ? 0 : 1, v); return [q[0], q[1] + 0.13, q[2]]; }), [[-0.07, -0.08], [0.07, -0.08], [0.06, 0.1], [-0.06, 0.1]], [b * 0.7, 0, -a * 0.7]));
    const y = drop(1);
    ridgeLine.push(sweep(range(17, (i) => { const t = -1 + i / 8; return [t * (ridge + 0.05), y + 0.16 + 0.16 * abs(t) ** 5, 0]; }), [[-0.09, -0.13], [0.09, -0.13], [0.08, 0.13], [-0.08, 0.13]], [0, 0, 1]));
    for (const s of [-1, 1]) ridgeLine.push(plate([[0, 0], [0.24, 0], [0.3, 0.16], [0.16, 0.42], [0.06, 0.5], [0.12, 0.3], [0, 0.2]].map(([a, b]) => [s * (ridge - 0.1 + a), y + 0.06 + b]), 0.16));
    p.add(o.cover, concat(...ridgeLine), 'ridges');
    const pl = 0.16;
    p.add(o.wood, concat(...[-1, 1].flatMap((s) => [softBlock(-W / 2 - pl, W / 2 + pl, -pl * 0.55, pl * 0.75, s * D / 2 - pl / 2, s * D / 2 + pl / 2, 0.012), softBlock(s * W / 2 - pl / 2, s * W / 2 + pl / 2, -pl * 0.55 + 0.003, pl * 0.75 - 0.003, -D / 2 - pl, D / 2 + pl, 0.012)])), 'plates');
    return y + 0.45;
  },
  flat_parapet(p, W, D, o, cut) {
    const h = o.parapet, t = 0.24;
    p.add(o.cover, block(-W / 2, W / 2, 0, 0.22, -D / 2, D / 2), 'deck');
    const runs = [softBlock(-W / 2, W / 2, 0.2, 0.22 + h, -D / 2, -D / 2 + t, 0.012), softBlock(-W / 2, -W / 2 + t, 0.201, 0.219 + h, -D / 2 + 0.01, D / 2, 0.012)];
    const low = cut ? 0.12 : h;
    runs.push(softBlock(-W / 2 + 0.01, W / 2, 0.202, 0.218 + low, D / 2 - t, D / 2, 0.012), softBlock(W / 2 - t, W / 2, 0.203, 0.217 + low, -D / 2 + 0.01, D / 2 - 0.01, 0.012));
    p.add(o.wall, concat(...runs), 'parapet');
    p.add('limestone', concat(softBlock(-W / 2 - 0.04, W / 2 + 0.04, 0.215 + h, 0.3 + h, -D / 2 - 0.04, -D / 2 + t + 0.04, 0.02), softBlock(-W / 2 - 0.04, -W / 2 + t + 0.04, 0.216 + h, 0.299 + h, -D / 2 + 0.01, D / 2 + 0.04, 0.02)), 'coping');
    return 0.3 + h;
  },
  sawtooth(p, W, D, o, cut) {
    // Steep glass faces north (-X); the long slope falls away from the light.
    const teeth = o.teeth, w = W / teeth, rise = o.rise ?? w * 0.52, lean = rise * 0.16;
    const n = max(2, round(D / 1.1));
    const iron = [], glass = [], cover = [];
    for (let i = 0; i < teeth; i++) {
      // Neighbouring frames stay a hair apart so their ends never share an edge.
      const x0 = -W / 2 + w * i + 0.002, peak = x0 + lean, x1 = x0 + w - 0.004;
      for (let j = 0; j <= n; j++) {
        const z = lerp(-D / 2 + 0.05, D / 2 - 0.05, j / n);
        const heavy = j === 0 || j === n || j === round(n / 2);
        iron.push(beam([x0, 0.06, z], [peak, rise, z], 0.05, heavy ? 0.11 : 0.05));
        if (heavy) iron.push(beam([peak + 0.002, rise + 0.001, z], [x1, 0.08, z], 0.07, 0.13), beam([x0 + 0.001, 0, z], [x1, 0, z], 0.08, 0.12), beam([x0 + w * 0.52, rise * 0.5, z], [x0 + w * 0.3, 0.02, z], 0.045, 0.06), beam([x0 + w * 0.52, rise * 0.5, z], [x0 + w * 0.76, 0.02, z], 0.045, 0.06));
      }
      iron.push(beam([peak, rise, -D / 2], [peak, rise, D / 2], 0.1, 0.12), beam([x0, 0.02, -D / 2], [x0, 0.02, D / 2], 0.14, 0.18));
      glass.push(shell(1, 1, (u, v) => [lerp(x0, peak, v) - 0.01, lerp(0.12, rise - 0.05, v), lerp(-D / 2 + 0.06, D / 2 - 0.06, u)], (u, v) => [lerp(x0, peak, v) - 0.022, lerp(0.12, rise - 0.05, v), lerp(-D / 2 + 0.06, D / 2 - 0.06, u)]));
      const z1 = cut ? -D / 2 + D * 0.5 : D / 2;
      cover.push(sheet((u, v) => [lerp(peak - 0.05, x1 - 0.06, u), lerp(rise + 0.06, 0.16, u), lerp(-D / 2, z1, v)], 0.06));
    }
    p.add('iron', concat(...iron), 'frames');
    p.add('nightGlass', concat(...glass), 'northlight');
    cover.forEach((s) => p.add(o.cover, s, 'cover'));
    return rise + 0.15;
  },
  train_shed(p, W, D, o, cut) {
    // Lattice ribs in pairs spring from the platform edge and meet at a slight point.
    const curve = openingCurve({ w: W, profile: 'drop', sharpness: o.sharpness ?? 0.56, segments: 40 });
    const depth = max(0.22, W * 0.045), chord = depth * 0.17;
    const outer = curve.offset(depth);
    const n = curve.points.length - 1;
    const ribs = max(2, o.ribs ?? round(D / 2.4) + 1);
    const zs = range(ribs, (i) => lerp(-D / 2 + 0.1, D / 2 - 0.1, i / (ribs - 1)));
    const sec = [[-chord * 0.6, -chord / 2], [chord * 0.6, -chord / 2], [chord * 0.6, chord / 2], [-chord * 0.6, chord / 2]];
    zs.forEach((z) => {
      const at = (list, i) => [list[i][0], list[i][1], z];
      const web = range(n, (i) => {
        const a = at(i % 2 ? outer : curve.points, i), b = at(i % 2 ? curve.points : outer, i + 1);
        // Lattice bars stop short of the node, where neighbours would share a cap.
        return bar([lerp(a[0], b[0], 0.02), lerp(a[1], b[1], 0.02), z], [lerp(a[0], b[0], 0.98), lerp(a[1], b[1], 0.98), z], chord * 0.24, 6);
      });
      p.add('iron', concat(sweep(curve.points.map((_, i) => at(curve.points, i)), sec, [0, 0, 1]), sweep(outer.map((_, i) => at(outer, i)), sec, [0, 0, 1]), ...web), 'rib');
    });
    const kept = cut ? round(n * 0.6) : n;
    const purlins = range(11, (i) => round((n * i) / 10)).map((i) => beam([outer[i][0], outer[i][1] + chord * 0.8, -D / 2], [outer[i][0], outer[i][1] + chord * 0.8, D / 2], 0.06, 0.09));
    p.add('iron', concat(...purlins), 'purlins');
    const skin = (off) => (u, v) => { const [x, y] = curve.offset(depth + chord + off)[round(u * kept)]; return [x, y, (v - 0.5) * D]; };
    const [a, b] = [skin(0.02), skin(0.032)];
    p.add('nightGlass', shell(kept, 1, a, b), 'glazing');
    const m = round(D / 0.6);
    p.add('iron', concat(...range(m + 1, (j) => sweep(range(kept + 1, (i) => { const q = a(i / kept, j / m); return [q[0], q[1], q[2] * 0.998]; }), [[-0.014, -0.02], [0.014, -0.02], [0.014, 0.02], [-0.014, 0.02]], [0, 0, 1]))), 'bars');
    return curve.rise + depth + chord + 0.05;
  },
};
export const ROOF_TYPES = Object.freeze({
  gable: { variant: 'roof.gable', pitch: 0.7, eave: 0.35, cover: 'earthenware', wood: 'oak' },
  lean_to: { variant: 'roof.lean_to', pitch: 0.3, eave: 0.3, cover: 'earthenware', wood: 'oak' },
  hipped: { variant: 'roof.hipped', pitch: 0.61, eave: 0.4, cover: 'greyTile', wood: 'oak' },
  curved_eave: { variant: 'roof.curved_eave', pitch: 0.56, eave: 0.95, cover: 'greyTile', wood: 'cypress' },
  flat_parapet: { variant: 'roof.flat_parapet', parapet: 0.9, cover: 'greyTile', wall: 'brick' },
  sawtooth: { variant: 'roof.sawtooth', teeth: 3, cover: 'greyTile' },
  train_shed: { variant: 'roof.train_shed' },
});

/**
 * Roof over `width` (X, along the ridge) by `depth` (Z), its wall plate on y = 0. A `stage`
 * section lifts the covering off the slopes that face the camera and leaves the frame.
 */
export function createRoof(K, parent, opts = {}) {
  const { type = 'gable', width = 5, depth = 4, section = 'full' } = opts;
  const spec = oneOf(ROOF_TYPES, type, 'createRoof', 'type');
  positive('createRoof', { width, depth });
  const p = begin(K, parent, 'Roof', opts);
  const height = ROOFS[type](p, width, depth, { ...spec, ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) }, seen(section, 'createRoof'));
  return finish(p, spec.variant, { type, width, depth, height, section });
}

// ── Porches and walks ────────────────────────────────────────────────────────

/** Temple front: stylobate, columns, entablature and pediment on one module. */
export function createPortico(K, parent, opts = {}) {
  const { order = 'ionic', columns = 4, columnHeight = 3.2, steps = 3, pediment = true } = opts;
  const p = begin(K, parent, 'Portico', opts);
  const spacing = opts.spacing ?? 'eustyle';
  const row = createColonnade(K, p.g, { order, count: columns, height: columnHeight, spacing, name: `${p.name}.columns`, material: opts.material });
  const { diameter: D, pitch, footprint } = row.userData.info;
  const span = pitch * (columns - 1) + 1.1 * D;
  const base = createStylobate(K, p.g, { width: span + 0.5 * D, depth: footprint * 1.5, steps, faces: 'front', name: `${p.name}.steps`, material: opts.material });
  const y = base.userData.info.topY;
  row.position.y = y;
  const ent = createEntablature(K, p.g, { style: order === 'doric' ? 'doric' : order === 'tuscan' ? 'tuscan' : 'ionic', length: span, diameter: D, pitch, y: y + columnHeight, name: `${p.name}.entablature`, material: opts.material });
  let top = y + columnHeight + ent.userData.info.height;
  if (pediment) {
    const e = ent.userData.info;
    const gable = createPediment(K, p.g, { span: span + e.reach, depth: e.depth + 0.7 * e.reach, thickness: 0.3 * D, reach: 0.4 * e.reach, y: top, name: `${p.name}.pediment`, material: opts.material });
    top += gable.userData.info.height;
  }
  return finish(p, 'span.portico', { order, columns, diameter: D, pitch, width: span, height: top, topY: y, positions: row.userData.info.positions, treads: base.userData.info.treads });
}

/**
 * One side of a covered walk along X, open toward +Z.
 *   `cloister`  paired shafts and round or pointed arches on a dwarf wall, lean-to rafters
 *   `loggia`    Renaissance arcade with a groin vault over each bay
 */
export function createCoveredWalk(K, parent, opts = {}) {
  const { style = 'cloister', bays = 3, pitch = style === 'loggia' ? 2.8 : 1.55, depth = style === 'loggia' ? 2.8 : 2.2, section = 'full' } = opts;
  positive('createCoveredWalk', { bays, pitch, depth });
  const cut = seen(section, 'createCoveredWalk');
  const p = begin(K, parent, 'CoveredWalk', opts);
  const L = bays * pitch;
  if (style === 'cloister') {
    const dwarf = 0.62, spring = opts.springY ?? 1.35;
    p.add('limestone', softBlock(-L / 2 - 0.3, L / 2 + 0.3, 0, dwarf - 0.08, depth / 2 - 0.2, depth / 2 + 0.2, 0.012), 'dwarfWall');
    p.add('limestone', softBlock(-L / 2 - 0.34, L / 2 + 0.34, dwarf - 0.09, dwarf, depth / 2 - 0.26, depth / 2 + 0.26, 0.022), 'coping');
    const arcade = createArcade(K, p.g, { style: 'romanesque', order: 'colonnette', profile: opts.profile ?? 'round', bays, pitch, springY: spring, depth: 0.4, band: 0.2, archivolt: 0.1, paired: true, diameter: spring / 7.8, y: dwarf, z: depth / 2, name: `${p.name}.arcade` });
    const top = dwarf + arcade.userData.info.height, back = top + depth * tan(0.44);
    const n = max(2, round(L / 0.55));
    p.add('oak', concat(...range(n + 1, (i) => { const x = lerp(-L / 2, L / 2, i / n); return beam([x, top + 0.02, depth / 2 + 0.42], [x, back, -depth / 2], 0.1, 0.13); })), 'rafters');
    if (!cut) p.add('earthenware', sheet((u, v) => [(u - 0.5) * (L + 0.5), lerp(top - 0.02, back + 0.08, v) + 0.08, lerp(depth / 2 + 0.48, -depth / 2, v)], 0.06), 'cover');
    return finish(p, 'roof.cloister_walk', { style, bays, pitch, depth, width: L, height: back + 0.2, positions: arcade.userData.info.positions, dwarf });
  }
  if (style !== 'loggia') throw new RangeError(`createCoveredWalk: unknown style "${style}" (expected one of: cloister, loggia)`);
  // Square bays: the columns stand as tall as they are apart.
  const spring = opts.springY ?? pitch;
  const arcade = createArcade(K, p.g, { style: 'renaissance', bays, pitch, springY: spring, z: depth / 2, name: `${p.name}.arcade` });
  const vaults = range(bays, (i) => createVault(K, p.g, { type: 'groin', width: pitch, depth: depth - 0.42, rise: arcade.userData.info.crownY - spring + 0.06, x: (i - (bays - 1) / 2) * pitch, y: spring, z: 0, section, name: `${p.name}.vault.${i}` }));
  return finish(p, 'span.loggia', { style, bays, pitch, depth, width: arcade.userData.info.width, height: max(arcade.userData.info.height, spring + vaults[0].userData.info.height), positions: arcade.userData.info.positions });
}

/** Garden pergola along X: paired posts, side beams, and cross rafters with cut ends. */
export function createPergola(K, parent, opts = {}) {
  const { bays = 3, pitch = 1.9, depth = 2, height = 2.5, post = 'stone' } = opts;
  positive('createPergola', { bays, pitch, depth, height });
  const p = begin(K, parent, 'Pergola', opts);
  const L = bays * pitch;
  const wood = opts.material ?? 'oak';
  const spots = range(bays + 1, (i) => [-1, 1].map((s) => [(i - bays / 2) * pitch, (s * depth) / 2])).flat();
  if (post === 'stone') p.add('limestone', concat(...spots.map(([x, z]) => concat(softBlock(x - 0.2, x + 0.2, 0, 0.16, z - 0.2, z + 0.2, 0.015), turned([[0.155, 0.155], [0.15, height * 0.4], [0.135, height - 0.13]], 28, x, z), softBlock(x - 0.19, x + 0.19, height - 0.135, height, z - 0.19, z + 0.19, 0.018)))), 'posts');
  else p.add(wood, concat(...spots.map(([x, z]) => softBlock(x - 0.075, x + 0.075, 0, height, z - 0.075, z + 0.075, 0.01))), 'posts');
  p.add(wood, concat(...[-1, 1].map((s) => softBlock(-L / 2 - 0.42, L / 2 + 0.42, height - 0.001, height + 0.19, (s * depth) / 2 - 0.07, (s * depth) / 2 + 0.07, 0.012))), 'beams');
  const n = round(L / 0.48), e = depth / 2 + 0.45;
  const end = [[-e, 0.15], [-e, 0.09], [-e + 0.05, 0.045], [-e + 0.17, 0]];
  p.add(wood, concat(...range(n + 1, (i) => profileX([...end, ...end.slice().reverse().map(([a, b]) => [-a, b])].map(([a, b]) => [a, height + 0.165 + b]), 0.075, lerp(-L / 2 - 0.22, L / 2 + 0.22, i / n)))), 'rafters');
  return finish(p, 'roof.pergola', { bays, pitch, depth, width: L, height: height + 0.32, positions: spots, footprint: post === 'stone' ? 0.4 : 0.15 });
}

/**
 * Engawa: boarded veranda along X on the house module, its deck at `deckY`, posts toward +Z and
 * short eaves with exposed rafters. Leave the eaves off with `eaves: false`.
 */
export function createEngawa(K, parent, opts = {}) {
  const { width = 3.64, depth = 0.91, deckY = 0.45, height = 2.3, eaves = true, posts = true } = opts;
  positive('createEngawa', { width, depth, deckY, height });
  const p = begin(K, parent, 'Engawa', opts);
  const wood = opts.material ?? 'cypress';
  const y = deckY;
  const n = max(2, round(depth / 0.13));
  p.add(wood, concat(...range(n, (i) => softBlock(-width / 2, width / 2, y - 0.035, y, -depth / 2 + (depth * i) / n + 0.002, -depth / 2 + (depth * (i + 1)) / n - 0.002, 0.003))), 'deck');
  p.add(wood, concat(softBlock(-width / 2 + 0.001, width / 2 - 0.001, y - 0.17, y - 0.036, depth / 2 - 0.1, depth / 2 - 0.012, 0.006), block(-width / 2 + 0.003, width / 2 - 0.003, y - 0.13, y - 0.037, -depth / 2 + 0.03, -depth / 2 + 0.1)), 'beams');
  const bays = max(1, round(width / (2 * TATAMI.general.short)));
  const xs = range(bays + 1, (i) => lerp(-width / 2 + 0.06, width / 2 - 0.06, i / bays));
  p.add('limestone', concat(...xs.map((x) => move(turned([[0.15, 0], [0.16, 0.05], [0.11, 0.11]], 14), x, 0, depth / 2 - 0.055))), 'stones');
  p.add(wood, concat(...xs.map((x) => blockOn(x, 0.1, depth / 2 - 0.055, 0.11, (posts ? y + height : y) - 0.1 - (posts ? 0 : 0.038), 0.11))), 'posts');
  let top = y;
  if (posts) {
    p.add(wood, bar([-width / 2 - 0.12, y + height + 0.055, depth / 2 - 0.055], [width / 2 + 0.12, y + height + 0.055, depth / 2 - 0.055], 0.075, 14), 'eaveBeam');
    top = y + height + 0.13;
  }
  if (posts && eaves) {
    const m = round(width / 0.4), z0 = -depth / 2, z1 = depth / 2 + 0.62, fall = tan(0.3) * (z1 - z0);
    const yb = y + height + 0.12 + tan(0.3) * depth;
    p.add(wood, concat(...range(m + 1, (i) => { const x = lerp(-width / 2 + 0.04, width / 2 - 0.04, i / m); return beam([x, yb + 0.05, z0], [x, yb + 0.05 - fall, z1], 0.05, 0.07); })), 'rafters');
    if (seen(opts.section ?? 'full', 'createEngawa') === false) p.add(opts.cover ?? 'cypress', sheet((u, v) => [(u - 0.5) * (width + 0.16), yb + 0.09 - fall * v, lerp(z0, z1 + 0.05, v)], 0.045), 'cover');
    top = yb + 0.15;
  }
  return finish(p, 'floor.engawa', { width, depth, deckY: y, topY: y, height: top, positions: xs.map((x) => [x, depth / 2 - 0.055]), footprint: 0.11, treads: [{ minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2, y }] });
}
