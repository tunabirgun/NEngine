/**
 * Sculptural forms shared by the seating and table catalog.
 *
 * Every builder returns one closed, outward-wound mesh in metres:
 *   `sweep`    a rounded bar, tube or strap carried along a path, with per-station size
 *   `level`    the same bar cut by horizontal planes, so shaped legs stand flat on the floor
 *   `turned`   a lathe-turned leg or post sheared between its foot and its head
 *   `shell`    a parametric surface given an even thickness
 *   `cushion`  a crowned pad with rounded edges and optional tufting
 *   `loft`     a tube of any closed section, capped at both ends
 *   `beads`    a scatter of small ellipsoids in one mesh
 */

import * as T from '../../core/three.js';

const PI = Math.PI;
const TAU = PI * 2;
const lerp = (a, b, u) => a + (b - a) * u;

function closedGeometry(positions, normals, uvs, index) {
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  if (normals) geo.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(index);
  return geo;
}

/** Mesh from a finished geometry, flagged as a solid like every other atelier builder. */
function solidMesh(K, parent, material, geo) {
  K.ensureOutward(geo);
  return K.solid(K.mesh(parent, geo, material));
}

/**
 * Unit cross-section with exact normals: a disc for `corner = 1`, otherwise a rectangle whose
 * corners are rounded by that share of the shorter half-size.
 */
function sectionPoints(w, t, corner, segments) {
  const out = [];
  if (corner >= 1 && Math.abs(w - t) < 1e-9) {
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * TAU;
      out.push([w * Math.cos(a), t * Math.sin(a), Math.cos(a), Math.sin(a)]);
    }
    return out;
  }
  const r = Math.max(1e-4, Math.min(w, t) * Math.min(corner, 0.999));
  const arc = Math.max(2, Math.round(segments / 4));
  for (let q = 0; q < 4; q++) {
    const cx = (q === 0 || q === 3 ? 1 : -1) * (w - r);
    const cy = (q < 2 ? 1 : -1) * (t - r);
    for (let i = 0; i <= arc; i++) {
      const a = (q + i / arc) * (PI / 2);
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a)]);
    }
  }
  return out;
}

/** Points along a polyline whose corners are rounded with arcs of radius `bend`. */
export function filleted(points, bend, { closed = false, steps = 7 } = {}) {
  const v = points.map((p) => new T.Vector3(...p));
  const n = v.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) { out.push(v[i].toArray()); continue; }
    const p = v[i];
    const a = v[(i + n - 1) % n].clone().sub(p);
    const b = v[(i + 1) % n].clone().sub(p);
    const la = a.length();
    const lb = b.length();
    a.divideScalar(la);
    b.divideScalar(lb);
    const half = Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) / 2;
    if (half > PI / 2 - 1e-3) { out.push(p.toArray()); continue; }
    const r = Array.isArray(bend) ? bend[i] : bend;
    const cut = Math.min(r / Math.tan(half), la * 0.49, lb * 0.49);
    const radius = cut * Math.tan(half);
    const centre = a.clone().add(b).normalize().multiplyScalar(radius / Math.sin(half)).add(p);
    const from = p.clone().addScaledVector(a, cut).sub(centre);
    const to = p.clone().addScaledVector(b, cut).sub(centre);
    const sweep = PI - 2 * half;
    for (let k = 0; k <= steps; k++) {
      const u = (k / steps) * sweep;
      out.push(from.clone().multiplyScalar(Math.sin(sweep - u) / Math.sin(sweep))
        .addScaledVector(to, Math.sin(u) / Math.sin(sweep)).add(centre).toArray());
    }
  }
  return out;
}

