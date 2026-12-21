/**
 * NEngine Pure-CPU Geometry & Acceleration Kernel
 *
 * Zero-allocation scalar Ericson 15-axis OBB SAT, flat Int32Array 2D spatial
 * hash grid broadphase, local-space Float32Array AABB BVH, Akenine-Möller
 * triangle-vs-AABB and triangle-vs-triangle narrowphase, Möller-Trumbore
 * ray-triangle intersection, Andrew's monotone chain 2D convex hull,
 * closed-manifold verification, and 2D screen-space triangle rasterization.
 */

// ── 2D Convex Polygons (Andrew's Monotone Chain, XZ or Screen Space) ────────

export function convexHull2D(points) {
  const n = points.length
  if (n < 3) return points.map((p) => [p[0], p[1]])
  const pts = points.map((p) => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const lower = []
  const upper = []
  for (let i = 0; i < n; i++) {
    const p = pts[i]
    while (lower.length >= 2) {
      const o = lower[lower.length - 2]
      const a = lower[lower.length - 1]
      if ((a[0] - o[0]) * (p[1] - o[1]) - (a[1] - o[1]) * (p[0] - o[0]) <= 1e-12) lower.pop()
      else break
    }
    lower.push(p)
  }
  for (let i = n - 1; i >= 0; i--) {
    const p = pts[i]
    while (upper.length >= 2) {
      const o = upper[upper.length - 2]
      const a = upper[upper.length - 1]
      if ((a[0] - o[0]) * (p[1] - o[1]) - (a[1] - o[1]) * (p[0] - o[0]) <= 1e-12) upper.pop()
      else break
    }
    upper.push(p)
  }
  lower.pop()
  upper.pop()
  return lower.concat(upper)
}

export function polygonArea(poly) {
  let a = 0
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % n]
    a += p[0] * q[1] - q[0] * p[1]
  }
  return a * 0.5
}

export function polygonCentroid(poly) {
  let cx = 0
  let cy = 0
  let a = 0
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % n]
    const w = p[0] * q[1] - q[0] * p[1]
    cx += (p[0] + q[0]) * w
    cy += (p[1] + q[1]) * w
    a += w
  }
  if (Math.abs(a) < 1e-12) {
    const inv = 1 / (n || 1)
    let sx = 0
    let sy = 0
    for (let i = 0; i < n; i++) {
      sx += poly[i][0]
      sy += poly[i][1]
    }
    return [sx * inv, sy * inv]
  }
  const inv = 1 / (3 * a)
  return [cx * inv, cy * inv]
}

// Returns polygon with counter-clockwise winding (positive area).
export function ensureCCW(poly) {
  return polygonArea(poly) < 0 ? poly.slice().reverse() : poly
}

export function pointInConvex(pt, poly, eps = 0) {
  const n = poly.length
  const ccw = polygonArea(poly) >= 0 ? 1 : -1
  const px = pt[0]
  const py = pt[1]
  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    const side = ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) * ccw
    if (side < -eps) return false
  }
  return true
}

export function distPointSegment(p, a, b) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  const t = len2 > 1e-18 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

export function distPointPolygon(p, poly) {
  const n = poly.length
  if (n === 1) return Math.hypot(p[0] - poly[0][0], p[1] - poly[0][1])
  if (n >= 3 && pointInConvex(p, poly)) return 0
  let best = Infinity
  for (let i = 0; i < n; i++) {
    const d = distPointSegment(p, poly[i], poly[(i + 1) % n])
    if (d < best) best = d
  }
  return best
}

// Signed gap between two convex polygons: positive when separated, negative penetration depth when overlapping.
export function convexGap(A, B) {
  let maxSep = -Infinity
  for (let pass = 0; pass < 2; pass++) {
    const P = pass === 0 ? A : B
    const Q = pass === 0 ? B : A
    const pn = P.length
    const qn = Q.length
    const ccw = polygonArea(P) >= 0 ? 1 : -1
    for (let i = 0; i < pn; i++) {
      const a = P[i]
      const b = P[(i + 1) % pn]
      let nx = (b[1] - a[1]) * ccw
      let ny = -(b[0] - a[0]) * ccw
      const len = Math.hypot(nx, ny)
      if (len < 1e-12) continue
      nx /= len
      ny /= len
      let minQ = Infinity
      for (let j = 0; j < qn; j++) {
        const q = Q[j]
        const proj = (q[0] - a[0]) * nx + (q[1] - a[1]) * ny
        if (proj < minQ) minQ = proj
      }
      if (minQ > maxSep) maxSep = minQ
    }
  }
  if (maxSep <= 0) return maxSep
  let best = Infinity
  for (let i = 0; i < A.length; i++) {
    const d = distPointPolygon(A[i], B)
    if (d < best) best = d
  }
  for (let i = 0; i < B.length; i++) {
    const d = distPointPolygon(B[i], A)
    if (d < best) best = d
  }
  return best
}

// Inward signed distance from point p to directed edge a->b of a CCW polygon.
export function inwardDistance(p, a, b) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len = Math.hypot(dx, dy)
  return (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / (len || 1)
}

// ── 3D Oriented Bounding Boxes & Zero-Alloc Scalar Ericson 15-Axis SAT ──────

export const OBB_STRIDE = 15

/**
 * Packs a local AABB + column-major 4x4 world matrix into 15 float64 scalars:
 *   [cx, cy, cz, u0x, u0y, u0z, u1x, u1y, u1z, u2x, u2y, u2z, h0, h1, h2]
 * Zero heap allocations when `out` is supplied by caller.
 */
export function packOBB(minX, minY, minZ, maxX, maxY, maxZ, e, out, offset = 0) {
  const cx = (minX + maxX) * 0.5
  const cy = (minY + maxY) * 0.5
  const cz = (minZ + maxZ) * 0.5

  out[offset] = e[0] * cx + e[4] * cy + e[8] * cz + e[12]
  out[offset + 1] = e[1] * cx + e[5] * cy + e[9] * cz + e[13]
  out[offset + 2] = e[2] * cx + e[6] * cy + e[10] * cz + e[14]

  const a0x = e[0], a0y = e[1], a0z = e[2]
  const l0 = Math.sqrt(a0x * a0x + a0y * a0y + a0z * a0z) || 1
  const il0 = 1 / l0
  out[offset + 3] = a0x * il0
  out[offset + 4] = a0y * il0
  out[offset + 5] = a0z * il0

  const a1x = e[4], a1y = e[5], a1z = e[6]
  const l1 = Math.sqrt(a1x * a1x + a1y * a1y + a1z * a1z) || 1
  const il1 = 1 / l1
  out[offset + 6] = a1x * il1
  out[offset + 7] = a1y * il1
  out[offset + 8] = a1z * il1

  const a2x = e[8], a2y = e[9], a2z = e[10]
  const l2 = Math.sqrt(a2x * a2x + a2y * a2y + a2z * a2z) || 1
  const il2 = 1 / l2
  out[offset + 9] = a2x * il2
  out[offset + 10] = a2y * il2
  out[offset + 11] = a2z * il2

  out[offset + 12] = l0 * (maxX - minX) * 0.5
  out[offset + 13] = l1 * (maxY - minY) * 0.5
  out[offset + 14] = l2 * (maxZ - minZ) * 0.5
  return out
}

/**
 * Computes exact world-space AABB [minX, minY, minZ, maxX, maxY, maxZ] of a packed OBB
 * into `out` at `outOffset` in 9 multiplications with zero heap allocations.
 */
export function obbWorldAABB(obbBuf, obbOffset, out, outOffset = 0) {
  const cx = obbBuf[obbOffset], cy = obbBuf[obbOffset + 1], cz = obbBuf[obbOffset + 2]
  const u0x = obbBuf[obbOffset + 3], u0y = obbBuf[obbOffset + 4], u0z = obbBuf[obbOffset + 5]
  const u1x = obbBuf[obbOffset + 6], u1y = obbBuf[obbOffset + 7], u1z = obbBuf[obbOffset + 8]
  const u2x = obbBuf[obbOffset + 9], u2y = obbBuf[obbOffset + 10], u2z = obbBuf[obbOffset + 11]
  const h0 = obbBuf[obbOffset + 12], h1 = obbBuf[obbOffset + 13], h2 = obbBuf[obbOffset + 14]

  const ex = (u0x < 0 ? -u0x : u0x) * h0 + (u1x < 0 ? -u1x : u1x) * h1 + (u2x < 0 ? -u2x : u2x) * h2
  const ey = (u0y < 0 ? -u0y : u0y) * h0 + (u1y < 0 ? -u1y : u1y) * h1 + (u2y < 0 ? -u2y : u2y) * h2
  const ez = (u0z < 0 ? -u0z : u0z) * h0 + (u1z < 0 ? -u1z : u1z) * h1 + (u2z < 0 ? -u2z : u2z) * h2

  out[outOffset] = cx - ex
  out[outOffset + 1] = cy - ey
  out[outOffset + 2] = cz - ez
  out[outOffset + 3] = cx + ex
  out[outOffset + 4] = cy + ey
  out[outOffset + 5] = cz + ez
  return out
}

/**
 * Builds an OBB object from a local AABB and column-major world matrix.
 * Includes a pre-packed `flat` Float64Array(15) for zero-allocation `satOBBScalar`.
 */
export function obbFromBox(min, max, e) {
  const flat = packOBB(min[0], min[1], min[2], max[0], max[1], max[2], e, new Float64Array(OBB_STRIDE), 0)
  return {
    c: [flat[0], flat[1], flat[2]],
    u: [
      [flat[3], flat[4], flat[5]],
      [flat[6], flat[7], flat[8]],
      [flat[9], flat[10], flat[11]],
    ],
    h: [flat[12], flat[13], flat[14]],
    flat,
  }
}

