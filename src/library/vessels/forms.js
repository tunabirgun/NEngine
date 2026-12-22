/**
 * Turned, swept and glazed forms shared by the vessel, chandelier and candle-holder catalogs.
 *
 * A profile lists `[rx, y, rz, corner]` points along the outer wall, foot to lip. `rz` defaults
 * to `rx` (round plan) and flattens flasks; a truthy `corner` keeps a crisp edge, every other
 * point is rounded by a centripetal spline. All solids are closed and wound outward.
 */

import * as T from '../../core/three.js';

const TAU = Math.PI * 2;

export const CORNER = 1;

// Smooth tangent-continuous curve through `pts`, split at corners, at most `step` metres apart.
function splineRun(run, step, out) {
  const n = run.length;
  for (let i = 0; i < n - 1; i++) {
    const p1 = run[i];
    const p2 = run[i + 1];
    const p0 = run[i - 1] || [2 * p1[0] - p2[0], 2 * p1[1] - p2[1], 2 * p1[2] - p2[2]];
    const p3 = run[i + 2] || [2 * p2[0] - p1[0], 2 * p2[1] - p1[1], 2 * p2[2] - p1[2]];
    const gap = (a, b) => Math.max(1e-6, Math.sqrt(Math.hypot(a[0] - b[0], a[1] - b[1])));
    const t01 = gap(p0, p1);
    const t12 = gap(p1, p2);
    const t23 = gap(p2, p3);
    const count = Math.max(1, Math.min(14, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step)));
    for (let k = 1; k <= count; k++) {
      const u = k / count;
      const point = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const m1 = t12 * ((p1[c] - p0[c]) / t01 - (p2[c] - p0[c]) / (t01 + t12) + (p2[c] - p1[c]) / t12);
        const m2 = t12 * ((p2[c] - p1[c]) / t12 - (p3[c] - p1[c]) / (t12 + t23) + (p3[c] - p2[c]) / t23);
        const a = 2 * (p1[c] - p2[c]) + m1 + m2;
        const b = -3 * (p1[c] - p2[c]) - 2 * m1 - m2;
        point[c] = ((a * u + b) * u + m1) * u + p1[c];
      }
      if (k === count) out.push([p2[0], p2[1], p2[2], run[i + 1][3] ? 1 : 0]);
      else out.push([Math.max(1e-4, point[0]), point[1], Math.max(1e-4, point[2]), 0]);
    }
  }
}

/** Dense copy of a profile, `[rx, y, rz, corner]` per point. */
export function smoothProfile(points, step = 0.008) {
  const full = points.map(([rx, y, rz, corner]) => [rx, y, rz ?? rx, corner ? 1 : 0]);
  const out = [full[0].slice()];
  let start = 0;
  for (let i = 1; i < full.length; i++) {
    if (full[i][3] || i === full.length - 1) {
      splineRun(full.slice(start, i + 1), step, out);
      start = i;
    }
  }
  return out;
}

export const scaleProfile = (points, s) => points.map(([rx, y, rz, corner]) => [rx * s, y * s, (rz ?? rx) * s, corner ? 1 : 0]);

/** Half-widths `[rx, rz]` of a dense profile at height `y`, written to `out`. */
export function radiiAt(profile, y, out = [0, 0]) {
  const last = profile.length - 1;
  if (y <= profile[0][1]) { out[0] = profile[0][0]; out[1] = profile[0][2]; return out; }
  for (let i = 1; i <= last; i++) {
    const b = profile[i];
    if (y > b[1]) continue;
    const a = profile[i - 1];
    const u = b[1] - a[1] > 1e-9 ? (y - a[1]) / (b[1] - a[1]) : 1;
    out[0] = a[0] + (b[0] - a[0]) * u;
    out[1] = a[2] + (b[2] - a[2]) * u;
    return out;
  }
  out[0] = profile[last][0];
  out[1] = profile[last][2];
  return out;
}

/**
 * Inner wall of a dense outer profile, floor to lip, offset by `wall` metres along the surface
 * normal. `wall` may be a function of height. Heights always rise, as `liquidPart` expects.
 */
