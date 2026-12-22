/**
 * Shared plumbing of the terrain parts: sources, ground tones, angles of repose, walking limits,
 * height fields and the layered solids built from them. See `terrain.js` for the part contract.
 *
 * A height field is sampled once on a grid. `heightAt` interpolates the same triangles the mesh
 * is made of, so a foot placed by it meets the drawn ground and not a formula behind it. Layers
 * (snow, turf, a trodden path) are fields of their own that rise above the ground where they show
 * and dip under it elsewhere, which gives them a clean natural edge without any texture.
 */

import { uid, seat, expose, solidSpan } from '../common.js';
import { tagFurniture, tagSurface } from '../../validation/spatial_tags.js';
import { archMaterial } from '../arch/parts.js';
import { concat, emit, loft, scatter } from '../arch/geometry.js';

const TAU = 2 * Math.PI;
const { abs, atan2, cos, floor, hypot, max, min, round, sin, sqrt } = Math;
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, a = 0, b = 1) => min(b, max(a, v));
export const smooth = (a, b, v) => { const u = clamp((v - a) / (b - a)); return u * u * (3 - 2 * u); };
export const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
export { scatter };

// ── Provenance ───────────────────────────────────────────────────────────────

/** Citations behind the terrain and shelter dimensions, beyond the shared registry. */
export const TERRAIN_SOURCES = Object.freeze({
  REPOSE: 'Wikipedia, "Angle of repose" (sand, gravel, crushed stone, soil, snow)',
  DUNES_NPS: 'US National Park Service, "Aeolian (Dunes) Landforms" (windward slope, crest, slip face)',
  DUNES_USGS: 'US Geological Survey, "Types of Dunes" (crescentic dune, slip face on the concave side)',
  SAND_RIPPLES: 'Charru, Andreotti and Claudin (2013), "Sand Ripples and Dunes", Annual Review of Fluid Mechanics 45',
  YURT_HEIGHT: 'National Geographic, "Yurt" (a little over two metres, with a domed top rising one more)',
  YURT_CALC: 'Mueller R. K., "Yurt Notes & Calculator" (crown share of the diameter, roof slope)',
  BAZAAR: 'Wikipedia, "Grand Bazaar, Istanbul" (stall width and depth, bedesten on eight piers)',
  RYOANJI: 'Wikipedia, "Ryoan-ji" (25 by 10 m, fifteen stones in groups of 5, 3, 3, 2 and 2)',
  LIONS_COURT: 'Wikipedia, "Court of the Lions" (28.7 by 15.6 m, four rills to a central basin)',
  ADK2013: 'Approved Document K (2013), stair rise and going',
  VITRUVIUS: 'Vitruvius, The Ten Books on Architecture, trans. Morgan (1914)',
  ASSUMED: 'Working proportion for which no measured source was read',
});

const q = (value, lo, hi, basis, src, extra = {}) => Object.freeze({ value, lo, hi, basis, src, ...extra });
const guess = (value, lo, hi) => q(value, lo, hi, 'assumed', 'ASSUMED', { unverified: true });
export { q as quantity, guess };

const DEG = Math.PI / 180;

/** Steepest slope loose ground holds, in degrees. */
export const REPOSE = Object.freeze({
  dry_sand: q(34, 33, 35, 'measured', 'REPOSE'),
  wet_sand: q(45, 40, 46, 'measured', 'REPOSE'),
  gravel: q(28, 25, 30, 'measured', 'REPOSE'),
  crushed_stone: q(45, 40, 46, 'measured', 'REPOSE'),
  soil: q(38, 30, 45, 'measured', 'REPOSE'),
  snow: q(38, 34, 39, 'measured', 'REPOSE'),
});

/** What a person walks without using the hands: slope of a path, one step, and the tread to stand on. */
export const WALK_LIMITS = Object.freeze({
  slope: guess(0.24, 0, 0.36), // radians along the path; 0.36 is about 20 degrees
  step: q(0.17, 0, 0.25, 'spec', 'VITRUVIUS'), // metres, up to the ten Roman inches of a temple step
  sole: 0.02, // metres a level sole may bridge between two points of the ground
});

