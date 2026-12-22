/**
 * NEngine Watertight Geometry for Architectural Parts
 *
 * Every builder returns a triangle soup (`number[]`, nine values per triangle) that is closed and
 * outward once welded. `emit` turns soup into one tagged mesh with creased normals and UVs in
 * metres, so mouldings stay crisp while curved faces stay smooth. Pieces that do not touch can
 * share a mesh through `concat`; pieces that abut must be emitted apart to stay two-manifold.
 */

import * as T from '../../core/three.js';
import { hash01 } from '../../core/math.js';
import { archCurve } from './rules.js';

const PI = Math.PI;
const TAU = 2 * PI;
const lerp = (a, b, t) => a + (b - a) * t;
const tri = (out, a, b, c) => { out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };

/** Repeatable value in [0, 1) for any list of keys. */
export const scatter = (...keys) => hash01(keys.join(':'));

export const concat = (...soups) => {
  const out = [];
  // Piece starts let `emit` run timber grain along each member.
  out.pieces = [];
  for (const s of soups) {
    for (const p of s.pieces ?? [0]) out.pieces.push(out.length + p);
    for (let i = 0; i < s.length; i++) out.push(s[i]);
  }
  return out;
};

/** Applies `fn([x, y, z])` to every vertex; mirrored maps are re-wound. */
export function mapSoup(soup, fn) {
  const out = new Array(soup.length);
  for (let i = 0; i < soup.length; i += 3) {
    const p = fn([soup[i], soup[i + 1], soup[i + 2]]);
    out[i] = p[0]; out[i + 1] = p[1]; out[i + 2] = p[2];
  }
  if (soup.pieces) out.pieces = soup.pieces;
  return outward(out);
}
export const move = (soup, x, y = 0, z = 0) => mapSoup(soup, (p) => [p[0] + x, p[1] + y, p[2] + z]);
export const turnY = (soup, a) => {
  const c = Math.cos(a), s = Math.sin(a);
  return mapSoup(soup, (p) => [c * p[0] + s * p[2], p[1], c * p[2] - s * p[0]]);
};

function volumeOf(s) {
  let v = 0;
  for (let i = 0; i < s.length; i += 9) {
    v += s[i] * (s[i + 4] * s[i + 8] - s[i + 5] * s[i + 7]) + s[i + 1] * (s[i + 5] * s[i + 6] - s[i + 3] * s[i + 8]) + s[i + 2] * (s[i + 3] * s[i + 7] - s[i + 4] * s[i + 6]);
  }
  return v / 6;
}

/** Reverses inward-wound soup in place. Use on each piece before `concat`. */
export function outward(soup) {
  if (volumeOf(soup) >= 0) return soup;
  for (let i = 0; i < soup.length; i += 9) for (let k = 0; k < 3; k++) {
    const t = soup[i + 3 + k]; soup[i + 3 + k] = soup[i + 6 + k]; soup[i + 6 + k] = t;
  }
  return soup;
}

const TIMBER = new Set(['oak', 'walnut', 'pine', 'cypress', 'mahogany', 'ebony', 'floorboard']);

// Direction between two far corners of a piece, close enough to its length for grain.
function longAxis(s, from, to) {
  const far = (o) => {
    let best = from, d = -1;
    for (let i = from; i < to; i += 3) {
      const e = (s[i] - s[o]) ** 2 + (s[i + 1] - s[o + 1]) ** 2 + (s[i + 2] - s[o + 2]) ** 2;
      if (e > d) { d = e; best = i; }
    }
    return best;
  };
  const a = far(from), b = far(a);
  const v = [s[b] - s[a], s[b + 1] - s[a + 1], s[b + 2] - s[a + 2]];
  const n = Math.hypot(...v) || 1;
  let wide = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = from; i < to; i += 3) {
    const p = [s[i] - s[a], s[i + 1] - s[a + 1], s[i + 2] - s[a + 2]];
    const t = (p[0] * v[0] + p[1] * v[1] + p[2] * v[2]) / (n * n);
    wide = Math.max(wide, Math.hypot(p[0] - v[0] * t, p[1] - v[1] * t, p[2] - v[2] * t));
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], s[i + k]); hi[k] = Math.max(hi[k], s[i + k]); }
  }
  // The far corners of a broad board lie on its diagonal, so it takes its longest side instead.
  const size = hi.map((h, k) => h - lo[k]);
  const k = wide / n > 0.16 ? size.indexOf(Math.max(...size)) : v.findIndex((c) => Math.abs(c) / n > 0.94);
  return k >= 0 ? [0, 1, 2].map((i) => (i === k ? 1 : 0)) : v.map((c) => c / n);
}