export function obbCorners(b) {
  const out = new Array(8)
  const f = b.flat
  if (f) {
    const cx = f[0], cy = f[1], cz = f[2]
    const u0x = f[3] * f[12], u0y = f[4] * f[12], u0z = f[5] * f[12]
    const u1x = f[6] * f[13], u1y = f[7] * f[13], u1z = f[8] * f[13]
    const u2x = f[9] * f[14], u2y = f[10] * f[14], u2z = f[11] * f[14]
    for (let i = 0; i < 8; i++) {
      const s0 = (i & 1) ? 1 : -1
      const s1 = (i & 2) ? 1 : -1
      const s2 = (i & 4) ? 1 : -1
      out[i] = [
        cx + s0 * u0x + s1 * u1x + s2 * u2x,
        cy + s0 * u0y + s1 * u1y + s2 * u2y,
        cz + s0 * u0z + s1 * u1z + s2 * u2z,
      ]
    }
    return out
  }
  for (let i = 0; i < 8; i++) {
    const p = [b.c[0], b.c[1], b.c[2]]
    for (let k = 0; k < 3; k++) {
      const s = ((i >> k) & 1) ? 1 : -1
      p[0] += s * b.h[k] * b.u[k][0]
      p[1] += s * b.h[k] * b.u[k][1]
      p[2] += s * b.h[k] * b.u[k][2]
    }
    out[i] = p
  }
  return out
}

/**
 * Zero-allocation scalar Ericson 15-axis Separating Axis Theorem test on flat OBB buffers.
 *
 * Operates directly on packed Float64Array / ArrayLike slices of stride 15:
 *   [cx, cy, cz, u0x, u0y, u0z, u1x, u1y, u1z, u2x, u2y, u2z, h0, h1, h2]
 *
 * Returns exact Euclidean minimum penetration depth (> 0 when overlapping)
 * or negative separation gap (< 0) on the first separating axis found, matching
 * the normalized 15-axis SAT with zero heap allocations.
 */
