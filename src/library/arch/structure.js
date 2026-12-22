/**
 * Supports and spanning members: the column orders, piers and posts, entablatures, pediments,
 * beams, arches, arcades, trusses, joists and slabs. See `arch_kit.js` for the shared contract.
 */

import {
  COLUMN_ORDERS, STONE_LINTEL_GAP, archCurve, axialSpacing, columnOrder, columnSize, shaftDiminution, shaftRadius,
} from './rules.js';
import {
  archRing, bar, beam, block, blockOn, concat, loft, mapSoup, move, plate, profileX, ringAt, shell, slab, softBlock, sweep, torus,
  turnY, turned, wallPieces,
} from './geometry.js';
import { begin, finish, oneOf, positive, repeat, seen } from './parts.js';

const PI = Math.PI;
const TAU = 2 * PI;
const { sin, cos, abs, min, max, round, hypot, sqrt } = Math;
const lerp = (a, b, t) => a + (b - a) * t;
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// ── Columns ──────────────────────────────────────────────────────────────────

// Phases across one flute: arrises meet in the Doric shaft, flat fillets part the others.
const ARRIS = [0, 0.18, 0.5, 0.82];
const FILLET = [0, 0.2, 0.36, 0.6, 0.84];

function flutedRing(y, r, n, sharp, depth) {
  const phases = sharp ? ARRIS : FILLET;
  const out = [];
  for (let i = 0; i < n; i++) for (const t of phases) {
    const u = sharp ? t : max(0, (t - 0.2) / 0.8);
    const a = (TAU * (i + t)) / n;
    const d = r * (1 - depth * sin(PI * u));
    out.push([d * cos(a), y, d * sin(a)]);
  }
  return out;
}

function shaft(y0, y1, foot, neck, { flutes = 0, entasis = 0, segs = 36, steps = 9, depth = 0.085 } = {}) {
  const ring = (y, r) => (flutes ? flutedRing(y, r, flutes, flutes === 20, depth) : ringAt(y, segs, r));
  return loft(range(steps + 1, (i) => ring(lerp(y0, y1, i / steps), shaftRadius(i / steps, foot, neck, entasis))));
}

// Circle at the bottom easing into a square at the top; `belly` rounds the sides between.
function circleToSquare(y0, y1, r, half, { steps = 7, n = 48, sharp = 18, swell = 0.35 } = {}) {
  return loft(range(steps + 1, (i) => {
    const t = i / steps;
    const e = 2 + (sharp - 2) * t ** 1.6;
    const w = lerp(r, half, lerp(t, sin((t * PI) / 2), swell));
    return ringAt(lerp(y0, y1, t), n, (a) => w / (abs(cos(a)) ** e + abs(sin(a)) ** e) ** (1 / e), 0, 0, PI / 4);
  }));
}

function atticBase(D, y0, h, { plinth = 0.69, square = true } = {}) {
  const p = h * 0.33;
  const body = turned([
    [0.6 * D, y0 + p - 0.002], ...torus(0.6 * D, y0 + p, y0 + h * 0.62, 0.07 * D),
    [0.57 * D, y0 + h * 0.64], [0.535 * D, y0 + h * 0.72], [0.55 * D, y0 + h * 0.79], ...torus(0.53 * D, y0 + h * 0.8, y0 + h, 0.05 * D),
  ], 36);
  const foot = square ? softBlock(-plinth * D, plinth * D, y0, y0 + p, -plinth * D, plinth * D, 0.012 * D) : turned([[plinth * D, y0], [plinth * D, y0 + p]], 36);
  return concat(foot, body);
}

function spiral(cx, cy, r, turns, dir, z, depth) {
  const n = 44;
  const path = range(n + 1, (i) => {
    const t = i / n;
    const a = PI / 2 + dir * TAU * turns * t;
    const d = r * (1 - 0.84 * t ** 0.82);
    return [cx + d * cos(a), cy + d * sin(a), z];
  });
  const w = r * 0.12;
  return sweep(path, [[-depth, -w], [depth, -w], [depth, w], [-depth, w]], [0, 0, 1], { scale: (t) => 1 - 0.45 * t });
}

function ionicCapital(D, y, H, neck) {
  const R = 0.232 * D;
  const cx = 0.44 * D;
  const top = y + H;
  const cy = top - 0.075 * D - R;
  const half = 0.46 * D;
  // Each bolster is a baluster lying front to back, pinched at its waist.
  const bolster = (s) => mapSoup(turned([[R * 0.98, -half], [R, -half * 0.94], [R * 0.78, -half * 0.5], [R * 0.7, 0], [R * 0.78, half * 0.5], [R, half * 0.94], [R * 0.98, half]], 28), ([a, b, c]) => [s * cx + a, cy + c, b]);
  const soup = [
    turned([[neck, y - 0.004], [neck * 1.06, y + 0.02 * D], [neck * 1.02, y + 0.05 * D], [0.5 * D, y + H * 0.42], [0.5 * D, y + H * 0.6]], 36),
    bolster(-1), bolster(1),
    block(-cx, cx, cy + R * 0.22, top - 0.07 * D, -half * 0.96, half * 0.96),
    softBlock(-0.528 * D, 0.528 * D, top - 0.075 * D, top, -0.5 * D, 0.5 * D, 0.016 * D),
  ];
  for (const z of [-half, half]) for (const s of [-1, 1]) {
    soup.push(spiral(s * cx, cy, R * 0.93, 2.1, s, z, 0.02 * D));
    soup.push(mapSoup(turned([[R * 0.17, -0.03 * D], [R * 0.17, 0.03 * D]], 14), ([a, b, c]) => [s * cx + a, cy + c, z + b]));
  }
  return concat(...soup);
}

const LEAF = [[0.02, 0], [0.05, 0.28], [0.09, 0.55], [0.17, 0.8], [0.3, 0.95], [0.42, 0.93], [0.47, 0.8], [0.43, 0.7]];
function leaf(angle, y, h, w, radius, t = 0.02) {
  const at = (v) => {
    const f = v * (LEAF.length - 1);
    const i = min(LEAF.length - 2, Math.floor(f));
    return [lerp(LEAF[i][0], LEAF[i + 1][0], f - i), lerp(LEAF[i][1], LEAF[i + 1][1], f - i)];
  };
  const face = (off) => (u, v) => {
    const [o, k] = at(v);
    // Broad at the foot, drawn to a point at the curl, folded along the midrib.
    const side = (u - 0.5) * w * (1 - 0.74 * v ** 2.6);
    const r = radius(y + k * h) + o * h + off + 0.16 * w * (0.5 - abs(u - 0.5)) - 0.04 * w;
    const a = angle + side / max(0.2 * w, r);
    return [r * cos(a), y + k * h, r * sin(a)];
  };
  return shell(6, 12, face(-t), face(t));
}

