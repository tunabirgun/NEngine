/**
 * Building parts of hair: closed volumes on the skull with colour in their vertices.
 *
 * Lengths are metres in the head frame, where the skull is the ellipsoid `HEAD`, +Z is the face and +Y is up.
 * Angles round the head run in degrees from 0 at the face to 180 at the nape, positive to +X. A direction `q` is a
 * unit vector on the unfolded skull; `onSkull(q, h)` is the point `h` metres above the skin there. Everything is
 * seeded, so equal options give equal geometry.
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi as PI, tau as TAU } from '../core/math.js';

const { sin, cos, min, max, abs, floor, sqrt, atan2, acos } = Math;

/** Half axes of the plain skull of `createFigure()`, metres before the figure's scale. */
export const HEAD = Object.freeze([0.1, 0.136, 0.11]);
export const RAD = PI / 180;

export const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
export const smooth = (a, b, v) => {
  const u = clamp((v - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};
/** Repeatable number from 0 to 1 for a list of keys. */
export function hash(...keys) {
  let h = 2166136261;
  for (const v of keys) {
    h ^= floor(v * 8191) + 0x9e37;
    h = Math.imul(h ^ (h >>> 15), 16777619);
    h ^= h >>> 13;
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}
/** Smooth curve through `[x, y]` pairs. */
export const curve = (points) => (x) => {
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i][0]) return lerp(points[i - 1][1], points[i][1], smooth(points[i - 1][0], points[i][0], x));
  }
  return points.at(-1)[1];
};

/** Direction at `phi` degrees round the head and height `y` from -1 to 1. */
export function unit(phi, y) {
  const r = sqrt(max(0, 1 - y * y));
  return V(r * sin(phi * RAD), y, r * cos(phi * RAD));
}
export const angleOf = (q) => atan2(q.x, q.z) / RAD;
export const polar = (q) => acos(clamp(q.y, -1, 1));
/** Outward normal of the skull at a direction. */
export const normalAt = (q) => V(q.x / HEAD[0], q.y / HEAD[1], q.z / HEAD[2]).normalize();
export const onSkull = (q, h = 0) => V(q.x * HEAD[0], q.y * HEAD[1], q.z * HEAD[2]).addScaledVector(normalAt(q), h);
/** Direction `t` radians from the crown at `phi` degrees. */
export const fromCrown = (t, phi) => V(sin(t) * sin(phi * RAD), cos(t), sin(t) * cos(phi * RAD));
/** Place on the unfolded square, seen from the crown, for textures. */
export const onSquare = (t, phi) => [0.5 + 0.215 * t * sin(phi * RAD), 0.5 + 0.215 * t * cos(phi * RAD)];

// ── Meshes ──────────────────────────────────────────────────────────────────

/** Collects closed parts with vertex colours into one mesh. */
export function createPartBuilder() {
  const positions = [];
  const normals = [];
  const colors = [];
  const uvs = [];
  const index = [];
  const bundles = [];

  /**
   * Adds one part. `twins` are pairs of points on both sides of a seam; they share their shading. `bundle(i)` numbers the
   * points that give way together when hair or cloth comes to lie on the back.
   */
  function part(points, tints, faces, places = null, twins = null, bundle = null) {
    const base = positions.length / 3;
    const n = points.map(() => V());
    const [e1, e2] = [V(), V()];
    for (const [a, b, c] of faces) {
      e1.subVectors(points[b], points[a]);
      e2.subVectors(points[c], points[a]);
      e1.cross(e2);
      if (e1.lengthSq() < 1e-18) continue;
      n[a].add(e1);
      n[b].add(e1);
      n[c].add(e1);
      index.push(base + a, base + b, base + c);
    }
    if (twins) {
      for (const [a, b] of twins) {
        n[a].add(n[b]);
        n[b].copy(n[a]);
      }
    }
    points.forEach((p, i) => {
      n[i].normalize();
      positions.push(p.x, p.y, p.z);
      normals.push(n[i].x, n[i].y, n[i].z);
      colors.push(...tints[i]);
      uvs.push(places?.[i]?.[0] ?? 0, places?.[i]?.[1] ?? 0);
      bundles.push(bundle ? bundle(i) : 0);
    });
  }

  /** Lays every point on the square seen from the crown, for a texture that runs over the whole head. */
  function unfold() {
    for (let i = 0; i < positions.length / 3; i++) {
      const q = V(positions[3 * i] / HEAD[0], positions[3 * i + 1] / HEAD[1], positions[3 * i + 2] / HEAD[2]).normalize();
      [uvs[2 * i], uvs[2 * i + 1]] = onSquare(polar(q), angleOf(q));
    }
  }

  function mesh(K, parent, material, name) {
    if (!index.length) return null;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    geometry.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    const m = K.solid(K.mesh(parent, geometry, material));
    m.name = name;
    m.userData.nxNoBake = true;
    m.castShadow = m.receiveShadow = true;
    return m;
  }

  return { part, unfold, mesh, bundles, get triangles() { return index.length / 3; } };
}