const keyOf = (x, y, z) => `${Math.round(x * 65536)},${Math.round(y * 65536)},${Math.round(z * 65536)}`;

/**
 * Adds soup to `parent` as one solid mesh. `crease` (radians) splits normals across sharper
 * edges. `uv` is `'box'` (metres along the dominant axes), `['cyl', radius]`, or `'grain'`,
 * which runs along the length of every piece and is the default for figured timber.
 */
export function emit(K, parent, material, soup, { name = '', crease = 0.62, uv = TIMBER.has(material.name) ? 'grain' : 'box', x = 0, y = 0, z = 0 } = {}) {
  const pos = [];
  outward(soup);
  const grain = uv === 'grain' ? (soup.pieces ?? [0]).map((from, i, all) => ({ from, axis: longAxis(soup, from, all[i + 1] ?? soup.length) })) : null;
  const run = [];
  let piece = 0;
  for (let i = 0; i < soup.length; i += 9) {
    while (grain && piece + 1 < grain.length && grain[piece + 1].from <= i) piece++;
    const a = keyOf(soup[i], soup[i + 1], soup[i + 2]);
    const b = keyOf(soup[i + 3], soup[i + 4], soup[i + 5]);
    const c = keyOf(soup[i + 6], soup[i + 7], soup[i + 8]);
    if (a === b || b === c || a === c) continue;
    if (grain) run.push(grain[piece].axis);
    for (let k = 0; k < 9; k++) pos.push(soup[i + k]);
  }
  if (!pos.length) throw new RangeError(`emit: ${name || 'part'} has no triangles`);
  const faces = pos.length / 9;
  const fn = new Float64Array(faces * 3);
  const area = new Float64Array(faces);
  const at = new Map();
  const keys = new Array(faces * 3);
  for (let f = 0; f < faces; f++) {
    const o = f * 9;
    const ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2];
    const vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    fn[f * 3] = nx / len; fn[f * 3 + 1] = ny / len; fn[f * 3 + 2] = nz / len;
    area[f] = len;
    for (let k = 0; k < 3; k++) {
      const key = keyOf(pos[o + k * 3], pos[o + k * 3 + 1], pos[o + k * 3 + 2]);
      keys[f * 3 + k] = key;
      const list = at.get(key);
      if (list) list.push(f); else at.set(key, [f]);
    }
  }
  const cos = Math.cos(crease);
  const nrm = new Float32Array(pos.length);
  const tex = new Float32Array(faces * 6);
  const cyl = Array.isArray(uv) ? uv[1] : 0;
  const upright = TIMBER.has(material.name);
  for (let f = 0; f < faces; f++) {
    const ax = Math.abs(fn[f * 3]), ay = Math.abs(fn[f * 3 + 1]), az = Math.abs(fn[f * 3 + 2]);
    let base = null;
    for (let k = 0; k < 3; k++) {
      let nx = 0, ny = 0, nz = 0;
      for (const g of at.get(keys[f * 3 + k])) {
        if (fn[f * 3] * fn[g * 3] + fn[f * 3 + 1] * fn[g * 3 + 1] + fn[f * 3 + 2] * fn[g * 3 + 2] < cos) continue;
        nx += fn[g * 3] * area[g]; ny += fn[g * 3 + 1] * area[g]; nz += fn[g * 3 + 2] * area[g];
      }
      const len = Math.hypot(nx, ny, nz) || 1;
      const o = f * 9 + k * 3;
      nrm[o] = nx / len; nrm[o + 1] = ny / len; nrm[o + 2] = nz / len;
      const px = pos[o], py = pos[o + 1], pz = pos[o + 2];
      const q = f * 6 + k * 2;
      if (grain) {
        const [gx, gy, gz] = run[f];
        const fx = fn[f * 3], fy = fn[f * 3 + 1], fz = fn[f * 3 + 2];
        const wx = fy * gz - fz * gy, wy = fz * gx - fx * gz, wz = fx * gy - fy * gx;
        const wl = Math.hypot(wx, wy, wz);
        tex[q] = px * gx + py * gy + pz * gz;
        tex[q + 1] = wl > 0.2 ? (px * wx + py * wy + pz * wz) / wl : px + py + pz;
      } else if (ay >= ax && ay >= az) { tex[q] = px; tex[q + 1] = pz; }
      else if (cyl) {
        let a = Math.atan2(pz, px);
        if (base === null) base = a;
        else if (a - base > PI) a -= TAU;
        else if (base - a > PI) a += TAU;
        // Timber figure runs up a turned post, masonry figure around it.
        if (upright) { tex[q] = py; tex[q + 1] = a * cyl; } else { tex[q] = a * cyl; tex[q + 1] = py; }
      } else { tex[q] = ax >= az ? pz : px; tex[q + 1] = py; }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new T.BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new T.BufferAttribute(tex, 2));
  const mesh = K.solid(K.mesh(parent, geo, material, x, y, z));
  mesh.name = name;
  return mesh;
}