// ── Ground tones ─────────────────────────────────────────────────────────────

// Plain tones like the stock of the architectural kit: form and light tell the ground apart.
const TONES = Object.freeze({
  turf: ['#6F7550', 0.16, 0.97], meadow: ['#7F8054', 0.16, 0.97], drygrass: ['#A08E5C', 0.16, 0.97], moss: ['#56663F', 0.12, 0.98], box: ['#40523A', 0.1, 0.96],
  sand: ['#C6A06C', 0.1, 0.96], sandstone: ['#B38C62', 0.18, 0.9], gravel: ['#B9AE9A', 0.18, 0.95], shell: ['#C9C1B0', 0.12, 0.94],
  granite: ['#7F7D78', 0.14, 0.88], schist: ['#66686A', 0.12, 0.84], fieldstone: ['#8F8778', 0.16, 0.92], dampstone: ['#5C5C54', 0.1, 0.7], snow: ['#D7DBDD', 0.04, 0.82],
  loam: ['#5D4B3A', 0.14, 0.98], trodden: ['#9A8262', 0.18, 0.96],
  felt: ['#CFC6B4', 0.1, 0.97], canvas: ['#B9A888', 0.14, 0.94], madder: ['#8C3F31', 0.1, 0.9], indigo: ['#3E4C61', 0.1, 0.9], saffron: ['#B98238', 0.12, 0.9], orange: ['#B4592B', 0.08, 0.7],
  tar: ['#39322B', 0.08, 0.72], hemp: ['#A48C62', 0.14, 0.95], weathered: ['#857A6A', 0.16, 0.9], leadgrey: ['#7E8588', 0.1, 0.55], verdigris: ['#6E8B7C', 0.12, 0.7],
});

/** Atelier material for a ground tone, a stock name of the kit, or a material passed through. */
export function groundMaterial(K, name) {
  if (name && typeof name === 'object') return name;
  if (Object.prototype.hasOwnProperty.call(TONES, name)) {
    const [color, lean, rough] = TONES[name];
    return K.mat(K.blend(color, K.palette.ash, lean), rough, 0, { name: `ground.${name}` });
  }
  return archMaterial(K, name);
}

/** Still water as a plain dark sheet; a water model replaces it through the slot that names it. */
export const waterMaterial = (K) => K.mat(K.blend('#2B3B42', K.palette.blueShade, 0.2), 0.16, 0.12, { name: 'ground.water' });

// ── Part plumbing ────────────────────────────────────────────────────────────

export function positive(fn, dims) {
  for (const [k, v] of Object.entries(dims)) if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new RangeError(`${fn}: ${k} must be positive (got ${v})`);
}
export function choice(fn, what, value, table) {
  const keys = Array.isArray(table) ? table : Object.keys(table);
  if (!keys.includes(value)) throw new RangeError(`${fn}: unknown ${what} "${value}" (expected one of: ${keys.join(', ')})`);
  return Array.isArray(table) ? value : table[value];
}

