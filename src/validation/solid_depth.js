/**
 * NEngine Closed-Surface Depth Kernel (Pure CPU, Zero Per-Frame Allocation)
 *
 * Measures whether a world-space point lies inside a drawn triangle mesh and, if so, how deep it
 * sits below the nearest real face (along with the shortest exit point on that face).
 *
 *   - Equal vertex positions are welded once on build; open rims are closed with centroid fans
 *     whose cap triangles count for inside/outside parity but never as the way out.
 *   - Inside/outside is counted along rays (`wallsLeft - wallsEntered >= 1`), requiring three
 *     clean non-grazing rays to agree. Any ray that hits an edge, a vertex, or a face at a
 *     grazing angle (`|n . d| < 0.015`, ~0.86 deg) is skipped in favour of the next ray in a
 *     9-direction pool, with exact generalized solid-angle winding as a last-resort fallback.
 *     This prevents false alarms on pressed cloth surfaces 0.4 mm apart and on folded garments.
 *   - A median-split BVH is built once per solid and refitted in place when vertices or world
 *     transforms change, with zero heap allocations per frame.
 */

const WELD_GRID = 2e6; // 0.5 micrometre weld grid for coincident corners
const GRAZE_COS = 0.015; // ~0.86 deg: reject grazing hits on nearly parallel pressed surfaces
const EDGE_EPS = 1e-6; // barycentric margin for ambiguous edge/vertex crossings
const T_EPS = 1e-7; // metres: hit right on the query point
const AREA2_MIN = 1e-14; // skip zero-area sliver triangles (e.g. clamped cloth creases)
const REQUIRED_CLEAN_RAYS = 3;

// Nine deterministic unit rays distributed across all octants (no three coplanar).
const RAYS = Object.freeze(
  [
    [0.5377, 0.7071, 0.4594],
    [-0.6312, 0.2217, 0.7433],
    [0.1931, -0.8117, 0.5512],
    [-0.4183, -0.5872, -0.6929],
    [0.7891, -0.3418, -0.5103],
    [-0.2741, 0.8623, -0.4258],
    [0.8924, 0.1637, -0.4205],
    [-0.7453, -0.5189, 0.4186],
    [0.1429, 0.4712, -0.8704],
  ].map((d) => {
    const l = Math.hypot(d[0], d[1], d[2]);
    return Float64Array.of(d[0] / l, d[1] / l, d[2] / l);
  }),
);

// Module-scoped scratch buffers (pure CPU, single-threaded JS, zero GC in hot loops).
const _stack = new Int32Array(256);
const _closest = new Float64Array(3);
const _hit = { d2: Infinity, t: -1, x: 0, y: 0, z: 0 };
const _instMat = new Float64Array(16);
const _combMat = new Float64Array(16);

function mulMat4(a, b, out) {
  const a00 = a[0], a01 = a[4], a02 = a[8], a03 = a[12];
  const a10 = a[1], a11 = a[5], a12 = a[9], a13 = a[13];
  const a20 = a[2], a21 = a[6], a22 = a[10], a23 = a[14];
  const a30 = a[3], a31 = a[7], a32 = a[11], a33 = a[15];
  const b00 = b[0], b01 = b[4], b02 = b[8], b03 = b[12];
  const b10 = b[1], b11 = b[5], b12 = b[9], b13 = b[13];
  const b20 = b[2], b21 = b[6], b22 = b[10], b23 = b[14];
  const b30 = b[3], b31 = b[7], b32 = b[11], b33 = b[15];
  out[0] = a00 * b00 + a01 * b10 + a02 * b20 + a03 * b30;
  out[1] = a10 * b00 + a11 * b10 + a12 * b20 + a13 * b30;
  out[2] = a20 * b00 + a21 * b10 + a22 * b20 + a23 * b30;
  out[3] = a30 * b00 + a31 * b10 + a32 * b20 + a33 * b30;
  out[4] = a00 * b01 + a01 * b11 + a02 * b21 + a03 * b31;
  out[5] = a10 * b01 + a11 * b11 + a12 * b21 + a13 * b31;
  out[6] = a20 * b01 + a21 * b11 + a22 * b21 + a23 * b31;
  out[7] = a30 * b01 + a31 * b11 + a32 * b21 + a33 * b31;
  out[8] = a00 * b02 + a01 * b12 + a02 * b22 + a03 * b32;
  out[9] = a10 * b02 + a11 * b12 + a12 * b22 + a13 * b32;
  out[10] = a20 * b02 + a21 * b12 + a22 * b22 + a23 * b32;
  out[11] = a30 * b02 + a31 * b12 + a32 * b22 + a33 * b32;
  out[12] = a00 * b03 + a01 * b13 + a02 * b23 + a03 * b33;
  out[13] = a10 * b03 + a11 * b13 + a12 * b23 + a13 * b33;
  out[14] = a20 * b03 + a21 * b13 + a22 * b23 + a23 * b33;
  out[15] = a30 * b03 + a31 * b13 + a32 * b23 + a33 * b33;
  return out;
}

/** Reads triangle vertex indices from a BufferGeometry (indexed or non-indexed). */
export function geometryIndex(geometry) {
  if (geometry.index) return Array.from(geometry.index.array);
  const count = geometry.attributes.position.count;
  const out = new Array(count);
  for (let i = 0; i < count; i++) out[i] = i;
  return out;
}