/** The same polyline read at `samples` even steps, so index and length advance together. */
export function evenly(points, samples, closed = false) {
  const list = closed ? [...points, points[0]] : points;
  const along = [0];
  for (let i = 1; i < list.length; i++) along.push(along[i - 1] + Math.hypot(...list[i].map((v, k) => v - list[i - 1][k])));
  const total = along[along.length - 1];
  const out = [];
  let i = 1;
  for (let n = 0; n <= samples; n++) {
    const s = (n / samples) * total;
    while (i < list.length - 1 && along[i] < s) i++;
    const u = Math.min(1, Math.max(0, (s - along[i - 1]) / Math.max(1e-12, along[i] - along[i - 1])));
    out.push(list[i - 1].map((v, k) => lerp(v, list[i][k], u)));
  }
  if (closed) out.pop();
  return out;
}

/** Evenly sampled Catmull-Rom curve through `points`. */
export function curve(points, samples = 24, closed = false) {
  const c = new T.CatmullRomCurve3(points.map((p) => new T.Vector3(p[0], p[1], p[2])), closed, 'centripetal');
  const list = c.getSpacedPoints(samples).map((p) => p.toArray());
  if (closed) list.pop();
  return list;
}

/** Circular arc in the plane of two unit axes, `from` and `to` in radians. */
export function arc(centre, u, v, radius, from, to, samples = 16) {
  return Array.from({ length: samples + 1 }, (_, i) => {
    const a = lerp(from, to, i / samples);
    return centre.map((c, k) => c + radius * (Math.cos(a) * u[k] + Math.sin(a) * v[k]));
  });
}

const sizeAt = (spec, u) => {
  if (typeof spec === 'number') return spec;
  if (typeof spec === 'function') return spec(u);
  const x = u * (spec.length - 1);
  const i = Math.min(spec.length - 2, Math.floor(x));
  return lerp(spec[i], spec[i + 1], x - i);
};

/**
 * Carries a section along `path`. `w` and `t` are full section sizes across and along `up`;
 * each may be a number, a list spread over the length, or a function of `u` in [0, 1].
 * `r` asks for a round bar. `corner` rounds a rectangular one. `cap` rounds the free ends over
 * that length. `level` keeps every section horizontal, for legs that meet a floor.
 */