export function innerProfile(outer, wall, floorY) {
  const at = typeof wall === 'function' ? wall : () => wall;
  const n = outer.length;
  const lipY = outer[n - 1][1];
  const raw = [];
  for (let i = 0; i < n; i++) {
    const a = outer[Math.max(0, i - 1)];
    const b = outer[Math.min(n - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const t = at(outer[i][1]);
    const nr = (b[1] - a[1]) / len;
    const ny = -(b[0] - a[0]) / len;
    const y = outer[i][1] - ny * t;
    if (y <= floorY || y >= lipY) continue;
    raw.push([outer[i][0] - nr * t, y, outer[i][2] - nr * t]);
  }
  const lip = outer[n - 1];
  const t = at(lipY);
  raw.push([lip[0] - t, lipY, lip[2] - t]);
  const rising = [];
  for (const p of raw) {
    if (p[0] < 0.0008 || p[2] < 0.0008) continue;
    if (rising.length && p[1] <= rising[rising.length - 1][1] + 2e-4) continue;
    rising.push(p);
  }
  const first = rising[0];
  const blend = Math.min(0.006, first[0] * 0.5, first[2] * 0.5);
  return [[first[0] - blend, floorY, first[2] - blend], [first[0], Math.min(first[1], floorY + blend), first[2]], ...rising.filter((p) => p[1] > floorY + blend + 2e-4)];
}

function finishGeometry(K, positions, uvs, indices) {
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  K.ensureOutward(geo);
  return geo;
}

/**
 * Closed solid of revolution along `path`, which starts and ends on the axis or on itself.
 * `warp(point, rowIndex, theta)` may move each vertex, for folded rims and lobed bowls.
 */
export function revolveGeometry(K, path, { segs = 48, warp = null } = {}) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const onAxis = (p) => p[0] < 1e-6;
  const loop = !onAxis(path[0]);
  const point = [0, 0, 0];
  const ring = (p, row) => {
    const base = positions.length / 3;
    if (onAxis(p)) {
      positions.push(0, p[1], 0);
      uvs.push(0.5, p[1]);
      return { base, pole: true };
    }
    for (let j = 0; j < segs; j++) {
      const th = (j / segs) * TAU;
      point[0] = p[0] * Math.sin(th);
      point[1] = p[1];
      point[2] = (p[2] ?? p[0]) * Math.cos(th);
      if (warp) warp(point, row, th);
      positions.push(point[0], point[1], point[2]);
      uvs.push(j / segs, p[1]);
    }
    return { base, pole: false };
  };
  let previous = null;
  let first = null;
  const count = path.length;
  for (let i = 0; i < count; i++) {
    const p = path[i];
    const here = ring(p, i);
    if (!first) first = here;
    if (previous) stitch(previous, here);
    // A corner starts a fresh ring, so the two faces keep their own normals.
    previous = p[3] && i > 0 && i < count - 1 && !here.pole ? ring(p, i) : here;
  }
  if (loop) stitch(previous, first);
  function stitch(a, b) {
    for (let j = 0; j < segs; j++) {
      const k = (j + 1) % segs;
      if (a.pole && b.pole) return;
      if (a.pole) indices.push(a.base, b.base + k, b.base + j);
      else if (b.pole) indices.push(a.base + j, a.base + k, b.base);
      else indices.push(a.base + j, a.base + k, b.base + j, a.base + k, b.base + k, b.base + j);
    }
  }
  return finishGeometry(K, positions, uvs, indices);
}

/**
 * Hollow turned vessel. `recess = [radius, depth]` hollows the foot, `floorY` is the inside
 * floor. Returns `{ geometry, inner }` with the inner wall as `[rx, y, rz]`, floor to lip.
 */
export function vesselGeometry(K, outer, { wall, floorY, recess = null, segs = 56, warp = null }) {
  const inner = innerProfile(outer, wall, floorY);
  const foot = outer[0];
  const path = recess
    ? [[0, recess[1]], [recess[0], recess[1], recess[0] * (foot[2] / foot[0]), 1], [recess[0], foot[1], recess[0] * (foot[2] / foot[0]), 1], [foot[0], foot[1], foot[2], 1]]
    : [[0, foot[1]], [foot[0], foot[1], foot[2], 1]];
  for (let i = 1; i < outer.length; i++) path.push(outer[i]);
  const start = path.length;
  for (let i = inner.length - 1; i >= 0; i--) path.push([inner[i][0], inner[i][1], inner[i][2], i === inner.length - 1 ? 1 : 0]);
  path.push([0, floorY]);
  return { geometry: revolveGeometry(K, path, { segs, warp: warp ? (p, row, th) => warp(p, row >= start, th) : null }), inner };
}

/**
 * Broad glaze or gilding field laid on a dense profile: a closed skin `lift` metres proud of the
 * surface and `sink` metres deep. `lower(u)` and `upper(u)` give its edges at `u` in [0, 1]
 * across the arc `from`..`to` (radians, 0 faces +Z); a full turn closes on itself.
 */
export function patchGeometry(K, profile, { from = 0, to = TAU, lower, upper, lift = 0.0005, sink = 0.0006, across = 0, along = 0, inside = false, warp = null }) {
  const span = to - from;
  const full = span > TAU - 1e-6;
  // Finer than the body it lies on, so no facet of the body can break through.
  const cols = Math.max(across, 5, Math.ceil((112 * span) / TAU));
  const columns = full ? cols : cols + 1;
  const low = typeof lower === 'function' ? lower : () => lower;
  const high = typeof upper === 'function' ? upper : () => upper;
  if (!along) {
    let tall = 0;
    let wide = 0;
    for (let i = 0; i <= cols; i++) tall = Math.max(tall, high(i / cols) - low(i / cols));
    for (const p of profile) wide = Math.max(wide, p[0]);
    along = Math.min(40, Math.max(4, Math.ceil(tall / Math.min(0.006, 0.05 * wide))));
  }
  const positions = [];
  const uvs = [];
  const indices = [];
  const side = inside ? -1 : 1;
  const point = [0, 0, 0];
  const r0 = [0, 0];
  const r1 = [0, 0];
  const id = (layer, i, j) => layer * columns * (along + 1) + (full ? i % columns : i) * (along + 1) + j;
  for (let layer = 0; layer < 2; layer++) {
    const off = layer === 0 ? lift * side : -sink * side;
    for (let i = 0; i < columns; i++) {
      const u = i / cols;
      const th = from + span * u;
      const y0 = low(u);
      const y1 = Math.max(high(u), y0 + 1e-3);
      for (let j = 0; j <= along; j++) {
        const y = y0 + ((y1 - y0) * j) / along;
        radiiAt(profile, y - 0.0015, r0);
        radiiAt(profile, y + 0.0015, r1);
        const slope = Math.max(-3, Math.min(3, (r1[0] - r0[0]) / 0.003));
        const k = 1 / Math.hypot(1, slope);
        const rx = (r0[0] + r1[0]) / 2 + off * k;
        const rz = (r0[1] + r1[1]) / 2 + off * k;
        point[0] = rx * Math.sin(th);
        point[1] = y - off * slope * k;
        point[2] = rz * Math.cos(th);
        if (warp) warp(point, false, th);
        positions.push(point[0], point[1], point[2]);
        uvs.push(u, j / along);
      }
    }
  }
  const quad = (a, b, c, d) => indices.push(a, b, c, a, c, d);
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < along; j++) {
      quad(id(0, i, j), id(0, i + 1, j), id(0, i + 1, j + 1), id(0, i, j + 1));
      quad(id(1, i, j), id(1, i, j + 1), id(1, i + 1, j + 1), id(1, i + 1, j));
    }
    quad(id(1, i, 0), id(1, i + 1, 0), id(0, i + 1, 0), id(0, i, 0));
    quad(id(0, i, along), id(0, i + 1, along), id(1, i + 1, along), id(1, i, along));
  }
  if (!full) {
    for (let j = 0; j < along; j++) {
      quad(id(1, 0, j), id(0, 0, j), id(0, 0, j + 1), id(1, 0, j + 1));
      quad(id(0, cols, j), id(1, cols, j), id(1, cols, j + 1), id(0, cols, j + 1));
    }
  }
  return finishGeometry(K, positions, uvs, indices);
}