/** Starts a part: a seated group with builders that name meshes and collect walls and pads. */
export function begin(K, parent, prefix, opts) {
  const name = uid(prefix, opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const solids = [];
  return {
    K, g, name, solids,
    add: (material, soup, label, o = {}) => emit(K, g, groundMaterial(K, material), soup, { name: `${name}.${label}`, ...o }),
    /** Keeps figures and props out of a local box. */
    solid: (label, x0, x1, y0, y1, z0, z1) => { solids.push(solidSpan(`${name}.${label}`, x0, x1, y0, y1, z0, z1)); },
    /** Declares a level pad `{ minX, maxX, minZ, maxZ }` at height `y`. */
    pad: (label, y, rect, edges) => tagSurface(g, { id: `${name}.${label}`, type: 'floor', topY: y, rect, edges }),
    /** Named water surface: a thin sheet with its top at `y`, hidden once a water model takes over. */
    water: (soup, y, box, label = 'water') => {
      const mesh = emit(K, g, waterMaterial(K), soup, { name: `${name}.${label}`, crease: 1.2 });
      mesh.userData.nxWaterSurface = Object.freeze({ id: `${name}.${label}`, y, ...box });
      return mesh;
    },
  };
}

export function finish(p, variant, info = {}, anchors = {}, api = {}) {
  if (p.solids.length) tagFurniture(p.g, { id: `${p.name}.ground`, kind: 'terrain', grounded: false, solids: p.solids });
  return expose(p.g, api, anchors, { ...info, variant });
}

// ── Height fields ────────────────────────────────────────────────────────────

/**
 * Samples `height(x, z)` over `[x0, x1]` by `[z0, z1]` in cells of about `step` (or `[sx, sz]`).
 * `heightAt(x, z)` returns the drawn height, or -Infinity off the field, and allocates nothing.
 */
export function createField({ x0, x1, z0, z1, step = 0.25 }, height) {
  const [sx, sz] = Array.isArray(step) ? step : [step, step];
  const nx = max(1, round((x1 - x0) / sx)), nz = max(1, round((z1 - z0) / sz));
  const dx = (x1 - x0) / nx, dz = (z1 - z0) / nz;
  const h = new Float64Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) h[j * (nx + 1) + i] = height(x0 + dx * i, z0 + dz * j);
  const at = (i, j) => h[j * (nx + 1) + i];
  // Each cell folds along its flatter diagonal, so valleys and crests are not notched.
  const back = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) back[j * nx + i] = abs(at(i, j) - at(i + 1, j + 1)) > abs(at(i + 1, j) - at(i, j + 1)) ? 1 : 0;
  function heightAt(x, z) {
    const u = (x - x0) / dx, v = (z - z0) / dz;
    if (!(u >= -1e-9 && v >= -1e-9 && u <= nx + 1e-9 && v <= nz + 1e-9)) return -Infinity;
    const i = min(nx - 1, max(0, floor(u))), j = min(nz - 1, max(0, floor(v)));
    const s = u - i, t = v - j;
    const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
    if (back[j * nx + i]) return s + t <= 1 ? a + s * (b - a) + t * (d - a) : c + (1 - s) * (d - c) + (1 - t) * (b - c);
    return t >= s ? a + t * (d - a) + s * (c - d) : a + s * (b - a) + t * (c - b);
  }
  return { x0, x1, z0, z1, nx, nz, dx, dz, h, at, back, heightAt, X: (i) => x0 + dx * i, Z: (j) => z0 + dz * j };
}

/**
 * Closed solid between a field and `under(x, z, h)`, over the cells `keep(i, j)` selects. Cells
 * that would touch at one corner only are joined, which keeps the solid two-manifold.
 */
export function fieldSolid(f, under, keep = null) {
  const { nx, nz, at, X, Z, back } = f;
  const on = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) on[j * nx + i] = !keep || keep(i, j) ? 1 : 0;
  const is = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && on[j * nx + i] === 1;
  for (let again = true; again;) {
    again = false;
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = is(i, j), b = is(i + 1, j), c = is(i, j + 1), d = is(i + 1, j + 1);
      if (a && d && !b && !c) { on[j * nx + i + 1] = 1; again = true; } else if (b && c && !a && !d) { on[j * nx + i] = 1; again = true; }
    }
  }
  const out = [];
  const tri = (a, b, c) => { out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
  const top = (i, j) => [X(i), at(i, j), Z(j)];
  const low = (i, j) => { const x = X(i), z = Z(j); return [x, under(x, z, at(i, j)), z]; };
  const wall = (i0, j0, i1, j1) => { const a = top(i0, j0), b = top(i1, j1), c = low(i1, j1), d = low(i0, j0); tri(a, c, b); tri(a, d, c); };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    if (!is(i, j)) continue;
    for (const [p, flip] of [[top, false], [low, true]]) {
      const a = p(i, j), b = p(i + 1, j), c = p(i + 1, j + 1), d = p(i, j + 1);
      const faces = back[j * nx + i] ? [[a, d, b], [b, d, c]] : [[a, d, c], [a, c, b]];
      for (const [u, v, w] of faces) { if (flip) tri(u, w, v); else tri(u, v, w); }
    }
    if (!is(i - 1, j)) wall(i, j, i, j + 1);
    if (!is(i + 1, j)) wall(i + 1, j + 1, i + 1, j);
    if (!is(i, j - 1)) wall(i + 1, j, i, j);
    if (!is(i, j + 1)) wall(i, j + 1, i + 1, j + 1);
  }
  return out;
}