function corinthianCapital(D, y, H, neck) {
  const top = y + H;
  const abacus = H / 7;
  const bell = (v) => lerp(neck * 0.97, 0.56 * D, ((v - y) / H) ** 2.4);
  const soup = [turned([...range(9, (i) => { const v = y - 0.004 + ((H - abacus + 0.008) * i) / 8; return [bell(max(y, v)), v]; })], 36)];
  const th = 0.018 * D;
  for (let i = 0; i < 8; i++) soup.push(leaf((TAU * i) / 8 + PI / 8, y + 0.01 * D, H * 0.42, 0.36 * D, bell, th));
  for (let i = 0; i < 8; i++) soup.push(leaf((TAU * i) / 8, y + H * 0.2, H * 0.5, 0.34 * D, bell, th));
  // Corner stalks run up to scrolls under the horns of the abacus.
  for (let i = 0; i < 4; i++) {
    const a = PI / 4 + (PI / 2) * i;
    const c = [cos(a), sin(a)];
    const path = range(11, (k) => { const t = k / 10; const r = lerp(0.47 * D, 0.82 * D, t ** 2.1); return [c[0] * r, lerp(y + H * 0.45, top - abacus - 0.03 * D, sin((t * PI) / 2)), c[1] * r]; });
    soup.push(sweep(path, [[-0.05 * D, -0.025 * D], [0.05 * D, -0.025 * D], [0.05 * D, 0.025 * D], [-0.05 * D, 0.025 * D]], [-c[1], 0, c[0]]));
    const curl = turned([[0.105 * D, -0.06 * D], [0.125 * D, -0.05 * D], [0.125 * D, 0.05 * D], [0.105 * D, 0.06 * D]], 18);
    soup.push(mapSoup(turned([[0.045 * D, -0.075 * D], [0.045 * D, 0.075 * D]], 12), ([p, q, s]) => [c[0] * (0.8 * D + p) - c[1] * q, top - abacus - 0.125 * D + s, c[1] * (0.8 * D + p) + c[0] * q]));
    soup.push(mapSoup(curl, ([p, q, s]) => [c[0] * (0.8 * D + p) - c[1] * q, top - abacus - 0.125 * D + s, c[1] * (0.8 * D + p) + c[0] * q]));
  }
  // Abacus with hollowed sides and clipped horns; its diagonal is twice the capital height.
  const plan = [];
  for (let i = 0; i < 4; i++) {
    const a = PI / 4 + (PI / 2) * i;
    const horn = (s) => [cos(a) * 0.955 * D - s * sin(a) * 0.075 * D, sin(a) * 0.955 * D + s * cos(a) * 0.075 * D];
    const p = horn(1), q0 = PI / 4 + (PI / 2) * (i + 1);
    const q = [cos(q0) * 0.955 * D + sin(q0) * 0.075 * D, sin(q0) * 0.955 * D - cos(q0) * 0.075 * D];
    plan.push(horn(-1));
    for (let k = 0; k < 8; k++) {
      const t = k / 8;
      const dip = 4 * t * (1 - t) * 0.157 * D;
      const m = a + PI / 4;
      plan.push([lerp(p[0], q[0], t) - cos(m) * dip, lerp(p[1], q[1], t) - sin(m) * dip]);
    }
  }
  soup.push(slab(plan, top - abacus, top));
  for (let i = 0; i < 4; i++) soup.push(turnY(blockOn(0, top - abacus * 1.15, 0.545 * D, 0.14 * D, abacus * 1.2, 0.09 * D), (PI / 2) * i));
  return concat(...soup);
}

// Kneeling foreparts back to back; the saddle between them takes the beam.
function doubleBull(D, y, H) {
  const half = [[0, 0.52], [0.2, 0.56], [0.34, 0.74], [0.44, 0.93], [0.55, 1], [0.66, 0.95], [0.78, 0.8], [0.88, 0.7], [0.9, 0.58], [0.82, 0.52], [0.7, 0.55], [0.67, 0.47], [0.8, 0.38], [0.86, 0.27], [1.04, 0.24], [1.07, 0.12], [0.98, 0.04], [0.76, 0.06], [0.68, 0]];
  const L = 1.25 * D;
  const outline = [...half.slice().reverse().map(([a, b]) => [-a * L, y + b * H]), ...half.slice(1).map(([a, b]) => [a * L, y + b * H])];
  const soup = [plate(outline, 0.5 * D)];
  for (const s of [-1, 1]) {
    // Heavy shoulder and folded foreleg stand out from the body.
    soup.push(plate([[0.5, 0.52], [0.36, 0.58], [0.24, 0.4], [0.3, 0.14], [0.5, 0.04], [0.7, 0.12], [0.74, 0.32]].map(([a, b]) => [s * a * L, y + b * H]), 0.74 * D));
    soup.push(plate([[0.52, 0.22], [0.98, 0.21], [1.03, 0.12], [0.94, 0.06], [0.5, 0.05]].map(([a, b]) => [s * a * L, y + b * H]), 0.66 * D));
    for (const z of [-1, 1]) {
      const p = (a, b, c) => [s * a * L, y + b * H, z * c * D];
      soup.push(bar(p(0.5, 0.95, 0.12), p(0.56, 1.06, 0.36), 0.065 * D, 9, 0.05 * D), bar(p(0.555, 1.05, 0.35), p(0.7, 1.2, 0.3), 0.052 * D, 9, 0.012 * D));
      soup.push(bar(p(0.44, 0.86, 0.2), p(0.38, 0.82, 0.44), 0.06 * D, 8, 0.02 * D));
    }
  }
  return concat(...soup);
}

// Bracket arm along X with its ends cut in a rising curve.
function bracketArm(len, y, h, w, axis) {
  const e = len / 2;
  const cut = [[-e, y + h], [-e, y + h * 0.55], [-e * 0.92, y + h * 0.27], [-e * 0.78, y + h * 0.08], [-e * 0.62, y]];
  const p = plate([...cut, ...cut.slice().reverse().map(([a, b]) => [-a, b])], w);
  return axis === 'z' ? turnY(p, PI / 2) : p;
}
const bearingBlock = (x, y, z, w, h) => {
  const ring = (yy, s) => [[-s, -s], [s, -s], [s, s], [-s, s]].map(([a, b]) => [x + a, yy, z + b]);
  return loft([ring(y, w * 0.36), ring(y + h * 0.4, w * 0.5), ring(y + h, w * 0.5)]);
};

/** Bracket set of `tiers` crossed arms on a bearing block; returns its soup and height. */
function bracketSet(D, y, tiers) {
  const soup = [bearingBlock(0, y, 0, 1.3 * D, 0.55 * D)];
  let at = y + 0.42 * D;
  for (let t = 0; t < tiers; t++) {
    const len = (2.5 + 1.1 * t) * D;
    soup.push(bracketArm(len, at, 0.42 * D, 0.32 * D, 'x'), bracketArm(len * 0.96, at + 0.002, 0.416 * D, 0.3 * D, 'z'));
    const reach = len / 2 - 0.26 * D;
    for (const [a, b] of [[-reach, 0], [reach, 0], [0, -reach * 0.96], [0, reach * 0.96], [0, 0]]) soup.push(bearingBlock(a, at + 0.4 * D, b, 0.58 * D, 0.3 * D));
    at += 0.68 * D;
  }
  return { soup: concat(...soup), top: at + 0.02 * D };
}

/** Curved iron spandrel bracket in the XY plane, rising from the column to the beam. */
function ironBracket(s, r, y, reach, t) {
  const arc = range(13, (i) => { const a = (PI / 2) * (i / 12); return [s * (r + reach * (1 - cos(a))), y + reach * sin(a), 0]; });
  const sec = [[-t, -t * 0.7], [t, -t * 0.7], [t, t * 0.7], [-t, t * 0.7]];
  const ring = (cx, cy, q) => sweep(range(21, (i) => [cx + q * cos((TAU * i) / 20.5), cy + q * sin((TAU * i) / 20.5), 0]), sec.map(([a, b]) => [a * 0.8, b * 0.8]), [0, 0, 1]);
  const rail = (a, b) => sweep([a, b], sec, [0, 0, 1]);
  return concat(sweep(arc, sec, [0, 0, 1]), ring(s * (r + reach * 0.17), y + reach * 0.83, reach * 0.125),
    rail([s * r, y + reach - t, 0], [s * (r + reach), y + reach - t, 0]));
}