const _curve = { p: new T.Vector3(), t: new T.Vector3(), n: new T.Vector3(), b: new T.Vector3(), last: new T.Vector3(), q: new T.Quaternion() };

/**
 * Closed swept bar through `points` with an elliptical section: `width` across `side`, `thick`
 * along the remaining normal; either may be a function of `u` in [0, 1].
 */
export function sweepGeometry(K, points, { width, thick = width, side = [0, 0, 1], radial = 10, tubular = 0, closed = false }) {
  const curve = new T.CatmullRomCurve3(points.map((a) => new T.Vector3(...a)), closed, 'centripetal');
  const segs = tubular || Math.max(8, points.length * 6);
  const w = typeof width === 'function' ? width : () => width;
  const h = typeof thick === 'function' ? thick : () => thick;
  const positions = [];
  const uvs = [];
  const indices = [];
  const { p, t, n, b, last, q } = _curve;
  const rings = closed ? segs : segs + 1;
  for (let i = 0; i < rings; i++) {
    const u = i / segs;
    curve.getPointAt(u, p);
    curve.getTangentAt(u, t).normalize();
    if (i === 0 || closed) {
      b.set(side[0], side[1], side[2]);
      b.addScaledVector(t, -b.dot(t));
      if (b.lengthSq() < 1e-6) b.set(t.y, t.z, t.x).addScaledVector(t, -(t.y * t.x + t.z * t.y + t.x * t.z));
    } else {
      b.applyQuaternion(q.setFromUnitVectors(last, t));
      b.addScaledVector(t, -b.dot(t));
    }
    b.normalize();
    n.crossVectors(b, t);
    last.copy(t);
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * TAU;
      const cw = Math.cos(a) * w(u) * 0.5;
      const sh = Math.sin(a) * h(u) * 0.5;
      positions.push(p.x + b.x * cw + n.x * sh, p.y + b.y * cw + n.y * sh, p.z + b.z * cw + n.z * sh);
      uvs.push(j / radial, u);
    }
  }
  const rows = closed ? segs : segs;
  for (let i = 0; i < rows; i++) {
    const i1 = (i + 1) % rings;
    for (let j = 0; j < radial; j++) {
      const k = (j + 1) % radial;
      indices.push(i * radial + j, i * radial + k, i1 * radial + k, i * radial + j, i1 * radial + k, i1 * radial + j);
    }
  }
  if (!closed) {
    for (const [row, u] of [[0, 0], [segs, 1]]) {
      const pole = positions.length / 3;
      curve.getPointAt(u, p);
      positions.push(p.x, p.y, p.z);
      uvs.push(0.5, u);
      for (let j = 0; j < radial; j++) {
        const k = (j + 1) % radial;
        if (row === 0) indices.push(pole, k, j);
        else indices.push(pole, row * radial + j, row * radial + k);
      }
    }
  }
  return finishGeometry(K, positions, uvs, indices);
}