export function sweep(K, parent, material, path, {
  w = 0.03, t = 0.03, r = null, corner = 0.35, up = [0, 1, 0], closed = false, segments = 12, cap = 0, level = false,
} = {}) {
  const points = path.map((p) => new T.Vector3(...p));
  const n = points.length;
  const lengths = [0];
  for (let i = 1; i < n; i++) lengths.push(lengths[i - 1] + points[i].distanceTo(points[i - 1]));
  const total = lengths[n - 1] + (closed ? points[0].distanceTo(points[n - 1]) : 0);

  // Extra stations near a free end draw the section in by up to the cap length, so a tall
  // section keeps its shape and only loses its edges.
  const stations = [];
  const push = (s, shrink) => stations.push({ s, shrink });
  if (!closed && cap > 0) {
    const end = Math.min(cap, total * 0.4);
    const k = 4;
    for (let i = 0; i <= k; i++) { const a = (i / k) * (PI / 2); push(end * (1 - Math.cos(a)), Math.sin(a)); }
    for (let i = 0; i < n; i++) if (lengths[i] > end + 1e-5 && lengths[i] < total - end - 1e-5) push(lengths[i], 1);
    for (let i = k; i >= 0; i--) { const a = (i / k) * (PI / 2); push(total - end * (1 - Math.cos(a)), Math.sin(a)); }
  } else {
    for (let i = 0; i < n; i++) push(lengths[i], 1);
  }

  const place = (s, out) => {
    let i = 0;
    while (i < n - 2 && lengths[i + 1] < s) i++;
    const span = lengths[i + 1] - lengths[i];
    return out.lerpVectors(points[i], points[i + 1], span > 0 ? (s - lengths[i]) / span : 0);
  };
  const centres = stations.map(({ s }, i) => (cap > 0 && !closed ? place(s, new T.Vector3()) : points[i].clone()));
  const m = centres.length;
  const tangents = centres.map((_, i) => {
    const a = centres[closed ? (i + m - 1) % m : Math.max(0, i - 1)];
    const b = centres[closed ? (i + 1) % m : Math.min(m - 1, i + 1)];
    return b.clone().sub(a).normalize();
  });

  // `side` runs along w and `lift` along t. `up` steers them; parallel transport fills in
  // wherever the path runs along `up` itself.
  const ref = new T.Vector3(...up).normalize();
  const sides = [];
  const lifts = [];
  for (let i = 0; i < m; i++) {
    let side;
    let lift;
    if (level) {
      lift = ref.clone().setY(0).normalize();
      side = lift.clone().cross(new T.Vector3(0, points[n - 1].y >= points[0].y ? 1 : -1, 0));
    } else {
      lift = ref.clone().addScaledVector(tangents[i], -ref.dot(tangents[i]));
      if (r != null || lift.length() < 0.05) {
        const seed = i ? lifts[i - 1] : lift.length() < 0.05 ? new T.Vector3(Math.abs(tangents[i].x) < 0.7 ? 1 : 0, 0, Math.abs(tangents[i].x) < 0.7 ? 0 : 1) : lift;
        lift = seed.clone().addScaledVector(tangents[i], -seed.dot(tangents[i]));
      }
      lift.normalize();
      side = lift.clone().cross(tangents[i]).normalize();
    }
    sides.push(side);
    lifts.push(lift);
  }
  // A closed round loop may come back turned; share the remaining twist over its length.
  let twist = 0;
  if (closed && r != null) {
    const back = lifts[m - 1].clone().addScaledVector(tangents[0], -lifts[m - 1].dot(tangents[0])).normalize();
    twist = Math.atan2(back.clone().cross(lifts[0]).dot(tangents[0]), back.dot(lifts[0]));
  }

  const positions = [];
  const normals = [];
  const uvs = [];
  const index = [];
  let ring = 0;
  for (let i = 0; i < m; i++) {
    const u = total > 0 ? stations[i].s / total : 0;
    const lost = cap * (1 - stations[i].shrink);
    const drawn = (half) => Math.max(half * 0.15, half - lost);
    const section = r != null
      ? sectionPoints(drawn(sizeAt(r, u)), drawn(sizeAt(r, u)), 1, segments)
      : sectionPoints(drawn(sizeAt(w, u) / 2), drawn(sizeAt(t, u) / 2), corner, segments);
    ring = section.length;
    const turn = twist * (stations[i].s / Math.max(total, 1e-9));
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    let around = 0;
    for (let j = 0; j <= ring; j++) {
      const [x0, y0, nx0, ny0] = section[j % ring];
      if (j) around += Math.hypot(x0 - section[j - 1][0], y0 - section[j - 1][1]);
      const x = x0 * c - y0 * s, y = x0 * s + y0 * c;
      const nx = nx0 * c - ny0 * s, ny = nx0 * s + ny0 * c;
      const p = centres[i].clone().addScaledVector(sides[i], x).addScaledVector(lifts[i], y);
      const q = sides[i].clone().multiplyScalar(nx).addScaledVector(lifts[i], ny).normalize();
      positions.push(p.x, p.y, p.z);
      normals.push(q.x, q.y, q.z);
      uvs.push(stations[i].s, around);
    }
  }
  const stride = ring + 1;
  const spans = closed ? m : m - 1;
  for (let i = 0; i < spans; i++) {
    const a = i * stride;
    const b = ((i + 1) % m) * stride;
    for (let j = 0; j < ring; j++) index.push(a + j, a + j + 1, b + j + 1, a + j, b + j + 1, b + j);
  }
  if (!closed) {
    for (const [i, sign] of [[0, -1], [m - 1, 1]]) {
      const flat = level ? new T.Vector3(0, Math.sign(tangents[i].y) * sign, 0) : tangents[i].clone().multiplyScalar(sign);
      const base = positions.length / 3;
      positions.push(...centres[i].toArray());
      normals.push(...flat.toArray());
      uvs.push(stations[i].s, 0);
      for (let j = 0; j < ring; j++) {
        const o = (i * stride + j) * 3;
        positions.push(positions[o], positions[o + 1], positions[o + 2]);
        normals.push(...flat.toArray());
        uvs.push(stations[i].s + 0.01 * Math.cos((j / ring) * TAU), 0.01 * Math.sin((j / ring) * TAU));
      }
      for (let j = 0; j < ring; j++) {
        const p = base + 1 + j;
        const q = base + 1 + ((j + 1) % ring);
        if (sign < 0) index.push(base, q, p); else index.push(base, p, q);
      }
    }
  }
  return solidMesh(K, parent, material, closedGeometry(positions, normals, uvs, index));
}