const BUILD = {
  doric(p, D, H, o) {
    const neck = (o.taper / 2) * D;
    const cap = 0.5 * D;
    const y = H - cap;
    const h = cap / 3;
    const ech = 0.525 * D;
    p.add(o.material, concat(
      shaft(0, y + 0.004, D / 2, neck, { flutes: 20, entasis: o.entasis }),
      turned([[neck * 1.005, y], [neck * 1.01, y + h * 0.7], ...range(3, (i) => [neck * (1.03 + 0.022 * i), y + h * (0.74 + 0.09 * i)]),
        [lerp(neck, ech, 0.42), y + h * 1.18], [lerp(neck, ech, 0.76), y + h * 1.5], [lerp(neck, ech, 0.96), y + h * 1.82], [ech, y + h * 1.95], [ech * 0.985, y + h * 2.02]], 40),
      softBlock(-0.5417 * D, 0.5417 * D, y + h * 2, H, -0.5417 * D, 0.5417 * D, 0.012 * D),
    ), 'column', { uv: ['cyl', D / 2] });
  },
  ionic(p, D, H, o) { ionicLike(p, D, H, o, 0.5 * D, ionicCapital); },
  corinthian(p, D, H, o) { ionicLike(p, D, H, o, D, corinthianCapital); },
  tuscan(p, D, H, o) {
    const neck = (o.taper / 2) * D;
    const b = 0.5 * D, y = H - 0.5 * D, h = D / 6;
    p.add(o.material, concat(
      turned([[0.68 * D, 0], [0.68 * D, b * 0.5], [0.58 * D, b * 0.505], ...torus(0.58 * D, b * 0.5, b * 0.9, 0.09 * D), [0.53 * D, b * 0.93], [0.53 * D, b + 0.004]], 36),
      shaft(b, y + h * 0.4, D / 2, neck, { entasis: o.entasis }),
      turned([[neck, y - 0.1 * D], ...torus(neck, y - 0.085 * D, y - 0.03 * D, 0.03 * D), [neck, y], [neck * 1.02, y + h], [neck * 1.1, y + h * 1.04], [0.46 * D, y + h * 1.6], [0.47 * D, y + h * 2.01]], 36),
      softBlock(-0.5 * D, 0.5 * D, y + h * 2, H, -0.5 * D, 0.5 * D, 0.015 * D),
    ), 'column', { uv: ['cyl', D / 2] });
  },
  papyrus_bud(p, D, H, o) { papyrus(p, D, H, o, true); },
  papyrus_bell(p, D, H, o) { papyrus(p, D, H, o, false); },
  persian(p, D, H, o) {
    const neck = 0.44 * D;
    const b = 0.85 * D, cap = 3 * D, y = H - cap;
    const flare = (r0, r1, ya, yb, k) => range(8, (i) => { const t = i / 7; return [lerp(r0, r1, k ? t ** 2.2 : 1 - (1 - t) ** 2.2), lerp(ya, yb, t)]; });
    const scroll = (x, yy, s) => mapSoup(turned([[0.17 * D, -0.46 * D], [0.19 * D, -0.43 * D], [0.19 * D, 0.43 * D], [0.17 * D, 0.46 * D]], 18), ([a, q, c]) => (s === 'x' ? [x + a, yy + c, q] : [q, yy + c, x + a]));
    p.add(o.material, concat(
      turned([[0.92 * D, 0], [0.95 * D, 0.05 * D], [0.93 * D, 0.16 * D], [0.8 * D, 0.4 * D], [0.66 * D, 0.58 * D], [0.6 * D, 0.66 * D], ...torus(0.56 * D, 0.67 * D, b, 0.07 * D)], 40),
      shaft(b - 0.004, y + 0.01, D / 2, neck, { flutes: 32, steps: 7, depth: 0.07 }),
      turned([...torus(neck, y - 0.02, y + 0.12 * D, 0.06 * D), ...flare(0.72 * D, 0.5 * D, y + 0.16 * D, y + 0.5 * D, false)], 36),
      turned(flare(0.44 * D, 0.68 * D, y + 0.48 * D, y + 0.86 * D, true), 36),
      blockOn(0, y + 0.84 * D, 0, 0.66 * D, 0.82 * D, 0.66 * D),
      ...[0.22, 0.62].flatMap((k) => [-0.42, 0.42].flatMap((x) => [scroll(x * D, y + (0.84 + k) * D, 'x'), scroll(x * D, y + (0.84 + k) * D + 0.003, 'z')])),
      doubleBull(D, y + 1.62 * D, 1.38 * D),
    ), 'column', { uv: ['cyl', D / 2] });
  },
  byzantine(p, D, H, o) {
    const neck = 0.43 * D, b = 0.4 * D, y = H - 1.25 * D;
    p.add(o.material, concat(atticBase(D, 0, b), shaft(b - 0.004, y + 0.01, D / 2, neck, { entasis: o.entasis }), turned([[neck, y - 0.02 * D], ...torus(neck, y - 0.015 * D, y + 0.07 * D, 0.045 * D)], 36)), 'column', { uv: ['cyl', D / 2] });
    p.add('limestone', concat(
      circleToSquare(y + 0.05 * D, y + 0.74 * D, neck * 1.02, 0.66 * D, { swell: 0.95, sharp: 9 }),
      softBlock(-0.68 * D, 0.68 * D, y + 0.73 * D, y + 0.82 * D, -0.68 * D, 0.68 * D, 0.012 * D),
      loft([0, 1, 2].map((i) => ringAt(y + (0.815 + [0, 0.33, 0.435][i]) * D, 4, [0.6, 0.81, 0.81][i] * D * Math.SQRT2, 0, 0, PI / 4))),
    ), 'capital');
  },
  nasrid(p, D, H, o) {
    const r = D / 2, b = 0.6 * D, y = H - 2.5 * D;
    const rings = range(4, (i) => torus(r, y - (0.62 - 0.15 * i) * D, y - (0.52 - 0.15 * i) * D, 0.05 * D, 4)).flat();
    p.add(o.material, concat(
      turned([[1.0 * D, 0], [1.0 * D, 0.14 * D], [0.82 * D, 0.16 * D], [0.72 * D, 0.3 * D], ...torus(0.62 * D, 0.32 * D, 0.5 * D, 0.1 * D), [0.54 * D, 0.52 * D], [r, b + 0.01]], 32),
      shaft(b, y + 0.01, r, r, { steps: 2, segs: 32 }),
      turned([[r, y - 0.7 * D], ...rings, [r, y]], 32),
      turned([[r * 1.02, y - 0.004], [0.62 * D, y + 0.12 * D], [0.66 * D, y + 0.55 * D], [0.6 * D, y + 0.95 * D], [0.66 * D, y + 1.0 * D]], 32),
      circleToSquare(y + 0.98 * D, y + 1.95 * D, 0.62 * D, 0.86 * D, { swell: 0.9, sharp: 16 }),
      softBlock(-0.92 * D, 0.92 * D, y + 1.94 * D, H, -0.92 * D, 0.92 * D, 0.03 * D),
    ), 'column', { uv: ['cyl', D / 2] });
  },
  romanesque(p, D, H, o) {
    const r = D / 2, b = 0.42 * D, y = H - 0.95 * D, half = 0.62 * D;
    // Cube cut by a sphere: vertices follow the crease, so each face ends in a true half circle.
    const cube = range(15, (i) => {
      const t = i / 14;
      const rho = sqrt(lerp(r * r, 2 * half * half, 1 - (1 - t) ** 2));
      const phi = Math.acos(min(1, half / rho));
      return range(4, (q) => {
        const at = (a, d) => [d * cos(a + (q * PI) / 2), y + 0.08 * D + 0.66 * D * t, d * sin(a + (q * PI) / 2)];
        return [...range(7, (k) => { const a = -phi + (phi * k) / 3; return at(a, min(rho, half / cos(a))); }), ...range(7, (k) => at(phi + ((PI / 2 - 2 * phi) * (k + 1)) / 8, rho))];
      }).flat();
    });
    p.add(o.material, concat(
      atticBase(D, 0, b, { plinth: 0.7 }),
      ...range(4, (i) => { const a = PI / 4 + (PI / 2) * i; return bar([cos(a) * 0.6 * D, b * 0.46, sin(a) * 0.6 * D], [cos(a) * 0.93 * D, b * 0.34, sin(a) * 0.93 * D], 0.085 * D, 10, 0.008 * D); }),
      shaft(b - 0.004, y + 0.02, r, r, { steps: 3 }),
      turned([[r, y - 0.05 * D], ...torus(r, y - 0.02 * D, y + 0.08 * D, 0.06 * D), [r, y + 0.1 * D]], 36),
      loft(cube),
      softBlock(-0.62 * D, 0.62 * D, y + 0.735 * D, y + 0.8 * D, -0.62 * D, 0.62 * D, 0.01 * D),
      loft([[0.79, 0.62], [0.89, 0.7], [0.95, 0.7]].map(([k, w]) => ringAt(y + k * D, 4, w * D * Math.SQRT2, 0, 0, PI / 4))),
    ), 'pier', { uv: ['cyl', D / 2] });
  },
  colonnette(p, D, H, o) { BUILD.romanesque(p, D, H, o); },
  gothic(p, D, H, o) {
    const cap = 0.42 * D, b = 0.62 * D, y = H - cap;
    const ring = [...range(4, (i) => [(PI / 2) * i, 0.36, 0.135]), ...range(4, (i) => [(PI / 2) * i + PI / 4, 0.345, 0.092])];
    const soup = [
      turned([[0.36 * D, b * 0.5], [0.36 * D, H - 0.02]], 32),
      loft([[0, 0.66], [0.62, 0.66], [0.68, 0.6]].map(([k, w]) => ringAt(b * k, 8, (w * D) / cos(PI / 8), 0, 0, PI / 8))),
    ];
    for (const [a, off, r] of ring) {
      const x = cos(a) * off * D, z = sin(a) * off * D, R = r * D;
      soup.push(turned([[R, b * 0.6], [R, y + cap * 0.2]], 18, x, z));
      soup.push(turned([...torus(R * 1.12, b * 0.66, b * 0.86, R * 0.42, 5), ...torus(R, b * 0.88, b, R * 0.24, 5)], 18, x, z));
      soup.push(turned([...torus(R, y, y + cap * 0.14, R * 0.22, 4), [R * 1.02, y + cap * 0.2], [R * 1.18, y + cap * 0.5], [R * 1.62, y + cap * 0.76], [R * 1.66, y + cap * 0.8]], 18, x, z));
    }
    soup.push(loft([[0.78, 0.6], [0.86, 0.66], [1, 0.66]].map(([k, w]) => ringAt(y + cap * k, 8, (w * D) / cos(PI / 8), 0, 0, PI / 8))));
    p.add(o.material, concat(...soup), 'pier');
  },
  timber(p, D, H, o) {
    const tiers = o.tiers;
    const capital = (0.44 + 0.68 * tiers) * D;
    const y = H - capital;
    p.add('limestone', concat(softBlock(-0.82 * D, 0.82 * D, 0, 0.1 * D, -0.82 * D, 0.82 * D, 0.01), turned([[0.74 * D, 0.098 * D], [0.76 * D, 0.2 * D], [0.6 * D, 0.34 * D]], 32)), 'base');
    p.add(o.material, concat(shaft(0.33 * D, y + 0.012, D / 2, 0.47 * D, { entasis: o.entasis, steps: 7 }), bracketSet(D, y, tiers).soup), 'post', { uv: ['cyl', D / 2] });
  },
  cast_iron(p, D, H, o) {
    const r = D / 2, b = 1.8 * D, y = H - 1.2 * D, neck = 0.43 * D;
    const oct = (list) => loft(list.map(([k, w]) => ringAt(k * D, 8, (w * D) / cos(PI / 8), 0, 0, PI / 8)));
    const soup = [
      oct([[0, 1.05], [0.22, 1.05], [0.3, 0.86], [1.3, 0.8], [1.38, 0.95], [1.5, 0.95], [1.56, 0.7]]),
      turned([[0.66 * D, 1.55 * D], ...torus(0.56 * D, 1.57 * D, b, 0.13 * D, 5)], 28),
      shaft(b - 0.004, y + 0.01, r, neck, { flutes: 16, steps: 4, depth: 0.1 }),
      turned([...torus(neck, b + (y - b) * 0.3, b + (y - b) * 0.3 + 0.16 * D, 0.14 * D, 5)], 28),
      turned([...torus(neck, y - 0.02 * D, y + 0.14 * D, 0.14 * D, 5), [neck, y + 0.16 * D], [0.5 * D, y + 0.6 * D], [0.78 * D, y + 0.92 * D], [0.8 * D, y + 0.98 * D]], 28),
      ...range(8, (i) => leaf((TAU * i) / 8, y + 0.14 * D, 0.72 * D, 0.38 * D, () => 0.46 * D, 0.03 * D)),
      softBlock(-0.95 * D, 0.95 * D, y + 0.97 * D, H, -0.95 * D, 0.95 * D, 0.04 * D),
    ];
    if (o.brackets) for (const s of [-1, 1]) soup.push(ironBracket(s, 0.5 * D, H - o.brackets, o.brackets, 0.024));
    p.add(o.material, concat(...soup), 'column');
  },
  pilotis(p, D, H, o) { p.add(o.material, shaft(0, H, D / 2, D / 2, { steps: 1, segs: 48 }), 'column', { uv: ['cyl', D / 2] }); },
  mushroom(p, D, H, o) {
    const cap = 1.35 * D, y = H - cap, R = 1.95 * D;
    p.add(o.material, concat(
      turned([[0.5 * D, 0], [0.5 * D, y], ...range(10, (i) => { const t = (i + 1) / 10; return [0.5 * D + (R - 0.5 * D) * (1 - sqrt(1 - t ** 1.9)), y + (cap - 0.24 * D) * t]; }), [R, H - 0.16 * D]], 48),
      softBlock(-2.1 * D, 2.1 * D, H - 0.165 * D, H, -2.1 * D, 2.1 * D, 0.02 * D),
    ), 'column', { uv: ['cyl', D / 2] });
  },
  cruciform(p, D, H, o) {
    const a = D / 2, w = 0.13 * D, e = 0.06 * D;
    const arm = [[a - e, -w], [a, -w + e], [a, w - e], [a - e, w], [w, w]];
    const plan = range(4, (i) => arm.map(([x, z]) => { const c = round(cos((PI / 2) * i)), s = round(sin((PI / 2) * i)); return [c * x - s * z, s * x + c * z]; })).flat();
    p.add(o.material, slab(plan, 0, H), 'column');
  },
};