const _m = new T.Matrix4();
const _q = new T.Quaternion();
const _e = new T.Euler();
const _v = new T.Vector3();
const _s = new T.Vector3();

/** Matrix from a position, XYZ Euler angles and a scale (number or triple). */
export function placed(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1, order = 'XYZ') {
  const k = Array.isArray(s) ? s : [s, s, s];
  return new T.Matrix4().compose(_v.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, order)), _s.set(k[0], k[1], k[2]));
}

/**
 * Collects many small closed solids and emits one mesh per part and material, so a fixture of
 * a hundred pieces costs a handful of draw calls. `part` names feed the body rules.
 */
export function createCollector(K, parent, name) {
  const buckets = new Map();
  return {
    add(part, material, geometry, matrix = null) {
      const geo = geometry.index ? geometry.clone() : geometry.clone().setIndex([...Array(geometry.attributes.position.count).keys()]);
      for (const key of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(key)) geo.deleteAttribute(key);
      geo.clearGroups();
      if (matrix) geo.applyMatrix4(matrix);
      const key = `${part}|${material.uuid}`;
      if (!buckets.has(key)) buckets.set(key, { part, material, list: [] });
      buckets.get(key).list.push(geo);
      return this;
    },
    /** Adds `count` copies turned about +Y, each through `matrix` first. */
    around(part, material, geometry, count, matrix = null, phase = 0) {
      for (let i = 0; i < count; i++) {
        _m.makeRotationY(phase + (i / count) * TAU);
        if (matrix) _m.multiply(matrix);
        this.add(part, material, geometry, _m);
      }
      return this;
    },
    flush(flags = null) {
      const out = {};
      for (const { part, material, list } of buckets.values()) {
        const geo = list.length === 1 ? list[0] : T.mergeGeometries(list, false);
        const mesh = K.solid(K.mesh(parent, geo, material));
        mesh.name = `${name}.${part}`;
        if (flags) Object.assign(mesh.userData, flags);
        (out[part] || (out[part] = [])).push(mesh);
      }
      buckets.clear();
      return out;
    },
  };
}