/** `n` rings of `m` points from a start to an end, closed by a fan at both, or with `round` joined to a ring. `at(i, j)` gives `{ p, c, uv }`. */
export function tube(b, m, n, at, { flip = false, round = false, bundle = 0 } = {}) {
  const points = [];
  const tints = [];
  const places = [];
  const faces = [];
  for (let j = 0; j < n + (round ? 0 : 1); j++) {
    for (let i = 0; i < m; i++) {
      const r = at(i, j);
      points.push(r.p);
      tints.push(r.c);
      places.push(r.uv);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < m; i++) {
      const k = (i + 1) % m;
      const next = ((j + 1) % (round ? n : n + 1)) * m;
      const [a, d, e, g] = [j * m + i, next + i, j * m + k, next + k];
      if (flip) faces.push([a, e, d], [d, e, g]);
      else faces.push([a, d, e], [d, g, e]);
    }
  }
  for (const [row, end] of round ? [] : [[0, false], [n, true]]) {
    const middle = V();
    const w = points.length;
    for (let i = 0; i < m; i++) middle.addScaledVector(points[row * m + i], 1 / m);
    points.push(middle);
    tints.push(tints[row * m]);
    places.push(places[row * m]);
    for (let i = 0; i < m; i++) {
      const a = row * m + i;
      const d = row * m + ((i + 1) % m);
      faces.push(end !== flip ? [w, d, a] : [w, a, d]);
    }
  }
  b.part(points, tints, faces, places, null, () => bundle);
}

/** One tapering lock along `path`, flat on the head: `out(p)` points away from it. */
export function lock(b, path, { width, thick, tint, out = (p) => V(p.x, p.y * 0.55, p.z), sides = 7, steps = 9, taper = [0.35, 0.12], belly = 0.45, bundle = 0 }) {
  const line = new T.CatmullRomCurve3(path, false, 'centripetal');
  const [N, S] = [V(), V()];
  tube(b, sides, steps, (i, j) => {
    const u = j / steps;
    const p = line.getPoint(u);
    const t = line.getTangent(u);
    N.copy(out(p));
    N.addScaledVector(t, -N.dot(t)).normalize();
    S.crossVectors(t, N);
    const size = min(1, lerp(taper[0], 1, smooth(0, 0.3, u))) * lerp(1, taper[1], smooth(belly, 1, u) ** 1.4);
    const a = (TAU * i) / sides;
    const h = sin(a);
    p.addScaledVector(S, cos(a) * width * size * 0.5).addScaledVector(N, (h > 0 ? h : h * 0.6) * thick * sqrt(size) * 0.5);
    return { p, c: tint(u, h), uv: [cos(a) * width * 2.2 + 0.3, u * 0.5] };
  }, { bundle });
}

/** Folded cloth closed at every edge. `at(u, v)` gives the outer point `p` and its direction `out`. */
export function cloth(b, m, n, at, { thick = 0.0035, tint }) {
  const points = [];
  const tints = [];
  const places = [];
  const faces = [];
  const W = m + 1;
  const S = (n + 1) * W;
  const id = (side, i, j) => side * S + j * W + i;
  for (const side of [0, 1]) {
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= m; i++) {
        const r = at(i / m, j / n);
        points.push(side ? r.p.clone().addScaledVector(r.out, -thick) : r.p);
        tints.push(tint(i / m, j / n, r));
        places.push(r.uv ?? [i / m, j / n]);
      }
    }
  }
  const quad = (a, d, e, g) => faces.push([a, d, e], [d, g, e]);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < m; i++) {
      quad(id(0, i, j), id(0, i, j + 1), id(0, i + 1, j), id(0, i + 1, j + 1));
      quad(id(1, i + 1, j), id(1, i + 1, j + 1), id(1, i, j), id(1, i, j + 1));
    }
  }
  for (let i = 0; i < m; i++) {
    quad(id(0, i, n), id(1, i, n), id(0, i + 1, n), id(1, i + 1, n));
    quad(id(1, i, 0), id(0, i, 0), id(1, i + 1, 0), id(0, i + 1, 0));
  }
  // Cloth that meets itself round the head needs no side walls, and shows no seam when both edges share their shading
  const twins = [];
  for (const side of [0, 1]) {
    for (let j = 0; j <= n; j++) {
      if (points[id(side, 0, j)].distanceTo(points[id(side, m, j)]) < 1e-6) twins.push([id(side, 0, j), id(side, m, j)]);
    }
  }
  const round = twins.length === 2 * (n + 1);
  for (let j = 0; j < n && !round; j++) {
    quad(id(1, 0, j), id(1, 0, j + 1), id(0, 0, j), id(0, 0, j + 1));
    quad(id(0, m, j), id(0, m, j + 1), id(1, m, j), id(1, m, j + 1));
  }
  // Both walls of a column of cloth give way together, and so do both sides of a seam
  b.part(points, tints, faces, places, twins, (k) => (round ? (k % W) % m : k % W));
}