export function satOBBScalar(a, oa, b, ob) {
  const dx = b[ob] - a[oa]
  const dy = b[ob + 1] - a[oa + 1]
  const dz = b[ob + 2] - a[oa + 2]

  const a0x = a[oa + 3], a0y = a[oa + 4], a0z = a[oa + 5]
  const a1x = a[oa + 6], a1y = a[oa + 7], a1z = a[oa + 8]
  const a2x = a[oa + 9], a2y = a[oa + 10], a2z = a[oa + 11]
  const ah0 = a[oa + 12], ah1 = a[oa + 13], ah2 = a[oa + 14]

  const b0x = b[ob + 3], b0y = b[ob + 4], b0z = b[ob + 5]
  const b1x = b[ob + 6], b1y = b[ob + 7], b1z = b[ob + 8]
  const b2x = b[ob + 9], b2y = b[ob + 10], b2z = b[ob + 11]
  const bh0 = b[ob + 12], bh1 = b[ob + 13], bh2 = b[ob + 14]

  // Translation expressed in A's local orthonormal frame
  const t0 = dx * a0x + dy * a0y + dz * a0z
  const t1 = dx * a1x + dy * a1y + dz * a1z
  const t2 = dx * a2x + dy * a2y + dz * a2z

  // Rotation matrix R = A^T * B and its elementwise absolute values
  const r00 = a0x * b0x + a0y * b0y + a0z * b0z, ar00 = r00 < 0 ? -r00 : r00
  const r01 = a0x * b1x + a0y * b1y + a0z * b1z, ar01 = r01 < 0 ? -r01 : r01
  const r02 = a0x * b2x + a0y * b2y + a0z * b2z, ar02 = r02 < 0 ? -r02 : r02

  const r10 = a1x * b0x + a1y * b0y + a1z * b0z, ar10 = r10 < 0 ? -r10 : r10
  const r11 = a1x * b1x + a1y * b1y + a1z * b1z, ar11 = r11 < 0 ? -r11 : r11
  const r12 = a1x * b2x + a1y * b2y + a1z * b2z, ar12 = r12 < 0 ? -r12 : r12

  const r20 = a2x * b0x + a2y * b0y + a2z * b0z, ar20 = r20 < 0 ? -r20 : r20
  const r21 = a2x * b1x + a2y * b1y + a2z * b1z, ar21 = r21 < 0 ? -r21 : r21
  const r22 = a2x * b2x + a2y * b2y + a2z * b2z, ar22 = r22 < 0 ? -r22 : r22

  let depth = Infinity
  let ov
  let dVal
  let lenSq

  // Axes 0..2: L = A0, A1, A2
  dVal = t0 < 0 ? -t0 : t0
  ov = ah0 + bh0 * ar00 + bh1 * ar01 + bh2 * ar02 - dVal
  if (ov < 0) return ov
  if (ov < depth) depth = ov

  dVal = t1 < 0 ? -t1 : t1
  ov = ah1 + bh0 * ar10 + bh1 * ar11 + bh2 * ar12 - dVal
  if (ov < 0) return ov
  if (ov < depth) depth = ov

  dVal = t2 < 0 ? -t2 : t2
  ov = ah2 + bh0 * ar20 + bh1 * ar21 + bh2 * ar22 - dVal
  if (ov < 0) return ov
  if (ov < depth) depth = ov

  // Axes 3..5: L = B0, B1, B2
  dVal = t0 * r00 + t1 * r10 + t2 * r20
  if (dVal < 0) dVal = -dVal
  ov = ah0 * ar00 + ah1 * ar10 + ah2 * ar20 + bh0 - dVal
  if (ov < 0) return ov
  if (ov < depth) depth = ov

  dVal = t0 * r01 + t1 * r11 + t2 * r21
  if (dVal < 0) dVal = -dVal
  ov = ah0 * ar01 + ah1 * ar11 + ah2 * ar21 + bh1 - dVal
  if (ov < 0) return ov
  if (ov < depth) depth = ov

  dVal = t0 * r02 + t1 * r12 + t2 * r22
  if (dVal < 0) dVal = -dVal
  ov = ah0 * ar02 + ah1 * ar12 + ah2 * ar22 + bh2 - dVal
  if (ov < 0) return ov
  if (ov < depth) depth = ov

  // Axes 6..8: L = A0 x B0, A0 x B1, A0 x B2
  lenSq = r10 * r10 + r20 * r20
  if (lenSq >= 1e-18) {
    dVal = t2 * r10 - t1 * r20
    if (dVal < 0) dVal = -dVal
    ov = (ah1 * ar20 + ah2 * ar10 + bh1 * ar02 + bh2 * ar01 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  lenSq = r11 * r11 + r21 * r21
  if (lenSq >= 1e-18) {
    dVal = t2 * r11 - t1 * r21
    if (dVal < 0) dVal = -dVal
    ov = (ah1 * ar21 + ah2 * ar11 + bh0 * ar02 + bh2 * ar00 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  lenSq = r12 * r12 + r22 * r22
  if (lenSq >= 1e-18) {
    dVal = t2 * r12 - t1 * r22
    if (dVal < 0) dVal = -dVal
    ov = (ah1 * ar22 + ah2 * ar12 + bh0 * ar01 + bh1 * ar00 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  // Axes 9..11: L = A1 x B0, A1 x B1, A1 x B2
  lenSq = r20 * r20 + r00 * r00
  if (lenSq >= 1e-18) {
    dVal = t0 * r20 - t2 * r00
    if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar20 + ah2 * ar00 + bh1 * ar12 + bh2 * ar11 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  lenSq = r21 * r21 + r01 * r01
  if (lenSq >= 1e-18) {
    dVal = t0 * r21 - t2 * r01
    if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar21 + ah2 * ar01 + bh0 * ar12 + bh2 * ar10 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  lenSq = r22 * r22 + r02 * r02
  if (lenSq >= 1e-18) {
    dVal = t0 * r22 - t2 * r02
    if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar22 + ah2 * ar02 + bh0 * ar11 + bh1 * ar10 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  // Axes 12..14: L = A2 x B0, A2 x B1, A2 x B2
  lenSq = r00 * r00 + r10 * r10
  if (lenSq >= 1e-18) {
    dVal = t1 * r00 - t0 * r10
    if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar10 + ah1 * ar00 + bh1 * ar22 + bh2 * ar21 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  lenSq = r01 * r01 + r11 * r11
  if (lenSq >= 1e-18) {
    dVal = t1 * r01 - t0 * r11
    if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar11 + ah1 * ar01 + bh0 * ar22 + bh2 * ar20 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  lenSq = r02 * r02 + r12 * r12
  if (lenSq >= 1e-18) {
    dVal = t1 * r02 - t0 * r12
    if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar12 + ah1 * ar02 + bh0 * ar21 + bh1 * ar20 - dVal) / Math.sqrt(lenSq)
    if (ov < 0) return ov
    if (ov < depth) depth = ov
  }

  return depth
}

const _satScratchA = new Float64Array(OBB_STRIDE)
const _satScratchB = new Float64Array(OBB_STRIDE)

function fillScratchOBB(obb, out) {
  out[0] = obb.c[0]; out[1] = obb.c[1]; out[2] = obb.c[2]
  out[3] = obb.u[0][0]; out[4] = obb.u[0][1]; out[5] = obb.u[0][2]
  out[6] = obb.u[1][0]; out[7] = obb.u[1][1]; out[8] = obb.u[1][2]
  out[9] = obb.u[2][0]; out[10] = obb.u[2][1]; out[11] = obb.u[2][2]
  out[12] = obb.h[0]; out[13] = obb.h[1]; out[14] = obb.h[2]
  return out
}

/**
 * Convenience wrapper for `{ c, u, h }` or `{ flat }` OBB objects.
 * Zero heap allocations in both fast (`flat`) and plain-object paths.
 */
export function satOBB(a, b) {
  const fa = a.flat || fillScratchOBB(a, _satScratchA)
  const fb = b.flat || fillScratchOBB(b, _satScratchB)
  return satOBBScalar(fa, 0, fb, 0)
}

// ── Flat Int32Array 2D Spatial Hash Grid Broadphase ─────────────────────────

function nextPow2(n) {
  let p = 1
  while (p < n) p <<= 1
  return p
}

/**
 * Zero-GC flat Int32Array uniform 2D spatial hash grid (XZ plane).
 *
 * Uses open-chaining linked lists backed by flat typed arrays and a monotonic
 * Uint32Array deduplication stamp so clear(), insert(), and query() perform
 * zero heap allocations in steady state.
 */
export class SpatialHash2D {
  constructor({
    cellSize = 0.5,
    buckets = 4096,
    initialEntries = 4096,
    initialItems = 1024,
    maxCellsPerItem = 256,
  } = {}) {
    const bCount = nextPow2(Math.max(16, Math.floor(buckets)))
    this._cellSize = Math.max(1e-4, Number(cellSize) || 0.5)
    this._invCell = 1 / this._cellSize
    this._buckets = bCount
    this._mask = bCount - 1
    this._maxCellsPerItem = Math.max(16, Math.floor(maxCellsPerItem))

    this._head = new Int32Array(bCount)
    this._head.fill(-1)

    const capE = Math.max(64, Math.floor(initialEntries))
    this._next = new Int32Array(capE)
    this._item = new Int32Array(capE)
    this._entryCount = 0

    this._stamp = new Uint32Array(Math.max(64, Math.floor(initialItems)))
    this._queryId = 1

    this._oversized = new Int32Array(64)
    this._oversizedCount = 0
  }

  get cellSize() {
    return this._cellSize
  }

  get entryCount() {
    return this._entryCount
  }

  clear(cellSize = null) {
    if (cellSize != null && Number.isFinite(cellSize) && cellSize > 1e-4) {
      this._cellSize = cellSize
      this._invCell = 1 / cellSize
    }
    this._head.fill(-1)
    this._entryCount = 0
    this._oversizedCount = 0
  }

  _ensureStamp(id) {
    if (id < this._stamp.length) return
    const grown = new Uint32Array(nextPow2(id + 1))
    grown.set(this._stamp)
    this._stamp = grown
  }

  _growEntries(minNeeded) {
    let cap = this._next.length
    while (cap < minNeeded) cap <<= 1
    const nextBuf = new Int32Array(cap)
    const itemBuf = new Int32Array(cap)
    nextBuf.set(this._next)
    itemBuf.set(this._item)
    this._next = nextBuf
    this._item = itemBuf
  }

  insert(id, minX, minZ, maxX, maxZ) {
    if (id >= this._stamp.length) this._ensureStamp(id)
    const inv = this._invCell
    const cx0 = Math.floor(minX * inv)
    const cx1 = Math.floor(maxX * inv)
    const cz0 = Math.floor(minZ * inv)
    const cz1 = Math.floor(maxZ * inv)
    const spanX = cx1 - cx0 + 1
    const spanZ = cz1 - cz0 + 1
    const totalCells = spanX * spanZ

    if (totalCells <= 0) return
    if (totalCells > this._maxCellsPerItem) {
      if (this._oversizedCount >= this._oversized.length) {
        const grown = new Int32Array(this._oversized.length << 1)
        grown.set(this._oversized)
        this._oversized = grown
      }
      this._oversized[this._oversizedCount++] = id
      return
    }

    const needed = this._entryCount + totalCells
    if (needed > this._next.length) this._growEntries(needed)

    const head = this._head
    const next = this._next
    const item = this._item
    const mask = this._mask
    let cursor = this._entryCount

    for (let cz = cz0; cz <= cz1; cz++) {
      const hz = Math.imul(cz, 19349663)
      for (let cx = cx0; cx <= cx1; cx++) {
        const h = (Math.imul(cx, 73856093) ^ hz) & mask
        item[cursor] = id
        next[cursor] = head[h]
        head[h] = cursor
        cursor++
      }
    }
    this._entryCount = cursor
  }

  /**
   * Visits every unique item id overlapping [minX..maxX] x [minZ..maxZ].
   * Returning `false` from `callback(id)` terminates the query early.
   */
  query(minX, minZ, maxX, maxZ, callback) {
    let qid = this._queryId + 1
    if (qid >= 0xffffffff) {
      this._stamp.fill(0)
      qid = 1
    }
    this._queryId = qid

    const stamp = this._stamp
    const oversizedCount = this._oversizedCount
    if (oversizedCount > 0) {
      const oversized = this._oversized
      for (let i = 0; i < oversizedCount; i++) {
        const id = oversized[i]
        if (stamp[id] !== qid) {
          stamp[id] = qid
          if (callback(id) === false) return
        }
      }
    }

    const inv = this._invCell
    const cx0 = Math.floor(minX * inv)
    const cx1 = Math.floor(maxX * inv)
    const cz0 = Math.floor(minZ * inv)
    const cz1 = Math.floor(maxZ * inv)

    const head = this._head
    const next = this._next
    const item = this._item
    const mask = this._mask

    for (let cz = cz0; cz <= cz1; cz++) {
      const hz = Math.imul(cz, 19349663)
      for (let cx = cx0; cx <= cx1; cx++) {
        let e = head[(Math.imul(cx, 73856093) ^ hz) & mask]
        while (e !== -1) {
          const id = item[e]
          if (stamp[id] !== qid) {
            stamp[id] = qid
            if (callback(id) === false) return
          }
          e = next[e]
        }
      }
    }
  }

  /**
   * Collects unique overlapping item ids into a caller-supplied Int32Array or Array
   * (zero allocations when `out` is large enough). Returns number of written ids.
   */
  queryInto(minX, minZ, maxX, maxZ, out, filterMinId = -Infinity) {
    let qid = this._queryId + 1
    if (qid >= 0xffffffff) {
      this._stamp.fill(0)
      qid = 1
    }
    this._queryId = qid

    const stamp = this._stamp
    let count = 0

    const oversizedCount = this._oversizedCount
    if (oversizedCount > 0) {
      const oversized = this._oversized
      for (let i = 0; i < oversizedCount; i++) {
        const id = oversized[i]
        if (id > filterMinId && stamp[id] !== qid) {
          stamp[id] = qid
          out[count++] = id
        }
      }
    }

    const inv = this._invCell
    const cx0 = Math.floor(minX * inv)
    const cx1 = Math.floor(maxX * inv)
    const cz0 = Math.floor(minZ * inv)
    const cz1 = Math.floor(maxZ * inv)

    const head = this._head
    const next = this._next
    const item = this._item
    const mask = this._mask

    for (let cz = cz0; cz <= cz1; cz++) {
      const hz = Math.imul(cz, 19349663)
      for (let cx = cx0; cx <= cx1; cx++) {
        let e = head[(Math.imul(cx, 73856093) ^ hz) & mask]
        while (e !== -1) {
          const id = item[e]
          if (id > filterMinId && stamp[id] !== qid) {
            stamp[id] = qid
            out[count++] = id
          }
          e = next[e]
        }
      }
    }
    return count
  }

  stats() {
    return {
      buckets: this._buckets,
      cellSize: this._cellSize,
      entries: this._entryCount,
      oversized: this._oversizedCount,
    }
  }
}

// ── Akenine-Möller Triangle-vs-AABB Narrowphase (Zero-Alloc 13-Axis SAT) ────

/**
 * Exact Akenine-Möller (2001) triangle-vs-AABB overlap test in pure scalar registers.
 * Box is defined by center (cx, cy, cz) and non-negative half-extents (hx, hy, hz).
 */
export function triBoxOverlap(
  cx, cy, cz,
  hx, hy, hz,
  v0x, v0y, v0z,
  v1x, v1y, v1z,
  v2x, v2y, v2z,
) {
  // Translate triangle so AABB is centered at origin
  const ax = v0x - cx, ay = v0y - cy, az = v0z - cz
  const bx = v1x - cx, by = v1y - cy, bz = v1z - cz
  const gx = v2x - cx, gy = v2y - cy, gz = v2z - cz

  // 3 AABB face-normal tests (quick reject first)
  let mn = ax < bx ? (ax < gx ? ax : gx) : (bx < gx ? bx : gx)
  let mx = ax > bx ? (ax > gx ? ax : gx) : (bx > gx ? bx : gx)
  if (mn > hx || mx < -hx) return false

  mn = ay < by ? (ay < gy ? ay : gy) : (by < gy ? by : gy)
  mx = ay > by ? (ay > gy ? ay : gy) : (by > gy ? by : gy)
  if (mn > hy || mx < -hy) return false

  mn = az < bz ? (az < gz ? az : gz) : (bz < gz ? bz : gz)
  mx = az > bz ? (az > gz ? az : gz) : (bz > gz ? bz : gz)
  if (mn > hz || mx < -hz) return false

  // Triangle edges
  const e0x = bx - ax, e0y = by - ay, e0z = bz - az
  const e1x = gx - bx, e1y = gy - by, e1z = gz - bz
  const e2x = ax - gx, e2y = ay - gy, e2z = az - gz

  let p0, p1, rad
  let fex, fey, fez

  // Edge e0 (a and b project identically, g is odd vertex)
  fex = e0x < 0 ? -e0x : e0x
  fey = e0y < 0 ? -e0y : e0y
  fez = e0z < 0 ? -e0z : e0z

  // X x e0
  p0 = e0z * ay - e0y * az
  p1 = e0z * gy - e0y * gz
  rad = fez * hy + fey * hz
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Y x e0
  p0 = -e0z * ax + e0x * az
  p1 = -e0z * gx + e0x * gz
  rad = fez * hx + fex * hz
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Z x e0
  p0 = e0y * bx - e0x * by
  p1 = e0y * gx - e0x * gy
  rad = fey * hx + fex * hy
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Edge e1 (b and g project identically, a is odd vertex)
  fex = e1x < 0 ? -e1x : e1x
  fey = e1y < 0 ? -e1y : e1y
  fez = e1z < 0 ? -e1z : e1z

  // X x e1
  p0 = e1z * ay - e1y * az
  p1 = e1z * gy - e1y * gz
  rad = fez * hy + fey * hz
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Y x e1
  p0 = -e1z * ax + e1x * az
  p1 = -e1z * gx + e1x * gz
  rad = fez * hx + fex * hz
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Z x e1
  p0 = e1y * ax - e1x * ay
  p1 = e1y * bx - e1x * by
  rad = fey * hx + fex * hy
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Edge e2 (g and a project identically, b is odd vertex)
  fex = e2x < 0 ? -e2x : e2x
  fey = e2y < 0 ? -e2y : e2y
  fez = e2z < 0 ? -e2z : e2z

  // X x e2
  p0 = e2z * ay - e2y * az
  p1 = e2z * by - e2y * bz
  rad = fez * hy + fey * hz
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Y x e2
  p0 = -e2z * ax + e2x * az
  p1 = -e2z * bx + e2x * bz
  rad = fez * hx + fex * hz
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // Z x e2
  p0 = e2y * bx - e2x * by
  p1 = e2y * gx - e2x * gy
  rad = fey * hx + fex * hy
  if ((p0 < p1 ? p0 : p1) > rad || (p0 > p1 ? p0 : p1) < -rad) return false

  // 1 Triangle plane-vs-AABB test
  const nx = e0y * e1z - e0z * e1y
  const ny = e0z * e1x - e0x * e1z
  const nz = e0x * e1y - e0y * e1x
  const r = hx * (nx < 0 ? -nx : nx) + hy * (ny < 0 ? -ny : ny) + hz * (nz < 0 ? -nz : nz)
  const s = nx * ax + ny * ay + nz * az
  return (s < 0 ? -s : s) <= r
}

/**
 * Array wrapper for Akenine-Möller triangle-vs-AABB test.
 * `S` is a flat triangle soup (9 numbers per triangle starting at `offset`).
 */
export function triangleAABBIntersect(S, offset, min, max) {
  const cx = (min[0] + max[0]) * 0.5
  const cy = (min[1] + max[1]) * 0.5
  const cz = (min[2] + max[2]) * 0.5
  const hx = (max[0] - min[0]) * 0.5
  const hy = (max[1] - min[1]) * 0.5
  const hz = (max[2] - min[2]) * 0.5
  return triBoxOverlap(
    cx, cy, cz, hx, hy, hz,
    S[offset], S[offset + 1], S[offset + 2],
    S[offset + 3], S[offset + 4], S[offset + 5],
    S[offset + 6], S[offset + 7], S[offset + 8],
  )
}

/**
 * Compile a triangle-surface probe for a rigid, indexed or non-indexed mesh.
 * Pass the current mesh-to-box affine Matrix4 on each query. Bounds and inset
 * are in box-local units. A positive inset permits shallow surface contact.
 * Vertex buffers may deform in place. Rebuild the probe if topology changes.
 */
export function createTriangleBoxProbe(geometry) {
  const positions = geometry.getAttribute('position')
  const index = geometry.getIndex()
  const count = index ? index.count : positions.count
  if (count % 3 !== 0) throw new RangeError('Expected complete triangles')
  const transformed = new Float64Array(positions.count * 3)
  const offsets = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const vertex = index ? index.getX(i) : i
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= positions.count) {
      throw new RangeError('Invalid triangle index')
    }
    offsets[i] = vertex * 3
  }

  return function intersects(meshToBox, min, max, inset = 0) {
    const hx = (max.x - min.x) * .5 - inset
    const hy = (max.y - min.y) * .5 - inset
    const hz = (max.z - min.z) * .5 - inset
    if (!(inset >= 0 && hx > 0 && hy > 0 && hz > 0 && Number.isFinite(hx + hy + hz))) {
      throw new RangeError('Expected a finite box with positive interior after inset')
    }
    const m = meshToBox.elements
    const tx = m[12] - (min.x + max.x) * .5
    const ty = m[13] - (min.y + max.y) * .5
    const tz = m[14] - (min.z + max.z) * .5
    const v = transformed
    for (let i = 0, j = 0; i < positions.count; i++, j += 3) {
      const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i)
      v[j] = m[0] * x + m[4] * y + m[8] * z + tx
      v[j + 1] = m[1] * x + m[5] * y + m[9] * z + ty
      v[j + 2] = m[2] * x + m[6] * y + m[10] * z + tz
    }
    for (let i = 0; i < count; i += 3) {
      const a = offsets[i], b = offsets[i + 1], c = offsets[i + 2]
      if (triBoxOverlap(0, 0, 0, hx, hy, hz,
        v[a], v[a + 1], v[a + 2],
        v[b], v[b + 1], v[b + 2],
        v[c], v[c + 1], v[c + 2])) return true
    }
    return false
  }
}

// ── Triangle-vs-Triangle Narrowphase (Akenine-Möller 1997, Zero-Alloc) ──────

const _iv = new Float64Array(5)
const _iu = new Float64Array(5)

function computeInterval(vv0, vv1, vv2, d0, d1, d2, d0d1, d0d2, out) {
  if (d0d1 > 0) {
    out[0] = vv2; out[1] = (vv0 - vv2) * d2; out[2] = (vv1 - vv2) * d2; out[3] = d2 - d0; out[4] = d2 - d1
    return true
  }
  if (d0d2 > 0) {
    out[0] = vv1; out[1] = (vv0 - vv1) * d1; out[2] = (vv2 - vv1) * d1; out[3] = d1 - d0; out[4] = d1 - d2
    return true
  }
  if (d1 * d2 > 0 || d0 !== 0) {
    out[0] = vv0; out[1] = (vv1 - vv0) * d0; out[2] = (vv2 - vv0) * d0; out[3] = d0 - d1; out[4] = d0 - d2
    return true
  }
  if (d1 !== 0) {
    out[0] = vv1; out[1] = (vv0 - vv1) * d1; out[2] = (vv2 - vv1) * d1; out[3] = d1 - d0; out[4] = d1 - d2
    return true
  }
  if (d2 !== 0) {
    out[0] = vv2; out[1] = (vv0 - vv2) * d2; out[2] = (vv1 - vv2) * d2; out[3] = d2 - d0; out[4] = d2 - d1
    return true
  }
  return false
}

// Triangles are 9-number slices of flat arrays. Coplanar pairs count as resting contact, not intersection.
export function triTriIntersect(A, ia, B, ib, eps = 1e-7) {
  const v0x = A[ia], v0y = A[ia + 1], v0z = A[ia + 2]
  const v1x = A[ia + 3], v1y = A[ia + 4], v1z = A[ia + 5]
  const v2x = A[ia + 6], v2y = A[ia + 7], v2z = A[ia + 8]
  const u0x = B[ib], u0y = B[ib + 1], u0z = B[ib + 2]
  const u1x = B[ib + 3], u1y = B[ib + 4], u1z = B[ib + 5]
  const u2x = B[ib + 6], u2y = B[ib + 7], u2z = B[ib + 8]

  let e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z
  let e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z
  let n1x = e1y * e2z - e1z * e2y
  let n1y = e1z * e2x - e1x * e2z
  let n1z = e1x * e2y - e1y * e2x
  let len = Math.sqrt(n1x * n1x + n1y * n1y + n1z * n1z)
  if (len < 1e-14) return false
  n1x /= len; n1y /= len; n1z /= len
  const d1 = -(n1x * v0x + n1y * v0y + n1z * v0z)

  let du0 = n1x * u0x + n1y * u0y + n1z * u0z + d1
  let du1 = n1x * u1x + n1y * u1y + n1z * u1z + d1
  let du2 = n1x * u2x + n1y * u2y + n1z * u2z + d1
  if (Math.abs(du0) < eps) du0 = 0
  if (Math.abs(du1) < eps) du1 = 0
  if (Math.abs(du2) < eps) du2 = 0
  const du0du1 = du0 * du1
  const du0du2 = du0 * du2
  if (du0du1 > 0 && du0du2 > 0) return false

  e1x = u1x - u0x; e1y = u1y - u0y; e1z = u1z - u0z
  e2x = u2x - u0x; e2y = u2y - u0y; e2z = u2z - u0z
  let n2x = e1y * e2z - e1z * e2y
  let n2y = e1z * e2x - e1x * e2z
  let n2z = e1x * e2y - e1y * e2x
  len = Math.sqrt(n2x * n2x + n2y * n2y + n2z * n2z)
  if (len < 1e-14) return false
  n2x /= len; n2y /= len; n2z /= len
  const d2 = -(n2x * u0x + n2y * u0y + n2z * u0z)

  let dv0 = n2x * v0x + n2y * v0y + n2z * v0z + d2
  let dv1 = n2x * v1x + n2y * v1y + n2z * v1z + d2
  let dv2 = n2x * v2x + n2y * v2y + n2z * v2z + d2
  if (Math.abs(dv0) < eps) dv0 = 0
  if (Math.abs(dv1) < eps) dv1 = 0
  if (Math.abs(dv2) < eps) dv2 = 0
  const dv0dv1 = dv0 * dv1
  const dv0dv2 = dv0 * dv2
  if (dv0dv1 > 0 && dv0dv2 > 0) return false

  const dx = Math.abs(n1y * n2z - n1z * n2y)
  const dy = Math.abs(n1z * n2x - n1x * n2z)
  const dz = Math.abs(n1x * n2y - n1y * n2x)
  let vp0, vp1, vp2, up0, up1, up2
  if (dx >= dy && dx >= dz) {
    vp0 = v0x; vp1 = v1x; vp2 = v2x; up0 = u0x; up1 = u1x; up2 = u2x
  } else if (dy >= dz) {
    vp0 = v0y; vp1 = v1y; vp2 = v2y; up0 = u0y; up1 = u1y; up2 = u2y
  } else {
    vp0 = v0z; vp1 = v1z; vp2 = v2z; up0 = u0z; up1 = u1z; up2 = u2z
  }

  if (!computeInterval(vp0, vp1, vp2, dv0, dv1, dv2, dv0dv1, dv0dv2, _iv)) return false
  if (!computeInterval(up0, up1, up2, du0, du1, du2, du0du1, du0du2, _iu)) return false

  const xx = _iv[3] * _iv[4]
  const yy = _iu[3] * _iu[4]
  const xxyy = xx * yy
  let tmp = _iv[0] * xxyy
  let a0 = tmp + _iv[1] * _iv[4] * yy
  let a1 = tmp + _iv[2] * _iv[3] * yy
  tmp = _iu[0] * xxyy
  let b0 = tmp + _iu[1] * xx * _iu[4]
  let b1 = tmp + _iu[2] * xx * _iu[3]
  if (a0 > a1) { const t = a0; a0 = a1; a1 = t }
  if (b0 > b1) { const t = b0; b0 = b1; b1 = t }
  return !(a1 < b0 || b1 < a0)
}

let _triIdxA = new Int32Array(256)
let _triIdxB = new Int32Array(256)
let _triBoxB = new Float32Array(256 * 6)

function ensureTriBuf(buf, needed, Ctor) {
  if (buf.length >= needed) return buf
  let cap = buf.length
  while (cap < needed) cap <<= 1
  return new Ctor(cap)
}

// Counts intersecting triangle pairs between two world-space triangle soups, culled to their shared AABB.
export function countTriangleIntersections(A, B, limit = 1) {
  let a0 = Infinity, a1 = Infinity, a2 = Infinity, a3 = -Infinity, a4 = -Infinity, a5 = -Infinity
  for (let i = 0; i < A.length; i += 3) {
    const x = A[i], y = A[i + 1], z = A[i + 2]
    if (x < a0) a0 = x; if (x > a3) a3 = x
    if (y < a1) a1 = y; if (y > a4) a4 = y
    if (z < a2) a2 = z; if (z > a5) a5 = z
  }
  let b0 = Infinity, b1 = Infinity, b2 = Infinity, b3 = -Infinity, b4 = -Infinity, b5 = -Infinity
  for (let i = 0; i < B.length; i += 3) {
    const x = B[i], y = B[i + 1], z = B[i + 2]
    if (x < b0) b0 = x; if (x > b3) b3 = x
    if (y < b1) b1 = y; if (y > b4) b4 = y
    if (z < b2) b2 = z; if (z > b5) b5 = z
  }
  const loX = a0 > b0 ? a0 : b0, loY = a1 > b1 ? a1 : b1, loZ = a2 > b2 ? a2 : b2
  const hiX = a3 < b3 ? a3 : b3, hiY = a4 < b4 ? a4 : b4, hiZ = a5 < b5 ? a5 : b5
  if (loX > hiX || loY > hiY || loZ > hiZ) return 0

  const maxTa = (A.length / 9) | 0
  const maxTb = (B.length / 9) | 0
  _triIdxA = ensureTriBuf(_triIdxA, maxTa, Int32Array)
  _triIdxB = ensureTriBuf(_triIdxB, maxTb, Int32Array)
  _triBoxB = ensureTriBuf(_triBoxB, maxTb * 6, Float32Array)

  let na = 0
  for (let i = 0; i < A.length; i += 9) {
    const x0 = Math.min(A[i], A[i + 3], A[i + 6]), x1 = Math.max(A[i], A[i + 3], A[i + 6])
    if (x1 < loX || x0 > hiX) continue
    const y0 = Math.min(A[i + 1], A[i + 4], A[i + 7]), y1 = Math.max(A[i + 1], A[i + 4], A[i + 7])
    if (y1 < loY || y0 > hiY) continue
    const z0 = Math.min(A[i + 2], A[i + 5], A[i + 8]), z1 = Math.max(A[i + 2], A[i + 5], A[i + 8])
    if (z1 < loZ || z0 > hiZ) continue
    _triIdxA[na++] = i
  }
  if (na === 0) return 0

  let nb = 0
  for (let i = 0; i < B.length; i += 9) {
    const x0 = Math.min(B[i], B[i + 3], B[i + 6]), x1 = Math.max(B[i], B[i + 3], B[i + 6])
    if (x1 < loX || x0 > hiX) continue
    const y0 = Math.min(B[i + 1], B[i + 4], B[i + 7]), y1 = Math.max(B[i + 1], B[i + 4], B[i + 7])
    if (y1 < loY || y0 > hiY) continue
    const z0 = Math.min(B[i + 2], B[i + 5], B[i + 8]), z1 = Math.max(B[i + 2], B[i + 5], B[i + 8])
    if (z1 < loZ || z0 > hiZ) continue
    const o = nb * 6
    _triBoxB[o] = x0; _triBoxB[o + 1] = y0; _triBoxB[o + 2] = z0
    _triBoxB[o + 3] = x1; _triBoxB[o + 4] = y1; _triBoxB[o + 5] = z1
    _triIdxB[nb++] = i
  }
  if (nb === 0) return 0

  let hits = 0
  for (let p = 0; p < na; p++) {
    const i = _triIdxA[p]
    const x0 = Math.min(A[i], A[i + 3], A[i + 6]), x1 = Math.max(A[i], A[i + 3], A[i + 6])
    const y0 = Math.min(A[i + 1], A[i + 4], A[i + 7]), y1 = Math.max(A[i + 1], A[i + 4], A[i + 7])
    const z0 = Math.min(A[i + 2], A[i + 5], A[i + 8]), z1 = Math.max(A[i + 2], A[i + 5], A[i + 8])
    for (let j = 0; j < nb; j++) {
      const o = j * 6
      if (x1 < _triBoxB[o] || x0 > _triBoxB[o + 3] || y1 < _triBoxB[o + 1] || y0 > _triBoxB[o + 4] || z1 < _triBoxB[o + 2] || z0 > _triBoxB[o + 5]) continue
      if (triTriIntersect(A, i, B, _triIdxB[j])) {
        hits++
        if (hits >= limit) return hits
      }
    }
  }
  return hits
}

// ── Möller-Trumbore Ray-Triangle Intersection ───────────────────────────────

export function rayTriangle(ox, oy, oz, dx, dy, dz, S, i) {
  const e1x = S[i + 3] - S[i], e1y = S[i + 4] - S[i + 1], e1z = S[i + 5] - S[i + 2]
  const e2x = S[i + 6] - S[i], e2y = S[i + 7] - S[i + 1], e2z = S[i + 8] - S[i + 2]
  const px = dy * e2z - dz * e2y
  const py = dz * e2x - dx * e2z
  const pz = dx * e2y - dy * e2x
  const det = e1x * px + e1y * py + e1z * pz
  if (Math.abs(det) < 1e-12) return -1
  const inv = 1 / det
  const tx = ox - S[i], ty = oy - S[i + 1], tz = oz - S[i + 2]
  const u = (tx * px + ty * py + tz * pz) * inv
  if (u < 0 || u > 1) return -1
  const qx = ty * e1z - tz * e1y
  const qy = tz * e1x - tx * e1z
  const qz = tx * e1y - ty * e1x
  const v = (dx * qx + dy * qy + dz * qz) * inv
  if (v < 0 || u + v > 1) return -1
  return (e2x * qx + e2y * qy + e2z * qz) * inv
}

// ── Flat Local-Space Float32Array AABB BVH (Ray Occlusion Accelerator) ──────

const _bvhStack = new Int32Array(64)

/**
 * Builds a contiguous 32-byte/node flat AABB BVH over a triangle BufferGeometry
 * in local space (median-axis split, leaf size <= 4).
 */
export function buildTriBVH(geometry, leafSize = 4, rangeStart = 0, rangeCount = null) {
  const pos = geometry.attributes.position
  const idx = geometry.index
  const fullCount = idx ? idx.count : pos.count
  const startOffset = Math.max(0, rangeStart | 0)
  const count =
    rangeCount == null
      ? Math.max(0, fullCount - startOffset)
      : Math.max(0, Math.min(rangeCount | 0, fullCount - startOffset))
  const triCount = (count / 3) | 0
  if (triCount === 0) return null

  const rawTris = new Float32Array(triCount * 9)
  const centroids = new Float32Array(triCount * 3)
  const order = new Int32Array(triCount)

  for (let t = 0; t < triCount; t++) {
    order[t] = t
    const base = startOffset + t * 3
    const i0 = idx ? idx.getX(base) : base
    const i1 = idx ? idx.getX(base + 1) : base + 1
    const i2 = idx ? idx.getX(base + 2) : base + 2
    const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0)
    const x1 = pos.getX(i1), y1 = pos.getY(i1), z1 = pos.getZ(i1)
    const x2 = pos.getX(i2), y2 = pos.getY(i2), z2 = pos.getZ(i2)
    const o = t * 9
    rawTris[o] = x0; rawTris[o + 1] = y0; rawTris[o + 2] = z0
    rawTris[o + 3] = x1; rawTris[o + 4] = y1; rawTris[o + 5] = z1
    rawTris[o + 6] = x2; rawTris[o + 7] = y2; rawTris[o + 8] = z2
    const co = t * 3
    centroids[co] = (x0 + x1 + x2) / 3
    centroids[co + 1] = (y0 + y1 + y2) / 3
    centroids[co + 2] = (z0 + z1 + z2) / 3
  }

  const maxNodes = Math.max(1, 2 * triCount)
  const nodesBuf = new ArrayBuffer(maxNodes * 32)
  const nodesF32 = new Float32Array(nodesBuf)
  const nodesI32 = new Int32Array(nodesBuf)
  let nodeCount = 0

  function buildNode(start, end) {
    const nodeIdx = nodeCount++
    const off = nodeIdx * 8
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity

    for (let k = start; k < end; k++) {
      const t = order[k]
      const o = t * 9
      for (let v = 0; v < 9; v += 3) {
        const x = rawTris[o + v], y = rawTris[o + v + 1], z = rawTris[o + v + 2]
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (y < minY) minY = y; if (y > maxY) maxY = y
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
      }
      const co = t * 3
      const cx = centroids[co], cy = centroids[co + 1], cz = centroids[co + 2]
      if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx
      if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy
      if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz
    }

    nodesF32[off] = minX; nodesF32[off + 1] = minY; nodesF32[off + 2] = minZ
    nodesF32[off + 3] = maxX; nodesF32[off + 4] = maxY; nodesF32[off + 5] = maxZ

    const span = end - start
    if (span <= leafSize) {
      nodesI32[off + 6] = ~start
      nodesI32[off + 7] = span
      return nodeIdx
    }

    const ex = cMaxX - cMinX
    const ey = cMaxY - cMinY
    const ez = cMaxZ - cMinZ
    const axis = ex >= ey && ex >= ez ? 0 : (ey >= ez ? 1 : 2)
    const split = axis === 0 ? (cMinX + cMaxX) * 0.5 : (axis === 1 ? (cMinY + cMaxY) * 0.5 : (cMinZ + cMaxZ) * 0.5)

    let i = start
    let j = end - 1
    while (i <= j) {
      if (centroids[order[i] * 3 + axis] < split) {
        i++
      } else {
        const tmp = order[i]
        order[i] = order[j]
        order[j] = tmp
        j--
      }
    }
    let mid = i
    if (mid === start || mid === end) mid = (start + end) >> 1

    const left = buildNode(start, mid)
    const right = buildNode(mid, end)
    nodesI32[off + 6] = left
    nodesI32[off + 7] = right
    return nodeIdx
  }

  buildNode(0, triCount)

  // Reorder triangle soup sequentially for cache-friendly leaf scans
  const tris = new Float32Array(triCount * 9)
  for (let k = 0; k < triCount; k++) {
    const src = order[k] * 9
    const dst = k * 9
    for (let q = 0; q < 9; q++) tris[dst + q] = rawTris[src + q]
  }

  return {
    nodesF32: nodesF32.subarray(0, nodeCount * 8),
    nodesI32: nodesI32.subarray(0, nodeCount * 8),
    tris,
    triCount,
    version: pos.version ?? 0,
  }
}

/**
 * Zero-allocation ray traversal against a flat local-space BVH.
 * Returns the first hit parameter t in (tMin, tMax) or -1 if unoccluded.
 */
export function raycastTriBVHAnyHit(bvh, ox, oy, oz, dx, dy, dz, tMin, tMax) {
  const f32 = bvh.nodesF32
  const i32 = bvh.nodesI32
  const tris = bvh.tris
  const invX = Math.abs(dx) > 1e-18 ? 1 / dx : (dx < 0 ? -1e18 : 1e18)
  const invY = Math.abs(dy) > 1e-18 ? 1 / dy : (dy < 0 ? -1e18 : 1e18)
  const invZ = Math.abs(dz) > 1e-18 ? 1 / dz : (dz < 0 ? -1e18 : 1e18)

  let sp = 0
  _bvhStack[sp++] = 0

  while (sp > 0) {
    const off = _bvhStack[--sp] * 8
    // Slab intersection test
    let t1 = (f32[off] - ox) * invX
    let t2 = (f32[off + 3] - ox) * invX
    let tNear = t1 < t2 ? t1 : t2
    let tFar = t1 > t2 ? t1 : t2

    t1 = (f32[off + 1] - oy) * invY
    t2 = (f32[off + 4] - oy) * invY
    const tyNear = t1 < t2 ? t1 : t2
    const tyFar = t1 > t2 ? t1 : t2
    if (tyNear > tNear) tNear = tyNear
    if (tyFar < tFar) tFar = tyFar

    t1 = (f32[off + 2] - oz) * invZ
    t2 = (f32[off + 5] - oz) * invZ
    const tzNear = t1 < t2 ? t1 : t2
    const tzFar = t1 > t2 ? t1 : t2
    if (tzNear > tNear) tNear = tzNear
    if (tzFar < tFar) tFar = tzFar

    if (tFar < tNear || tFar < tMin || tNear > tMax) continue

    const meta0 = i32[off + 6]
    if (meta0 < 0) {
      const start = ~meta0
      const count = i32[off + 7]
      for (let k = 0; k < count; k++) {
        const t = rayTriangle(ox, oy, oz, dx, dy, dz, tris, (start + k) * 9)
        if (t > tMin && t < tMax) return t
      }
    } else {
      if (sp + 2 <= _bvhStack.length) {
        _bvhStack[sp++] = i32[off + 7]
        _bvhStack[sp++] = meta0
      }
    }
  }
  return -1
}

// ── Watertight Closed-Manifold Verification & Outward Winding ───────────────

// Welds vertices by position, requiring every directed edge to pair with exactly one opposite edge.
export function manifoldReport(position, index, start = 0, count = null) {
  const total = count ?? (index ? index.length : position.length / 3) - start
  const run = (offset) => {
    const quantum = 1 / 131072
    const ids = new Map()
    const weld = (i) => {
      const key =
        Math.round(position[i * 3] / quantum + offset) + ',' +
        Math.round(position[i * 3 + 1] / quantum + offset) + ',' +
        Math.round(position[i * 3 + 2] / quantum + offset)
      let id = ids.get(key)
      if (id === undefined) {
        id = ids.size
        ids.set(key, id)
      }
      return id
    }
    const edges = new Map()
    let triangles = 0
    for (let t = start; t < start + total; t += 3) {
      const a = weld(index ? index[t] : t)
      const b = weld(index ? index[t + 1] : t + 1)
      const c = weld(index ? index[t + 2] : t + 2)
      if (a === b || b === c || a === c) continue
      triangles++
      const k0 = a * 4194304 + b
      const k1 = b * 4194304 + c
      const k2 = c * 4194304 + a
      edges.set(k0, (edges.get(k0) || 0) + 1)
      edges.set(k1, (edges.get(k1) || 0) + 1)
      edges.set(k2, (edges.get(k2) || 0) + 1)
    }
    let boundary = 0
    let nonManifold = 0
    for (const [key, n] of edges) {
      const p = Math.floor(key / 4194304)
      const q = key % 4194304
      const back = edges.get(q * 4194304 + p) || 0
      if (n > 1) nonManifold++
      else if (back !== 1) boundary++
    }
    return { closed: boundary === 0 && nonManifold === 0, boundary, nonManifold, triangles }
  }
  const first = run(0)
  if (first.closed) return first
  const second = run(0.5)
  return second.closed ? second : first
}

export function signedVolumeOf(position, index, start = 0, count = null) {
  const total = count ?? (index ? index.length : position.length / 3) - start
  let vol = 0
  for (let t = start; t < start + total; t += 3) {
    const a = (index ? index[t] : t) * 3
    const b = (index ? index[t + 1] : t + 1) * 3
    const c = (index ? index[t + 2] : t + 2) * 3
    vol += (
      position[a] * (position[b + 1] * position[c + 2] - position[b + 2] * position[c + 1]) +
      position[a + 1] * (position[b + 2] * position[c] - position[b] * position[c + 2]) +
      position[a + 2] * (position[b] * position[c + 1] - position[b + 1] * position[c])
    ) / 6
  }
  return vol
}

/**
 * Signed volume of a Three.js BufferGeometry (or raw attribute arrays).
 * Positive for outward-wound closed manifolds.
 */
export function signedVolume(geo) {
  const pos = geo.attributes.position
  const idx = geo.index
  return signedVolumeOf(pos.array, idx ? idx.array : null, 0, idx ? idx.count : pos.count)
}

/**
 * Reverses triangle winding in-place on a BufferGeometry.
 */
export function flipWinding(geo) {
  if (geo.index) {
    const arr = geo.index.array
    for (let i = 0; i < arr.length; i += 3) {
      const t = arr[i + 1]
      arr[i + 1] = arr[i + 2]
      arr[i + 2] = t
    }
    geo.index.needsUpdate = true
  } else {
    for (const attr of Object.values(geo.attributes)) {
      const n = attr.itemSize
      const a = attr.array
      for (let i = 0; i < attr.count; i += 3) {
        for (let k = 0; k < n; k++) {
          const t = a[(i + 1) * n + k]
          a[(i + 1) * n + k] = a[(i + 2) * n + k]
          a[(i + 2) * n + k] = t
        }
      }
      attr.needsUpdate = true
    }
  }
  return geo
}

/**
 * Guarantees outward-facing closed-manifold winding (signedVolume >= 0) while
 * preserving seam-free generator normals when present.
 */
export function ensureOutward(geo) {
  const flipped = signedVolume(geo) < 0
  if (flipped) flipWinding(geo)
  const normal = geo.attributes.normal
  if (!normal) {
    geo.computeVertexNormals()
  } else if (flipped) {
    for (let i = 0; i < normal.array.length; i++) normal.array[i] = -normal.array[i]
    normal.needsUpdate = true
  }
  return geo
}

// ── Screen-Space 2D Triangle Rasterization ──────────────────────────────────

export function rasterTriangles(tris2d, x0, y0, cell, size = 64) {
  const mask = new Uint8Array(size * size)
  const invCell = 1 / cell
  for (let i = 0; i < tris2d.length; i += 6) {
    const ax = (tris2d[i] - x0) * invCell
    const ay = (tris2d[i + 1] - y0) * invCell
    const bx = (tris2d[i + 2] - x0) * invCell
    const by = (tris2d[i + 3] - y0) * invCell
    const cx = (tris2d[i + 4] - x0) * invCell
    const cy = (tris2d[i + 5] - y0) * invCell
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)))
    const maxX = Math.min(size - 1, Math.floor(Math.max(ax, bx, cx)))
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)))
    const maxY = Math.min(size - 1, Math.floor(Math.max(ay, by, cy)))
    if (minX > maxX || minY > maxY) continue
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-9) continue
    const invArea = 1 / area
    for (let gy = minY; gy <= maxY; gy++) {
      const py = gy + 0.5
      const row = gy * size
      for (let gx = minX; gx <= maxX; gx++) {
        const px = gx + 0.5
        const w0 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * invArea
        if (w0 < 0) continue
        const w1 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * invArea
        if (w1 < 0) continue
        const w2 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * invArea
        if (w2 >= 0) mask[row + gx] = 1
      }
    }
  }
  return mask
}