/** Turned solid from a radius-height list that starts and ends on the axis. */
export const turnedGeometry = (K, points, segs = 24, step = 0.012) => revolveGeometry(K, solidPath(points, step), { segs });

function solidPath(points, step) {
  const body = points.filter((p) => p[0] > 1e-6);
  const dense = smoothProfile(body, step);
  const path = dense.map((p, i) => (i === 0 || i === dense.length - 1 ? [p[0], p[1], p[2], 1] : p));
  return [[0, points[0][1]], ...path, [0, points[points.length - 1][1]]];
}

/** One round bead, faceted when `detail` is low. */
export function beadGeometry(rx, ry = rx, rz = rx, detail = 12) {
  const geo = new T.SphereGeometry(1, detail, Math.max(4, Math.round(detail * 0.7)));
  geo.scale(rx, ry, rz);
  return geo;
}

// ── Finishes ─────────────────────────────────────────────────────────────────

/**
 * Restrained surface colours. `gloss` is a clear glaze coat over the body; `iris` adds a
 * thin-film sheen. Every colour leans toward the theme's lit neutral, so a theme recolours them.
 */
export const FINISHES = Object.freeze({
  terracotta: { color: '#A8704E', roughness: 0.84 },
  terracotta_pale: { color: '#B98E6C', roughness: 0.86 },
  attic_clay: { color: '#B1663A', roughness: 0.5 },
  attic_black: { color: '#1C1917', roughness: 0.34, gloss: 0.35 },
  celadon: { color: '#8EA899', roughness: 0.4, gloss: 0.9 },
  celadon_grey: { color: '#8C9C8F', roughness: 0.42, gloss: 0.8 },
  porcelain_white: { color: '#D3D4CC', roughness: 0.4, gloss: 0.9 },
  cobalt: { color: '#2F4870', roughness: 0.4, gloss: 0.9 },
  turquoise: { color: '#4B8788', roughness: 0.4, gloss: 0.85 },
  tin_white: { color: '#CFC6B2', roughness: 0.46, gloss: 0.7 },
  ochre: { color: '#B07C38', roughness: 0.46, gloss: 0.7 },
  basalt: { color: '#272421', roughness: 0.62 },
  red_stoneware: { color: '#84422F', roughness: 0.5, gloss: 0.4 },
  grey_glaze: { color: '#B9B2A4', roughness: 0.48, gloss: 0.55 },
  pitted_white: { color: '#C9C4B7', roughness: 0.82 },
  slip_white: { color: '#B5AB99', roughness: 0.88 },
  latticino_white: { color: '#D6D4CC', roughness: 0.4, gloss: 0.6 },
  oxide: { color: '#4C4238', roughness: 0.9 },
  cameo_amber: { color: '#8E3F1F', roughness: 0.34, gloss: 0.6, emissive: 0.05 },
  cameo_dark: { color: '#21100C', roughness: 0.42, gloss: 0.4 },
  favrile: { color: '#7C8A4C', roughness: 0.26, metalness: 0.55, gloss: 0.5, iris: 1 },
  favrile_feather: { color: '#8A5E7E', roughness: 0.24, metalness: 0.6, gloss: 0.5, iris: 1 },
  latten: { color: '#B28C4B', roughness: 0.34, metalness: 0.72 },
  gilt: { color: '#C39A54', roughness: 0.3, metalness: 0.78 },
  copper_dark: { color: '#6E5238', roughness: 0.5, metalness: 0.6 },
  black_iron: { color: '#2B2826', roughness: 0.62, metalness: 0.5 },
  silver_plate: { color: '#C6C2B9', roughness: 0.27, metalness: 0.8 },
  bronze_paint: { color: '#4A3B2B', roughness: 0.5, metalness: 0.3 },
  enamel_green: { color: '#34463C', roughness: 0.4, gloss: 0.6 },
  enamel_white: { color: '#D8D5CB', roughness: 0.42, gloss: 0.5 },
  white_metal: { color: '#C9C6BE', roughness: 0.5, metalness: 0.1 },
});

const caches = new WeakMap();

function cached(K, key, build) {
  let store = caches.get(K);
  if (!store) caches.set(K, (store = new Map()));
  let material = store.get(key);
  if (!material) {
    material = build();
    material.name = key;
    store.set(key, material);
  }
  return material;
}