// ── The way the hair is combed ──────────────────────────────────────────────
// A flow answers for a direction: `relief` from 0 between two locks to 1 on top of one, the lock's number `id`,
// and `along`, how far it is from the root.

/** Overlapping locks that run away from `pole`. */
export function strands({ pole, twist = 0, locks = 20, length = 0.55, wave = 0, seed = 1, tip = 0.5 }) {
  const P = pole.clone().normalize();
  const X = abs(P.y) > 0.9 ? V(0, 0, 1) : V(0, 1, 0);
  const A = X.addScaledVector(P, -X.dot(P)).normalize();
  const B = V().crossVectors(P, A);
  return (q) => {
    const far = acos(clamp(q.dot(P), -1, 1));
    let a = (atan2(q.dot(B), q.dot(A)) / TAU + 1 + twist * far + wave * sin(far * 9 + 2.2 * sin(3 * far))) * locks;
    a = ((a % locks) + locks) % locks;
    let i = floor(a);
    if (a < i + 0.5 * (hash(i, seed) - 0.5)) i = (i - 1 + locks) % locks;
    const next = (i + 1) % locks;
    const lo = i + 0.5 * (hash(i, seed) - 0.5);
    const hi = i + 1 + 0.5 * (hash(next, seed) - 0.5);
    const c = clamp((2 * ((a < lo ? a + locks : a) - lo)) / (hi - lo) - 1, -1, 1);
    const s = far / length + hash(i, seed, 11) + tip * c * c;
    const k = floor(s);
    const f = s - k;
    const relief = sqrt(max(0, 1 - 0.86 * c * c)) * (0.42 + 0.58 * smooth(0, 0.55, f)) * (1 - smooth(0.90, 1, f) * 0.55);
    return { relief, id: i * 31 + k, along: far / 2.2 };
  };
}

/** Curls: rounded lumps, each with a small dimple where the curl closes. */
export function curls({ size = 0.24, seed = 1 }) {
  const n = Math.round(12.6 / (size * size));
  const middles = Array.from({ length: n }, (_, i) => {
    const a = i * 2.39996 + 0.9 * (hash(i, seed) - 0.5);
    return unit(a / RAD, clamp(1 - (2 * (i + 0.5)) / n + 0.5 * size * (hash(i, seed, 2) - 0.5), -1, 1));
  });
  return (q) => {
    let nearest = 9;
    let id = 0;
    for (let i = 0; i < n; i++) {
      const e = q.distanceToSquared(middles[i]);
      if (e < nearest) {
        nearest = e;
        id = i;
      }
    }
    const r = sqrt(nearest) / (size * (0.62 + 0.16 * hash(id, seed, 4)));
    return { relief: sqrt(max(0, 1 - r * r)) * (1 - 0.30 * smooth(0.42, 0.05, r)), id, along: 0.4 + 0.5 * hash(id, seed, 6) };
  };
}

// ── Scalp ───────────────────────────────────────────────────────────────────

/** Thickness by region, blended without a step; `low` is the share left at the lower edge. */
export const layout = ({ top, front = top, side, back = side, low = 0.5 }) => (q) => {
  const phi = abs(angleOf(q));
  const rim = lerp(low, 1, smooth(-0.45, 0.25, q.y));
  return lerp(lerp(side, back, smooth(95, 150, phi)) * rim, lerp(top, front, smooth(0, 0.6, q.z)), smooth(0.25, 0.80, q.y));
};

/**
 * Hair over the scalp. `line(phi)` is its lower edge and `inner(phi)` an upper edge where the crown is bare, both as
 * heights from -1 to 1. `thick(q)` is the depth, `soft` the distance over which it rises from the skin, `relief` the
 * depth of the locks. `sheer` lets the skin show where the hair is thin; `density` below 1 thins it out between the
 * locks, most of all on top. `limit(p, q)` keeps points out of a cap.
 */