function ionicLike(p, D, H, o, cap, capital) {
  const neck = (o.taper / 2) * D;
  const b = 0.5 * D, y = H - cap;
  const sh = shaft(b + 0.06 * D, y - 0.05 * D, D / 2, neck, { flutes: 24, entasis: o.entasis, depth: 0.1 });
  p.add(o.material, concat(
    atticBase(D, 0, b), turned([[0.545 * D, b - 0.004], [0.545 * D, b + 0.03 * D], [0.5 * D, b + 0.065 * D]], 36), sh,
    turned([[neck, y - 0.055 * D], ...torus(neck, y - 0.04 * D, y + 0.006 * D, 0.025 * D, 4)], 36),
  ), 'column', { uv: ['cyl', D / 2] });
  p.add(o.material, capital(D, y, cap, neck), 'capital');
}

function papyrus(p, D, H, o, bud) {
  const foot = 0.16 * D;
  const cap = (bud ? 1.15 : 1.1) * D;
  const y = H - cap;
  const neck = (o.taper / 2) * D;
  const lobe = (r) => (a) => r * (bud ? 0.88 + 0.12 * abs(cos(4 * a)) : 1);
  const body = [[foot - 0.004, 0.41], [foot + 0.18 * D, 0.47], [foot + 0.6 * D, 0.5], [lerp(foot, y, 0.55), 0.485], [y + 0.01, neck / D]];
  const profile = bud
    ? [[0, neck], [0.08, neck * 1.16], [0.24, neck * 1.32], [0.42, neck * 1.3], [0.62, neck * 1.17], [0.84, neck * 1.0]]
    : [[0, neck], [0.12, neck * 1.05], [0.34, neck * 1.2], [0.56, neck * 1.44], [0.72, neck * 1.68], [0.8, neck * 1.79], [0.84, neck * 1.79], [0.86, neck * 1.66]];
  p.add(o.material, concat(
    turned([[0.68 * D, 0], [0.7 * D, foot * 0.3], [0.66 * D, foot]], 40),
    loft(body.map(([yy, r]) => ringAt(yy, 64, lobe(r * D)))),
    turned([[neck * 0.98, y - 0.46 * D], ...range(5, (i) => torus(neck * 1.0, y - (0.44 - 0.088 * i) * D, y - (0.365 - 0.088 * i) * D, 0.022 * D, 4)).flat(), [neck * 0.98, y + 0.005]], 40),
    loft(profile.map(([t, r]) => ringAt(y + t * cap, 64, lobe(r)))),
    softBlock(-0.43 * D, 0.43 * D, y + 0.835 * cap, H, -0.43 * D, 0.43 * D, 0.012 * D),
  ), 'column', { uv: ['cyl', D / 2] });
}