/** Ground as the kit shows its floors: a `skin` of ground colour on a dark body cut at `bottom`. */
export function layGround(p, f, { material = 'earth', bottom = -0.38, skin = 0.07, crease = 0.62, label = 'ground' } = {}) {
  p.add(material, fieldSolid(f, (x, z, h) => h - skin), label, { crease });
  p.add(p.K.m.plinthSlab, fieldSolid({ ...f, at: (i, j) => f.at(i, j) - skin }, () => bottom), `${label}.body`, { crease: 1.2 });
}

/**
 * A second ground over field `f` where `cover(x, z)` is positive: it stands that many metres
 * proud and sinks out of sight beyond. Returns the layer's own field for `heightAt`.
 */
export function layCover(p, f, cover, { material, label = 'cover', step = null, crease = 0.9, depth = 0.12 } = {}) {
  const size = step ?? [f.dx, f.dz];
  const top = createField({ x0: f.x0, x1: f.x1, z0: f.z0, z1: f.z1, step: size }, (x, z) => f.heightAt(clamp(x, f.x0, f.x1), clamp(z, f.z0, f.z1)) + max(-0.05, cover(x, z)));
  const shown = (i, j) => { const x = top.X(i), z = top.Z(j); return top.at(i, j) - f.heightAt(clamp(x, f.x0, f.x1), clamp(z, f.z0, f.z1)) > -0.045; };
  const keep = (i, j) => shown(i, j) || shown(i + 1, j) || shown(i, j + 1) || shown(i + 1, j + 1);
  const soup = fieldSolid(top, (x, z, h) => h - depth, keep);
  if (soup.length) p.add(material, soup, label, { crease });
  return top;
}

/** Smooth repeatable relief in [-1, 1]; `size` is the span of one swell in metres. */
export function relief(x, z, size, seed) {
  const u = x / size, v = z / size;
  const i = floor(u), j = floor(v);
  const s = u - i, t = v - j;
  const a = s * s * (3 - 2 * s), b = t * t * (3 - 2 * t);
  const n = (p, r) => 2 * scatter(seed, i + p, j + r) - 1;
  return lerp(lerp(n(0, 0), n(1, 0), a), lerp(n(0, 1), n(1, 1), a), b);
}

/** Polyline `[[x, z], ...]` rounded at its bends into `n` samples per leg. */
export function bend(points, n = 14) {
  if (points.length < 3) return points.map((p) => [...p]);
  const out = [];
  const at = (i) => points[clamp(i, 0, points.length - 1)];
  for (let i = 0; i < points.length - 1; i++) for (let k = 0; k < n; k++) {
    const t = k / n, a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
    out.push(b.map((_, m) => 0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t ** 3)));
  }
  out.push([...points[points.length - 1]]);
  return out;
}

/** Distance from `(x, z)` to a polyline and the share of its length at the nearest point. */
export function nearest(line, x, z) {
  let best = Infinity, along = 0, run = 0;
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1], [bx, bz] = line[i];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-12, l = sqrt(l2);
    const t = clamp(((x - ax) * dx + (z - az) * dz) / l2);
    const d = hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best) { best = d; along = run + l * t; }
    run += l;
  }
  return { d: best, s: along / (run || 1), length: run };
}

// ── Stones and tufts ─────────────────────────────────────────────────────────

/**
 * One boulder standing on y = 0, `w` by `h` by `d`, dressed by a few flat cuts so it reads as
 * carved stone. `lean` shifts the crown, `flat` widens the top.
 */