// ── Prisms, lofts and shells ─────────────────────────────────────────────────

/** Axis-aligned block from its minimum and maximum corners. */
export function block(x0, x1, y0, y1, z0, z1) {
  const p = (i, j, k) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
  const out = [];
  const quad = (a, b, c, d) => { tri(out, a, b, c); tri(out, a, c, d); };
  quad(p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1));
  quad(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0));
  quad(p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0));
  quad(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1));
  quad(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1));
  quad(p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0));
  return out;
}
/** Block centred on `x`, `z` and standing on `y`. */
export const blockOn = (x, y, z, w, h, d) => block(x - w / 2, x + w / 2, y, y + h, z - d / 2, z + d / 2);

/** Block with every edge chamfered by `c`, so carved stone catches the light along its arrises. */
export function softBlock(x0, x1, y0, y1, z0, z1, c = 0.012) {
  const e = Math.min(c, (x1 - x0) * 0.3, (y1 - y0) * 0.3, (z1 - z0) * 0.3);
  const ring = (y, i) => {
    const a = x0 + i, b = x1 - i, f = z0 + i, g = z1 - i;
    return [[a + e, y, f], [b - e, y, f], [b, y, f + e], [b, y, g - e], [b - e, y, g], [a + e, y, g], [a, y, g - e], [a, y, f + e]];
  };
  return loft([ring(y0, e), ring(y0 + e, 0), ring(y1 - e, 0), ring(y1, e)]);
}

function clean(points) {
  const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
  let list = points.filter((p, i) => !near(p, points[(i + 1) % points.length]));
  // Earcut drops collinear corners, which would leave the side walls unpaired.
  list = list.filter((p, i) => {
    const a = list[(i + list.length - 1) % list.length];
    const b = list[(i + 1) % list.length];
    return Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) > 1e-9;
  });
  return list;
}
const areaOf = (pts) => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

/**
 * Prism over a 2D outline with holes. `place(x, y, d)` maps outline coordinates and depth
 * `d` in `[0, depth]` to space; the default raises the outline along +Z.
 */