export const COLUMN_VARIANT = Object.freeze({
  doric: 'column.greek_doric', ionic: 'column.greek_ionic', corinthian: 'column.corinthian', tuscan: 'column.tuscan',
  papyrus_bud: 'column.papyrus_bud', papyrus_bell: 'column.papyrus_bell', persian: 'column.persian', byzantine: 'column.byzantine',
  nasrid: 'column.nasrid', romanesque: 'column.romanesque_pier', colonnette: 'column.colonnette', gothic: 'column.gothic_pier', timber: 'column.timber_bracket',
  cast_iron: 'column.cast_iron', pilotis: 'column.pilotis', mushroom: 'column.mushroom', cruciform: 'column.cruciform',
});

/**
 * Column, pier or post of a given `order` (see `COLUMN_ORDERS`). Give `diameter`, `height` or
 * both; a missing one follows the order's ratio. `tiers` sets the arms of a bracket set and
 * `brackets` the reach in metres of cast-iron spandrel brackets.
 */
export function createColumn(K, parent, opts = {}) {
  const { order = 'doric' } = opts;
  const spec = columnOrder(order);
  const { diameter: D, height: H, ratio } = columnSize(order, opts.diameter == null && opts.height == null ? { height: 3.6 } : opts);
  positive('createColumn', { diameter: D, height: H });
  const p = begin(K, parent, 'Column', opts);
  const taper = spec.taper === 'vitruvius' ? shaftDiminution(H) : spec.taper;
  const tiers = opts.tiers ?? 2;
  BUILD[order](p, D, H, { material: opts.material ?? spec.material, taper, entasis: opts.entasis ?? spec.entasis, tiers, brackets: opts.brackets ?? 0 });
  p.record({ kind: 'column', order, diameter: D, height: H });
  const wide = order === 'timber' ? (1.4 + 1.1 * tiers) * D : spec.abacus * D;
  return finish(p, COLUMN_VARIANT[order], {
    order, diameter: D, height: H, ratio, topY: H, taper, abacus: wide, footprint: max(D, order === 'cast_iron' ? 2.1 * D : spec.base ? 1.4 * D : D),
  }, { top: K.anchor(p.g, `${p.name}.top`, 0, H, 0) });
}

/** Range of clear gaps, in diameters, for what the row carries: `stone`, `timber` or `arch`. */
function gapLimit(order, carries) {
  const { gap } = columnOrder(order);
  if (carries === 'stone') return [STONE_LINTEL_GAP.lo, STONE_LINTEL_GAP.hi];
  // An arch turns the load along the wall, so slim supports may stand far apart; a working bound.
  return carries === 'arch' ? [gap.lo * 0.5, min(gap.hi * 3, 14)] : [gap.lo, max(gap.hi, 4.5)];
}

/**
 * Row of `count` columns along X, centred. `spacing` is a class name, a clear gap in diameters,
 * or `{ axial }` in metres. `carries` picks the spacing rule: `stone` lintels, `timber` or `arch`.
 */
export function createColonnade(K, parent, opts = {}) {
  const { order = 'doric', count = 4, carries = ['timber', 'cast_iron', 'pilotis', 'mushroom', 'cruciform'].includes(order) ? 'timber' : 'stone' } = opts;
  if (!Number.isInteger(count) || count < 1) throw new RangeError('createColonnade: count must be a positive integer');
  const size = columnSize(order, opts.diameter == null && opts.height == null ? { height: 3.6 } : opts);
  const pitch = opts.spacing && typeof opts.spacing === 'object' ? opts.spacing.axial : axialSpacing(size.diameter, opts.spacing ?? columnOrder(order).gap.value);
  const p = begin(K, parent, 'Colonnade', opts);
  const xs = range(count, (i) => (i - (count - 1) / 2) * pitch);
  const first = createColumn(K, p.g, { ...opts, ...size, name: `${p.name}.0`, x: xs[0], y: 0, z: 0, yaw: 0 });
  xs.slice(1).forEach((x, i) => repeat(K, first, p.g, `${p.name}.${i + 1}`, x, 0));
  if (count > 1) p.record({ kind: 'spacing', gap: pitch / size.diameter - 1, limit: gapLimit(order, carries) });
  return finish(p, COLUMN_VARIANT[order], { ...first.userData.info, count, pitch, positions: xs.map((x) => [x, 0]), width: pitch * (count - 1) });
}

// ── Lintels, entablatures and pediments ──────────────────────────────────────

const ENTABLATURE = {
  // Heights in lower diameters: architrave, frieze, cornice.
  doric: { parts: [0.5, 0.75, 0.34], reach: 0.42, variant: 'span.doric_entablature', material: 'statuary' },
  ionic: { parts: [0.55, 0.42, 0.42], reach: 0.5, variant: 'span.ionic_entablature', material: 'statuary' },
  tuscan: { parts: [0.5, 0.4, 0.36], reach: 0.4, variant: 'span.tuscan_entablature', material: 'travertine' },
  egyptian: { parts: [0.62, 0.12, 0.6], reach: 0.34, variant: 'span.egyptian_cornice', material: 'sandstone' },
};

/**
 * Entablature of `length` along X over columns of lower `diameter`, `pitch` apart. Doric puts a
 * triglyph on every column axis and evenly between, `perBay` to a bay.
 */