export function rock(seed, w, h, d, { sides = 11, lean = [0, 0], flat = 0.55, cuts = 6, sink = 0.06, x = 0, y = 0, z = 0, yaw = 0 } = {}) {
  const prof = [[-sink, 0.84], [0.08, 0.98], [0.3, 1], [0.56, 0.94], [0.78, lerp(0.66, 0.88, flat)], [0.93, lerp(0.36, 0.7, flat)], [1, lerp(0.1, 0.46, flat)]];
  const planes = range(cuts, (k) => {
    const a = TAU * (k + 0.7 * scatter(seed, 'cut', k)) / cuts, up = 0.1 + 0.62 * scatter(seed, 'up', k);
    const n = [cos(a) * sqrt(1 - up * up), up, sin(a) * sqrt(1 - up * up)];
    return [...n, 0.62 + 0.24 * scatter(seed, 'at', k)];
  });
  const c = cos(yaw), s = sin(yaw);
  return loft(prof.map(([t, r], i) => range(sides, (k) => {
    const a = TAU * (k + 0.25 * scatter(seed, 'turn', k)) / sides;
    const wob = 0.9 + 0.16 * scatter(seed, 'r', k) + 0.06 * scatter(seed, i, k);
    let v = [cos(a) * r * wob, t, sin(a) * r * wob];
    for (const [nx, ny, nz, at] of planes) { const over = v[0] * nx + (v[1] - 0.25) * ny + v[2] * nz - at; if (over > 0) v = [v[0] - nx * over, v[1] - ny * over * 0.7, v[2] - nz * over]; }
    const px = (v[0] * w) / 2 + lean[0] * max(0, t), pz = (v[2] * d) / 2 + lean[1] * max(0, t);
    return [x + c * px + s * pz, y + v[1] * h, z + c * pz - s * px];
  })));
}

/** Clump of flat blades standing at `(x, y, z)`; each blade is one closed sliver. */
export function tuft(seed, x, y, z, h, { blades = 6, spread = 0.12, width = 0.02 } = {}) {
  const out = [];
  for (let i = 0; i < blades; i++) {
    const a = TAU * (i + scatter(seed, i, 'a')) / blades, l = h * (0.6 + 0.4 * scatter(seed, i, 'h')), o = spread * (0.6 + 0.8 * scatter(seed, i, 's'));
    const bx = x + cos(a) * spread * 0.25, bz = z + sin(a) * spread * 0.25;
    const tx = -sin(a) * width / 2, tz = cos(a) * width / 2;
    const A = [bx - tx, y - 0.02, bz - tz], B = [bx + tx, y - 0.02, bz + tz], C = [bx + cos(a) * width * 0.5, y - 0.02, bz + sin(a) * width * 0.5], D = [x + cos(a) * o, y + l, z + sin(a) * o];
    // Counter-clockwise seen from outside: base down, three sides up.
    out.push(...A, ...B, ...C, ...A, ...D, ...B, ...B, ...D, ...C, ...C, ...D, ...A);
  }
  return out;
}

/** Scatters `count` positions over a field where `fit(x, z, u)` agrees, `gap` metres apart. */
export function sow(f, { count, seed, gap = 0, fit = null, margin = 0.15 }) {
  const out = [];
  for (let i = 0; i < count * 6 && out.length < count; i++) {
    const x = lerp(f.x0 + margin, f.x1 - margin, scatter(seed, i, 'x')), z = lerp(f.z0 + margin, f.z1 - margin, scatter(seed, i, 'z'));
    if (fit && !fit(x, z, scatter(seed, i, 'u'))) continue;
    if (gap && !out.every((p) => hypot(p[0] - x, p[1] - z) >= gap)) continue;
    out.push([x, z, scatter(seed, i, 'k')]);
  }
  return out;
}
export { concat };

/** Rise over run of a field at a point, measured across `e` metres, in radians. */
export function slopeAt(heightAt, x, z, e = 0.05) {
  const gx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), gz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  return Math.atan(hypot(gx, gz));
}
export { DEG, TAU, atan2 };