export function maskCount(mask) {
  let n = 0
  for (let i = 0; i < mask.length; i++) n += mask[i]
  return n
}

export function maskOverlap(a, b) {
  let n = 0
  for (let i = 0; i < a.length; i++) n += a[i] & b[i]
  return n
}

// Chebyshev dilation by r cells.
export function dilateMask(mask, r, size = 64) {
  let cur = mask
  for (let step = 0; step < r; step++) {
    const next = new Uint8Array(size * size)
    for (let y = 0; y < size; y++) {
      const row = y * size
      for (let x = 0; x < size; x++) {
        if (!cur[row + x]) continue
        const y0 = y > 0 ? y - 1 : 0
        const y1 = y + 1 < size ? y + 1 : size - 1
        const x0 = x > 0 ? x - 1 : 0
        const x1 = x + 1 < size ? x + 1 : size - 1
        for (let ny = y0; ny <= y1; ny++) {
          const nRow = ny * size
          for (let nx = x0; nx <= x1; nx++) next[nRow + nx] = 1
        }
      }
    }
    cur = next
  }
  return cur
}

// ── Hard Collision Pure-CPU Zero-GC Math Kernels ────────────────────────────

const TWO_PI = 2 * Math.PI
const _segObbBreaks = new Float64Array(8)