export function createEntablature(K, parent, opts = {}) {
  const { style = 'doric', length = 6, diameter: D = 0.5, pitch = length / 3, perBay = 2, faces = 'both' } = opts;
  const spec = oneOf(ENTABLATURE, style, 'createEntablature', 'style');
  positive('createEntablature', { length, diameter: D, pitch });
  const p = begin(K, parent, 'Entablature', opts);
  const stone = opts.material ?? spec.material;
  const [ha, hf, hc] = spec.parts.map((v) => v * D);
  const t = opts.depth ?? 0.84 * D;
  const half = t / 2, L = length;
  const H = ha + hf + hc;
  const sides = faces === 'both' ? [1, -1] : faces === 'front' ? [1] : [-1];
  const both = (soup) => sides.map((s) => (s > 0 ? soup : mapSoup(soup, ([a, b, c]) => [a, b, -c])).slice());
  const out = [];
  if (style === 'doric') {
    out.push(block(-L / 2, L / 2, 0, ha + 0.003, -half, half), block(-L / 2 - 0.004, L / 2 + 0.004, ha - 0.07 * D, ha, -half - 0.035 * D, half + 0.035 * D));
    out.push(block(-L / 2 + 0.002, L / 2 - 0.002, ha - 0.001, ha + hf + 0.003, -half + 0.05 * D, half - 0.05 * D));
    const w = 0.5 * D, g = w / 6;
    const plan = [[-w / 2, 0], [-w / 2, 0.055 * D], [-w / 2 + g * 0.5, 0.085 * D], [-g * 1.5, 0.085 * D], [-g, 0.04 * D], [-g * 0.5, 0.085 * D], [g * 0.5, 0.085 * D], [g, 0.04 * D], [g * 1.5, 0.085 * D], [w / 2 - g * 0.5, 0.085 * D], [w / 2, 0.055 * D], [w / 2, 0]];
    const bays = round(L / pitch);
    const n = bays * perBay;
    for (let i = 0; i <= n; i++) {
      const x = -((bays * pitch) / 2) + (i * pitch) / perBay;
      const cx = min(L / 2 - w / 2, max(-L / 2 + w / 2, x));
      for (const s of both(move(slab(plan, ha + 0.002, ha + hf - 0.09 * D), cx, 0, half - 0.055 * D))) out.push(s);
      for (const s of both(block(cx - w / 2, cx + w / 2, ha - 0.115 * D, ha - 0.068 * D, half - 0.01, half + 0.032 * D))) out.push(s);
    }
    out.push(block(-L / 2 - 0.02 * D, L / 2 + 0.02 * D, ha + hf - 0.092 * D, ha + hf + 0.002, -half - 0.05 * D, half + 0.05 * D));
  } else if (style === 'egyptian') {
    out.push(block(-L / 2, L / 2, 0, ha + 0.004, -half, half));
    for (const s of sides) out.push(bar([-L / 2 - 0.01, ha + hf / 2, s * half], [L / 2 + 0.01, ha + hf / 2, s * half], hf * 0.62, 16));
    out.push(block(-L / 2 + 0.003, L / 2 - 0.003, ha, ha + hf + 0.004, -half + 0.01, half - 0.01));
  } else {
    // Fasciae step out in the ratio 3:4:5; the Tuscan architrave stays plain.
    const steps = style === 'ionic' ? [0, 3 / 12, 7 / 12, 1] : [0, 1];
    steps.slice(1).forEach((u, i) => out.push(block(-L / 2 - 0.012 * D * i, L / 2 + 0.012 * D * i, ha * 0.9 * steps[i], ha * 0.9 * u + 0.003, -half - 0.022 * D * i, half + 0.022 * D * i)));
    out.push(block(-L / 2 - 0.05 * D, L / 2 + 0.05 * D, ha * 0.9, ha, -half - 0.08 * D, half + 0.08 * D));
    out.push(block(-L / 2 + 0.002, L / 2 - 0.002, ha - 0.002, ha + hf + 0.003, -half, half));
    if (style === 'ionic') {
      const n = max(3, round(L / (0.17 * D)));
      for (let i = 0; i < n; i++) for (const s of both(blockOn(-L / 2 + (L * (i + 0.5)) / n, ha + hf + 0.001, half + 0.05 * D, (L / n) * 0.6, 0.15 * D, 0.14 * D))) out.push(s);
      out.push(block(-L / 2 - 0.03 * D, L / 2 + 0.03 * D, ha + hf, ha + hf + 0.155 * D, -half - 0.02 * D, half + 0.02 * D));
    }
  }
  // Cornice section, projecting on both faces, or a hollow cavetto for Egypt.
  const y = ha + hf + (style === 'ionic' ? 0.15 * D : 0);
  const h = H - y, r = spec.reach * D;
  const prof = style === 'egyptian'
    ? [[0, 0], ...range(8, (i) => { const a = ((PI / 2) * (i + 1)) / 8; return [r * (1 - cos(a)), h * 0.72 * sin(a)]; }), [r, h]]
    : [[0.03 * D, 0], [0.09 * D, h * 0.16], [r * 0.84, h * 0.24], [r * 0.86, h * 0.68], [r * 0.94, h * 0.76], [r, h * 0.96], [r, h]];
  const face = (s) => (sides.includes(s) ? prof : [[0.02 * D, 0], [0.02 * D, h]]).map(([a, b]) => [s * (half + a), y + b]);
  const end = opts.ends === 'flush' ? 0 : r * 0.94;
  out.push(profileX([...face(1), ...face(-1).reverse()], L + 2 * end));
  p.each(stone, [concat(...out)], 'entablature');
  return finish(p, spec.variant, { style, length: L, height: H, depth: t, reach: r, topY: H, pitch, architrave: ha, frieze: hf });
}

/** Gabled pediment over `span`: tympanum one ninth of the span, raking cornices, recessed field. */
export function createPediment(K, parent, opts = {}) {
  const { span = 5, depth = 0.5, thickness = 0.16, acroteria = true, reach = 0.16 } = opts;
  positive('createPediment', { span, depth, thickness });
  const p = begin(K, parent, 'Pediment', opts);
  const rise = opts.rise ?? span / 9;
  const stone = opts.material ?? 'statuary';
  const e = span / 2;
  const slope = rise / e;
  const v = thickness * hypot(1, slope);
  p.add(stone, plate([[-e, 0], [e, 0], [0, rise]], depth * 0.7, -depth * 0.06), 'tympanum');
  const rake = [[-e - reach, -reach * slope], [0, rise], [e + reach, -reach * slope], [e + reach, v * 0.55 - reach * slope], [e, v], [0, rise + v], [-e, v], [-e - reach, v * 0.55 - reach * slope]];
  p.add(stone, plate(rake, depth + 0.02, 0.002), 'raking');
  p.add(stone, plate([[-e - reach * 0.6, v * 0.45 - reach * 0.6 * slope], [0, rise + v * 0.45], [e + reach * 0.6, v * 0.45 - reach * 0.6 * slope], [e + reach * 0.6, v * 0.98 - reach * 0.6 * slope], [0, rise + v * 1.06], [-e - reach * 0.6, v * 0.98 - reach * 0.6 * slope]], depth + 2 * reach, 0.001), 'corona');
  if (acroteria) {
    const s = rise * 0.42;
    const fan = [[-0.3, 0], [0.3, 0], [0.22, 0.16], ...range(13, (i) => { const u = PI * (0.02 + 0.96 * (i / 12)); return [0.5 * cos(u), 0.42 + 0.5 * sin(u) + 0.16 * sin(u) ** 6]; }), [-0.22, 0.16]];
    const palmette = (x, y, k) => move(plate(fan.map(([a, b]) => [a * k, b * k]), depth * 0.3), x, y, depth * 0.3);
    p.add(stone, concat(palmette(0, rise + v * 1.02, s * 1.25), palmette(-e, v * 0.9, s), palmette(e, v * 0.9, s)), 'acroteria');
  }
  return finish(p, 'span.pediment', { span, rise, depth, height: rise + v, slope: Math.atan(slope) });
}

const BEAMS = {
  stone: { w: 0.42, h: 0.46, variant: 'span.stone_lintel', material: 'limestone' },
  timber: { w: 0.22, h: 0.28, variant: 'span.timber_beam', material: 'oak' },
  steel: { w: 0.18, h: 0.3, variant: 'span.steel_beam', material: 'iron' },
};

/** Straight member along X: `kind` is `stone`, `timber` or `steel` (rolled I section). */
export function createBeam(K, parent, opts = {}) {
  const { kind = 'timber', length = 3 } = opts;
  const spec = oneOf(BEAMS, kind, 'createBeam', 'kind');
  const width = opts.width ?? spec.w, height = opts.height ?? spec.h;
  positive('createBeam', { length, width, height });
  const p = begin(K, parent, 'Beam', opts);
  const a = width / 2, f = height * 0.09, t = width * 0.06;
  const soup = kind === 'steel'
    ? profileX([[-a, 0], [a, 0], [a, f], [t, f * 1.5], [t, height - f * 1.5], [a, height - f], [a, height], [-a, height], [-a, height - f], [-t, height - f * 1.5], [-t, f * 1.5], [-a, f]], length)
    : softBlock(-length / 2, length / 2, 0, height, -a, a, kind === 'stone' ? 0.02 : 0.016);
  p.add(opts.material ?? spec.material, soup, 'beam');
  return finish(p, spec.variant, { kind, length, width, height, topY: height });
}