/**
 * Extracts only the outer wall of a double-walled one-piece garment mesh.
 * In `clothing.js`, outer-wall corners occupy `[0, count / 2)` and inner-wall corners `[count / 2, count)`.
 */
export function outerWallIndex(geometry) {
  const half = geometry.attributes.position.count / 2;
  const raw = geometry.index?.array;
  const n = raw ? raw.length : geometry.attributes.position.count;
  const out = [];
  for (let t = 0; t < n; t += 3) {
    const a = raw ? raw[t] : t;
    const b = raw ? raw[t + 1] : t + 1;
    const c = raw ? raw[t + 2] : t + 2;
    if (a < half && b < half && c < half) out.push(a, b, c);
  }
  return out;
}

const EDGE_STRIDE = 2097152; // 2^21: packs two vertex IDs into an exact IEEE-754 integer (< 2^53)

function posKey(arr, stride, i) {
  const k = i * stride;
  return `${Math.round(arr[k] * WELD_GRID)},${Math.round(arr[k + 1] * WELD_GRID)},${Math.round(arr[k + 2] * WELD_GRID)}`;
}

/** Welds only the vertex indices referenced in `index`, returning `{ weldOf, srcList }`. */
function weldReferenced(pos, index) {
  const n0 = pos.count;
  const arr = pos.array;
  const stride = pos.itemSize;
  const weldOf = new Int32Array(n0).fill(-1);
  const keyMap = new Map();
  const srcList = [];
  for (let i = 0; i < index.length; i++) {
    const v = index[i];
    if (v >= n0 || weldOf[v] >= 0) continue;
    const key = posKey(arr, stride, v);
    let id = keyMap.get(key);
    if (id === undefined) {
      id = srcList.length;
      keyMap.set(key, id);
      srcList.push(v);
    }
    weldOf[v] = id;
  }
  return { weldOf, srcList };
}

/**
 * Closes open boundary loops of a triangle index list with centroid fans.
 * Returns `{ index, extra, caps, openEdges }`, where each entry of `extra` is the ring of source
 * vertex indices whose mean forms that cap's centre, and the last `caps` triangles are cap faces.
 */
export function closeOpenRims(mesh, index, prewelded = null) {
  const pos = mesh.geometry.attributes.position;
  const { weldOf, srcList } = prewelded ?? weldReferenced(pos, index);
  const directed = new Map();
  for (let t = 0; t < index.length; t += 3) {
    const v0 = index[t], v1 = index[t + 1], v2 = index[t + 2];
    const w0 = weldOf[v0], w1 = weldOf[v1], w2 = weldOf[v2];
    if (w0 === w1 || w1 === w2 || w2 === w0) continue;
    const vs = [v0, v1, v2];
    const ws = [w0, w1, w2];
    for (let c = 0; c < 3; c++) {
      const a = ws[c], b = ws[(c + 1) % 3];
      const rev = b * EDGE_STRIDE + a;
      const revList = directed.get(rev);
      if (revList && revList.length) {
        revList.pop();
        if (!revList.length) directed.delete(rev);
      } else {
        const fwd = a * EDGE_STRIDE + b;
        let list = directed.get(fwd);
        if (!list) directed.set(fwd, (list = []));
        list.push([vs[c], vs[(c + 1) % 3], a, b]);
      }
    }
  }
  if (!directed.size) return { index: index.slice(), extra: [], caps: 0, openEdges: 0, weldOf, srcList };

  const outgoing = new Map();
  let openEdges = 0;
  for (const list of directed.values()) {
    for (let i = 0; i < list.length; i++) {
      const edge = list[i];
      openEdges++;
      let bucket = outgoing.get(edge[2]);
      if (!bucket) outgoing.set(edge[2], (bucket = []));
      bucket.push(edge);
    }
  }

  const out = index.slice();
  const extra = [];
  let caps = 0;
  while (outgoing.size) {
    const startKey = outgoing.keys().next().value;
    const loop = [];
    let cur = startKey;
    while (outgoing.has(cur)) {
      const bucket = outgoing.get(cur);
      const edge = bucket.pop();
      if (!bucket.length) outgoing.delete(cur);
      loop.push(edge);
      cur = edge[3];
      if (cur === startKey) break;
    }
    if (loop.length < 3) continue;
    const midIndex = pos.count + extra.length;
    extra.push(loop.map((e) => e[0]));
    for (let i = 0; i < loop.length; i++) {
      // Reverse boundary edge orientation so cap fan normals point outward.
      out.push(loop[i][1], loop[i][0], midIndex);
      caps++;
    }
  }
  return { index: out, extra, caps, openEdges, weldOf, srcList };
}