export function scalp(b, {
  line, inner = null, thick, soft = 0.012, softTop = soft, relief = 0.004, flow, tint, crown = unit(180, 0.90), cols = 64, rows = 17,
  topJag = 0.10, jag = 0, limit = null, seed = 1, sink = 0.004, sheer = 0, skin = null, density = 1, drawnBack = false,
}) {
  const P = crown.clone().normalize();
  const X = V(0, 0, 1).addScaledVector(P, -P.z).normalize();
  const Y = V().crossVectors(P, X);
  const at = (u, a) => V().addScaledVector(P, cos(a)).addScaledVector(X, sin(a) * cos(u)).addScaledVector(Y, sin(a) * sin(u));
  const inside = (q) => q.y > line(angleOf(q));
  const bare = (q) => inner && q.y > inner(angleOf(q));
  const crossing = (u, test, from) => {
    let hi = from;
    while (hi < 3 && test(at(u, hi))) hi += 0.03;
    let lo = hi - 0.03;
    for (let k = 0; k < 12; k++) {
      const m = (lo + hi) / 2;
      if (test(at(u, m))) lo = m;
      else hi = m;
    }
    return max(0, hi);
  };
  // Columns are spread evenly along the hairline
  const fine = Array.from({ length: 361 }, (_, i) => {
    const u = (TAU * i) / 360;
    const a0 = inner ? crossing(u, bare, 0) : 0;
    return { u, a0, a1: crossing(u, inside, a0 + 0.03) };
  });
  const run = [0];
  for (let i = 1; i <= 360; i++) {
    run.push(run[i - 1] + min(0.12, at(fine[i].u, fine[i].a1).distanceTo(at(fine[i - 1].u, fine[i - 1].a1))) + 0.004);
  }
  const ends = Array.from({ length: cols }, (_, i) => {
    const w = (run[360] * i) / cols;
    let k = 1;
    while (run[k] < w) k++;
    const f = (w - run[k - 1]) / (run[k] - run[k - 1]);
    const g = (key) => lerp(fine[k - 1][key], fine[k][key], f);
    return { u: g('u'), a0: g('a0') + (inner ? topJag * (hash(i >> 1, seed, 22) - 0.5) : 0), a1: g('a1') + jag * (hash(i, seed, 21) - 0.5) };
  });
  const rise = (x, r) => {
    const v = clamp(x / r, 0, 1);
    return sqrt(max(0, 1 - (1 - v) ** 2));
  };
  const R = 0.115;
  const full = density === 1 ? 1 : density ** 0.6;
  tube(b, cols, rows, (i, j) => {
    const e = ends[i];
    const w = clamp(j / (rows - 1), 0, 1);
    const a = lerp(inner ? e.a0 : 0.02, e.a1, 1 - (1 - w) ** 1.25);
    const q = at(e.u, a);
    const s = flow(q);
    const d = (e.a1 - a) * R;
    const d0 = inner ? (a - e.a0) * R : 9;
    const g = min(rise(d, soft), softTop > 0.02 ? smooth(0, softTop, d0) : rise(d0, softTop));
    const deep = thick(q) * full;
    let h = deep < 0 ? -sink : (deep + relief * full * (s.relief - 0.5) * 2) * g;
    if (j === rows || (inner && j === 0)) h = -sink;
    else if (j === rows - 1) h = min(h, 0.0006);
    let p = onSkull(q, h);
    if (limit) {
      while (h > -sink && limit(p, q)) {
        h -= 0.0015;
        p = onSkull(q, h);
      }
    }
    let c = tint(s.id, {
      along: drawnBack ? clamp(d / 0.115, 0, 1) * 0.5 : s.along,
      relief: s.relief * lerp(0.6, 1, g),
      temple: smooth(120, 70, abs(angleOf(q))) * smooth(0.75, 0.2, q.y),
    });
    let see = sheer ? sheer * smooth(0.0085, 0.0004, deep * g) : 0;
    if (density < 1) see = max(see, min(0.95, 1.7 * (1 - density)) * (1 - 0.75 * s.relief) * lerp(0.35, 1, smooth(0.2, 0.8, q.y)));
    if (see && skin) c = c.map((v, k) => lerp(v, skin[k], see));
    return { p, c };
  });
}

/** Coiled hair: an ellipsoid wound with locks, for buns, knots and hair ties. */
export function coil(b, { at, size, axis = V(0, 0, -1), turns = 1.1, locks = 7, tint, seed = 1, relief = 0.16, cols = 22, rows = 12 }) {
  const flow = strands({ pole: V(0, 1, 0), twist: turns / PI, locks, length: 9, seed });
  const spin = new T.Quaternion().setFromUnitVectors(V(0, 1, 0), axis.clone().normalize());
  tube(b, cols, rows, (i, j) => {
    const t = lerp(0.03, PI - 0.03, j / rows);
    const u = (TAU * i) / cols;
    const q = V(sin(t) * cos(u), cos(t), sin(t) * sin(u));
    const s = flow(q);
    const r = 1 + relief * (s.relief - 0.6);
    return { p: V(q.x * size[0] * r, q.y * size[2] * r, q.z * size[1] * r).applyQuaternion(spin).add(at), c: tint(200 + s.id, { along: 0.6, relief: s.relief }) };
  }, { flip: true });
}