// ── Arches and arcades ───────────────────────────────────────────────────────

export const ARCH_VARIANT = Object.freeze({
  round: 'span.round_arch', segmental: 'span.segmental_arch', equilateral: 'span.pointed_arch', lancet: 'span.lancet_arch', drop: 'span.drop_arch',
  horseshoe: 'span.horseshoe_arch', ogee: 'span.ogee_arch', tudor: 'span.tudor_arch', keel: 'span.keel_arch',
});
const curveOpts = (o) => Object.fromEntries(['rise', 'sharpness', 'lift', 'turn', 'sweep', 'segments'].filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/**
 * Free-standing arch of clear `span`, its ring `ring` deep and `depth` thick, cut into
 * `voussoirs` wedges (0 for one ring). `jamb` adds piers of that height below the springing.
 */
export function createArch(K, parent, opts = {}) {
  const { profile = 'round', span = 2, ring = 0.26, depth = 0.4, voussoirs = 13, jamb = 1.6, keystone = profile === 'round' || profile === 'segmental' } = opts;
  positive('createArch', { span, ring, depth });
  const curve = archCurve(profile, span, curveOpts(opts));
  const p = begin(K, parent, 'Arch', opts);
  const stone = opts.material ?? 'limestone';
  p.add(stone, archRing(curve, ring, depth, { count: voussoirs, y: jamb }), 'ring');
  if (keystone) {
    const w = min(0.12 * span, ring * 0.55);
    p.add(stone, plate([[-w * 0.72, jamb + curve.rise - 0.02], [w * 0.72, jamb + curve.rise - 0.02], [w * 1.15, jamb + curve.rise + ring * 1.18], [-w * 1.15, jamb + curve.rise + ring * 1.18]], depth + 0.07), 'keystone');
  }
  const foot = -curve.offset(ring)[0][0];
  if (jamb > 0) p.each(stone, [-1, 1].map((s) => {
    const a = s < 0 ? -foot : span / 2, b = s < 0 ? -span / 2 : foot;
    const courses = max(2, round(jamb / 0.42));
    const wide = 0.045;
    return concat(
      ...range(courses, (i) => softBlock(a, b, (i * (jamb - 0.13)) / courses + 0.004, ((i + 1) * (jamb - 0.13)) / courses - 0.004, -depth / 2, depth / 2, 0.01)),
      softBlock(a - wide, b + wide, jamb - 0.13, jamb - 0.004, -depth / 2 - wide, depth / 2 + wide, 0.018),
    );
  }), 'jamb');
  p.record({ kind: 'arch', profile, span, rise: curve.rise, points: curve.points, opts: curveOpts(opts) });
  return finish(p, ARCH_VARIANT[profile], { profile, span, rise: curve.rise, ring, depth, springY: jamb, crownY: jamb + curve.rise, height: jamb + curve.rise + ring, width: 2 * foot });
}

const ARCADES = {
  roman: { profile: 'round', order: 'pier', variant: 'span.roman_arcade', material: 'travertine' },
  renaissance: { profile: 'round', order: 'corinthian', variant: 'span.renaissance_arcade', material: 'limestone' },
  romanesque: { profile: 'round', order: 'romanesque', variant: 'span.romanesque_arcade', material: 'limestone' },
  gothic: { profile: 'equilateral', order: 'gothic', variant: 'span.gothic_arcade', material: 'limestone' },
  nasrid: { profile: 'horseshoe', order: 'nasrid', variant: 'span.nasrid_arcade', material: 'limewash', columns: 'statuary' },
  ottoman: { profile: 'keel', order: 'nasrid', variant: 'span.ottoman_arcade', material: 'limestone', columns: 'statuary' },
  persian: { profile: 'keel', order: 'pier', variant: 'span.persian_arcade', material: 'brickPlain' },
};

/**
 * Arcade of `bays` arches, `pitch` apart, on supports `springY` tall. `style` picks the arch,
 * the support and the stone; `paired` doubles slender supports across the wall. `ends: false`
 * drops the end supports so runs can meet at a corner pier.
 */
export function createArcade(K, parent, opts = {}) {
  const { style = 'renaissance', bays = 3, pitch = 2.4, springY = 2.4, depth = 0.42, band = 0.32, archivolt = 0.14, paired = false, ends = true } = opts;
  const spec = oneOf(ARCADES, style, 'createArcade', 'style');
  positive('createArcade', { bays, pitch, springY, depth });
  const p = begin(K, parent, 'Arcade', opts);
  const profile = opts.profile ?? spec.profile;
  const order = opts.order ?? spec.order;
  const pier = order === 'pier' ? opts.pier ?? pitch * 0.24 : null;
  const slim = order === 'nasrid';
  const D = pier ?? opts.diameter ?? springY / COLUMN_ORDERS[order].ratio.value;
  const cut = curveOpts(opts);
  // A horseshoe swells past its jambs, so its supports must keep that much wall between arches.
  const swell = 2 * archCurve(profile, 1, cut.rise ? { ...cut, rise: cut.rise / pitch } : cut).maxHalf - 1;
  const seatW = max(pier ? pier + 0.02 : min(pitch * 0.3, COLUMN_ORDERS[order].abacus * D * (slim ? 1 : 0.94)), swell > 1e-6 ? (swell * pitch) / (1 + swell) + 0.07 : 0);
  const span = pitch - seatW;
  const curve = archCurve(profile, span, cut);
  const top = curve.rise + archivolt + band;
  const L = bays * pitch + seatW;
  const mat = opts.material ?? spec.material;
  const openings = range(bays, (i) => ({ x: (i - (bays - 1) / 2) * pitch, y: 0, w: span, h: curve.rise, profile, ...cut }));
  wallPieces({ width: L, height: top, thickness: depth, openings }).forEach((s) => p.add(mat, move(s, 0, springY, depth / 2), 'spandrel'));
  const ringDepth = depth + 0.1;
  openings.forEach((o) => p.add(mat, archRing(curve, archivolt, ringDepth, { x: o.x, y: springY + 0.002 }), 'archivolt'));
  p.add(mat, softBlock(-L / 2 - 0.03, L / 2 + 0.03, springY + top - 0.004, springY + top + 0.1, -depth / 2 - 0.05, depth / 2 + 0.05, 0.025), 'string');
  const xs = range(bays + 1, (i) => (i - bays / 2) * pitch).filter((_, i) => ends || (i > 0 && i < bays));
  if (pier) {
    p.add(mat, concat(...xs.map((x) => concat(
      softBlock(x - pier / 2 - 0.05, x + pier / 2 + 0.05, 0, 0.26, -depth / 2 - 0.05, depth / 2 + 0.05, 0.02),
      block(x - pier / 2, x + pier / 2, 0.25, springY - 0.1, -depth / 2, depth / 2),
      softBlock(x - pier / 2 - 0.05, x + pier / 2 + 0.05, springY - 0.12, springY - 0.001, -depth / 2 - 0.05, depth / 2 + 0.05, 0.02),
    ))), 'pier');
  } else {
    let first = null;
    xs.forEach((x, i) => (paired ? [-1, 1] : [0]).forEach((s) => {
      const z = s * (depth / 2 - D * 0.5);
      const name = `${p.name}.support.${i}${s > 0 ? 'b' : ''}`;
      if (!first) first = createColumn(K, p.g, { order, diameter: D, height: springY, name, x, z, material: opts.columnMaterial ?? spec.columns ?? mat });
      else repeat(K, first, p.g, name, x, z);
    }));
    p.record({ kind: 'spacing', gap: pitch / D - 1, limit: gapLimit(order, 'arch') });
  }
  p.record({ kind: 'arch', profile, span, rise: curve.rise, points: curve.points, opts: cut });
  return finish(p, spec.variant, {
    style, profile, bays, pitch, span, springY, crownY: springY + curve.rise, height: springY + top + 0.1, depth, width: L, positions: xs.map((x) => [x, 0]), footprint: pier ? pier + 0.1 : 1.4 * D,
  });
}

// ── Timber trusses, joists and slabs ─────────────────────────────────────────

/**
 * Roof truss in the XY plane across `span`. `king_post`: tie, principals, post and struts.
 * `hammerbeam`: brackets step in from the walls on curved braces and leave the middle clear.
 */
export function createTruss(K, parent, opts = {}) {
  const { type = 'king_post', span = 6, pitch = type === 'hammerbeam' ? 0.96 : 0.56, size = 0.2 } = opts;
  positive('createTruss', { span, pitch, size });
  const p = begin(K, parent, 'Truss', opts);
  const e = span / 2, rise = e * Math.tan(pitch), s = size;
  const out = [];
  const add = (a, b, w, h) => out.push(beam([a[0], a[1], 0], [b[0], b[1], 0], w, h));
  const curved = (a, b, bulge, w, h) => {
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d = hypot(b[0] - a[0], b[1] - a[1]);
    const n = [(b[1] - a[1]) / d, (a[0] - b[0]) / d];
    const path = range(13, (i) => { const t = i / 12, k = 4 * t * (1 - t) * bulge; return [lerp(a[0], b[0], t) + n[0] * k, lerp(a[1], b[1], t) + n[1] * k, 0]; });
    out.push(sweep(path, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], [0, 0, 1]));
    return m;
  };
  if (type === 'king_post') {
    out.push(softBlock(-e, e, 0, s * 1.35, -s / 2, s / 2, 0.012));
    for (const k of [-1, 1]) {
      add([k * (e - s * 0.3), s * 1.1], [k * s * 0.3, rise], s * 0.98, s * 1.05);
      add([k * s * 0.35, s * 1.75], [k * e * 0.5, rise * 0.5], s * 0.8, s * 0.7);
    }
    const w = s * 0.55;
    out.push(plate([[-w * 1.45, s * 1.3], [w * 1.45, s * 1.3], [w * 1.45, s * 2.1], [w * 0.85, s * 2.7], [w * 0.85, rise - s * 1.7], [w * 1.5, rise - s * 0.9], [w * 1.5, rise], [0, rise + s * 0.8], [-w * 1.5, rise], [-w * 1.5, rise - s * 0.9], [-w * 0.85, rise - s * 1.7], [-w * 0.85, s * 2.7], [-w * 1.45, s * 2.1]], s * 1.06));
  } else if (type === 'hammerbeam') {
    const inn = e * 0.52, y1 = rise * 0.06, slopeY = (x) => rise * (1 - x / e);
    for (const k of [-1, 1]) {
      add([k * e, 0], [k * s * 0.25, rise], s, s * 1.15);
      out.push(softBlock(min(k * e, k * inn), max(k * e, k * inn), y1, y1 + s * 1.2, -s * 0.55, s * 0.55, 0.014));
      add([k * (inn + s * 0.5), y1 + s], [k * (inn + s * 0.5), slopeY(inn + s * 0.5) - s * 0.2], s * 0.94, s * 0.9);
      add([k * (e - s * 0.4), -rise * 0.46], [k * (e - s * 0.4), y1 + s * 0.1], s * 0.9, s * 0.8);
      curved([k * (e - s * 0.7), -rise * 0.42], [k * (inn + s * 0.4), y1 + s * 0.1], k * e * 0.1, s * 0.74, s * 0.85);
      curved([k * (inn + s * 0.2), y1 + s * 1.3], [k * s * 0.1, rise * 0.7 + s * 0.3], k * e * 0.16, s * 0.76, s * 0.85);
      out.push(turned([[s * 0.2, y1 - s * 0.75], [s * 0.52, y1 - s * 0.45], [s * 0.3, y1 - s * 0.15], [s * 0.6, y1 + s * 0.05]], 14, k * (inn + s * 0.5), 0));
    }
    out.push(softBlock(-e * 0.29, e * 0.29, rise * 0.7, rise * 0.7 + s, -s * 0.46, s * 0.46, 0.01));
  } else throw new RangeError(`createTruss: unknown type "${type}" (expected one of: king_post, hammerbeam)`);
  p.add(opts.material ?? 'oak', concat(...out), 'truss');
  return finish(p, `roof.${type}_truss`, { type, span, rise, pitch, height: rise + s, size: s }, { ridge: K.anchor(p.g, `${p.name}.ridge`, 0, rise, 0) });
}