/**
 * Thin-panel-safe triangle-soup vs OBB overlap test (zero allocations).
 * Clamps per-axis slack to `Math.min(slack, h * 0.5)` so thin glass panels or
 * dividers (`<= 4 mm` thick) never collapse to negative half-extents.
 */
export function trisInsideBoxThinSafe(tris, obbBuf, off, slack = 0) {
  const h0 = obbBuf[off + 12]
  const h1 = obbBuf[off + 13]
  const h2 = obbBuf[off + 14]
  if (h0 < 0 || h1 < 0 || h2 < 0) return false

  const s = slack > 0 ? slack : 0
  const hx = h0 > 0 ? h0 - (s < h0 * 0.5 ? s : h0 * 0.5) : 0
  const hy = h1 > 0 ? h1 - (s < h1 * 0.5 ? s : h1 * 0.5) : 0
  const hz = h2 > 0 ? h2 - (s < h2 * 0.5 ? s : h2 * 0.5) : 0

  const cx = obbBuf[off], cy = obbBuf[off + 1], cz = obbBuf[off + 2]
  const u0x = obbBuf[off + 3], u0y = obbBuf[off + 4], u0z = obbBuf[off + 5]
  const u1x = obbBuf[off + 6], u1y = obbBuf[off + 7], u1z = obbBuf[off + 8]
  const u2x = obbBuf[off + 9], u2y = obbBuf[off + 10], u2z = obbBuf[off + 11]

  for (let i = 0; i < tris.length; i += 9) {
    const d0x = tris[i] - cx, d0y = tris[i + 1] - cy, d0z = tris[i + 2] - cz
    const d1x = tris[i + 3] - cx, d1y = tris[i + 4] - cy, d1z = tris[i + 5] - cz
    const d2x = tris[i + 6] - cx, d2y = tris[i + 7] - cy, d2z = tris[i + 8] - cz

    const v0x = d0x * u0x + d0y * u0y + d0z * u0z
    const v0y = d0x * u1x + d0y * u1y + d0z * u1z
    const v0z = d0x * u2x + d0y * u2y + d0z * u2z

    const v1x = d1x * u0x + d1y * u0y + d1z * u0z
    const v1y = d1x * u1x + d1y * u1y + d1z * u1z
    const v1z = d1x * u2x + d1y * u2y + d1z * u2z

    const v2x = d2x * u0x + d2y * u0y + d2z * u0z
    const v2y = d2x * u1x + d2y * u1y + d2z * u1z
    const v2z = d2x * u2x + d2y * u2y + d2z * u2z

    if (triBoxOverlap(0, 0, 0, hx, hy, hz, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z)) {
      return true
    }
  }
  return false
}