/** Shaped leg or post: `sweep` with horizontal sections, so its foot sits flat. */
export const level = (K, parent, material, path, options = {}) =>
  sweep(K, parent, material, path, { up: [0, 0, 1], ...options, level: true });

/**
 * Turned post from `foot` to `head`. `profile` lists `[radius, share of height]`; the axis is
 * sheared rather than tilted, which keeps both ends level.
 */
export function turned(K, parent, material, foot, head, profile, segments = 14) {
  const h = head[1] - foot[1];
  const points = [[0, profile[0][1] * h], ...profile.map(([r, u]) => [r, u * h]), [0, profile[profile.length - 1][1] * h]];
  const mesh = K.lathe(parent, material, points, foot[0], foot[1], foot[2], segments);
  const kx = (head[0] - foot[0]) / h;
  const kz = (head[2] - foot[2]) / h;
  if (kx || kz) {
    mesh.geometry.applyMatrix4(new T.Matrix4().set(1, kx, 0, 0, 0, 1, 0, 0, 0, kz, 1, 0, 0, 0, 0, 1));
  }
  return mesh;
}

/**
 * Closed shell on the surface `at(u, v) -> [x, y, z]`, `thickness` thick and centred on it.
 * `thickness` may vary as a function of `(u, v)`. `offset` shifts the whole shell along the surface
 * normal, which stacks veneers. The rim is square-cut.
 */
export function shell(K, parent, material, at, { nu = 24, nv = 12, thickness = 0.01, offset = 0, uvScale = 1 } = {}) {
  const cols = nu + 1;
  const mid = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) mid.push(new T.Vector3(...at(i / nu, j / nv)));
  const id = (i, j) => j * cols + i;
  const normal = mid.map((_, k) => {
    const i = k % cols;
    const j = (k - i) / cols;
    const du = mid[id(Math.min(nu, i + 1), j)].clone().sub(mid[id(Math.max(0, i - 1), j)]);
    const dv = mid[id(i, Math.min(nv, j + 1))].clone().sub(mid[id(i, Math.max(0, j - 1))]);
    return du.cross(dv).normalize();
  });
  const half = (k) => {
    const i = k % cols;
    return (typeof thickness === 'function' ? thickness(i / nu, (k - i) / cols / nv) : thickness) / 2;
  };
  const face = [1, -1].map((s) => mid.map((p, k) => p.clone().addScaledVector(normal[k], offset + s * half(k))));
  const positions = [];
  const normals = [];
  const uvs = [];
  const index = [];
  const along = [0];
  for (let i = 1; i <= nu; i++) along.push(along[i - 1] + mid[id(i, nv >> 1)].distanceTo(mid[id(i - 1, nv >> 1)]));
  const across = [0];
  for (let j = 1; j <= nv; j++) across.push(across[j - 1] + mid[id(nu >> 1, j)].distanceTo(mid[id(nu >> 1, j - 1)]));
  const put = (p, q, u, v) => {
    positions.push(p.x, p.y, p.z);
    normals.push(q.x, q.y, q.z);
    uvs.push(u * uvScale, v * uvScale);
    return positions.length / 3 - 1;
  };
  for (const [f, sign] of [[0, 1], [1, -1]]) {
    const base = positions.length / 3;
    for (let k = 0; k < mid.length; k++) {
      const i = k % cols;
      put(face[f][k], normal[k].clone().multiplyScalar(sign), along[i], across[(k - i) / cols]);
    }
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = base + id(i, j), b = base + id(i + 1, j), c = base + id(i + 1, j + 1), d = base + id(i, j + 1);
        if (sign > 0) index.push(a, b, c, a, c, d); else index.push(a, c, b, a, d, c);
      }
    }
  }
  const rim = [];
  for (let i = 0; i < nu; i++) rim.push([id(i, 0), id(i + 1, 0)]);
  for (let j = 0; j < nv; j++) rim.push([id(nu, j), id(nu, j + 1)]);
  for (let i = nu; i > 0; i--) rim.push([id(i, nv), id(i - 1, nv)]);
  for (let j = nv; j > 0; j--) rim.push([id(0, j), id(0, j - 1)]);
  for (const [a, b] of rim) {
    const out = mid[b].clone().sub(mid[a]).cross(normal[a]).normalize();
    const p = [[0, a], [1, a], [1, b], [0, b]].map(([f, k], c) => put(face[f][k], out, c < 2 ? 0 : 0.01, c % 3 ? 0.01 : 0));
    index.push(p[0], p[1], p[2], p[0], p[2], p[3]);
  }
  return solidMesh(K, parent, material, closedGeometry(positions, normals, uvs, index));
}

