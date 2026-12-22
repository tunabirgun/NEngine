/**
 * NEngine Joinery — shared solids and hardware for doors, windows and wall controls
 *
 * Builders for the shapes those catalogs repeat: mitred mouldings, arched outlines, fielded
 * panels, dense lattices fused into one mesh, and the ironmongery a hand meets. Everything is a
 * closed solid in metres. Plane work is drawn in XY with +Z toward the viewer; `outward` in a
 * profile is to the left of the direction the path runs, so a path that climbs the left jamb,
 * crosses the head and comes down the right one has its outward side away from the opening.
 */

import * as T from '../core/three.js';

const PI = Math.PI;
const TAU = PI * 2;
const { sin, cos } = Math;

// ── Outlines ─────────────────────────────────────────────────────────────────

/** Rise of an arch of width `w`: a round one is a half circle, a pointed one equilateral. */
export const archRise = (w, kind = 'round') => (kind === 'pointed' ? (w * Math.sqrt(3)) / 2 : w / 2);

/**
 * Outline of an opening from its lower left corner, up, over and down to the lower right. `kind`
 * is `square`, `round` or `pointed`; `h` is the full height and `y0` the bottom.
 */
export function openingPath(w, h, kind = 'square', { y0 = 0, segs = 28, rise = archRise(w, kind) } = {}) {
  const r = w / 2;
  if (kind === 'square') return [[-r, y0], [-r, y0 + h], [r, y0 + h], [r, y0]];
  const spring = y0 + h - rise;
  const pts = [[-r, y0]];
  if (kind === 'round') {
    for (let i = 0; i <= segs; i++) {
      const a = PI - (PI * i) / segs;
      pts.push([r * cos(a), spring + rise * sin(a)]);
    }
  } else {
    // Two arcs struck from the springing line, meeting at the crown.
    const R = (r * r + rise * rise) / w;
    const top = Math.asin(rise / R);
    const half = segs / 2;
    for (let i = 0; i <= half; i++) pts.push([-r + R - R * cos((top * i) / half), spring + R * sin((top * i) / half)]);
    for (let i = half - 1; i >= 0; i--) pts.push([r - R + R * cos((top * i) / half), spring + R * sin((top * i) / half)]);
  }
  pts.push([r, y0]);
  return pts;
}

/** Height of an outline above `y0` at horizontal position `x`. */
export function openingTop(w, h, kind, x, { y0 = 0, rise = archRise(w, kind) } = {}) {
  const r = w / 2;
  const u = Math.min(r, Math.abs(x));
  if (kind === 'square') return y0 + h;
  const spring = y0 + h - rise;
  if (kind === 'round') return spring + rise * Math.sqrt(Math.max(0, 1 - (u / r) ** 2));
  const R = (r * r + rise * rise) / w;
  return spring + Math.sqrt(Math.max(0, R * R - (u + R - r) ** 2));
}

/** Clockwise rectangle, so that the outward side of a profile faces away from its middle. */
export const rectPath = (x0, x1, y0, y1) => [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];

/** Clockwise circle or regular polygon. */
export const circlePath = (cx, cy, r, n = 32, turn = 0) =>
  Array.from({ length: n }, (_, i) => [cx + r * cos(turn - (TAU * i) / n), cy + r * sin(turn - (TAU * i) / n)]);

/** Star outline with `n` points between radii `r` and `inner`. */
export const starPath = (cx, cy, r, inner, n, turn = PI / 2) =>
  Array.from({ length: 2 * n }, (_, i) => {
    const q = i % 2 ? inner : r;
    return [cx + q * cos(turn - (PI * i) / n), cy + q * sin(turn - (PI * i) / n)];
  });

const areaOf = (pts) => pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
const wound = (pts, ccw) => (areaOf(pts) > 0 === ccw ? pts : pts.slice().reverse());

// The extruder only closes a shape whose outline and holes run opposite ways round.
function shapeOf(points, holes = []) {
  const trace = (path, pts) => {
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
    path.closePath();
    return path;
  };
  const shape = trace(new T.Shape(), wound(points, true));
  for (const hole of holes) shape.holes.push(trace(new T.Path(), wound(hole, false)));
  return shape;
}

// ── Solids ───────────────────────────────────────────────────────────────────