/**
 * Exact Van Oosterom & Strackee (1983) solid-angle generalized winding number
 * point-in-closed-mesh test (zero allocations).
 */
export function pointInClosedMeshWinding(px, py, pz, tris, start = 0, end = tris.length) {
  let omega = 0
  for (let i = start; i + 8 < end; i += 9) {
    const ax = tris[i] - px, ay = tris[i + 1] - py, az = tris[i + 2] - pz
    const bx = tris[i + 3] - px, by = tris[i + 4] - py, bz = tris[i + 5] - pz
    const cx = tris[i + 6] - px, cy = tris[i + 7] - py, cz = tris[i + 8] - pz

    const la = Math.sqrt(ax * ax + ay * ay + az * az)
    const lb = Math.sqrt(bx * bx + by * by + bz * bz)
    const lc = Math.sqrt(cx * cx + cy * cy + cz * cz)
    if (la < 1e-12 || lb < 1e-12 || lc < 1e-12) continue

    const num =
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx)
    const ab = ax * bx + ay * by + az * bz
    const bc = bx * cx + by * cy + bz * cz
    const ca = cx * ax + cy * ay + cz * az
    const den = la * lb * lc + ab * lc + bc * la + ca * lb

    omega += 2 * Math.atan2(num, den)
  }
  return (omega < 0 ? -omega : omega) > TWO_PI
}