/**
 * Crowned pad `size = [w, h, d]` standing on `at = [x, yBottom, z]`. `crown` lifts the middle of
 * the top, `belly` swells the sides. `tuft = { nx, nz, depth }` divides the top into buttoned
 * or channelled fields; one field in a direction leaves that direction plain, and `diamond`
 * turns the folds through the buttons onto the diagonals. `bend(p)` may
 * reshape the finished pad, taking and returning `[x, y, z]`.
 */
export function cushion(K, parent, material, at, size, {
  radius = 0.03, crown = 0.012, belly = 0, tuft = null, detail = 1, bend = null,
} = {}) {
  const [w, h, d] = size;
  const r = Math.min(radius, w * 0.49, h * 0.49, d * 0.49);
  // Lattice lines: tight on the rounded edges, even across the faces.
  const lines = (length, fields) => {
    const round = [0, 0.08, 0.3, 0.62, 1];
    const flat = length - 2 * r;
    const count = Math.max(2, fields > 1 ? fields * 6 : Math.round(4 * detail));
    const out = round.map((u) => u * r);
    for (let i = 1; i < count; i++) out.push(r + (flat * i) / count);
    for (let i = round.length - 1; i >= 0; i--) out.push(length - round[i] * r);
    return out.map((v) => v - length / 2);
  };
  const xs = lines(w, tuft?.nx ?? 1);
  const ys = lines(h, 1);
  const zs = lines(d, tuft?.nz ?? 1);
  const [nx, ny, nz] = [xs.length - 1, ys.length - 1, zs.length - 1];
  const ids = new Map();
  const positions = [];
  const field = (v, length, count) => {
    if (count <= 1) return 1;
    const u = Math.min(1, Math.max(0, (v + length / 2) / length)) * count;
    return Math.sqrt(Math.abs(Math.sin(PI * u)));
  };
  const folds = (x, z) => {
    const a = (x / w + 0.5) * tuft.nx / 2;
    const b = (z / d + 0.5) * tuft.nz / 2;
    return Math.sqrt(Math.min(Math.abs(Math.sin(PI * (a + b))), Math.abs(Math.sin(PI * (a - b)))));
  };
  const vertex = (i, j, k) => {
    const key = (i * 1024 + j) * 1024 + k;
    let n = ids.get(key);
    if (n !== undefined) return n;
    const p = [xs[i], ys[j], zs[k]];
    const half = [w / 2, h / 2, d / 2];
    const core = p.map((v, a) => Math.max(-(half[a] - r), Math.min(half[a] - r, v)));
    const out = p.map((v, a) => v - core[a]);
    const len = Math.hypot(...out);
    const q = len > 1e-9 ? p.map((_, a) => core[a] + (out[a] / len) * r) : p.slice();
    const fx = 1 - (q[0] / half[0]) ** 2;
    const fz = 1 - (q[2] / half[2]) ** 2;
    const fy = 1 - (q[1] / half[1]) ** 2;
    const top = Math.max(0, q[1] / half[1]);
    if (tuft) {
      const f = tuft.diamond ? folds(q[0], q[2]) : Math.min(field(q[0], w, tuft.nx), field(q[2], d, tuft.nz));
      q[1] -= tuft.depth * (1 - f) * top * Math.min(1, 6 * Math.max(0, fx)) * Math.min(1, 6 * Math.max(0, fz));
    }
    q[1] += crown * Math.sqrt(Math.max(0, fx) * Math.max(0, fz)) * top;
    if (belly) {
      q[0] += Math.sign(q[0]) * belly * Math.max(0, fy) * Math.abs(q[0] / half[0]) ** 6;
      q[2] += Math.sign(q[2]) * belly * Math.max(0, fy) * Math.abs(q[2] / half[2]) ** 6;
    }
    let world = [q[0] + at[0], q[1] + at[1] + h / 2, q[2] + at[2]];
    if (bend) world = bend(world);
    n = positions.length / 3;
    positions.push(...world);
    ids.set(key, n);
    return n;
  };
  const index = [];
  const quad = (a, b, c, e) => index.push(a, b, c, a, c, e);
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nz; k++) {
      quad(vertex(i, ny, k), vertex(i, ny, k + 1), vertex(i + 1, ny, k + 1), vertex(i + 1, ny, k));
      quad(vertex(i, 0, k), vertex(i + 1, 0, k), vertex(i + 1, 0, k + 1), vertex(i, 0, k + 1));
    }
    for (let j = 0; j < ny; j++) {
      quad(vertex(i, j, nz), vertex(i + 1, j, nz), vertex(i + 1, j + 1, nz), vertex(i, j + 1, nz));
      quad(vertex(i, j, 0), vertex(i, j + 1, 0), vertex(i + 1, j + 1, 0), vertex(i + 1, j, 0));
    }
  }
  for (let j = 0; j < ny; j++) {
    for (let k = 0; k < nz; k++) {
      quad(vertex(nx, j, k), vertex(nx, j + 1, k), vertex(nx, j + 1, k + 1), vertex(nx, j, k + 1));
      quad(vertex(0, j, k), vertex(0, j, k + 1), vertex(0, j + 1, k + 1), vertex(0, j + 1, k));
    }
  }
  const geo = closedGeometry(positions, null, new Array((positions.length / 3) * 2).fill(0), index);
  geo.computeVertexNormals();
  K.applyBoxProjectedUVs(geo, 1);
  return solidMesh(K, parent, material, geo);
}