/*
 * Timber textures run their grain along U. Projects each face from its flattest side and turns
 * the grain to `along` ('x' or 'y'), so a stile is not veined like a rail.
 */
function grainUVs(geo, along) {
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i += 3) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [0, 1, 2].flatMap((k) => [pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)]);
    const nx = Math.abs((by - ay) * (cz - az) - (bz - az) * (cy - ay));
    const ny = Math.abs((bz - az) * (cx - ax) - (bx - ax) * (cz - az));
    const nz = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
    for (let k = 0; k < 3; k++) {
      const [x, y, z] = [pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)];
      const [u, v] = along === 'y' ? (nz >= nx && nz >= ny ? [y, x] : nx >= ny ? [y, z] : [z, x]) : nz >= nx && nz >= ny ? [x, y] : ny >= nx ? [x, z] : [z, y];
      uv[(i + k) * 2] = u;
      uv[(i + k) * 2 + 1] = v;
    }
  }
  geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
  return geo;
}

const longSide = (pts) => {
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return y1 - y0 > x1 - x0 ? 'y' : 'x';
};

/**
 * Flat plate of an XY outline between `z0` and `z1`, with optional `holes`. `bevel` chamfers
 * both faces without growing the outline or the thickness.
 */
export function plate(K, parent, material, points, z0, z1, { holes = [], bevel = 0, x = 0, y = 0 } = {}) {
  const lo = Math.min(z0, z1);
  const depth = Math.abs(z1 - z0);
  const b = Math.min(bevel, depth * 0.45);
  const geo = new T.ExtrudeGeometry(shapeOf(points, holes), b > 0
    ? { depth: depth - 2 * b, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 1, curveSegments: 1 }
    : { depth, bevelEnabled: false, curveSegments: 1 });
  geo.translate(0, 0, lo + b);
  grainUVs(geo, longSide(points));
  K.ensureOutward(geo);
  return K.solid(K.mesh(parent, geo, material, x, y, 0));
}

/**
 * Moulding: carries a closed `profile` of `[outward, z]` points along an XY `path` with mitred
 * corners. Bends below about 30 degrees are shaded as one curve. `closed` joins the last point
 * to the first; an open path gets flat ends. Grain follows the path; `block: true` keeps a
 * masonry texture level instead.
 */