/** One shared material per atelier for a `FINISHES` key. */
export function finish(K, key) {
  const spec = FINISHES[key];
  if (!spec) throw new RangeError(`finish: unknown finish "${key}" (expected ${Object.keys(FINISHES).join(', ')})`);
  return cached(K, `finish.${key}`, () => {
    const color = K.blend(spec.color, K.palette.ash, 0.08);
    const common = { color, roughness: spec.roughness, metalness: spec.metalness ?? 0.02 };
    if (!spec.gloss && !spec.iris) return new T.MeshStandardMaterial(common);
    const material = new T.MeshPhysicalMaterial({
      ...common,
      clearcoat: spec.gloss ?? 0,
      clearcoatRoughness: 0.16,
      ...(spec.emissive ? { emissive: color, emissiveIntensity: spec.emissive } : {}),
      ...(spec.iris ? { iridescence: spec.iris, iridescenceIOR: 1.55 } : {}),
    });
    if (spec.iris) {
      // The range property was split in two in later three.js releases.
      if ('iridescenceThicknessMaximum' in material) Object.assign(material, { iridescenceThicknessMinimum: 240, iridescenceThicknessMaximum: 420 });
      else material.iridescenceThicknessRange = [240, 420];
    }
    return material;
  });
}

// Glass seen edge-on passes through far more material than glass seen face-on, so its rim
// carries the drawing. The term scales with the light that reaches it and stays dark in the dark.
const RIM_GLSL = `
  float nxRim = 1.0 - abs(dot(normalize(vViewPosition), normal));
  float nxEdge = nxRim * nxRim * nxRim * nxRim;
  diffuseColor.a = mix(diffuseColor.a, uRimAlpha, nxEdge);
`;

// A highlight is reflected light, so it must not fade with the see-through body; the little the
// body itself scatters fades with it and levels off under a lamp close by, or clear glass would
// turn into painted wood.
const GLINT_GLSL = `
  vec3 nxGlint = totalSpecular + clearcoatSpecularDirect;
  float nxBody = diffuseColor.a;
  diffuseColor.a = max(nxBody, clamp(max(nxGlint.r, max(nxGlint.g, nxGlint.b)), 0.0, 1.0));
  vec3 nxScatter = max(outgoingLight - nxGlint, vec3(0.0));
  nxScatter /= 1.0 + 1.6 * max(0.0, max(nxScatter.r, max(nxScatter.g, nxScatter.b)) - 0.35);
  outgoingLight = nxGlint + nxScatter * (nxBody / max(diffuseColor.a, 1e-3));
`;

/**
 * Depth-only twin of a glass mesh. The walls of a glass body blend over each other, so they
 * cannot write depth themselves; the twin does it afterwards and gives glass the same drawn
 * contour as every other object.
 */
export function glassSkin(K, mesh) {
  const veil = cached(K, 'glass.depth', () => new T.MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true }));
  const skin = K.mesh(mesh.parent, mesh.geometry, veil);
  skin.name = `${mesh.name.replace(/\.[^.]*$/, '')}.skin`;
  skin.renderOrder = mesh.renderOrder + 1;
  Object.assign(skin.userData, { nxSolid: true, nxNoCollide: true, nxNoShadow: true, nxNoOcclude: true, nxNoBake: true });
  return skin;
}

/**
 * Blown or cut glass that reads against a dark ground: thin and clear face-on, dense at the
 * rim. `cut` keeps flat facets. Contents drawn before it stay visible, unlike with
 * the refracting `opticalGlass`, which samples only opaque objects.
 */
export function glass(K, { tint = '#DDE3DF', body = 0.05, rim = 0.8, roughness = 0.06, cut = false, name = 'clear', glow = null } = {}) {
  return cached(K, `glass.${name}`, () => {
    const color = K.blend(tint, K.palette.ink, 0.12);
    const material = new T.MeshPhysicalMaterial({
      color, roughness, metalness: 0, transparent: true, opacity: body, ior: 1.52, clearcoat: 1, clearcoatRoughness: 0.05,
      flatShading: cut, depthWrite: false, side: T.FrontSide,
      ...(glow ? { emissive: new T.Color(glow), emissiveIntensity: 0 } : {}),
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uRimAlpha = { value: rim };
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform float uRimAlpha;\nvoid main() {')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${RIM_GLSL}`)
        .replace('#include <opaque_fragment>', `${GLINT_GLSL}\n#include <opaque_fragment>`);
    };
    material.customProgramCacheKey = () => 'nengine.rimGlass';
    return material;
  });
}