/**
 * Soft body lofted through closed rings `at(u, v) -> [x, y, z]`, periodic in `v`, with both ends
 * closed over their middle. Normals are smooth across the whole surface.
 */
export function loft(K, parent, material, at, { nu = 24, nv = 48 } = {}) {
  const positions = [];
  const index = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j < nv; j++) positions.push(...at(i / nu, j / nv));
  const id = (i, j) => i * nv + (j % nv);
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) index.push(id(i, j), id(i, j + 1), id(i + 1, j + 1), id(i, j), id(i + 1, j + 1), id(i + 1, j));
  }
  for (const [i, flip] of [[0, true], [nu, false]]) {
    const mid = [0, 0, 0];
    for (let j = 0; j < nv; j++) for (let k = 0; k < 3; k++) mid[k] += positions[id(i, j) * 3 + k] / nv;
    const c = positions.length / 3;
    positions.push(...mid);
    for (let j = 0; j < nv; j++) if (flip) index.push(c, id(i, j + 1), id(i, j)); else index.push(c, id(i, j), id(i, j + 1));
  }
  const geo = closedGeometry(positions, null, new Array((positions.length / 3) * 2).fill(0), index);
  if (K.signedVolume(geo) < 0) K.flipWinding(geo);
  geo.computeVertexNormals();
  K.applyBoxProjectedUVs(geo, 1);
  return solidMesh(K, parent, material, geo);
}