/** Closest point on triangle (a, b, c) to (x, y, z) (Ericson, Real-Time Collision Detection 5.1.5). */
function closestPointOnTri(p, a, b, c, x, y, z) {
  const ax = p[a], ay = p[a + 1], az = p[a + 2];
  const bx = p[b], by = p[b + 1], bz = p[b + 2];
  const cx = p[c], cy = p[c + 1], cz = p[c + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = x - ax, apy = y - ay, apz = z - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    _closest[0] = ax; _closest[1] = ay; _closest[2] = az;
    return;
  }
  const bpx = x - bx, bpy = y - by, bpz = z - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    _closest[0] = bx; _closest[1] = by; _closest[2] = bz;
    return;
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3 || 1);
    _closest[0] = ax + v * abx; _closest[1] = ay + v * aby; _closest[2] = az + v * abz;
    return;
  }
  const cpx = x - cx, cpy = y - cy, cpz = z - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    _closest[0] = cx; _closest[1] = cy; _closest[2] = cz;
    return;
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6 || 1);
    _closest[0] = ax + w * acx; _closest[1] = ay + w * acy; _closest[2] = az + w * acz;
    return;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6) || 1);
    _closest[0] = bx + w * (cx - bx); _closest[1] = by + w * (cy - by); _closest[2] = bz + w * (cz - bz);
    return;
  }
  const denom = 1 / (va + vb + vc || 1);
  const v = vb * denom;
  const w = vc * denom;
  _closest[0] = ax + abx * v + acx * w;
  _closest[1] = ay + aby * v + acy * w;
  _closest[2] = az + abz * v + acz * w;
}

function boxDistSq(bb, node, x, y, z) {
  const o = 6 * node;
  const dx = x < bb[o] ? bb[o] - x : x > bb[o + 3] ? x - bb[o + 3] : 0;
  const dy = y < bb[o + 1] ? bb[o + 1] - y : y > bb[o + 4] ? y - bb[o + 4] : 0;
  const dz = z < bb[o + 2] ? bb[o + 2] - z : z > bb[o + 5] ? z - bb[o + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Nearest non-cap triangle to `(x, y, z)`. Returns false early as soon as any real face lies
 * within `over` metres, because the true depth cannot then exceed `over`.
 */
function nearestRealFace(solid, x, y, z, over) {
  const { bb, na, nb, nr, order, tri, p, cap } = solid;
  const over2 = over > 0 ? over * over : 0;
  _hit.d2 = Infinity;
  _hit.t = -1;
  let top = 0;
  _stack[top++] = 0;
  while (top > 0) {
    const node = _stack[--top];
    if (boxDistSq(bb, node, x, y, z) >= _hit.d2) continue;
    const right = nr[node];
    if (right < 0) {
      for (let i = na[node], end = nb[node]; i < end; i++) {
        const t = order[i];
        if (cap[t]) continue;
        closestPointOnTri(p, 3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2], x, y, z);
        const dx = _closest[0] - x, dy = _closest[1] - y, dz = _closest[2] - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 <= over2) return false;
        if (d2 < _hit.d2) {
          _hit.d2 = d2;
          _hit.t = t;
          _hit.x = _closest[0];
          _hit.y = _closest[1];
          _hit.z = _closest[2];
        }
      }
      continue;
    }
    const left = node + 1;
    const dl = boxDistSq(bb, left, x, y, z);
    const dr = boxDistSq(bb, right, x, y, z);
    if (dl < dr) {
      if (dr < _hit.d2) _stack[top++] = right;
      if (dl < _hit.d2) _stack[top++] = left;
    } else {
      if (dl < _hit.d2) _stack[top++] = left;
      if (dr < _hit.d2) _stack[top++] = right;
    }
  }
  return _hit.t >= 0;
}

/**
 * Net signed crossings (`wallsLeft - wallsEntered`) along ray `dir` from `(x, y, z)`.
 * Returns `NaN` if the ray grazes a triangle (`|n . d| < GRAZE_COS`), passes within `EDGE_EPS`
 * of a triangle edge or vertex, or hits a face within `T_EPS` of the origin.
 */
function castWalls(solid, x, y, z, dir) {
  const { bb, na, nb, nr, order, tri, p, fn, fa } = solid;
  const dx = dir[0], dy = dir[1], dz = dir[2];
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  let top = 0;
  let net = 0;
  _stack[top++] = 0;
  while (top > 0) {
    const node = _stack[--top];
    const o = 6 * node;
    const x1 = (bb[o] - 1e-9 - x) * ix, x2 = (bb[o + 3] + 1e-9 - x) * ix;
    const y1 = (bb[o + 1] - 1e-9 - y) * iy, y2 = (bb[o + 4] + 1e-9 - y) * iy;
    const z1 = (bb[o + 2] - 1e-9 - z) * iz, z2 = (bb[o + 5] + 1e-9 - z) * iz;
    const lo = Math.max(Math.min(x1, x2), Math.min(y1, y2), Math.min(z1, z2), 0);
    const hi = Math.min(Math.max(x1, x2), Math.max(y1, y2), Math.max(z1, z2));
    if (lo > hi) continue;
    const right = nr[node];
    if (right >= 0) {
      _stack[top++] = right;
      _stack[top++] = node + 1;
      continue;
    }
    for (let i = na[node], end = nb[node]; i < end; i++) {
      const t = order[i];
      const area2 = fa[t];
      if (area2 < AREA2_MIN) continue;
      const a = 3 * tri[3 * t], b = 3 * tri[3 * t + 1], c = 3 * tri[3 * t + 2];
      const ax = p[a], ay = p[a + 1], az = p[a + 2];
      const e1x = p[b] - ax, e1y = p[b + 1] - ay, e1z = p[b + 2] - az;
      const e2x = p[c] - ax, e2y = p[c + 1] - ay, e2z = p[c + 2] - az;
      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      const cosTheta = -det / area2;
      if (Math.abs(det) < 1e-15) {
        const planeDist = Math.abs((x - ax) * fn[3 * t] + (y - ay) * fn[3 * t + 1] + (z - az) * fn[3 * t + 2]);
        if (planeDist < 1e-5) return NaN;
        continue;
      }
      const invDet = 1 / det;
      const tx = x - ax, ty = y - ay, tz = z - az;
      const u = (tx * px + ty * py + tz * pz) * invDet;
      if (u < -EDGE_EPS || u > 1 + EDGE_EPS) continue;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * invDet;
      if (v < -EDGE_EPS || u + v > 1 + EDGE_EPS) continue;
      const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
      if (dist < -T_EPS) continue;
      if (Math.abs(cosTheta) < GRAZE_COS || dist < T_EPS || u < EDGE_EPS || v < EDGE_EPS || u + v > 1 - EDGE_EPS) {
        return NaN;
      }
      net += cosTheta > 0 ? 1 : -1;
    }
  }
  return net * solid.sign;
}