/**
 * Exact Ericson RTCD §5.1.9 clamped segment-segment squared distance (zero allocations).
 */
export function distSegmentSegmentSq(
  p1x, p1y, p1z, q1x, q1y, q1z,
  p2x, p2y, p2z, q2x, q2y, q2z,
) {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z

  const a = d1x * d1x + d1y * d1y + d1z * d1z
  const e = d2x * d2x + d2y * d2y + d2z * d2z
  const f = d2x * rx + d2y * ry + d2z * rz
  const EPS = 1e-18

  if (a <= EPS && e <= EPS) {
    return rx * rx + ry * ry + rz * rz
  }

  let s
  let t
  if (a <= EPS) {
    s = 0
    t = f / e
    if (t < 0) t = 0
    else if (t > 1) t = 1
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz
    if (e <= EPS) {
      t = 0
      s = -c / a
      if (s < 0) s = 0
      else if (s > 1) s = 1
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z
      const denom = a * e - b * b
      if (denom > 1e-12 * a * e) {
        s = (b * f - c * e) / denom
        if (s < 0) s = 0
        else if (s > 1) s = 1
        t = (b * s + f) / e
        if (t < 0) {
          t = 0
          s = -c / a
          if (s < 0) s = 0
          else if (s > 1) s = 1
        } else if (t > 1) {
          t = 1
          s = (b - c) / a
          if (s < 0) s = 0
          else if (s > 1) s = 1
        }
      } else {
        let best = Infinity

        let t0 = f / e
        let s0 = 0
        if (t0 < 0) {
          t0 = 0
          s0 = -c / a
          if (s0 < 0) s0 = 0
          else if (s0 > 1) s0 = 1
        } else if (t0 > 1) {
          t0 = 1
          s0 = (b - c) / a
          if (s0 < 0) s0 = 0
          else if (s0 > 1) s0 = 1
        }
        let dx = rx + d1x * s0 - d2x * t0
        let dy = ry + d1y * s0 - d2y * t0
        let dz = rz + d1z * s0 - d2z * t0
        let dSq = dx * dx + dy * dy + dz * dz
        if (dSq < best) best = dSq

        let t1 = (b + f) / e
        let s1 = 1
        if (t1 < 0) {
          t1 = 0
          s1 = -c / a
          if (s1 < 0) s1 = 0
          else if (s1 > 1) s1 = 1
        } else if (t1 > 1) {
          t1 = 1
          s1 = (b - c) / a
          if (s1 < 0) s1 = 0
          else if (s1 > 1) s1 = 1
        }
        dx = rx + d1x * s1 - d2x * t1
        dy = ry + d1y * s1 - d2y * t1
        dz = rz + d1z * s1 - d2z * t1
        dSq = dx * dx + dy * dy + dz * dz
        if (dSq < best) best = dSq
        return best
      }
    }
  }

  const dx = rx + d1x * s - d2x * t
  const dy = ry + d1y * s - d2y * t
  const dz = rz + d1z * s - d2z * t
  return dx * dx + dy * dy + dz * dz
}