/** Point at `u` in [0, 1] of a smooth curve through `points` of any dimension. */
export function curveAt(points, u, closed = false) {
  const n = closed ? points.length : points.length - 1;
  const x = closed ? (((u % 1) + 1) % 1) * n : Math.min(n - 1e-9, Math.max(0, u * n));
  const i = Math.floor(x);
  const f = x - i;
  const at = (k) => points[closed ? (k + points.length) % points.length : Math.min(n, Math.max(0, k))];
  const [a, b, d, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
  return b.map((_, c) => 0.5 * (2 * b[c] + (d[c] - a[c]) * f + (2 * a[c] - 5 * b[c] + 4 * d[c] - e[c]) * f * f + (3 * b[c] - a[c] - 3 * d[c] + e[c]) * f * f * f));
}

/** Many small ellipsoids `[x, y, z, a, b, c]` in one mesh: knots, studs, beads. */
export function beads(K, parent, material, list, detail = 8) {
  const ball = new T.SphereGeometry(1, detail, Math.max(5, Math.round(detail * 0.7)));
  const [p, q, w, idx] = [ball.attributes.position, ball.attributes.normal, ball.attributes.uv, ball.index];
  const positions = [];
  const normals = [];
  const uvs = [];
  const index = [];
  for (const [x, y, z, a, b = a, c = a] of list) {
    const base = positions.length / 3;
    for (let i = 0; i < p.count; i++) {
      positions.push(x + p.getX(i) * a, y + p.getY(i) * b, z + p.getZ(i) * c);
      const n = new T.Vector3(q.getX(i) / a, q.getY(i) / b, q.getZ(i) / c).normalize();
      normals.push(n.x, n.y, n.z);
      uvs.push(w.getX(i) * a, w.getY(i) * b);
    }
    for (let i = 0; i < idx.count; i++) index.push(base + idx.getX(i));
  }
  return solidMesh(K, parent, material, closedGeometry(positions, normals, uvs, index));
}

/** Flat board cut to `outline` in the vertical plane facing +Z, `depth` thick about `z`. */
export function board(K, parent, material, outline, z, depth, holes = [], bevel = 0.002) {
  const path = (pts, Ctor) => {
    const s = new Ctor();
    s.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
    s.closePath();
    return s;
  };
  const shape = path(outline, T.Shape);
  for (const hole of holes) shape.holes.push(path(hole, T.Path));
  // The bevel is taken out of the outline, so the board keeps its drawn size.
  const b = Math.min(bevel, depth * 0.3);
  const geo = new T.ExtrudeGeometry(shape, { depth: depth - 2 * b, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 2, curveSegments: 12 });
  geo.translate(0, 0, z - depth / 2 + b);
  K.applyBoxProjectedUVs(geo, 1);
  return solidMesh(K, parent, material, geo);
}

/** Closed outline sampled from a Catmull-Rom loop through `points` in a plane. */
export function outline(points, samples = 48) {
  return curve(points.map(([x, y]) => [x, y, 0]), samples, true).map(([x, y]) => [x, y]);
}

/** Outline of the left half given bottom to top, mirrored about x = 0. */
export const mirrored = (half) => [...half, ...half.slice().reverse().map(([x, y]) => [-x, y])];