/** Exact generalized solid-angle winding fallback (Van Oosterom & Strackee) when all rays graze. */
function exactWinding(solid, x, y, z) {
  let w = 0;
  const { p, tri, nt } = solid;
  for (let t = 0; t < nt; t++) {
    const ia = 3 * tri[3 * t], ib = 3 * tri[3 * t + 1], ic = 3 * tri[3 * t + 2];
    const ax = p[ia] - x, ay = p[ia + 1] - y, az = p[ia + 2] - z;
    const bx = p[ib] - x, by = p[ib + 1] - y, bz = p[ib + 2] - z;
    const cx = p[ic] - x, cy = p[ic + 1] - y, cz = p[ic + 2] - z;
    const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz), lc = Math.hypot(cx, cy, cz);
    if (la < 1e-12 || lb < 1e-12 || lc < 1e-12) continue;
    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const denom = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb;
    w += 2 * Math.atan2(det, denom);
  }
  return (w * solid.sign) / (4 * Math.PI);
}

/**
 * Depth of world-space point `(x, y, z)` inside `solid` in metres; returns `0` if outside or not
 * deeper than `over`. When inside and deeper than `over`, writes nearest real-face point into `out`
 * (if provided) as `{ x, y, z, t }`.
 */
export function depthAtXYZ(solid, x, y, z, over = 0, out = null) {
  if (!solid.nt) return 0;
  if (!solid.loaded) solid.load();
  const b = solid.box;
  if (x <= b[0] || y <= b[1] || z <= b[2] || x >= b[3] || y >= b[4] || z >= b[5]) return 0;
  if (solid.fit < 0) solid.refit();

  // Fast reject on the first clean non-grazing ray.
  let rayIndex = 0;
  let cleanCount = 0;
  while (rayIndex < RAYS.length) {
    const net = castWalls(solid, x, y, z, RAYS[rayIndex++]);
    if (Number.isNaN(net)) continue;
    cleanCount++;
    if (net < 1) return 0;
    break;
  }

  // Fallback if every single ray grazed (e.g. point right on a degenerate crease).
  if (cleanCount === 0) {
    if (exactWinding(solid, x, y, z) <= 0.5) return 0;
    if (!nearestRealFace(solid, x, y, z, over)) return 0;
    const d = Math.sqrt(_hit.d2);
    if (out) { out.x = _hit.x; out.y = _hit.y; out.z = _hit.z; out.t = _hit.t; }
    return d;
  }

  // Compute nearest real face (early-outs if depth <= over before paying for rays 2 and 3).
  if (!nearestRealFace(solid, x, y, z, over)) return 0;
  const d = Math.sqrt(_hit.d2);
  if (d <= over) return 0;

  // Confirm with a second and third clean ray.
  while (cleanCount < REQUIRED_CLEAN_RAYS && rayIndex < RAYS.length) {
    const net = castWalls(solid, x, y, z, RAYS[rayIndex++]);
    if (Number.isNaN(net)) continue;
    cleanCount++;
    if (net < 1) return 0;
  }
  if (cleanCount < REQUIRED_CLEAN_RAYS && exactWinding(solid, x, y, z) <= 0.5) return 0;

  if (out) {
    out.x = _hit.x;
    out.y = _hit.y;
    out.z = _hit.z;
    out.t = _hit.t;
  }
  return d;
}

/**
 * Creates a closed-surface solid backed by a Three.js mesh.
 *
 * @param {object} mesh - Three.js Mesh with a `position` BufferAttribute
 * @param {object} [options]
 * @param {number[]} [options.index] - Custom triangle vertex indices (defaults to full geometry or outer wall)
 * @param {boolean} [options.outerOnly=false] - Use only the outer wall (first half of corners) of double-walled cloth
 * @param {boolean} [options.closeRims=true] - Close open boundary loops with centroid cap fans
 * @param {number} [options.space=0.012] - Max spacing in metres between surface samples
 * @param {string|null} [options.tag=null] - Label for reporting
 * @param {boolean} [options.open=false] - Marker for thin/open sheets
 * @param {number} [options.maxSubdiv=160] - Cap on per-edge sample subdivisions
 */