/**
 * Exact piecewise-quadratic breakpoint solver for segment-to-OBB squared distance
 * in OBB local frame (zero allocations, exact global minimum in <= 7 scalar intervals).
 */
export function distSegmentOBBSq(ax, ay, az, bx, by, bz, obbBuf, off) {
  const cx = obbBuf[off], cy = obbBuf[off + 1], cz = obbBuf[off + 2]
  const u0x = obbBuf[off + 3], u0y = obbBuf[off + 4], u0z = obbBuf[off + 5]
  const u1x = obbBuf[off + 6], u1y = obbBuf[off + 7], u1z = obbBuf[off + 8]
  const u2x = obbBuf[off + 9], u2y = obbBuf[off + 10], u2z = obbBuf[off + 11]
  const h0 = obbBuf[off + 12], h1 = obbBuf[off + 13], h2 = obbBuf[off + 14]

  const pax = ax - cx, pay = ay - cy, paz = az - cz
  const pbx = bx - cx, pby = by - cy, pbz = bz - cz

  const a0 = pax * u0x + pay * u0y + paz * u0z
  const a1 = pax * u1x + pay * u1y + paz * u1z
  const a2 = pax * u2x + pay * u2y + paz * u2z

  const b0 = pbx * u0x + pby * u0y + pbz * u0z
  const b1 = pbx * u1x + pby * u1y + pbz * u1z
  const b2 = pbx * u2x + pby * u2y + pbz * u2z

  const d0 = b0 - a0
  const d1 = b1 - a1
  const d2 = b2 - a2

  let sLo = 0
  let sHi = 1
  let hit = true

  if (Math.abs(d0) < 1e-15) {
    if (a0 < -h0 || a0 > h0) hit = false
  } else {
    const inv = 1 / d0
    let t1 = (-h0 - a0) * inv
    let t2 = (h0 - a0) * inv
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
    if (t1 > sLo) sLo = t1
    if (t2 < sHi) sHi = t2
    if (sLo > sHi) hit = false
  }
  if (hit) {
    if (Math.abs(d1) < 1e-15) {
      if (a1 < -h1 || a1 > h1) hit = false
    } else {
      const inv = 1 / d1
      let t1 = (-h1 - a1) * inv
      let t2 = (h1 - a1) * inv
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
      if (t1 > sLo) sLo = t1
      if (t2 < sHi) sHi = t2
      if (sLo > sHi) hit = false
    }
  }
  if (hit) {
    if (Math.abs(d2) < 1e-15) {
      if (a2 < -h2 || a2 > h2) hit = false
    } else {
      const inv = 1 / d2
      let t1 = (-h2 - a2) * inv
      let t2 = (h2 - a2) * inv
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
      if (t1 > sLo) sLo = t1
      if (t2 < sHi) sHi = t2
      if (sLo > sHi) hit = false
    }
  }
  if (hit && sLo <= sHi) return 0

  if (d0 * d0 + d1 * d1 + d2 * d2 <= 1e-30) {
    const e0 = a0 < -h0 ? -h0 - a0 : (a0 > h0 ? a0 - h0 : 0)
    const e1 = a1 < -h1 ? -h1 - a1 : (a1 > h1 ? a1 - h1 : 0)
    const e2 = a2 < -h2 ? -h2 - a2 : (a2 > h2 ? a2 - h2 : 0)
    return e0 * e0 + e1 * e1 + e2 * e2
  }

  const brk = _segObbBreaks
  let nb = 0
  brk[nb++] = 0
  brk[nb++] = 1

  if (Math.abs(d0) > 1e-15) {
    const inv = 1 / d0
    const tA = (-h0 - a0) * inv
    if (tA > 0 && tA < 1) brk[nb++] = tA
    const tB = (h0 - a0) * inv
    if (tB > 0 && tB < 1) brk[nb++] = tB
  }
  if (Math.abs(d1) > 1e-15) {
    const inv = 1 / d1
    const tA = (-h1 - a1) * inv
    if (tA > 0 && tA < 1) brk[nb++] = tA
    const tB = (h1 - a1) * inv
    if (tB > 0 && tB < 1) brk[nb++] = tB
  }
  if (Math.abs(d2) > 1e-15) {
    const inv = 1 / d2
    const tA = (-h2 - a2) * inv
    if (tA > 0 && tA < 1) brk[nb++] = tA
    const tB = (h2 - a2) * inv
    if (tB > 0 && tB < 1) brk[nb++] = tB
  }

  for (let i = 1; i < nb; i++) {
    const key = brk[i]
    let j = i - 1
    while (j >= 0 && brk[j] > key) {
      brk[j + 1] = brk[j]
      j--
    }
    brk[j + 1] = key
  }

  let best = Infinity
  for (let i = 0; i < nb - 1; i++) {
    const tLo = brk[i]
    const tHi = brk[i + 1]
    if (tHi - tLo <= 1e-15) continue
    const tm = (tLo + tHi) * 0.5

    let A = 0
    let B = 0

    const v0 = a0 + tm * d0
    if (v0 < -h0) { A += d0 * d0; B += (a0 + h0) * d0 }
    else if (v0 > h0) { A += d0 * d0; B += (a0 - h0) * d0 }

    const v1 = a1 + tm * d1
    if (v1 < -h1) { A += d1 * d1; B += (a1 + h1) * d1 }
    else if (v1 > h1) { A += d1 * d1; B += (a1 - h1) * d1 }

    const v2 = a2 + tm * d2
    if (v2 < -h2) { A += d2 * d2; B += (a2 + h2) * d2 }
    else if (v2 > h2) { A += d2 * d2; B += (a2 - h2) * d2 }

    let tStar = A > 1e-18 ? -B / A : tLo
    if (tStar < tLo) tStar = tLo
    else if (tStar > tHi) tStar = tHi

    const p0 = a0 + tStar * d0
    const p1 = a1 + tStar * d1
    const p2 = a2 + tStar * d2
    const e0 = p0 < -h0 ? -h0 - p0 : (p0 > h0 ? p0 - h0 : 0)
    const e1 = p1 < -h1 ? -h1 - p1 : (p1 > h1 ? p1 - h1 : 0)
    const e2 = p2 < -h2 ? -h2 - p2 : (p2 > h2 ? p2 - h2 : 0)
    const dSq = e0 * e0 + e1 * e1 + e2 * e2
    if (dSq < best) best = dSq
  }
  return best
}

/**
 * Exact Kay–Kajiya slab raycast against a packed OBB (zero allocations).
 * Returns earliest hit parameter `t` in `[tMin, tMax]`, or `-1` on miss.
 */
export function raycastOBB(ox, oy, oz, dx, dy, dz, obbBuf, off, tMin = 0, tMax = 1) {
  const h0 = obbBuf[off + 12], h1 = obbBuf[off + 13], h2 = obbBuf[off + 14]
  if (h0 < 0 || h1 < 0 || h2 < 0) return -1

  const px = ox - obbBuf[off], py = oy - obbBuf[off + 1], pz = oz - obbBuf[off + 2]
  const u0x = obbBuf[off + 3], u0y = obbBuf[off + 4], u0z = obbBuf[off + 5]
  const u1x = obbBuf[off + 6], u1y = obbBuf[off + 7], u1z = obbBuf[off + 8]
  const u2x = obbBuf[off + 9], u2y = obbBuf[off + 10], u2z = obbBuf[off + 11]

  const p0 = px * u0x + py * u0y + pz * u0z
  const q0 = dx * u0x + dy * u0y + dz * u0z
  let tLo = tMin
  let tHi = tMax

  if (Math.abs(q0) < 1e-15) {
    if (p0 < -h0 || p0 > h0) return -1
  } else {
    const inv = 1 / q0
    let t1 = (-h0 - p0) * inv
    let t2 = (h0 - p0) * inv
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
    if (t1 > tLo) tLo = t1
    if (t2 < tHi) tHi = t2
    if (tLo > tHi) return -1
  }

  const p1 = px * u1x + py * u1y + pz * u1z
  const q1 = dx * u1x + dy * u1y + dz * u1z
  if (Math.abs(q1) < 1e-15) {
    if (p1 < -h1 || p1 > h1) return -1
  } else {
    const inv = 1 / q1
    let t1 = (-h1 - p1) * inv
    let t2 = (h1 - p1) * inv
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
    if (t1 > tLo) tLo = t1
    if (t2 < tHi) tHi = t2
    if (tLo > tHi) return -1
  }

  const p2 = px * u2x + py * u2y + pz * u2z
  const q2 = dx * u2x + dy * u2y + dz * u2z
  if (Math.abs(q2) < 1e-15) {
    if (p2 < -h2 || p2 > h2) return -1
  } else {
    const inv = 1 / q2
    let t1 = (-h2 - p2) * inv
    let t2 = (h2 - p2) * inv
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
    if (t1 > tLo) tLo = t1
    if (t2 < tHi) tHi = t2
    if (tLo > tHi) return -1
  }

  return tLo >= tMin && tLo <= tMax ? tLo : -1
}