/** Exposed joists over `width` by `depth` on `beams` main beams along X, boarded above. */
export function createJoistCeiling(K, parent, opts = {}) {
  const { width = 5, depth = 4, spacing = 0.52, beams = 1, joist = 0.13, boards = true, section = 'full' } = opts;
  positive('createJoistCeiling', { width, depth, spacing, joist });
  const cut = seen(section, 'createJoistCeiling');
  const p = begin(K, parent, 'JoistCeiling', opts);
  const wood = opts.material ?? 'oak';
  const n = max(2, round(width / spacing));
  const z1 = cut ? -depth / 2 + depth * 0.45 : depth / 2;
  const h = joist * 1.4, H = beams ? joist * 2.1 : 0;
  p.add(wood, concat(...range(n + 1, (i) => { const x = -width / 2 + joist / 2 + ((width - joist) * i) / n; return softBlock(x - joist / 2, x + joist / 2, H, H + h, -depth / 2, z1, 0.012); })), 'joists');
  if (beams) p.add(wood, concat(...range(beams, (i) => { const z = -depth / 2 + (depth * (i + 1)) / (beams + 1); return softBlock(-width / 2, width / 2, 0, H + 0.02, z - joist * 0.9, z + joist * 0.9, 0.02); })), 'beams');
  if (boards) p.add(wood, block(-width / 2, width / 2, H + h - 0.001, H + h + 0.03, -depth / 2, cut ? -depth / 2 + depth * 0.2 : depth / 2), 'boards');
  return finish(p, 'span.joist_ceiling', { width, depth, height: H + h + 0.03, count: n + 1, spacing: width / n });
}

/** Reinforced flat slab with a recessed shadow edge; `coffers` presses a square grid into it. */
export function createFlatSlab(K, parent, opts = {}) {
  const { width = 5, depth = 4, thickness = 0.26, coffers = 0 } = opts;
  positive('createFlatSlab', { width, depth, thickness });
  const p = begin(K, parent, 'FlatSlab', opts);
  const stone = opts.material ?? 'concrete';
  if (coffers) {
    const nx = max(1, round(width / coffers)), nz = max(1, round(depth / coffers));
    const rib = min(width / nx, depth / nz) * 0.24, y = thickness * 0.72;
    const strips = [
      ...range(nx + 1, (i) => { const x = lerp(-width / 2 + rib / 2, width / 2 - rib / 2, i / nx); return block(x - rib / 2, x + rib / 2, 0, y + 0.004, -depth / 2, depth / 2); }),
      ...range(nz + 1, (i) => { const z = lerp(-depth / 2 + rib / 2, depth / 2 - rib / 2, i / nz); return block(-width / 2 + 0.001, width / 2 - 0.001, 0.003, y + 0.002, z - rib / 2, z + rib / 2); }),
    ];
    p.add(stone, concat(...strips), 'ribs');
    p.add(stone, block(-width / 2, width / 2, y, thickness, -depth / 2, depth / 2), 'slab');
  } else {
    p.add(stone, softBlock(-width / 2, width / 2, thickness * 0.2, thickness, -depth / 2, depth / 2, 0.02), 'slab');
    p.add(stone, block(-width / 2 + 0.1, width / 2 - 0.1, 0, thickness * 0.21, -depth / 2 + 0.1, depth / 2 - 0.1), 'shadow');
  }
  return finish(p, coffers ? 'span.coffered_slab' : 'span.flat_slab', { width, depth, thickness, height: thickness });
}