export function prism(outline, depth, { holes = [], place = (x, y, d) => [x, y, d] } = {}) {
  const outer = clean(outline);
  if (areaOf(outer) < 0) outer.reverse();
  const inner = holes.map((h) => { const c = clean(h); if (areaOf(c) > 0) c.reverse(); return c; });
  const all = [outer, ...inner].flat();
  const v = (p) => new T.Vector2(p[0], p[1]);
  const faces = T.ShapeUtils.triangulateShape(outer.map(v), inner.map((h) => h.map(v)));
  const out = [];
  for (const [a, b, c] of faces) {
    const ccw = areaOf([all[a], all[b], all[c]]) >= 0;
    const [p, q, r] = ccw ? [all[a], all[b], all[c]] : [all[a], all[c], all[b]];
    tri(out, place(p[0], p[1], depth), place(q[0], q[1], depth), place(r[0], r[1], depth));
    tri(out, place(p[0], p[1], 0), place(r[0], r[1], 0), place(q[0], q[1], 0));
  }
  for (const loop of [outer, ...inner]) loop.forEach((p, i) => {
    const q = loop[(i + 1) % loop.length];
    const a = place(p[0], p[1], 0), b = place(q[0], q[1], 0), c = place(q[0], q[1], depth), d = place(p[0], p[1], depth);
    tri(out, a, b, c);
    tri(out, a, c, d);
  });
  return outward(out);
}
/** Plan outline `[[x, z], ...]` raised from `y0` to `y1`. */
export const slab = (plan, y0, y1, holes = []) => prism(plan, y1 - y0, { holes, place: (x, z, d) => [x, y0 + d, z] });
/** Outline in the XY plane, `depth` thick and centred on `z`. */
export const plate = (outline, depth, z = 0, holes = []) => prism(outline, depth, { holes, place: (x, y, d) => [x, y, z - depth / 2 + d] });
/** Outline drawn as `[z, y]`, `width` thick and centred on `x`. */
export const profileX = (outline, width, x = 0, holes = []) => prism(outline, width, { holes, place: (a, y, d) => [x - width / 2 + d, y, a] });

/** Skin through rings of equal count, closed by fans to each end ring's centroid. */
export function loft(rings, { loop = false } = {}) {
  const out = [];
  const n = rings[0].length;
  const last = rings.length - (loop ? 0 : 1);
  for (let i = 0; i < last; i++) {
    const a = rings[i], b = rings[(i + 1) % rings.length];
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      tri(out, a[j], a[k], b[k]);
      tri(out, a[j], b[k], b[j]);
    }
  }
  if (!loop) for (const [ring, flip] of [[rings[0], true], [rings[rings.length - 1], false]]) {
    const c = [0, 1, 2].map((k) => ring.reduce((s, p) => s + p[k], 0) / n);
    for (let j = 0; j < n; j++) tri(out, c, flip ? ring[(j + 1) % n] : ring[j], flip ? ring[j] : ring[(j + 1) % n]);
  }
  return outward(out);
}

/** Horizontal ring at height `y` whose radius is `r(angle)`. */
export function ringAt(y, n, r, x = 0, z = 0, phase = 0) {
  return Array.from({ length: n }, (_, i) => {
    const a = phase + (TAU * i) / n;
    const d = typeof r === 'function' ? r(a, i) : r;
    return [x + d * Math.cos(a), y, z + d * Math.sin(a)];
  });
}
/** Turned solid from a `[radius, y]` profile listed upward. */
export const turned = (profile, n = 32, x = 0, z = 0) => loft(profile.map(([r, y]) => ringAt(y, n, Math.max(r, 1e-4), x, z)));
/** Half-round moulding between two heights that swells by `out` beyond radius `r`. */
export const torus = (r, y0, y1, out, steps = 6) => Array.from({ length: steps + 1 }, (_, i) => {
  const a = -PI / 2 + (PI * i) / steps;
  return [r + out * Math.cos(a), (y0 + y1) / 2 + ((y1 - y0) / 2) * Math.sin(a)];
});

/**
 * Thick patch between `inner(u, v)` and `outer(u, v)` on `[0, 1]^2`. `wrap` closes it around
 * `u`; an edge that collapses to a point is allowed.
 */