export function createSolid(mesh, options = {}) {
  const {
    index: givenIndex = null,
    outerOnly = false,
    closeRims = true,
    space = 0.012,
    tag = null,
    open = false,
    maxSubdiv = 160,
    instanceIndex = -1,
  } = options;

  const pos = mesh.geometry.attributes.position;
  const n0 = pos.count;
  const baseIndex = givenIndex ?? (outerOnly ? outerWallIndex(mesh.geometry) : geometryIndex(mesh.geometry));
  const pre = weldReferenced(pos, baseIndex);
  const closed = closeRims
    ? closeOpenRims(mesh, baseIndex, pre)
    : { index: baseIndex, extra: [], caps: 0, openEdges: 0, weldOf: pre.weldOf, srcList: pre.srcList };
  const capFrom = closed.index.length / 3 - closed.caps;

  const { weldOf, srcList } = closed;
  const baseNv = srcList.length;
  for (let i = 0; i < closed.extra.length; i++) srcList.push(n0 + i);

  const triList = [];
  const capList = [];
  for (let t = 0; t < closed.index.length; t += 3) {
    const i0 = closed.index[t], i1 = closed.index[t + 1], i2 = closed.index[t + 2];
    const a = i0 < n0 ? weldOf[i0] : baseNv + (i0 - n0);
    const b = i1 < n0 ? weldOf[i1] : baseNv + (i1 - n0);
    const c = i2 < n0 ? weldOf[i2] : baseNv + (i2 - n0);
    if (a === b || b === c || c === a) continue;
    triList.push(a, b, c);
    capList.push(t / 3 >= capFrom ? 1 : 0);
  }

  const nv = srcList.length;
  const nt = capList.length;
  const src = Int32Array.from(srcList);
  const tri = Int32Array.from(triList);
  const cap = Uint8Array.from(capList);

  // Count remaining unclosed edges (only needed when `closeRims: false`, e.g. scene props).
  let rim = 0;
  if (!closeRims) {
    const edgeCount = new Map();
    for (let t = 0; t < nt; t++) {
      for (let k = 0; k < 3; k++) {
        const a = tri[3 * t + k];
        const b = tri[3 * t + ((k + 1) % 3)];
        const e = a < b ? a * EDGE_STRIDE + b : b * EDGE_STRIDE + a;
        edgeCount.set(e, (edgeCount.get(e) ?? 0) + 1);
      }
    }
    for (const count of edgeCount.values()) if (count === 1) rim++;
  }

  const p = new Float64Array(nv * 3);
  const box = new Float64Array(6);
  const fn = new Float64Array(nt * 3);
  const fa = new Float64Array(nt);
  const lastMatrix = new Float64Array(16).fill(NaN);
  let lastMorph = null;

  const solid = {
    mesh,
    tag,
    open,
    space,
    instanceIndex,
    n0,
    baseNv,
    nv,
    nt,
    rim,
    capCount: closed.caps,
    src,
    extra: closed.extra,
    tri,
    cap,
    p,
    box,
    fn,
    fa,
    loaded: false,
    still: false,
    hasNonFinite: false,
    sign: 1,
    stamp: NaN,
    version: -1,
    fit: -1,
    order: null,
    nn: 0,
    na: null,
    nb: null,
    nr: null,
    bb: null,
    sampleIdx: null,
    sampleBary: null,
    sampleCount: 0,
    sampleMaxDim: 0,
    pts: null,
    ptsDirty: true,
    fineIdx: null,
    fineBary: null,
    fineCount: 0,
    fineSpace: 0,
    finePts: null,
    finePtsDirty: true,

    /**
     * Loads current world-space vertex positions into `p` and updates `box`. Zero allocations.
     * Supports standard meshes, morph targets, and per-instance matrices on `InstancedMesh`.
     * When `prevP`/`prevBox` are provided, snapshots the old positions into them only if the solid
     * actually moved (avoiding redundant copies on static parts).
     */
    load(frame = NaN, prevP = null, prevBox = null) {
      if (!Number.isNaN(frame) && solid.stamp === frame && solid.loaded) return false;
      solid.stamp = frame;
      let e = mesh.matrixWorld.elements;
      if (instanceIndex >= 0 && mesh.isInstancedMesh && mesh.instanceMatrix) {
        const iArr = mesh.instanceMatrix.array;
        const off = instanceIndex * 16;
        for (let i = 0; i < 16; i++) _instMat[i] = iArr[off + i];
        e = mulMat4(e, _instMat, _combMat);
      }
      const attr = mesh.geometry.attributes.position;
      const ver = attr.version;
      const morphAttrs = mesh.geometry.morphAttributes?.position;
      const morphInf = morphAttrs?.length ? mesh.morphTargetInfluences : null;
      let same = solid.loaded && ver === solid.version && !solid.hasNonFinite;
      if (same) {
        for (let i = 0; i < 16; i++) {
          if (lastMatrix[i] !== e[i]) { same = false; break; }
        }
      }
      if (same && morphInf && morphInf.length) {
        if (!lastMorph || lastMorph.length !== morphInf.length) {
          same = false;
        } else {
          for (let i = 0; i < morphInf.length; i++) {
            if (lastMorph[i] !== morphInf[i]) { same = false; break; }
          }
        }
      }
      if (same) {
        solid.still = true;
        return false;
      }
      if (prevP && solid.loaded) {
        prevP.set(p);
        if (prevBox) prevBox.set(box);
      }
      solid.still = false;
      solid.loaded = true;
      solid.version = ver;
      for (let i = 0; i < 16; i++) lastMatrix[i] = e[i];
      if (morphInf && morphInf.length) {
        if (!lastMorph || lastMorph.length !== morphInf.length) lastMorph = new Float64Array(morphInf.length);
        for (let i = 0; i < morphInf.length; i++) lastMorph[i] = morphInf[i];
      }
      solid.fit = -1;
      solid.ptsDirty = true;
      solid.finePtsDirty = true;
      solid.hasNonFinite = false;

      const arr = attr.array;
      const stride = attr.itemSize;
      const e0 = e[0], e1 = e[1], e2 = e[2];
      const e4 = e[4], e5 = e[5], e6 = e[6];
      const e8 = e[8], e9 = e[9], e10 = e[10];
      const e12 = e[12], e13 = e[13], e14 = e[14];
      const det3 = e0 * (e5 * e10 - e6 * e9) - e4 * (e1 * e10 - e2 * e9) + e8 * (e1 * e6 - e2 * e5);
      solid.sign = det3 < 0 ? -1 : 1;
      if (!Number.isFinite(det3 + e12 + e13 + e14)) {
        solid.hasNonFinite = true;
        box[0] = box[1] = box[2] = box[3] = box[4] = box[5] = NaN;
        return true;
      }
      const hasMorph = Boolean(morphInf && morphInf.length && morphAttrs?.length);
      const morphRel = hasMorph ? Boolean(mesh.geometry.morphTargetsRelative) : false;
      let b0 = Infinity, b1 = Infinity, b2 = Infinity;
      let b3 = -Infinity, b4 = -Infinity, b5 = -Infinity;

      for (let i = 0; i < nv; i++) {
        const s = src[i];
        let x, y, z;
        if (s < n0) {
          const k = s * stride;
          x = arr[k]; y = arr[k + 1]; z = arr[k + 2];
          if (hasMorph) {
            const bx0 = x, by0 = y, bz0 = z;
            const nM = Math.min(morphInf.length, morphAttrs.length);
            for (let m = 0; m < nM; m++) {
              const w = morphInf[m];
              if (!w) continue;
              const ma = morphAttrs[m];
              const mk = s * ma.itemSize;
              const mx = ma.array[mk], my = ma.array[mk + 1], mz = ma.array[mk + 2];
              if (morphRel) { x += w * mx; y += w * my; z += w * mz; }
              else { x += w * (mx - bx0); y += w * (my - by0); z += w * (mz - bz0); }
            }
          }
        } else {
          const ring = closed.extra[s - n0];
          x = 0; y = 0; z = 0;
          for (let j = 0; j < ring.length; j++) {
            const rv = ring[j];
            const k = rv * stride;
            let rx = arr[k], ry = arr[k + 1], rz = arr[k + 2];
            if (hasMorph) {
              const bx0 = rx, by0 = ry, bz0 = rz;
              const nM = Math.min(morphInf.length, morphAttrs.length);
              for (let m = 0; m < nM; m++) {
                const w = morphInf[m];
                if (!w) continue;
                const ma = morphAttrs[m];
                const mk = rv * ma.itemSize;
                const mx = ma.array[mk], my = ma.array[mk + 1], mz = ma.array[mk + 2];
                if (morphRel) { rx += w * mx; ry += w * my; rz += w * mz; }
                else { rx += w * (mx - bx0); ry += w * (my - by0); rz += w * (mz - bz0); }
              }
            }
            x += rx; y += ry; z += rz;
          }
          const inv = 1 / ring.length;
          x *= inv; y *= inv; z *= inv;
        }
        const X = e0 * x + e4 * y + e8 * z + e12;
        const Y = e1 * x + e5 * y + e9 * z + e13;
        const Z = e2 * x + e6 * y + e10 * z + e14;
        if (!Number.isFinite(X) || !Number.isFinite(Y) || !Number.isFinite(Z)) {
          solid.hasNonFinite = true;
          box[0] = box[1] = box[2] = box[3] = box[4] = box[5] = NaN;
          return true;
        }
        const o = 3 * i;
        p[o] = X; p[o + 1] = Y; p[o + 2] = Z;
        if (X < b0) b0 = X; if (Y < b1) b1 = Y; if (Z < b2) b2 = Z;
        if (X > b3) b3 = X; if (Y > b4) b4 = Y; if (Z > b5) b5 = Z;
      }
      box[0] = b0; box[1] = b1; box[2] = b2;
      box[3] = b3; box[4] = b4; box[5] = b5;
      const maxDim = Math.max(b3 - b0, b4 - b1, b5 - b2);
      if (!solid.sampleIdx || maxDim > solid.sampleMaxDim * 1.5 + 0.005) {
        buildSamples(space, false);
        solid.sampleMaxDim = maxDim;
        solid.fineIdx = null;
      }
      return true;
    },

    /** Linearly interpolates `p` between two vertex snapshots (used for between-frame sweeps). */
    loadInterpolated(prevP, currP, u) {
      let b0 = Infinity, b1 = Infinity, b2 = Infinity;
      let b3 = -Infinity, b4 = -Infinity, b5 = -Infinity;
      for (let i = 0; i < p.length; i += 3) {
        const X = prevP[i] + u * (currP[i] - prevP[i]);
        const Y = prevP[i + 1] + u * (currP[i + 1] - prevP[i + 1]);
        const Z = prevP[i + 2] + u * (currP[i + 2] - prevP[i + 2]);
        p[i] = X; p[i + 1] = Y; p[i + 2] = Z;
        if (X < b0) b0 = X; if (Y < b1) b1 = Y; if (Z < b2) b2 = Z;
        if (X > b3) b3 = X; if (Y > b4) b4 = Y; if (Z > b5) b5 = Z;
      }
      box[0] = b0; box[1] = b1; box[2] = b2;
      box[3] = b3; box[4] = b4; box[5] = b5;
      lastMatrix[0] = NaN;
      solid.stamp = NaN;
      solid.loaded = true;
      solid.fit = -1;
      solid.ptsDirty = true;
      solid.finePtsDirty = true;
    },

    /** Restores `p` and `box` from saved snapshots after between-frame sweeps. */
    restorePositions(savedP, savedBox) {
      p.set(savedP);
      box.set(savedBox);
      solid.fit = -1;
      solid.ptsDirty = true;
      solid.finePtsDirty = true;
    },

    /** Surface sample points (vertices + barycentric subdivisions at spacing <= `space`), zero-GC. */
    points() {
      if (!solid.loaded) solid.load();
      if (!solid.ptsDirty) return solid.pts;
      solid.ptsDirty = false;
      evalSamples(solid.sampleIdx, solid.sampleBary, solid.pts, solid.sampleCount);
      return solid.pts;
    },

    /** Lazily-built finer surface samples (e.g. 6 mm hand refinement in `quick` stage). */
    pointsFine(fineSpace = 0.006) {
      if (!solid.loaded) solid.load();
      if (fineSpace >= space) return { pts: solid.points(), count: solid.sampleCount };
      if (!solid.fineIdx || solid.fineSpace !== fineSpace) {
        buildSamples(fineSpace, true);
        solid.fineSpace = fineSpace;
        solid.finePtsDirty = true;
      }
      if (solid.finePtsDirty) {
        solid.finePtsDirty = false;
        evalSamples(solid.fineIdx, solid.fineBary, solid.finePts, solid.fineCount);
      }
      return { pts: solid.finePts, count: solid.fineCount };
    },

    /** Refits face normals, doubled areas, and BVH node bounds in place. */
    refit() {
      if (solid.fit >= 0 || !nt) return;
      if (!solid.order) buildBVH();
      solid.fit = 1;
      const { bb, nn, na, nb, nr, order } = solid;
      for (let t = 0; t < nt; t++) {
        const a = 3 * tri[3 * t], b = 3 * tri[3 * t + 1], c = 3 * tri[3 * t + 2];
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
        const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        fa[t] = len;
        if (len > 0) {
          const inv = 1 / len;
          fn[3 * t] = nx * inv; fn[3 * t + 1] = ny * inv; fn[3 * t + 2] = nz * inv;
        } else {
          fn[3 * t] = 0; fn[3 * t + 1] = 0; fn[3 * t + 2] = 0;
        }
      }
      for (let n = nn - 1; n >= 0; n--) {
        const o = 6 * n;
        const right = nr[n];
        if (right < 0) {
          let a0 = Infinity, a1 = Infinity, a2 = Infinity;
          let b0 = -Infinity, b1 = -Infinity, b2 = -Infinity;
          for (let i = na[n], end = nb[n]; i < end; i++) {
            const t = 3 * order[i];
            for (let k = 0; k < 3; k++) {
              const v = 3 * tri[t + k];
              const vx = p[v], vy = p[v + 1], vz = p[v + 2];
              if (vx < a0) a0 = vx; if (vy < a1) a1 = vy; if (vz < a2) a2 = vz;
              if (vx > b0) b0 = vx; if (vy > b1) b1 = vy; if (vz > b2) b2 = vz;
            }
          }
          bb[o] = a0; bb[o + 1] = a1; bb[o + 2] = a2;
          bb[o + 3] = b0; bb[o + 4] = b1; bb[o + 5] = b2;
        } else {
          const l = 6 * (n + 1), r = 6 * right;
          bb[o] = bb[l] < bb[r] ? bb[l] : bb[r];
          bb[o + 1] = bb[l + 1] < bb[r + 1] ? bb[l + 1] : bb[r + 1];
          bb[o + 2] = bb[l + 2] < bb[r + 2] ? bb[l + 2] : bb[r + 2];
          bb[o + 3] = bb[l + 3] > bb[r + 3] ? bb[l + 3] : bb[r + 3];
          bb[o + 4] = bb[l + 4] > bb[r + 4] ? bb[l + 4] : bb[r + 4];
          bb[o + 5] = bb[l + 5] > bb[r + 5] ? bb[l + 5] : bb[r + 5];
        }
      }
    },

    /**
     * Depth in metres of `point` (`[x, y, z]` or `{ x, y, z }`) inside this solid; `0` outside.
     * If `out` is supplied, writes nearest real-face point `{ x, y, z, t }` into it.
     */
    depthAt(point, out = null, over = 0) {
      const x = Array.isArray(point) ? point[0] : point.x;
      const y = Array.isArray(point) ? point[1] : point.y;
      const z = Array.isArray(point) ? point[2] : point.z;
      return depthAtXYZ(solid, x, y, z, over, out);
    },
  };

  function evalSamples(idx, bary, pts, ns) {
    for (let i = 0; i < ns; i++) {
      const o = 3 * i;
      const a = 3 * idx[o], b = 3 * idx[o + 1], c = 3 * idx[o + 2];
      const u = bary[o], v = bary[o + 1], w = bary[o + 2];
      pts[o] = u * p[a] + v * p[b] + w * p[c];
      pts[o + 1] = u * p[a + 1] + v * p[b + 1] + w * p[c + 1];
      pts[o + 2] = u * p[a + 2] + v * p[b + 2] + w * p[c + 2];
    }
  }

  /**
   * Builds surface samples in barycentric form: every non-cap vertex + anisotropic edge/face
   * subdivisions at spacing <= `sp` along both legs of each triangle (avoids oversampling narrow strips).
   */
  function buildSamples(sp = space, isFine = false) {
    const idxList = [];
    const baryList = [];
    const seen = new Uint8Array(nv);
    const dist = (a, b) => Math.hypot(p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2]);
    for (let t = 0; t < nt; t++) {
      if (cap[t]) continue;
      let a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2];
      if (!seen[a]) { seen[a] = 1; idxList.push(a, a, a); baryList.push(1, 0, 0); }
      if (!seen[b]) { seen[b] = 1; idxList.push(b, b, b); baryList.push(1, 0, 0); }
      if (!seen[c]) { seen[c] = 1; idxList.push(c, c, c); baryList.push(1, 0, 0); }
      const lab = dist(a, b), lbc = dist(b, c), lca = dist(c, a);
      // Reorder so `bc` is the longest edge and `ab`, `ac` are the two legs meeting at `a`.
      if (lab >= lbc && lab >= lca) { const tmp = a; a = c; c = b; b = tmp; }
      else if (lca >= lbc && lca >= lab) { const tmp = a; a = b; b = c; c = tmp; }
      const lu = dist(a, b), lv = dist(a, c), lh = dist(b, c);
      const nu = Math.min(maxSubdiv, Math.max(1, Math.ceil(lu / sp)));
      const nv2 = Math.min(maxSubdiv, Math.max(1, Math.ceil(lv / sp)));
      if (nu >= 2 || nv2 >= 2) {
        for (let i = 0; i <= nu; i++) {
          const u = i / nu;
          const jMax = Math.floor((1 - u + 1e-9) * nv2);
          for (let j = 0; j <= jMax; j++) {
            const v = j / nv2;
            const w = 1 - u - v;
            if (w < -1e-9) continue;
            if ((i === 0 && j === 0) || (i === nu && j === 0) || (i === 0 && j === nv2)) continue;
            idxList.push(a, b, c);
            baryList.push(Math.max(0, w), u, v);
          }
        }
        // Ensure the hypotenuse `bc` also has samples at spacing <= `sp`.
        const nh = Math.min(maxSubdiv, Math.ceil(lh / sp));
        if (nh > Math.max(nu, nv2)) {
          for (let k = 1; k < nh; k++) {
            const u = k / nh;
            idxList.push(a, b, c);
            baryList.push(0, u, 1 - u);
          }
        }
      }
    }
    if (isFine) {
      solid.fineCount = idxList.length / 3;
      solid.fineIdx = Int32Array.from(idxList);
      solid.fineBary = Float64Array.from(baryList);
      solid.finePts = new Float64Array(solid.fineCount * 3);
      solid.finePtsDirty = true;
    } else {
      solid.sampleCount = idxList.length / 3;
      solid.sampleIdx = Int32Array.from(idxList);
      solid.sampleBary = Float64Array.from(baryList);
      solid.pts = new Float64Array(solid.sampleCount * 3);
      solid.ptsDirty = true;
    }
  }

  /** Builds a median-split BVH topology once; only node bounds are refitted on subsequent frames. */
  function buildBVH() {
    const cent = new Float64Array(nt * 3);
    for (let t = 0; t < nt; t++) {
      const a = 3 * tri[3 * t], b = 3 * tri[3 * t + 1], c = 3 * tri[3 * t + 2];
      cent[3 * t] = (p[a] + p[b] + p[c]) / 3;
      cent[3 * t + 1] = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
      cent[3 * t + 2] = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    }
    const order = Int32Array.from({ length: nt }, (_, i) => i);
    const nodes = [];
    const build = (a, b) => {
      const me = nodes.length;
      nodes.push([a, b, -1]);
      if (b - a <= 4) return me;
      let axis = 0;
      let bestSpan = -1;
      for (let k = 0; k < 3; k++) {
        let lo = Infinity, hi = -Infinity;
        for (let i = a; i < b; i++) {
          const v = cent[3 * order[i] + k];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (hi - lo > bestSpan) { bestSpan = hi - lo; axis = k; }
      }
      const slice = order.slice(a, b).sort((x, y) => cent[3 * x + axis] - cent[3 * y + axis]);
      order.set(slice, a);
      const mid = (a + b) >> 1;
      build(a, mid);
      nodes[me][2] = build(mid, b);
      return me;
    };
    if (nt > 0) build(0, nt);
    solid.order = order;
    solid.nn = nodes.length;
    solid.na = Int32Array.from(nodes, (n) => n[0]);
    solid.nb = Int32Array.from(nodes, (n) => n[1]);
    solid.nr = Int32Array.from(nodes, (n) => n[2]);
    solid.bb = new Float64Array(solid.nn * 6);
  }

  return solid;
}