export function moulding(K, parent, material, path, profile, { closed = false, block = false, x = 0, y = 0, z = 0 } = {}) {
  const prof = wound(profile, true);
  const n = path.length;
  const segs = closed ? n : n - 1;
  const dir = [];
  for (let i = 0; i < segs; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    dir.push([(b[0] - a[0]) / len, (b[1] - a[1]) / len]);
  }
  const out = dir.map(([dx, dy]) => [-dy, dx]);
  const joints = path.map((_, i) => {
    const before = closed ? out[(i - 1 + n) % n] : out[Math.max(0, i - 1)];
    const after = closed ? out[i] : out[Math.min(segs - 1, i)];
    const dot = before[0] * after[0] + before[1] * after[1];
    const k = 1 / (1 + dot);
    const miter = [(before[0] + after[0]) * k, (before[1] + after[1]) * k];
    const len = Math.hypot(miter[0], miter[1]);
    return { miter, smooth: dot > 0.86, mean: [miter[0] / len, miter[1] / len] };
  });
  const pos = [];
  const nrm = [];
  const uvs = [];
  const run = [0];
  for (let i = 0; i < segs; i++) { const [a, b] = [path[i], path[(i + 1) % n]]; run.push(run[i] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const girth = [0];
  for (let j = 0; j < prof.length; j++) { const [a, b] = [prof[j], prof[(j + 1) % prof.length]]; girth.push(girth[j] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const at = (i, j) => [path[i][0] + joints[i].miter[0] * prof[j][0], path[i][1] + joints[i].miter[1] * prof[j][0], prof[j][1]];
  for (let s = 0; s < segs; s++) {
    const e = (s + 1) % n;
    const n0 = joints[s].smooth ? joints[s].mean : out[s];
    const n1 = joints[e].smooth ? joints[e].mean : out[s];
    for (let j = 0; j < prof.length; j++) {
      const k = (j + 1) % prof.length;
      const dn = prof[k][0] - prof[j][0];
      const dz = prof[k][1] - prof[j][1];
      const len = Math.hypot(dn, dz);
      const [a, b, c, d] = [at(s, j), at(s, k), at(e, k), at(e, j)];
      const va = [(n0[0] * dz) / len, (n0[1] * dz) / len, -dn / len];
      const vb = [(n1[0] * dz) / len, (n1[1] * dz) / len, -dn / len];
      pos.push(...a, ...b, ...c, ...a, ...c, ...d);
      nrm.push(...va, ...va, ...vb, ...va, ...vb, ...vb);
      const [u0, u1, v0, v1] = [run[s], run[s + 1], girth[j], girth[j + 1]];
      uvs.push(u0, v0, u0, v1, u1, v1, u0, v0, u1, v1, u1, v0);
    }
  }
  if (!closed) {
    const flat = prof.map((p) => new T.Vector2(p[0], p[1]));
    for (const tri of T.ShapeUtils.triangulateShape(flat, [])) {
      const [p, q, r] = tri.map((k) => prof[k]);
      const ccw = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]) > 0;
      const order = ccw ? tri : [tri[0], tri[2], tri[1]];
      for (const k of [order[0], order[2], order[1]]) { pos.push(...at(0, k)); nrm.push(-dir[0][0], -dir[0][1], 0); uvs.push(prof[k][0], prof[k][1]); }
      for (const k of order) { pos.push(...at(n - 1, k)); nrm.push(dir[segs - 1][0], dir[segs - 1][1], 0); uvs.push(prof[k][0], prof[k][1]); }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  if (block) K.applyBoxProjectedUVs(geo, 1);
  K.ensureOutward(geo);
  return K.solid(K.mesh(parent, geo, material, x, y, z));
}

/** Rectangular bar profile for `moulding`, `w` wide from `inner` outward, between two depths. */
export const barProfile = (inner, w, z0, z1) => [[inner, z0], [inner + w, z0], [inner + w, z1], [inner, z1]];

/**
 * Raised-and-fielded panel seen from both faces: a thin rim of half depth `rim` that slopes over
 * `slope` metres up to a flat field of half depth `field`. Centred on `x`, `y`, `z`.
 */
export function fieldedPanel(K, parent, material, x, y, z, w, h, { rim = 0.006, field = 0.014, slope = 0.04 } = {}) {
  const s = Math.min(slope, w * 0.42, h * 0.42);
  const ring = (dx, dy, d) => [[-dx, -dy, d], [dx, -dy, d], [dx, dy, d], [-dx, dy, d]];
  const levels = [ring(w / 2 - s, h / 2 - s, -field), ring(w / 2, h / 2, -rim), ring(w / 2, h / 2, rim), ring(w / 2 - s, h / 2 - s, field)];
  const pos = [];
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  quad(levels[0][0], levels[0][3], levels[0][2], levels[0][1]);
  for (let l = 0; l < 3; l++) for (let i = 0; i < 4; i++) quad(levels[l][i], levels[l][(i + 1) % 4], levels[l + 1][(i + 1) % 4], levels[l + 1][i]);
  quad(...levels[3]);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  grainUVs(geo, h > w ? 'y' : 'x');
  K.ensureOutward(geo);
  return K.solid(K.mesh(parent, geo, material, x, y, z));
}

/**
 * Solid carried through horizontal outlines, each `{ y, points: [[x, z], ...] }` with the same
 * number of points: hipped roofs, coved corbels, tapering plinths.
 */
export function loft(K, parent, material, levels) {
  const pos = [];
  const count = levels[0].points.length;
  const at = (l, i) => [levels[l].points[i % count][0], levels[l].y, levels[l].points[i % count][1]];
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let l = 0; l + 1 < levels.length; l++) for (let i = 0; i < count; i++) quad(at(l, i), at(l, i + 1), at(l + 1, i + 1), at(l + 1, i));
  const ccw = areaOf(levels[0].points) > 0;
  for (const [l, up] of [[0, false], [levels.length - 1, true]]) {
    const flat = levels[l].points.map((p) => new T.Vector2(p[0], p[1]));
    for (const tri of T.ShapeUtils.triangulateShape(flat, [])) {
      const [p, q, w] = tri.map((k) => levels[l].points[k]);
      const same = (q[0] - p[0]) * (w[1] - p[1]) - (q[1] - p[1]) * (w[0] - p[0]) > 0 === ccw;
      const order = same === up ? tri : [tri[0], tri[2], tri[1]];
      for (const k of order) pos.push(...at(l, k));
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  K.applyBoxProjectedUVs(geo, 1);
  K.ensureOutward(geo);
  return K.solid(K.mesh(parent, geo, material));
}

/**
 * Hanging cloth `w` wide from x = 0 toward `s`, from y = 0 down to `-drop`: folds are pinched and
 * close at the heading, open out and wander a little toward the hem.
 */
export function drape(K, parent, material, { w, drop, s = 1, folds, depth = 0.034, thickness = 0.0026, seed = 0, rows = 14 }) {
  const cols = folds * 12;
  const pos = [];
  const uv = [];
  const idx = [];
  const wide = cols + 1;
  for (const side of [1, -1]) for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const open = 0.62 + 0.38 * Math.min(1, v * 2.4);
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const wander = 0.55 * sin(v * 2.1 + u * 9 + seed) * v;
      const a = TAU * folds * u + wander * sin(PI * u);
      const swell = 1 + 0.24 * sin(u * 19 + seed) + 0.1 * v * sin(u * 31 + seed * 2);
      const z = depth * open * swell * (sin(a) + 0.22 * sin(2 * a + 0.7) * (1 - v)) * Math.min(1, u * 40, (1 - u) * 40);
      pos.push(s * u * w, -v * drop, z + (side * thickness) / 2);
      uv.push(u * w * 1.7, v * drop);
    }
  }
  const back = wide * (rows + 1);
  const face = (a, b, c, d) => idx.push(a, b, c, a, c, d);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const [a, b] = [r * wide + c, (r + 1) * wide + c];
    face(a, b, b + 1, a + 1);
    face(back + a, back + a + 1, back + b + 1, back + b);
  }
  for (let c = 0; c < cols; c++) { const e = rows * wide + c; face(c, c + 1, back + c + 1, back + c); face(e, back + e, back + e + 1, e + 1); }
  for (let r = 0; r < rows; r++) { const [a, b] = [r * wide, (r + 1) * wide]; face(a, back + a, back + b, b); face(a + cols, b + cols, back + b + cols, back + a + cols); }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  K.ensureOutward(geo);
  return K.solid(K.mesh(parent, geo, material));
}

/**
 * Welds sibling meshes of one material into a single mesh, so a lattice of hundreds of beads is
 * one draw. Every piece stays a shell of its own for the manifold audit. Static batching later
 * reads the mesh as a single solid, so each piece is nudged by under a tenth of a millimetre and
 * touching pieces never share an edge.
 */
export function fuse(K, parent, meshes, name) {
  const shells = [];
  const parts = [];
  let start = 0;
  for (const o of meshes) {
    if (o.material !== meshes[0].material) throw new RangeError(`fuse ${name}: the pieces must share one material`);
    o.updateMatrix();
    const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    geo.applyMatrix4(o.matrix);
    if (o.matrix.determinant() < 0) K.flipWinding(geo);
    const i = parts.length;
    geo.translate((((i * 0.618034) % 1) - 0.5) * 1.2e-4, (((i * 0.754878) % 1) - 0.5) * 1.2e-4, (((i * 0.569841) % 1) - 0.5) * 1.2e-4);
    const count = geo.attributes.position.count;
    shells.push({ start, count, solid: true, open: null });
    start += count;
    parts.push(geo);
    o.parent.remove(o);
    o.geometry.dispose();
  }
  const geometry = parts.length === 1 ? parts[0] : T.mergeGeometries(parts, false);
  if (!geometry) throw new Error(`fuse ${name}: the pieces do not merge`);
  geometry.userData = { nxShells: shells };
  const mesh = K.solid(K.mesh(parent, geometry, meshes[0].material));
  mesh.name = name;
  return mesh;
}

/** Straight flat bar between two XY points, `w` wide and centred in depth on `z`. */
export function bar(K, parent, material, a, b, w, d, z = 0) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const o = K.box(parent, material, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, z, len, w, d);
  o.rotation.z = Math.atan2(b[1] - a[1], b[0] - a[0]);
  return o;
}

/** Part of a convex polygon inside the rectangle `[x0, x1, y0, y1]`. */
export function clipPolygon(points, [x0, x1, y0, y1]) {
  let poly = points;
  for (const [axis, limit, sign] of [[0, x0, 1], [0, x1, -1], [1, y0, 1], [1, y1, -1]]) {
    const next = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const da = (a[axis] - limit) * sign;
      const db = (b[axis] - limit) * sign;
      if (da >= 0) next.push(a);
      if (da * db < 0) { const t = da / (da - db); next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    poly = next;
  }
  return poly.filter((p, i) => { const q = poly[(i + 1) % poly.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4; });
}

/** Part of the line `p + t * d` that lies in a rectangle, or `null`. */
export function clipLine(p, d, [x0, x1, y0, y1]) {
  let lo = -Infinity;
  let hi = Infinity;
  for (const [o, v, a, b] of [[p[0], d[0], x0, x1], [p[1], d[1], y0, y1]]) {
    if (Math.abs(v) < 1e-12) { if (o < a || o > b) return null; continue; }
    const [s, e] = v > 0 ? [(a - o) / v, (b - o) / v] : [(b - o) / v, (a - o) / v];
    lo = Math.max(lo, s);
    hi = Math.min(hi, e);
  }
  return hi - lo > 1e-6 ? [[p[0] + d[0] * lo, p[1] + d[1] * lo], [p[0] + d[0] * hi, p[1] + d[1] * hi]] : null;
}

// ── Hardware ─────────────────────────────────────────────────────────────────

// Turned profile laid along +Z or -Z from a face, as a closed lathe.
function turned(K, parent, material, profile, face, x = 0, y = 0, z = 0, segs = 24) {
  const o = K.lathe(parent, material, profile, x, y, z, segs);
  o.rotation.x = (face * PI) / 2;
  return o;
}

/** Round rose behind a knob or lever. */
export const rose = (K, parent, material, face, x, y, z, r = 0.026, d = 0.009) =>
  turned(K, parent, material, [[0, 0], [r, 0], [r, d * 0.55], [r * 0.82, d], [0, d]], face, x, y, z);

/** Round escutcheon with a keyhole. */
export function keyhole(K, parent, material, dark, name, { x, y, z, face, r = 0.0155 }) {
  rose(K, parent, material, face, x, y, z, r, 0.005).name = `${name}.escutcheon`;
  const slot = [];
  for (let i = 0; i <= 12; i++) { const a = (-PI / 2 + 0.5) + ((TAU - 1) * i) / 12; slot.push([r * 0.26 * cos(a), r * 0.2 + r * 0.26 * sin(a)]); }
  slot.push([-r * 0.2, -r * 0.55], [r * 0.2, -r * 0.55]);
  plate(K, parent, dark, slot, z + face * 0.003, z + face * 0.0054, { x, y }).name = `${name}.keyhole`;
}

/**
 * Lever on a dynamic pivot. `s` points from the hinge to the free edge, so the lever reaches back
 * over the leaf. Returns the pivot and the frame of the hand on it.
 */
export function leverHandle(K, parent, material, name, { x, y, z, face, s, length = 0.12, reach = 0.052 }) {
  rose(K, parent, material, face, x, y, z).name = `${name}.rose`;
  const pivot = K.dynamic(parent, `${name}.leverPivot`, x, y, z);
  const w = -s;
  K.pipe(pivot, material, [
    [0, 0, face * 0.004], [0, 0, face * (reach - 0.012)], [w * 0.004, 0, face * (reach - 0.003)], [w * 0.018, 0, face * reach],
    [w * (length - 0.02), 0, face * reach], [w * (length - 0.004), 0, face * (reach - 0.004)], [w * length, 0, face * (reach - 0.03)],
  ], 0.0088, 12, false, 44).name = `${name}.lever`;
  return { pivot, frame: { node: pivot, at: [w * length * 0.55, 0, face * reach], y: [w, 0, 0], z: [0, 0, face], kind: 'lever', arm: length * 0.55, radius: 0.0088, length, handPose: 'handle_grip' } };
}

/** Round knob on a dynamic pivot, turned about its own axis. */
export function knobHandle(K, parent, material, name, { x, y, z, face, r = 0.027, reach = 0.058, plateMaterial = material }) {
  rose(K, parent, plateMaterial, face, x, y, z, r * 1.05).name = `${name}.rose`;
  const pivot = K.dynamic(parent, `${name}.knobPivot`, x, y, z);
  turned(K, pivot, material, [
    [0, 0.004], [r * 0.36, 0.004], [r * 0.34, reach * 0.42], [r * 0.62, reach * 0.52], [r, reach * 0.72], [r * 0.98, reach * 0.84], [r * 0.7, reach * 0.97], [0, reach],
  ], face, 0, 0, 0, 28).name = `${name}.knob`;
  return { pivot, frame: { node: pivot, at: [0, 0, face * reach * 0.76], y: [0, 1, 0], z: [0, 0, face], kind: 'knob', arm: 0, radius: r, length: 0.03, handPose: 'handle_grip' } };
}

/** Hanging ring on a boss; `turns` makes the ring work a latch, otherwise it is only pulled. */
export function ringHandle(K, parent, material, name, { x, y, z, face, r = 0.05, tube = 0.0065, boss = 0.034 }) {
  turned(K, parent, material, [[0, 0], [boss, 0], [boss * 0.9, 0.006], [boss * 0.42, 0.012], [boss * 0.34, 0.026], [0, 0.03]], face, x, y, z, 20).name = `${name}.boss`;
  const pivot = K.dynamic(parent, `${name}.ringPivot`, x, y, z);
  K.solid(K.mesh(pivot, new T.TorusGeometry(r, tube, 10, 32), material, 0, -r + 0.004, face * 0.02)).name = `${name}.ring`;
  return { pivot, frame: { node: pivot, at: [0, -2 * r + 0.004, face * 0.02], y: [0, -1, 0], z: [0, 0, face], kind: 'ring', arm: 2 * r - 0.004, radius: tube, length: 0.07, handPose: 'handle_grip' } };
}

/** Upright tube pull on two stand-offs, fixed to the leaf. */
export function tubePull(K, parent, material, name, { x, y, z, face, length = 0.6, r = 0.016, reach = 0.055 }) {
  const half = length / 2;
  const parts = [K.cyl(parent, material, x, y, z + face * reach, r, length, 20)];
  for (const s of [-1, 1]) parts.push(K.rod(parent, material, [x, y + s * half * 0.72, z], [x, y + s * half * 0.72, z + face * reach], r * 0.55, 12));
  fuse(K, parent, parts, `${name}.pull`);
  return { pivot: null, frame: { node: parent, at: [x, y, z + face * reach], y: [0, 1, 0], z: [0, 0, face], kind: 'bar', arm: 0, radius: r, length, handPose: 'handle_grip' } };
}

/** Knuckles of a pair or trio of butt hinges on the hinge line, in the leaf's pivot frame. */
export function buttHinges(K, parent, material, name, heights, { x = 0, z = 0.004, r = 0.0065, length = 0.09 } = {}) {
  const parts = [];
  for (const y of heights) {
    for (let k = -1; k <= 1; k++) parts.push(K.cyl(parent, material, x, y + (k * length) / 3, z, r, length / 3 - 0.0014, 12));
    for (const k of [-1, 1]) parts.push(K.egg(parent, material, x, y + k * (length / 2 + 0.003), z, r * 0.8, r * 0.8, r * 0.8, 8));
  }
  return fuse(K, parent, parts, `${name}.butts`);
}

/** Forged strap from the hinge eye to a pierced spear, laid on a face at depth `z`. */
export function strapHinge(K, parent, material, name, { x, y, z, face, s, length, h = 0.05, t = 0.006 }) {
  const tip = h * 1.15;
  const X = (u) => x + s * u;
  const half = [[0, h * 0.5], [length * 0.62, h * 0.34], [length - tip * 1.7, h * 0.24], [length - tip * 1.25, h * 0.62], [length - tip * 0.7, h * 0.5], [length, 0]];
  const outline = [...half.map(([u, v]) => [X(u), y + v]), ...half.slice(0, -1).reverse().map(([u, v]) => [X(u), y - v])];
  const parts = [plate(K, parent, material, outline, z, z + face * t, { bevel: 0.0016 })];
  for (const u of [0.1, 0.36, 0.62]) parts.push(K.egg(parent, material, X(length * u), y, z + face * t, 0.009, 0.009, 0.005, 10));
  parts.push(K.cyl(parent, material, x, y, z + face * t * 0.4, 0.013, h * 1.15, 14));
  return fuse(K, parent, parts, name);
}