export function shell(nu, nv, inner, outer, { wrap = false } = {}) {
  const grid = (f) => Array.from({ length: nu + 1 }, (_, i) => Array.from({ length: nv + 1 }, (_, j) => f(wrap && i === nu ? 0 : i / nu, j / nv)));
  const A = grid(inner), B = grid(outer);
  const out = [];
  const quad = (a, b, c, d) => { tri(out, a, b, c); tri(out, a, c, d); };
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    quad(A[i][j], A[i][j + 1], A[i + 1][j + 1], A[i + 1][j]);
    quad(B[i][j], B[i + 1][j], B[i + 1][j + 1], B[i][j + 1]);
  }
  for (let i = 0; i < nu; i++) {
    quad(A[i][0], A[i + 1][0], B[i + 1][0], B[i][0]);
    quad(A[i + 1][nv], A[i][nv], B[i][nv], B[i + 1][nv]);
  }
  if (!wrap) for (let j = 0; j < nv; j++) {
    quad(A[0][j + 1], A[0][j], B[0][j], B[0][j + 1]);
    quad(A[nu][j], A[nu][j + 1], B[nu][j + 1], B[nu][j]);
  }
  return outward(out);
}

/**
 * Sweeps a section along a path. `section` lists `[a, b]` offsets: `a` along the fixed `side`
 * direction, `b` along the path normal, which points away from `toward` when it is given.
 */
export function sweep(line, section, side, { toward = null, scale = null } = {}) {
  const path = line.filter((p, i) => !i || Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1], p[2] - line[i - 1][2]) > 1e-4);
  const S = new T.Vector3(...side).normalize();
  const rings = path.map((p, i) => {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
    const t = new T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const n = new T.Vector3().crossVectors(t, S).normalize();
    if (toward && n.x * (toward[0] - p[0]) + n.y * (toward[1] - p[1]) + n.z * (toward[2] - p[2]) > 0) n.negate();
    const k = scale ? scale(i / (path.length - 1)) : 1;
    return section.map(([u, v]) => [p[0] + (S.x * u + n.x * v) * k, p[1] + (S.y * u + n.y * v) * k, p[2] + (S.z * u + n.z * v) * k]);
  });
  return loft(rings);
}
/** Round bar between two points. */
export function bar(a, b, r, n = 10, r2 = r) {
  const d = new T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
  const s = Math.abs(d.y) < 0.9 ? new T.Vector3(0, 1, 0) : new T.Vector3(1, 0, 0);
  const u = new T.Vector3().crossVectors(d, s).normalize();
  const v = new T.Vector3().crossVectors(d, u);
  const ring = (p, k) => Array.from({ length: n }, (_, i) => {
    const c = Math.cos((TAU * i) / n) * k, q = Math.sin((TAU * i) / n) * k;
    return [p[0] + u.x * c + v.x * q, p[1] + u.y * c + v.y * q, p[2] + u.z * c + v.z * q];
  });
  return loft([ring(a, r), ring(b, r2)]);
}
/** Rectangular beam between two points; `w` is horizontal, `h` across the length. */
export function beam(a, b, w, h) {
  const d = new T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
  const side = Math.hypot(d.x, d.z) > 1e-6 ? new T.Vector3(-d.z, 0, d.x).normalize() : new T.Vector3(1, 0, 0);
  const up = new T.Vector3().crossVectors(side, d).normalize();
  const ring = (p) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [
    p[0] + side.x * i * w / 2 + up.x * j * h / 2, p[1] + side.y * i * w / 2 + up.y * j * h / 2, p[2] + side.z * i * w / 2 + up.z * j * h / 2,
  ]);
  return loft([ring(a), ring(b)]);
}

// ── Walls with openings ──────────────────────────────────────────────────────

/** Crown outline of an opening above its springing, or null for a square head. */
export function openingCurve(op) {
  const profile = op.profile && op.profile !== 'flat' ? op.profile : op.arch ? 'round' : null;
  return profile ? archCurve(profile, op.w, { rise: op.rise, sharpness: op.sharpness, lift: op.lift, segments: op.segments ?? 22 }) : null;
}

/**
 * Wall slab of `width` by `height`, face at z = 0 and thickness behind it, cut by openings
 * `{ x, y, w, h, arch?, profile? }` measured from the floor at the wall centre. Returns one soup
 * per abutting piece.
 */
export function wallPieces({ width, height, thickness, openings = [] }) {
  const pieces = [];
  const place = (x, y, d) => [x, y, d - thickness];
  const add = (pts) => { pieces.push(prism(pts, thickness, { place })); };
  const rect = (x0, x1, y0, y1) => { if (x1 - x0 > 1e-6 && y1 - y0 > 1e-6) add([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]); };
  let cursor = -width / 2;
  for (const o of openings.slice().sort((a, b) => a.x - b.x)) {
    const curve = openingCurve(o);
    const swell = curve ? curve.maxHalf - o.w / 2 : 0;
    const wide = o.w / 2 + (swell > 1e-6 ? swell + 0.03 : 0);
    const x0 = o.x - wide, x1 = o.x + wide;
    if (x0 < cursor - 1e-6 || x1 > width / 2 + 1e-6) throw new RangeError('wallPieces: openings overlap or exceed the wall');
    const top = o.y + o.h;
    if (top > height + 1e-6 || (curve && top > height - 1e-6)) throw new RangeError('wallPieces: an opening rises past the wall head');
    rect(cursor, x0, 0, height);
    rect(x0, x1, 0, o.y);
    if (!curve) rect(x0, x1, top, height);
    else {
      const spring = top - curve.rise;
      if (spring < o.y - 1e-6) throw new RangeError('wallPieces: an arched opening is lower than its own rise');
      const arc = curve.points.slice(1, -1).map(([x, y]) => [o.x + x, spring + y]);
      const l = o.x - o.w / 2, r = o.x + o.w / 2;
      if (swell > 1e-6) add([[x0, o.y], [l, o.y], [l, spring], ...arc, [r, spring], [r, o.y], [x1, o.y], [x1, height], [x0, height]]);
      else { add([[l, spring], ...arc, [r, spring], [r, height], [l, height]]); }
    }
    cursor = x1;
  }
  rect(cursor, width / 2, 0, height);
  return pieces;
}

/** Free intervals of `[-width/2, width/2]` in a course from `y0` to `y1`, clear of openings. */
export function freeSpans(width, y0, y1, openings, margin = 0) {
  let spans = [[-width / 2, width / 2]];
  for (const o of openings) {
    if (y1 <= o.y - margin + 1e-6 || y0 >= o.y + o.h + margin - 1e-6) continue;
    const a = o.x - o.w / 2 - margin, b = o.x + o.w / 2 + margin;
    spans = spans.flatMap(([s, e]) => (b <= s || a >= e ? [[s, e]] : [[s, a], [b, e]].filter(([p, q]) => q - p > 0.02)));
  }
  return spans;
}

/** Arch ring between the intrados and its offset by `ring`, cut into `count` wedges with joints. */
export function archRing(curve, ring, depth, { count = 0, joint = 0.008, z = 0, y = 0, x = 0 } = {}) {
  const outer = curve.offset(ring);
  const inner = curve.points;
  const n = inner.length;
  if (!count) return plate([...inner, ...outer.slice().reverse()].map(([a, b]) => [a + x, b + y]), depth, z);
  // Wedge joints fall at equal arc length; each block takes the samples between its joints.
  const s = [0];
  for (let i = 1; i < n; i++) s.push(s[i - 1] + Math.hypot(inner[i][0] - inner[i - 1][0], inner[i][1] - inner[i - 1][1]));
  const at = (list, d) => {
    const t = Math.min(s[n - 1], Math.max(0, d));
    let i = 1;
    while (i < n - 1 && s[i] < t) i++;
    const u = (t - s[i - 1]) / (s[i] - s[i - 1] || 1);
    return [lerp(list[i - 1][0], list[i][0], u), lerp(list[i - 1][1], list[i][1], u)];
  };
  const out = [];
  for (let k = 0; k < count; k++) {
    const a = (s[n - 1] * k) / count + (k ? joint / 2 : 0);
    const b = (s[n - 1] * (k + 1)) / count - (k < count - 1 ? joint / 2 : 0);
    const mid = s.map((v, i) => [v, i]).filter(([v]) => v > a + 1e-4 && v < b - 1e-4).map(([, i]) => i);
    const lower = [at(inner, a), ...mid.map((i) => inner[i]), at(inner, b)];
    const upper = [at(outer, a), ...mid.map((i) => outer[i]), at(outer, b)];
    out.push(plate([...lower, ...upper.reverse()].map(([p, q]) => [p + x, q + y]), depth, z));
  }
  return concat(...out);
}
