/**
 * NEngine Hard Collision Limits, Overlap Gates & Dynamic/Figure Collision Engine
 *
 * Pure-CPU, zero-GC collision auditor implementing 5 exact mathematical kernels
 * and 8 deterministic hard collision gates:
 *   1. PARENT_FURNITURE_CLIP       — prop vs non-supporting solids of parent furniture (thin-panel safe)
 *   2. PROP_CONTAINED_IN_SOLID     — complete solid containment via Van Oosterom–Strackee winding number
 *   3. PROP_FULL_HULL_OVERLAP      — 3D Y-overlapping full-hull overhang overlap & crowding
 *   4. PROP_CROSS_SUPPORT_PROXIMITY— 3D OBB separation between props on different supports
 *   5. HELD_PROP_INTERSECTION      — held/dynamic props vs all furniture solids & non-exempt props
 *   6. FIGURE_SOLID_COLLISION      — 15-capsule figure rig vs furniture solids (with principled exemptions)
 *   7. FIGURE_FIGURE_COLLISION     — 15x15 capsule-capsule clearance across multiple figures
 *   8. SWEPT_TUNNELING_COLLISION   — frame-to-frame swept CCD for held/dynamic props & figure limbs
 *
 * Zero circular imports: depends ONLY on `../core/three.js`, `./geometry.js`, and `./spatial_tags.js`.
 */

import { THREE } from '../core/three.js'
import {
  convexHull2D,
  polygonArea,
  polygonCentroid,
  pointInConvex,
  convexGap,
  OBB_STRIDE,
  packOBB,
  obbWorldAABB,
  obbFromBox,
  obbCorners,
  satOBBScalar,
  SpatialHash2D,
  triBoxOverlap,
  createTriangleBoxProbe,
  countTriangleIntersections,
  trisInsideBoxThinSafe,
  pointInClosedMeshWinding,
  distSegmentSegmentSq,
  distSegmentOBBSq,
  raycastOBB,
} from './geometry.js'
import { collectTags, localComOf } from './spatial_tags.js'

export {
  trisInsideBoxThinSafe,
  pointInClosedMeshWinding,
  distSegmentSegmentSq,
  distSegmentOBBSq,
  raycastOBB,
} from './geometry.js'

// ── Public Violation Codes & Limit Profiles ──────────────────────────────────

export const COLLISION_VIOLATION_CODES = Object.freeze([
  'PARENT_FURNITURE_CLIP',
  'PROP_CONTAINED_IN_SOLID',
  'PROP_FULL_HULL_OVERLAP',
  'PROP_CROSS_SUPPORT_PROXIMITY',
  'HELD_PROP_INTERSECTION',
  'FIGURE_SOLID_COLLISION',
  'FIGURE_FIGURE_COLLISION',
  'SWEPT_TUNNELING_COLLISION',
])

export const HARD_COLLISION_LIMITS = Object.freeze({
  furnitureOverlap: 0.001,
  cabinetryOverlap: 0.0005,
  intersectionSlack: 0.001,
  propIntersectionDepth: 0.0002,
  containmentSlack: 0.001,
  heldIntersectionSlack: 0.0015,
  heldContactSlack: 0.002,
  fullHullOverlapTol: 0.001,
  gapFullHullIndependent: 0.025,
  gapFullHullPaired: 0.008,
  gapFullHullShelfRow: 0.002,
  gapCrossSupport: 0.008,
  figureSolidSlack: 0.003,
  figureSleeveRestBand: 0.048,
  figureCoreBoneSlack: 0.004,
  figureFigureMinGap: 0.020,
  sweptMinDisplacement: 0.002,
  sweptMargin: 0.001,
  sweptBisectSteps: 4,
  grounding: 0.002,
})

export const STRICT_COLLISION_LIMITS = Object.freeze({
  ...HARD_COLLISION_LIMITS,
  furnitureOverlap: 0.0005,
  cabinetryOverlap: 0.0002,
  intersectionSlack: 0.0005,
  propIntersectionDepth: 0.0001,
  heldIntersectionSlack: 0.0008,
  fullHullOverlapTol: 0.0005,
  gapFullHullIndependent: 0.035,
  gapCrossSupport: 0.010,
  figureSolidSlack: 0.0015,
  figureFigureMinGap: 0.040,
})

export const DEFAULT_COLLISION_LIMITS = Object.freeze({
  ...HARD_COLLISION_LIMITS,
  furnitureOverlap: 0.005,
  cabinetryOverlap: 0.002,
  intersectionSlack: 0.002,
})

export function resolveCollisionLimits(opts = {}) {
  const isStr = typeof opts === 'string'
  const profile = isStr ? opts : (opts?.profile ?? 'hard')
  let base
  if (profile === 'default') base = DEFAULT_COLLISION_LIMITS
  else if (profile === 'hard') base = HARD_COLLISION_LIMITS
  else if (profile === 'strict') base = STRICT_COLLISION_LIMITS
  else {
    throw new RangeError(
      `resolveCollisionLimits: unknown collision profile "${profile}" (expected 'default', 'hard', or 'strict')`,
    )
  }
  const overrides = isStr ? null : opts?.limits
  return overrides ? { ...base, ...overrides } : base
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION A: Re-exported from `./geometry.js` (zero circular dependencies)
// ═════════════════════════════════════════════════════════════════════════════

// Internal slab raycast returning both [tEnter, tExit] in a scratch pair (for thin-panel CCD midpoint).
const _rayIntervalOut = new Float64Array(2)
function raycastOBBInterval(ox, oy, oz, dx, dy, dz, obbBuf, off, infl = 0, tMin = 0, tMax = 1) {
  const h0 = obbBuf[off + 12] + infl
  const h1 = obbBuf[off + 13] + infl
  const h2 = obbBuf[off + 14] + infl
  if (h0 < 0 || h1 < 0 || h2 < 0) return false

  const px = ox - obbBuf[off], py = oy - obbBuf[off + 1], pz = oz - obbBuf[off + 2]
  const u0x = obbBuf[off + 3], u0y = obbBuf[off + 4], u0z = obbBuf[off + 5]
  const u1x = obbBuf[off + 6], u1y = obbBuf[off + 7], u1z = obbBuf[off + 8]
  const u2x = obbBuf[off + 9], u2y = obbBuf[off + 10], u2z = obbBuf[off + 11]

  let tLo = tMin
  let tHi = tMax

  const p0 = px * u0x + py * u0y + pz * u0z
  const q0 = dx * u0x + dy * u0y + dz * u0z
  if (Math.abs(q0) < 1e-15) {
    if (p0 < -h0 || p0 > h0) return false
  } else {
    const inv = 1 / q0
    let t1 = (-h0 - p0) * inv
    let t2 = (h0 - p0) * inv
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
    if (t1 > tLo) tLo = t1
    if (t2 < tHi) tHi = t2
    if (tLo > tHi) return false
  }

  const p1 = px * u1x + py * u1y + pz * u1z
  const q1 = dx * u1x + dy * u1y + dz * u1z
  if (Math.abs(q1) < 1e-15) {
    if (p1 < -h1 || p1 > h1) return false
  } else {
    const inv = 1 / q1
    let t1 = (-h1 - p1) * inv
    let t2 = (h1 - p1) * inv
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
    if (t1 > tLo) tLo = t1
    if (t2 < tHi) tHi = t2
    if (tLo > tHi) return false
  }

  const p2 = px * u2x + py * u2y + pz * u2z
  const q2 = dx * u2x + dy * u2y + dz * u2z
  if (Math.abs(q2) < 1e-15) {
    if (p2 < -h2 || p2 > h2) return false
  } else {
    const inv = 1 / q2
    let t1 = (-h2 - p2) * inv
    let t2 = (h2 - p2) * inv
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp }
    if (t1 > tLo) tLo = t1
    if (t2 < tHi) tHi = t2
    if (tLo > tHi) return false
  }

  _rayIntervalOut[0] = tLo
  _rayIntervalOut[1] = tHi
  return true
}

/**
 * Full 15-axis OBB signed overlap/separation without early exit on negative axes.
 * Returns `> 0` penetration depth when overlapping (identical to `satOBBScalar`),
 * or `<= 0` equal to `-maxSeparatingAxisGap` when separated (eliminates early-exit
 * under-reporting of diagonal or vertical separation).
 */
function satOBBSigned(a, oa, b, ob) {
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

  const t0 = dx * a0x + dy * a0y + dz * a0z
  const t1 = dx * a1x + dy * a1y + dz * a1z
  const t2 = dx * a2x + dy * a2y + dz * a2z

  const r00 = a0x * b0x + a0y * b0y + a0z * b0z, ar00 = r00 < 0 ? -r00 : r00
  const r01 = a0x * b1x + a0y * b1y + a0z * b1z, ar01 = r01 < 0 ? -r01 : r01
  const r02 = a0x * b2x + a0y * b2y + a0z * b2z, ar02 = r02 < 0 ? -r02 : r02

  const r10 = a1x * b0x + a1y * b0y + a1z * b0z, ar10 = r10 < 0 ? -r10 : r10
  const r11 = a1x * b1x + a1y * b1y + a1z * b1z, ar11 = r11 < 0 ? -r11 : r11
  const r12 = a1x * b2x + a1y * b2y + a1z * b2z, ar12 = r12 < 0 ? -r12 : r12

  const r20 = a2x * b0x + a2y * b0y + a2z * b0z, ar20 = r20 < 0 ? -r20 : r20
  const r21 = a2x * b1x + a2y * b1y + a2z * b1z, ar21 = r21 < 0 ? -r21 : r21
  const r22 = a2x * b2x + a2y * b2y + a2z * b2z, ar22 = r22 < 0 ? -r22 : r22

  let minOv = Infinity
  let ov, dVal, lenSq

  // Axes 0..2: A0, A1, A2
  dVal = t0 < 0 ? -t0 : t0
  ov = ah0 + bh0 * ar00 + bh1 * ar01 + bh2 * ar02 - dVal
  if (ov < minOv) minOv = ov

  dVal = t1 < 0 ? -t1 : t1
  ov = ah1 + bh0 * ar10 + bh1 * ar11 + bh2 * ar12 - dVal
  if (ov < minOv) minOv = ov

  dVal = t2 < 0 ? -t2 : t2
  ov = ah2 + bh0 * ar20 + bh1 * ar21 + bh2 * ar22 - dVal
  if (ov < minOv) minOv = ov

  // Axes 3..5: B0, B1, B2
  dVal = t0 * r00 + t1 * r10 + t2 * r20
  if (dVal < 0) dVal = -dVal
  ov = ah0 * ar00 + ah1 * ar10 + ah2 * ar20 + bh0 - dVal
  if (ov < minOv) minOv = ov

  dVal = t0 * r01 + t1 * r11 + t2 * r21
  if (dVal < 0) dVal = -dVal
  ov = ah0 * ar01 + ah1 * ar11 + ah2 * ar21 + bh1 - dVal
  if (ov < minOv) minOv = ov

  dVal = t0 * r02 + t1 * r12 + t2 * r22
  if (dVal < 0) dVal = -dVal
  ov = ah0 * ar02 + ah1 * ar12 + ah2 * ar22 + bh2 - dVal
  if (ov < minOv) minOv = ov

  // Axes 6..14: cross products
  lenSq = r10 * r10 + r20 * r20
  if (lenSq >= 1e-18) {
    dVal = t2 * r10 - t1 * r20; if (dVal < 0) dVal = -dVal
    ov = (ah1 * ar20 + ah2 * ar10 + bh1 * ar02 + bh2 * ar01 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r11 * r11 + r21 * r21
  if (lenSq >= 1e-18) {
    dVal = t2 * r11 - t1 * r21; if (dVal < 0) dVal = -dVal
    ov = (ah1 * ar21 + ah2 * ar11 + bh0 * ar02 + bh2 * ar00 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r12 * r12 + r22 * r22
  if (lenSq >= 1e-18) {
    dVal = t2 * r12 - t1 * r22; if (dVal < 0) dVal = -dVal
    ov = (ah1 * ar22 + ah2 * ar12 + bh0 * ar01 + bh1 * ar00 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r20 * r20 + r00 * r00
  if (lenSq >= 1e-18) {
    dVal = t0 * r20 - t2 * r00; if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar20 + ah2 * ar00 + bh1 * ar12 + bh2 * ar11 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r21 * r21 + r01 * r01
  if (lenSq >= 1e-18) {
    dVal = t0 * r21 - t2 * r01; if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar21 + ah2 * ar01 + bh0 * ar12 + bh2 * ar10 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r22 * r22 + r02 * r02
  if (lenSq >= 1e-18) {
    dVal = t0 * r22 - t2 * r02; if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar22 + ah2 * ar02 + bh0 * ar11 + bh1 * ar10 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r00 * r00 + r10 * r10
  if (lenSq >= 1e-18) {
    dVal = t1 * r00 - t0 * r10; if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar10 + ah1 * ar00 + bh1 * ar22 + bh2 * ar21 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r01 * r01 + r11 * r11
  if (lenSq >= 1e-18) {
    dVal = t1 * r01 - t0 * r11; if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar11 + ah1 * ar01 + bh0 * ar22 + bh2 * ar20 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }
  lenSq = r02 * r02 + r12 * r12
  if (lenSq >= 1e-18) {
    dVal = t1 * r02 - t0 * r12; if (dVal < 0) dVal = -dVal
    ov = (ah0 * ar12 + ah1 * ar02 + bh0 * ar21 + bh1 * ar20 - dVal) / Math.sqrt(lenSq)
    if (ov < minOv) minOv = ov
  }

  return minOv
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION B: Reusable Zero-GC Buffers & Scene Extraction Helpers
// ═════════════════════════════════════════════════════════════════════════════

export const FIG_CAP_STRIDE = 8
export const FIG_CAP_COUNT = 15
export const FIG_CAP_NAMES = Object.freeze([
  'head',
  'torsoUpper',
  'torsoLower',
  'upperArmR',
  'upperArmL',
  'forearmR',
  'forearmL',
  'handR',
  'handL',
  'thighR',
  'thighL',
  'shinR',
  'shinL',
  'footR',
  'footL',
])

const RIG_ANKLE_Y = 0.096
const RIG_BALL_Z = 0.118

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
const round = (x, d = 4) => {
  const f = 10 ** d
  return Math.round(x * f) / f
}

const _colSurfGrid = new SpatialHash2D({ cellSize: 1.0, buckets: 2048 })
const _colPropGrid = new SpatialHash2D({ cellSize: 0.5, buckets: 4096 })
const _colAllPropGrid = new SpatialHash2D({ cellSize: 0.5, buckets: 4096 })
const _colFurnGrid = new SpatialHash2D({ cellSize: 0.6, buckets: 2048 })
const _colFigGrid = new SpatialHash2D({ cellSize: 1.0, buckets: 512 })

let _colCandBuf = new Int32Array(256)
let _colPropObbBuf = new Float64Array(256 * OBB_STRIDE)
let _colPropAabbBuf = new Float64Array(256 * 6)
let _colFurnObbBuf = new Float64Array(256 * OBB_STRIDE)
let _colFurnAabbBuf = new Float64Array(256 * 6)
let _colFigCapBuf = new Float64Array(16 * FIG_CAP_COUNT * FIG_CAP_STRIDE)

const _interpObb = new Float64Array(OBB_STRIDE)
const _prevCorners = new Float64Array(9 * 3)
const _curCorners = new Float64Array(9 * 3)
const _tmpV0 = new THREE.Vector3()
const _tmpV1 = new THREE.Vector3()
const _tmpMatA = new THREE.Matrix4()
const _tmpMatB = new THREE.Matrix4()
const _tmpBoxMin = new THREE.Vector3()
const _tmpBoxMax = new THREE.Vector3()
const _probeCache = new WeakMap()

function ensureFloat64(buf, minLen) {
  if (buf.length >= minLen) return buf
  let cap = buf.length || 64
  while (cap < minLen) cap <<= 1
  return new Float64Array(cap)
}

function ensureInt32(buf, minLen) {
  if (buf.length >= minLen) return buf
  let cap = buf.length || 64
  while (cap < minLen) cap <<= 1
  return new Int32Array(cap)
}

function insertionSortSlice(arr, n) {
  for (let i = 1; i < n; i++) {
    const key = arr[i]
    let j = i - 1
    while (j >= 0 && arr[j] > key) {
      arr[j + 1] = arr[j]
      j--
    }
    arr[j + 1] = key
  }
}

function uniformScale(e) {
  const det =
    e[0] * (e[5] * e[10] - e[6] * e[9]) -
    e[4] * (e[1] * e[10] - e[2] * e[9]) +
    e[8] * (e[1] * e[6] - e[2] * e[5])
  return Math.cbrt(Math.abs(det)) || 1
}

const applyXYZ = (e, x, y, z) => [
  e[0] * x + e[4] * y + e[8] * z + e[12],
  e[1] * x + e[5] * y + e[9] * z + e[13],
  e[2] * x + e[6] * y + e[10] * z + e[14],
]

const applyXZ = (e, x, y, z) => [
  e[0] * x + e[4] * y + e[8] * z + e[12],
  e[2] * x + e[6] * y + e[10] * z + e[14],
]

const isAncestor = (a, o) => {
  for (let p = o; p; p = p.parent) if (p === a) return true
  return false
}

function worldTris(rec) {
  if (rec._tris) return rec._tris
  const src = rec.tag.tris
  const e = rec.e
  const out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2]
    out[i] = e[0] * x + e[4] * y + e[8] * z + e[12]
    out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
    out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
  }
  rec._tris = out
  return out
}

function getShellRanges(rec) {
  if (rec._shellRanges !== undefined) return rec._shellRanges
  let mesh = null
  let meshCount = 0
  const visit = (o) => {
    if (o !== rec.obj && o.userData.nx?.prop) return
    if (o.isMesh && !o.userData.nxNoCollide) {
      mesh = o
      meshCount++
    }
    for (let i = 0; i < o.children.length; i++) visit(o.children[i])
  }
  visit(rec.obj)
  if (meshCount === 1 && Array.isArray(mesh.geometry?.userData?.nxShells) && mesh.geometry.userData.nxShells.length > 0) {
    const shells = mesh.geometry.userData.nxShells
    const totalFloats = rec.tag.tris.length
    const ranges = []
    let covered = 0
    for (let i = 0; i < shells.length; i++) {
      const sh = shells[i]
      const s0 = (sh.start ?? 0) * 3
      const s1 = s0 + (sh.count ?? 0) * 3
      covered += (sh.count ?? 0) * 3
      if (!sh.open && s1 <= totalFloats && s1 - s0 >= 9) {
        ranges.push([s0, s1])
      }
    }
    if (covered === totalFloats && ranges.length > 0) {
      rec._shellRanges = ranges
      return ranges
    }
  }
  rec._shellRanges = null
  return null
}

function pointInsidePropSolid(px, py, pz, rec) {
  const tris = worldTris(rec)
  if (tris.length < 9) return false
  const ranges = getShellRanges(rec)
  if (ranges) {
    for (let i = 0; i < ranges.length; i++) {
      if (pointInClosedMeshWinding(px, py, pz, tris, ranges[i][0], ranges[i][1])) return true
    }
    return false
  }
  return pointInClosedMeshWinding(px, py, pz, tris, 0, tris.length)
}

function propContainedInProp(inner, outer) {
  const trisA = worldTris(inner)
  const nVerts = (trisA.length / 3) | 0
  if (nVerts === 0) return false
  // Test up to 6 well-spaced witness vertices + first triangle centroid (never test
  // inner's OBB center, which lies in empty air for concave shapes like saucers/bowls!)
  const stride = Math.max(1, Math.floor(nVerts / 6))
  let tested = 0
  for (let vi = 0; vi < nVerts && tested < 6; vi += stride) {
    const o = vi * 3
    if (pointInsidePropSolid(trisA[o], trisA[o + 1], trisA[o + 2], outer)) return true
    tested++
  }
  if (trisA.length >= 9) {
    const cx = (trisA[0] + trisA[3] + trisA[6]) / 3
    const cy = (trisA[1] + trisA[4] + trisA[7]) / 3
    const cz = (trisA[2] + trisA[5] + trisA[8]) / 3
    if (pointInsidePropSolid(cx, cy, cz, outer)) return true
  }
  return false
}

function resolveSurfaces(tags) {
  const list = tags.surfaces
  const out = new Array(list.length)
  for (let idx = 0; idx < list.length; idx++) {
    const { obj, tag } = list[idx]
    const e = obj.matrixWorld.elements
    let poly = tag.polygon.map(([x, z]) => applyXZ(e, x, tag.topY, z))
    let classes = tag.classes.slice()
    if (polygonArea(poly) < 0) {
      const n = poly.length
      poly = poly.slice().reverse()
      classes = classes.map((_, j) => tag.classes[(2 * n - 2 - j) % n])
    }
    const s = uniformScale(e)
    let cx = 0, cz = 0
    for (let i = 0; i < tag.polygon.length; i++) {
      cx += tag.polygon[i][0]
      cz += tag.polygon[i][1]
    }
    cx /= tag.polygon.length
    cz /= tag.polygon.length
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < poly.length; i++) {
      const x = poly[i][0], z = poly[i][1]
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    }
    out[idx] = {
      idx,
      id: tag.id,
      type: tag.type,
      obj,
      tag,
      poly,
      classes,
      s,
      minX,
      maxX,
      minZ,
      maxZ,
      topY: applyXYZ(e, cx, tag.topY, cz)[1],
      underApronY: tag.underApronY == null ? null : applyXYZ(e, cx, tag.underApronY, cz)[1],
    }
  }
  return out
}

function resolveProps(tags, obbBufRef, aabbBufRef) {
  const list = tags.props
  const n = list.length
  const obbBuf = ensureFloat64(obbBufRef, n * OBB_STRIDE)
  const aabbBuf = ensureFloat64(aabbBufRef, n * 6)
  const out = new Array(n)

  for (let idx = 0; idx < n; idx++) {
    const { obj, tag } = list[idx]
    const e = obj.matrixWorld.elements
    const s = uniformScale(e)
    const baseHull = convexHull2D(tag.localBaseHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z)))
    const fullHull = convexHull2D(tag.localFullHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z)))
    const [lx, , lz] = localComOf(tag)
    const upright = Math.abs(e[5] / s - 1) < 1e-3

    let minX = tag.localMinX
    let maxX = tag.localMaxX
    let minZ = tag.localMinZ
    let maxZ = tag.localMaxZ
    if (minX === undefined) {
      minX = Infinity; maxX = -Infinity; minZ = Infinity; maxZ = -Infinity
      for (const [x, z] of tag.localFullHull) {
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
      }
    }

    const obbOffset = idx * OBB_STRIDE
    const aabbOffset = idx * 6
    packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, e, obbBuf, obbOffset)
    obbWorldAABB(obbBuf, obbOffset, aabbBuf, aabbOffset)

    const rec = {
      idx,
      id: tag.id,
      obj,
      tag,
      e,
      s,
      baseHull,
      fullHull,
      upright,
      com: applyXZ(e, lx, tag.localMinY, lz),
      bottomY: applyXYZ(e, lx, tag.localMinY, lz)[1],
      topY: applyXYZ(e, lx, tag.localMaxY, lz)[1],
      obbOffset,
      aabbOffset,
      minX: aabbBuf[aabbOffset],
      minY: aabbBuf[aabbOffset + 1],
      minZ: aabbBuf[aabbOffset + 2],
      maxX: aabbBuf[aabbOffset + 3],
      maxY: aabbBuf[aabbOffset + 4],
      maxZ: aabbBuf[aabbOffset + 5],
      support: null,
      stackParent: null,
      rootSurf: null,
      _tris: null,
      _shellRanges: undefined,
    }
    if (!upright) {
      const tris = worldTris(rec)
      let lo = Infinity, hi = -Infinity
      for (let i = 1; i < tris.length; i += 3) {
        if (tris[i] < lo) lo = tris[i]
        if (tris[i] > hi) hi = tris[i]
      }
      rec.bottomY = lo
      rec.topY = hi
    }
    out[idx] = rec
  }
  return { props: out, obbBuf, aabbBuf }
}

function resolveFurniture(tags, obbBufRef, aabbBufRef) {
  const list = tags.furniture
  let totalSolids = 0
  for (let i = 0; i < list.length; i++) totalSolids += list[i].tag.solids.length
  const obbBuf = ensureFloat64(obbBufRef, totalSolids * OBB_STRIDE)
  const aabbBuf = ensureFloat64(aabbBufRef, totalSolids * 6)

  const solidEntries = new Array(totalSolids)
  let sCursor = 0

  const furniture = list.map(({ obj, tag }, furnIdx) => {
    const e = obj.matrixWorld.elements
    let fy0 = Infinity, fy1 = -Infinity
    let fMinX = Infinity, fMaxX = -Infinity, fMinZ = Infinity, fMaxZ = -Infinity
    const allHullPts = []
    const solids = tag.solids.map((sol) => {
      const solidIdx = sCursor++
      const obbOffset = solidIdx * OBB_STRIDE
      const aabbOffset = solidIdx * 6
      packOBB(sol.min[0], sol.min[1], sol.min[2], sol.max[0], sol.max[1], sol.max[2], e, obbBuf, obbOffset)
      obbWorldAABB(obbBuf, obbOffset, aabbBuf, aabbOffset)

      const obb = obbFromBox(sol.min, sol.max, e)
      const corners = obbCorners(obb)
      const minX = aabbBuf[aabbOffset]
      const minY = aabbBuf[aabbOffset + 1]
      const minZ = aabbBuf[aabbOffset + 2]
      const maxX = aabbBuf[aabbOffset + 3]
      const maxY = aabbBuf[aabbOffset + 4]
      const maxZ = aabbBuf[aabbOffset + 5]
      if (minY < fy0) fy0 = minY
      if (maxY > fy1) fy1 = maxY
      if (minX < fMinX) fMinX = minX
      if (maxX > fMaxX) fMaxX = maxX
      if (minZ < fMinZ) fMinZ = minZ
      if (maxZ > fMaxZ) fMaxZ = maxZ
      const hull = convexHull2D(corners.map((c) => [c[0], c[2]]))
      for (let k = 0; k < hull.length; k++) allHullPts.push(hull[k])
      const sRec = {
        solidIdx,
        furnIdx,
        name: sol.name,
        role: sol.role || null,
        localMin: sol.min,
        localMax: sol.max,
        obb,
        obbOffset,
        aabbOffset,
        minX,
        minY,
        minZ,
        maxX,
        maxY,
        maxZ,
        h0: obbBuf[obbOffset + 12],
        h1: obbBuf[obbOffset + 13],
        h2: obbBuf[obbOffset + 14],
        corners,
        hull,
      }
      solidEntries[solidIdx] = sRec
      return sRec
    })
    const hull = convexHull2D(allHullPts)
    return {
      idx: furnIdx,
      id: tag.id,
      obj,
      tag,
      e,
      s: uniformScale(e),
      solids,
      hull,
      minX: fMinX,
      maxX: fMaxX,
      minZ: fMinZ,
      maxZ: fMaxZ,
      y0: fy0,
      y1: fy1,
      seatY: tag.seatY == null ? null : applyXYZ(e, 0, tag.seatY, 0)[1],
    }
  })

  return { furniture, solidEntries, obbBuf, aabbBuf }
}

function discoverFigures(root, explicitFigures) {
  if (Array.isArray(explicitFigures)) return explicitFigures
  if (!root || typeof root.traverse !== 'function') return []
  const found = []
  const seen = new Set()
  root.traverse((o) => {
    const f = o.userData?.figure
    if (f && !seen.has(f)) {
      seen.add(f)
      found.push(f)
    }
  })
  return found
}

// ── Skeletal 15-Capsule Extraction (Zero-GC Into Flat Float64Array) ─────────

function setCap(buf, base, ci, ax, ay, az, bx, by, bz, r, flags = 0) {
  const o = base + ci * FIG_CAP_STRIDE
  buf[o] = ax; buf[o + 1] = ay; buf[o + 2] = az
  buf[o + 3] = bx; buf[o + 4] = by; buf[o + 5] = bz
  buf[o + 6] = r
  buf[o + 7] = flags
}

function worldPt(obj, lx, ly, lz, out) {
  return out.set(lx, ly, lz).applyMatrix4(obj.matrixWorld)
}

function extractFigureCapsules(fig, buf, baseOffset) {
  const root = fig.root
  const body = fig.body || root
  const bodyScale = body ? uniformScale(body.matrixWorld.elements) : (fig.dims?.scale ?? fig.scale ?? 1)
  const build = fig.build ?? 1
  const legFill = 0.94 + 0.06 * build

  // Initialize all 15 slots as inactive (r = -1)
  for (let ci = 0; ci < FIG_CAP_COUNT; ci++) {
    setCap(buf, baseOffset, ci, 0, 0, 0, 0, 0, 0, -1, 0)
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  const expand = (ax, ay, az, bx, by, bz, r) => {
    const x0 = (ax < bx ? ax : bx) - r, x1 = (ax > bx ? ax : bx) + r
    const y0 = (ay < by ? ay : by) - r, y1 = (ay > by ? ay : by) + r
    const z0 = (az < bz ? az : bz) - r, z1 = (az > bz ? az : bz) + r
    if (x0 < minX) minX = x0; if (x1 > maxX) maxX = x1
    if (y0 < minY) minY = y0; if (y1 > maxY) maxY = y1
    if (z0 < minZ) minZ = z0; if (z1 > maxZ) maxZ = z1
  }

  const writeCap = (ci, a, b, r, flags = 0) => {
    setCap(buf, baseOffset, ci, a.x, a.y, a.z, b.x, b.y, b.z, r, flags)
    expand(a.x, a.y, a.z, b.x, b.y, b.z, r)
  }

  // 0: head
  if (fig.head) {
    worldPt(fig.head, 0, -0.024, 0, _tmpV0)
    worldPt(fig.head, 0, 0.024, 0, _tmpV1)
    writeCap(0, _tmpV0, _tmpV1, 0.104 * bodyScale)
  }

  // 1: torsoUpper
  if (fig.thoracic) {
    worldPt(fig.thoracic, 0, 0.04, 0, _tmpV0)
    worldPt(fig.thoracic, 0, 0.24, 0, _tmpV1)
    writeCap(1, _tmpV0, _tmpV1, 0.122 * bodyScale)
  }

  // 2: torsoLower
  if (fig.lumbar || fig.hips) {
    const obj = fig.lumbar || fig.hips
    worldPt(obj, 0, -0.01, 0, _tmpV0)
    worldPt(obj, 0, 0.18, 0, _tmpV1)
    writeCap(2, _tmpV0, _tmpV1, 0.106 * bodyScale)
  }

  // 3..8: arms (0 = right, 1 = left)
  const arms = fig.arms
  if (Array.isArray(arms)) {
    for (let i = 0; i < 2; i++) {
      const arm = arms[i]
      if (!arm) continue
      const uR = 0.054 * legFill * bodyScale
      const fR = 0.044 * legFill * bodyScale
      const hR = 0.015 * bodyScale
      if (arm.shoulder && arm.joint) {
        arm.shoulder.getWorldPosition(_tmpV0)
        arm.joint.getWorldPosition(_tmpV1)
        writeCap(3 + i, _tmpV0, _tmpV1, uR, i)
      }
      if (arm.joint && arm.end) {
        arm.joint.getWorldPosition(_tmpV0)
        arm.end.getWorldPosition(_tmpV1)
        writeCap(5 + i, _tmpV0, _tmpV1, fR, i)
      }
      if (arm.end) {
        // Curl-aware hand length: straight open fingers reach ~0.105 m; clenched handle_grip fist reaches ~0.062 m
        const curl = arm.rig?.curl ?? 0.5
        const curlT = Math.max(0, Math.min(1, curl / 1.45))
        const tipZ = 0.105 - 0.043 * curlT
        const tipY = -0.008 - 0.012 * curlT
        worldPt(arm.end, 0, -0.005, 0.016, _tmpV0)
        if (arm.rig?.articulated) {
          // Articulated hands reach as far as the most distal joint of the middle finger.
          const P = arm.rig.frame.points
          let far = 24
          for (let k = 27; k < 36; k += 3) if (P[k + 2] > P[far + 2]) far = k
          worldPt(arm.rig.root, 0, P[far + 1], P[far + 2], _tmpV1)
        } else {
          worldPt(arm.end, 0, tipY, tipZ, _tmpV1)
        }
        writeCap(7 + i, _tmpV0, _tmpV1, hR, i)
      }
    }
  }

  // 9..14: legs (0 = right, 1 = left)
  const legs = fig.legs
  if (Array.isArray(legs)) {
    for (let i = 0; i < 2; i++) {
      const leg = legs[i]
      if (!leg) continue
      const tR = 0.076 * legFill * bodyScale
      const sR = 0.062 * legFill * bodyScale
      const ftR = 0.024 * bodyScale
      if (leg.shoulder && leg.joint) {
        leg.shoulder.getWorldPosition(_tmpV0)
        leg.joint.getWorldPosition(_tmpV1)
        writeCap(9 + i, _tmpV0, _tmpV1, tR, i)
      }
      if (leg.joint && leg.end) {
        leg.joint.getWorldPosition(_tmpV0)
        leg.end.getWorldPosition(_tmpV1)
        writeCap(11 + i, _tmpV0, _tmpV1, sR, i)
      }
      if (leg.end) {
        worldPt(leg.end, 0, -RIG_ANKLE_Y + 0.026, -0.024, _tmpV0)
        worldPt(leg.end, 0, -RIG_ANKLE_Y + 0.026, RIG_BALL_Z + 0.044, _tmpV1)
        writeCap(13 + i, _tmpV0, _tmpV1, ftR, i)
      }
    }
  }

  let hipsX = 0, hipsY = 0, hipsZ = 0
  if (fig.hips) {
    fig.hips.getWorldPosition(_tmpV0)
    hipsX = _tmpV0.x; hipsY = _tmpV0.y; hipsZ = _tmpV0.z
  } else if (root) {
    root.getWorldPosition(_tmpV0)
    hipsX = _tmpV0.x; hipsY = _tmpV0.y + 0.9 * bodyScale; hipsZ = _tmpV0.z
  }

  return {
    fig,
    name: fig.name || root?.name || 'Figure',
    s: bodyScale,
    baseOffset,
    hipsX,
    hipsY,
    hipsZ,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION C: Core Gate Helpers & Exemption Resolvers
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Returns `true` iff furniture solid `sol` is the supporting surface slab
 * directly underneath `prop` on `surf`.
 */
export function isSupportingSolid(sol, prop, surf, grounding = HARD_COLLISION_LIMITS.grounding) {
  if (!sol || !prop || !surf) return false
  return (
    Math.abs(sol.maxY - surf.topY) <= grounding + 0.005 * prop.s &&
    prop.minY >= surf.topY - grounding - 1e-4
  )
}

function buildExemptionSet(exemptions) {
  if (!exemptions) return null
  if (exemptions instanceof Set) return exemptions
  const set = new Set()
  if (Array.isArray(exemptions)) {
    for (let i = 0; i < exemptions.length; i++) {
      const pair = exemptions[i]
      if (Array.isArray(pair) && pair.length >= 2) {
        set.add(`${pair[0]}|${pair[1]}`)
        set.add(`${pair[1]}|${pair[0]}`)
      }
    }
  }
  return set
}

function isContactExempt(idA, idB, allowA, allowB, exemptSet) {
  if (exemptSet && exemptSet.has(`${idA}|${idB}`)) return true
  if (allowA && allowA.includes(idB)) return true
  if (allowB && allowB.includes(idA)) return true
  return false
}

const INTERACTION_ALLOW_PRESETS = Object.freeze({
  handoff: Object.freeze([['handR', 'handR'], ['handR', 'handL'], ['handL', 'handR'], ['handL', 'handL']]),
  pat: Object.freeze([
    ['handR', 'torsoUpper'], ['handL', 'torsoUpper'],
    ['handR', 'upperArmR'], ['handR', 'upperArmL'],
    ['handL', 'upperArmR'], ['handL', 'upperArmL'],
  ]),
  hug: Object.freeze([
    ['torsoUpper', 'torsoUpper'], ['torsoLower', 'torsoLower'],
    ['handR', 'torsoUpper'], ['handL', 'torsoUpper'],
    ['handR', 'torsoLower'], ['handL', 'torsoLower'],
    ['forearmR', 'torsoUpper'], ['forearmL', 'torsoUpper'],
    ['forearmR', 'torsoLower'], ['forearmL', 'torsoLower'],
    ['upperArmR', 'upperArmL'], ['upperArmL', 'upperArmR'],
    ['head', 'upperArmR'], ['head', 'upperArmL'], ['head', 'torsoUpper'],
  ]),
  kiss: Object.freeze([
    ['head', 'head'],
    ['handR', 'head'], ['handL', 'head'],
    ['handR', 'torsoUpper'], ['handL', 'torsoUpper'],
    ['handR', 'torsoLower'], ['handL', 'torsoLower'],
  ]),
})

function buildInteractionMap(interactions) {
  if (!interactions || !interactions.length) return null
  const map = new Map()
  const stripHead = (s) => (typeof s === 'string' && s.endsWith('.head') ? s.slice(0, -5) : s)
  const addRule = (a, b, allowPairs, maxPenetration) => {
    const keyAB = `${a}|${b}`
    const keyBA = `${b}|${a}`
    let rAB = map.get(keyAB)
    let rBA = map.get(keyBA)
    if (!rAB) { rAB = { handToHand: true, allow: new Set(), maxPenetration: 0 }; map.set(keyAB, rAB) }
    if (!rBA) { rBA = { handToHand: true, allow: new Set(), maxPenetration: 0 }; map.set(keyBA, rBA) }
    if (Number.isFinite(maxPenetration) && maxPenetration > rAB.maxPenetration) {
      rAB.maxPenetration = maxPenetration
      rBA.maxPenetration = maxPenetration
    }
    if (allowPairs) {
      for (let k = 0; k < allowPairs.length; k++) {
        const pair = allowPairs[k]
        if (!Array.isArray(pair) || pair.length < 2) continue
        rAB.allow.add(`${pair[0]}|${pair[1]}`)
        rBA.allow.add(`${pair[1]}|${pair[0]}`)
      }
    }
  }
  for (let i = 0; i < interactions.length; i++) {
    const entry = interactions[i]
    if (Array.isArray(entry) && entry.length >= 2) {
      const a = entry[0], b = entry[1]
      addRule(a, b, null, 0)
      const as = stripHead(a), bs = stripHead(b)
      if (as !== a || bs !== b) addRule(as, bs, null, 0)
    } else if (entry && typeof entry === 'object' && typeof entry.a === 'string' && typeof entry.b === 'string') {
      const a = stripHead(entry.a), b = stripHead(entry.b)
      const preset = entry.kind && INTERACTION_ALLOW_PRESETS[entry.kind] ? INTERACTION_ALLOW_PRESETS[entry.kind] : null
      const maxPen = Number.isFinite(entry.maxPenetration) ? Math.max(0, entry.maxPenetration) : (preset ? 0.012 : 0)
      if (preset) addRule(a, b, preset, maxPen)
      if (Array.isArray(entry.allow)) addRule(a, b, entry.allow, maxPen)
      if (!preset && !Array.isArray(entry.allow)) addRule(a, b, null, maxPen)
    }
  }
  return map
}

function resolveSeatChair(figRec, furniture, opts) {
  const fig = figRec.fig
  const explicitId =
    fig.root?.userData?.seatChairId ||
    opts.figureSeats?.[figRec.name] ||
    null
  if (explicitId) {
    for (let i = 0; i < furniture.length; i++) {
      if (furniture[i].id === explicitId) return furniture[i]
    }
  }

  // Auto-infer occupied seat chair when figure hips sit within chair seat XZ footprint
  // (covers seated posture and sit-to-stand transfer rising directly in front of the seat)
  const s = figRec.s
  const fe = fig.root ? fig.root.matrixWorld.elements : null
  const figFwdX = fe ? fe[8] : 0
  const figFwdZ = fe ? fe[10] : 1
  const figFwdLen = Math.hypot(figFwdX, figFwdZ) || 1
  const fnx = figFwdX / figFwdLen
  const fnz = figFwdZ / figFwdLen

  let best = null
  let bestDist = Infinity
  for (let i = 0; i < furniture.length; i++) {
    const f = furniture[i]
    if (f.tag.kind !== 'chair') continue
    const seatedHeight = f.seatY != null && figRec.hipsY >= f.seatY - 0.05 * s && figRec.hipsY <= f.seatY + 0.35 * s
    const ce = f.e
    const cFwdLen = Math.hypot(ce[8], ce[10]) || 1
    const aligned = (fnx * (ce[8] / cFwdLen) + fnz * (ce[10] / cFwdLen)) > 0.5
    if (!seatedHeight && !aligned) continue

    const margin = seatedHeight ? 0.15 * s : 0.08 * s
    if (
      figRec.hipsX < f.minX - margin || figRec.hipsX > f.maxX + margin ||
      figRec.hipsZ < f.minZ - margin || figRec.hipsZ > f.maxZ + margin
    ) continue
    const cx = (f.minX + f.maxX) * 0.5
    const cz = (f.minZ + f.maxZ) * 0.5
    const d = Math.hypot(figRec.hipsX - cx, figRec.hipsZ - cz)
    if (d < bestDist) {
      bestDist = d
      best = f
    }
  }
  return best
}

function collectActiveGraspIds(fig, handIdx) {
  const ids = new Set()
  const addRef = (ref) => {
    if (!ref) return
    if (typeof ref === 'string') {
      ids.add(ref)
      return
    }
    if (ref.id && typeof ref.id === 'string') ids.add(ref.id)
    const obj = ref.isObject3D ? ref : (ref.obj?.isObject3D ? ref.obj : ref.anchor?.isObject3D ? ref.anchor : null)
    for (let o = obj; o; o = o.parent) {
      if (o.userData?.nx?.furniture?.id) ids.add(o.userData.nx.furniture.id)
      if (o.userData?.nx?.prop?.id) ids.add(o.userData.nx.prop.id)
      if (o.name) ids.add(o.name)
    }
  }

  const pose = fig.pose
  if (Array.isArray(pose?.gripTargets)) {
    for (let i = 0; i < pose.gripTargets.length; i++) {
      const g = pose.gripTargets[i]
      if (g && (g.hand == null || g.hand === handIdx)) addRef(g)
    }
  }
  const stHand = fig.state?.hands?.[handIdx]
  if (stHand?.grip) addRef(stHand.grip)
  if (stHand?.gripAnchor) addRef(stHand.gripAnchor)
  const pHand = pose?.hands?.[handIdx]
  if (pHand?.grip) addRef(pHand.grip)
  if (pHand?.gripAnchor) addRef(pHand.gripAnchor)

  const udGrasps = fig.root?.userData?.activeGrasps
  if (udGrasps) {
    if (Array.isArray(udGrasps)) {
      for (let i = 0; i < udGrasps.length; i++) {
        const g = udGrasps[i]
        if (typeof g === 'string') ids.add(g)
        else if (g && (g.hand == null || g.hand === handIdx)) addRef(g)
      }
    } else if (udGrasps[handIdx]) {
      addRef(udGrasps[handIdx])
    }
  }
  return ids
}

function isPairedDeskTopForHand(figRec, handIdx, f, sol, seatChair, surfById, surfaces) {
  const s = figRec.s
  // Case 1: occupied chair declares `pairedSurfaceId` owned by furniture `f`
  if (seatChair?.tag?.pairedSurfaceId) {
    const surf = surfById.get(seatChair.tag.pairedSurfaceId)
    if (surf && isAncestor(f.obj, surf.obj)) {
      if (Math.abs(sol.maxY - surf.topY) <= 0.015 * s) return true
    }
  }
  // Case 2: active hand has `elbowFloor` matching a support surface slab owned by `f`
  const stHand = figRec.fig.state?.hands?.[handIdx]
  const pHand = figRec.fig.pose?.hands?.[handIdx]
  const elbowFloor = stHand?.elbowFloor ?? pHand?.floor ?? null
  if (elbowFloor != null) {
    for (let i = 0; i < surfaces.length; i++) {
      const surf = surfaces[i]
      if (surf.type === 'floor') continue
      if (!isAncestor(f.obj, surf.obj)) continue
      if (
        Math.abs(sol.maxY - surf.topY) <= 0.015 * s &&
        elbowFloor >= surf.topY - 0.01 * s &&
        elbowFloor <= surf.topY + 0.08 * s
      ) {
        return true
      }
    }
  }
  return false
}

function isChairExemptCapsule(ci) {
  // torsoLower (2), upperArm (3,4), forearm (5,6), thigh (9,10), shin (11,12), foot (13,14)
  return ci === 2 || ci === 3 || ci === 4 || ci === 5 || ci === 6 || ci >= 9
}

function isMeshNarrowphaseHit(fig, ci, f, sol, inset) {
  let mesh = null
  if (ci === 3 || ci === 4) mesh = fig.arms?.[ci - 3]?.a
  else if (ci === 5 || ci === 6) mesh = fig.arms?.[ci - 5]?.b
  else if (ci === 7 || ci === 8) mesh = fig.arms?.[ci - 7]?.rig?.mitt
  else if (ci === 9 || ci === 10) mesh = fig.legs?.[ci - 9]?.a
  else if (ci === 11 || ci === 12) mesh = fig.legs?.[ci - 11]?.b
  if (!mesh || !mesh.isMesh || !mesh.geometry) return true

  const hx = (sol.localMax[0] - sol.localMin[0]) * 0.5
  const hy = (sol.localMax[1] - sol.localMin[1]) * 0.5
  const hz = (sol.localMax[2] - sol.localMin[2]) * 0.5
  const minH = Math.min(hx, hy, hz)
  const effInset = Math.max(0, Math.min(inset, minH * 0.5))
  if (minH - effInset <= 0) return true

  let probe = _probeCache.get(mesh.geometry)
  if (!probe) {
    probe = createTriangleBoxProbe(mesh.geometry)
    _probeCache.set(mesh.geometry, probe)
  }
  _tmpMatA.copy(f.obj.matrixWorld).invert()
  _tmpMatB.multiplyMatrices(_tmpMatA, mesh.matrixWorld)
  _tmpBoxMin.set(sol.localMin[0], sol.localMin[1], sol.localMin[2])
  _tmpBoxMax.set(sol.localMax[0], sol.localMax[1], sol.localMax[2])
  return probe(_tmpMatB, _tmpBoxMin, _tmpBoxMax, effInset)
}

function separationFix(aCom, aId, bCom, bId, amount, moveFirstOnly = false) {
  const dx = aCom[0] - bCom[0]
  const dz = aCom[1] - bCom[1]
  const len = Math.hypot(dx, dz) || 1
  const k = moveFirstOnly ? 1 : 0.5
  return {
    action: 'separate',
    ids: [aId, bId],
    world: [round((dx / len) * amount * k), 0, round((dz / len) * amount * k)],
  }
}

// ── Gram–Schmidt Interpolated OBB & 9-Point Corner Extraction for Swept CCD ─

function fillCenterAndCorners(obbBuf, off, out) {
  const cx = obbBuf[off], cy = obbBuf[off + 1], cz = obbBuf[off + 2]
  const u0x = obbBuf[off + 3] * obbBuf[off + 12]
  const u0y = obbBuf[off + 4] * obbBuf[off + 12]
  const u0z = obbBuf[off + 5] * obbBuf[off + 12]
  const u1x = obbBuf[off + 6] * obbBuf[off + 13]
  const u1y = obbBuf[off + 7] * obbBuf[off + 13]
  const u1z = obbBuf[off + 8] * obbBuf[off + 13]
  const u2x = obbBuf[off + 9] * obbBuf[off + 14]
  const u2y = obbBuf[off + 10] * obbBuf[off + 14]
  const u2z = obbBuf[off + 11] * obbBuf[off + 14]

  // Point 0: center
  out[0] = cx; out[1] = cy; out[2] = cz
  // Points 1..8: 8 OBB corners
  for (let i = 0; i < 8; i++) {
    const s0 = (i & 1) ? 1 : -1
    const s1 = (i & 2) ? 1 : -1
    const s2 = (i & 4) ? 1 : -1
    const k = (i + 1) * 3
    out[k] = cx + s0 * u0x + s1 * u1x + s2 * u2x
    out[k + 1] = cy + s0 * u0y + s1 * u1y + s2 * u2y
    out[k + 2] = cz + s0 * u0z + s1 * u1z + s2 * u2z
  }
}

function interpolateOBB(a, oa, b, ob, t, out) {
  const omt = 1 - t
  out[0] = a[oa] * omt + b[ob] * t
  out[1] = a[oa + 1] * omt + b[ob + 1] * t
  out[2] = a[oa + 2] * omt + b[ob + 2] * t

  // u0 with antipodal sign alignment
  const dot0 = a[oa + 3] * b[ob + 3] + a[oa + 4] * b[ob + 4] + a[oa + 5] * b[ob + 5]
  const s0 = dot0 < 0 ? -1 : 1
  let u0x = a[oa + 3] * omt + b[ob + 3] * s0 * t
  let u0y = a[oa + 4] * omt + b[ob + 4] * s0 * t
  let u0z = a[oa + 5] * omt + b[ob + 5] * s0 * t
  let l0 = Math.hypot(u0x, u0y, u0z)
  if (l0 < 1e-12) { u0x = a[oa + 3]; u0y = a[oa + 4]; u0z = a[oa + 5]; l0 = 1 }
  u0x /= l0; u0y /= l0; u0z /= l0

  // u1 orthogonalized via Gram-Schmidt against u0
  const dot1 = a[oa + 6] * b[ob + 6] + a[oa + 7] * b[ob + 7] + a[oa + 8] * b[ob + 8]
  const s1 = dot1 < 0 ? -1 : 1
  let u1x = a[oa + 6] * omt + b[ob + 6] * s1 * t
  let u1y = a[oa + 7] * omt + b[ob + 7] * s1 * t
  let u1z = a[oa + 8] * omt + b[ob + 8] * s1 * t
  const proj = u1x * u0x + u1y * u0y + u1z * u0z
  u1x -= proj * u0x; u1y -= proj * u0y; u1z -= proj * u0z
  let l1 = Math.hypot(u1x, u1y, u1z)
  if (l1 < 1e-12) {
    // Pick arbitrary orthogonal vector
    if (Math.abs(u0x) < 0.9) { u1x = 0; u1y = -u0z; u1z = u0y }
    else { u1x = -u0z; u1y = 0; u1z = u0x }
    l1 = Math.hypot(u1x, u1y, u1z) || 1
  }
  u1x /= l1; u1y /= l1; u1z /= l1

  // u2 = u0 x u1 (orthonormal)
  const u2x = u0y * u1z - u0z * u1y
  const u2y = u0z * u1x - u0x * u1z
  const u2z = u0x * u1y - u0y * u1x

  out[3] = u0x; out[4] = u0y; out[5] = u0z
  out[6] = u1x; out[7] = u1y; out[8] = u1z
  out[9] = u2x; out[10] = u2y; out[11] = u2z
  out[12] = a[oa + 12] * omt + b[ob + 12] * t
  out[13] = a[oa + 13] * omt + b[ob + 13] * t
  out[14] = a[oa + 14] * omt + b[ob + 14] * t
  return out
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION D: Public Collision State Snapshot, Auditor & Stateful Multi-Frame Probe
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Captures a zero-GC reusable snapshot of all held/dynamic prop OBBs and figure
 * skeletal capsules for frame-to-frame swept tunneling CCD (`SWEPT_TUNNELING_COLLISION`).
 */
export function snapshotCollisionState(root, figures = null, out = null) {
  root.updateMatrixWorld(true)
  const tags = collectTags(root)
  const figs = discoverFigures(root, figures)

  const snap = out || {
    props: new Map(),
    figures: new Map(),
    _propPool: [],
    _figPool: [],
  }
  snap.props.clear()
  snap.figures.clear()

  let pSlot = 0
  for (let i = 0; i < tags.props.length; i++) {
    const { obj, tag } = tags.props[i]
    if (!tag.held && !tag.dynamic) continue
    let obb = snap._propPool[pSlot]
    if (!obb) {
      obb = new Float64Array(OBB_STRIDE)
      snap._propPool[pSlot] = obb
    }
    pSlot++
    let minX = tag.localMinX, maxX = tag.localMaxX, minZ = tag.localMinZ, maxZ = tag.localMaxZ
    if (minX === undefined) {
      minX = Infinity; maxX = -Infinity; minZ = Infinity; maxZ = -Infinity
      for (const [x, z] of tag.localFullHull) {
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
      }
    }
    packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, obj.matrixWorld.elements, obb, 0)
    snap.props.set(tag.id, obb)
  }

  for (let fi = 0; fi < figs.length; fi++) {
    let rec = snap._figPool[fi]
    if (!rec) {
      rec = { s: 1, caps: new Float64Array(FIG_CAP_COUNT * FIG_CAP_STRIDE) }
      snap._figPool[fi] = rec
    }
    const info = extractFigureCapsules(figs[fi], rec.caps, 0)
    rec.s = info.s
    snap.figures.set(info.name, rec)
  }

  return snap
}

/**
 * Runs all 8 hard collision gates over `root` in its current pose.
 *
 * @param {THREE.Object3D} root
 * @param {object} [opts] - `{ profile: 'default'|'hard'|'strict', limits, figures, previous,
 *   contactExemptions, figureSeats, floorFurnitureIds, interactions, figureMeshNarrowphase,
 *   skipFurnitureOverlap }`
 */
export function auditCollisions(root, opts = {}) {
  const started = now()
  const L = resolveCollisionLimits(opts)
  root.updateMatrixWorld(true)

  const tags = collectTags(root)
  const surfaces = resolveSurfaces(tags)
  const propRes = resolveProps(tags, _colPropObbBuf, _colPropAabbBuf)
  const props = propRes.props
  _colPropObbBuf = propRes.obbBuf
  _colPropAabbBuf = propRes.aabbBuf

  const furnRes = resolveFurniture(tags, _colFurnObbBuf, _colFurnAabbBuf)
  const furniture = furnRes.furniture
  const solidEntries = furnRes.solidEntries
  _colFurnObbBuf = furnRes.obbBuf
  _colFurnAabbBuf = furnRes.aabbBuf

  const figures = discoverFigures(root, opts.figures)
  const contactExemptSet = buildExemptionSet(opts.contactExemptions)
  const interactionMap = buildInteractionMap(opts.interactions)
  const floorFurnSet = Array.isArray(opts.floorFurnitureIds) ? new Set(opts.floorFurnitureIds) : null

  const violations = []
  const add = (code, data) => {
    violations.push({ code, severity: 'hard', ...data })
  }

  // Index surfaces & props and resolve support/stack relations
  const propById = new Map()
  for (let i = 0; i < props.length; i++) propById.set(props[i].id, props[i])
  const surfById = new Map()
  for (let i = 0; i < surfaces.length; i++) surfById.set(surfaces[i].id, surfaces[i])

  const refScale = props.length > 0 ? props[0].s : (surfaces.length > 0 ? surfaces[0].s : 1)
  _colSurfGrid.clear(Math.max(0.5, 1.0 * refScale))
  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i]
    _colSurfGrid.insert(i, s.minX, s.minZ, s.maxX, s.maxZ)
  }
  _colCandBuf = ensureInt32(_colCandBuf, Math.max(surfaces.length, props.length, solidEntries.length, figures.length, 64))

  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (p.tag.stackParentId) {
      const parent = propById.get(p.tag.stackParentId)
      if (parent) {
        p.stackParent = parent
        if (!p.tag.held) p.support = { kind: 'stack', key: 'stack:' + parent.id }
      }
      if (!p.tag.held) continue
    }
    if (p.tag.held || p.tag.mounted) continue

    let best = null
    if (p.tag.restOn) {
      const s = surfById.get(p.tag.restOn)
      if (s) {
        const inside = pointInConvex(p.com, s.poly, 1e-9)
        const d = p.bottomY - s.topY
        best = { surf: s, d, score: Math.abs(d) + (inside ? 0 : 0.02) }
      }
    } else {
      const nCand = _colSurfGrid.queryInto(p.minX - 1e-3, p.minZ - 1e-3, p.maxX + 1e-3, p.maxZ + 1e-3, _colCandBuf)
      for (let ci = 0; ci < nCand; ci++) {
        const s = surfaces[_colCandBuf[ci]]
        const inside = pointInConvex(p.com, s.poly, 1e-9)
        if (!inside && !(convexGap(p.baseHull, s.poly) < 0)) continue
        const d = p.bottomY - s.topY
        if (d < -0.05) continue
        const score = Math.abs(d) + (inside ? 0 : 0.02)
        if (!best || score < best.score) best = { surf: s, d, score }
      }
    }
    if (best && best.d <= 0.25 * p.s) {
      p.support = { kind: 'surface', key: 'surface:' + best.surf.id, surf: best.surf }
    }
  }

  for (let pi = 0; pi < props.length; pi++) {
    let cur = props[pi]
    let hops = 0
    while (cur && hops < 16) {
      if (cur.support?.surf) {
        props[pi].rootSurf = cur.support.surf
        break
      }
      cur = cur.stackParent
      hops++
    }
  }

  const stackRelated = (a, b) => {
    for (let p = a, k = 0; p && k < 16; p = p.stackParent, k++) if (p === b) return true
    for (let p = b, k = 0; p && k < 16; p = p.stackParent, k++) if (p === a) return true
    return false
  }

  // Build spatial hash grids
  _colFurnGrid.clear(Math.max(0.4, 0.6 * refScale))
  for (let i = 0; i < solidEntries.length; i++) {
    const sol = solidEntries[i]
    _colFurnGrid.insert(i, sol.minX, sol.minZ, sol.maxX, sol.maxZ)
  }

  _colPropGrid.clear(Math.max(0.25, 0.5 * refScale))
  _colAllPropGrid.clear(Math.max(0.25, 0.5 * refScale))
  for (let i = 0; i < props.length; i++) {
    const p = props[i]
    _colAllPropGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)
    if (!p.tag.held) _colPropGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)
  }

  // ── GATE 1: Parent-Furniture Solid Check (`PARENT_FURNITURE_CLIP`) ────────
  const reportedParentSolid = new Set()
  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (p.tag.held) continue
    const nCand = _colFurnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
    if (nCand === 0) continue
    if (nCand > 1) insertionSortSlice(_colCandBuf, nCand)
    reportedParentSolid.clear()

    for (let ci = 0; ci < nCand; ci++) {
      const sol = solidEntries[_colCandBuf[ci]]
      if (sol.role === 'enclosure') continue
      if (p.minY > sol.maxY || p.maxY < sol.minY) continue
      const f = furniture[sol.furnIdx]
      const isParent = isAncestor(f.obj, p.obj) || (p.rootSurf && isAncestor(f.obj, p.rootSurf.obj))
      if (!isParent) continue
      if (p.rootSurf && isSupportingSolid(sol, p, p.rootSurf, L.grounding)) continue
      if (isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet)) continue

      const minSolHalf = Math.min(sol.h0, sol.h1, sol.h2)
      const effSlack = minSolHalf > 0 ? Math.min(L.intersectionSlack, minSolHalf * 0.5) : 0
      const depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colFurnObbBuf, sol.obbOffset)
      if (depth <= effSlack) continue

      const tris = worldTris(p)
      let hit = trisInsideBoxThinSafe(tris, _colFurnObbBuf, sol.obbOffset, L.intersectionSlack)
      if (!hit) {
        const sOff = sol.obbOffset
        hit = pointInsidePropSolid(_colFurnObbBuf[sOff], _colFurnObbBuf[sOff + 1], _colFurnObbBuf[sOff + 2], p)
      }
      if (!hit) continue

      const dedupKey = `${f.idx}:${sol.name}`
      if (reportedParentSolid.has(dedupKey)) continue
      reportedParentSolid.add(dedupKey)
      add('PARENT_FURNITURE_CLIP', {
        ids: [p.id, f.id],
        solid: sol.name,
        measured: round(depth),
        required: 0,
        message: `${p.id} penetrates parent furniture ${f.id} (${sol.name}) by ${round(depth * 1000, 1)} mm`,
        suggestedFix: separationFix(p.com, p.id, polygonCentroid(sol.hull), f.id, depth + 0.01 * p.s, true),
      })
    }
  }

  // ── GATE 2 (Standalone): Hardened Furniture-vs-Furniture Overlap ──────────
  if (!opts.skipFurnitureOverlap) {
    const pairWorst = new Map()
    for (let si = 0; si < solidEntries.length; si++) {
      const sa = solidEntries[si]
      if (sa.role === 'enclosure') continue
      const a = furniture[sa.furnIdx]
      const nCand = _colFurnGrid.queryInto(sa.minX, sa.minZ, sa.maxX, sa.maxZ, _colCandBuf)
      for (let ci = 0; ci < nCand; ci++) {
        const sb = solidEntries[_colCandBuf[ci]]
        if (sb.furnIdx <= sa.furnIdx || sb.role === 'enclosure') continue
        if (sa.minY > sb.maxY || sa.maxY < sb.minY) continue
        const b = furniture[sb.furnIdx]
        if (isContactExempt(a.id, b.id, a.tag.allowContactWith, b.tag.allowContactWith, contactExemptSet)) continue
        if (isAncestor(a.obj, b.obj) || isAncestor(b.obj, a.obj)) continue
        const depth = satOBBScalar(_colFurnObbBuf, sa.obbOffset, _colFurnObbBuf, sb.obbOffset)
        if (depth <= 0) continue
        const key = sa.furnIdx * 1048576 + sb.furnIdx
        const prev = pairWorst.get(key)
        if (!prev || depth > prev.depth) {
          pairWorst.set(key, { fa: a, fb: b, depth, pair: [sa.name, sb.name] })
        }
      }
    }
    for (const rec of pairWorst.values()) {
      const { fa: a, fb: b, depth: worst, pair } = rec
      const tol = a.tag.cabinetry || b.tag.cabinetry ? L.cabinetryOverlap : L.furnitureOverlap
      if (worst > tol) {
        const chair = a.tag.kind === 'chair' || b.tag.kind === 'chair'
        add(chair ? 'CHAIR_LEG_CLIP' : 'FURNITURE_OVERLAP', {
          ids: [a.id, b.id],
          solids: pair,
          measured: round(worst),
          required: tol,
          message: `${a.id} (${pair[0]}) and ${b.id} (${pair[1]}) overlap by ${round(worst * 1000, 1)} mm (limit ${round(tol * 1000, 2)} mm)`,
          suggestedFix: separationFix(polygonCentroid(a.hull), a.id, polygonCentroid(b.hull), b.id, worst + 0.01),
        })
      }
    }
  }

  // ── GATES 3 & 4: Containment, 3D Full-Hull Overlap & Cross-Support Proximity ─
  const maxPairPad = Math.max(L.gapFullHullIndependent, L.gapCrossSupport)
  for (let i = 0; i < props.length; i++) {
    const a = props[i]
    if (a.tag.held) continue
    const pad = maxPairPad * a.s + 0.005
    const nCand = _colPropGrid.queryInto(a.minX - pad, a.minZ - pad, a.maxX + pad, a.maxZ + pad, _colCandBuf, i)
    if (nCand > 1) insertionSortSlice(_colCandBuf, nCand)

    for (let ci = 0; ci < nCand; ci++) {
      const j = _colCandBuf[ci]
      const b = props[j]
      if (b.tag.held || stackRelated(a, b)) continue
      if (isContactExempt(a.id, b.id, a.tag.allowContactWith, b.tag.allowContactWith, contactExemptSet)) continue

      const s = Math.min(a.s, b.s)
      const sameSupport = Boolean(a.support && b.support && a.support.key === b.support.key)
      const aabbOverlap3D =
        a.minX <= b.maxX && a.maxX >= b.minX &&
        a.minY <= b.maxY && a.maxY >= b.minY &&
        a.minZ <= b.maxZ && a.maxZ >= b.minZ

      // Complete containment (PROP_CONTAINED_IN_SOLID): zero surface tri-tri intersections, witness strictly inside solid
      if (aabbOverlap3D) {
        const depth = satOBBScalar(_colPropObbBuf, a.obbOffset, _colPropObbBuf, b.obbOffset)
        if (depth > L.containmentSlack) {
          if (countTriangleIntersections(worldTris(a), worldTris(b), 1) === 0) {
            const aInB = propContainedInProp(a, b)
            const bInA = !aInB && propContainedInProp(b, a)
            if (aInB || bInA) {
              const inner = aInB ? a : b
              const outer = aInB ? b : a
              add('PROP_CONTAINED_IN_SOLID', {
                ids: [inner.id, outer.id],
                measured: round(depth),
                required: 0,
                message: `${inner.id} is completely contained inside solid ${outer.id}`,
                suggestedFix: separationFix(inner.com, inner.id, outer.com, outer.id, depth + L.gapFullHullIndependent * s, true),
              })
              continue
            }
          }
        }
      }

      // Same-support 3D full-hull overlap & crowding (PROP_FULL_HULL_OVERLAP)
      if (sameSupport) {
        if (a.minY < b.maxY - L.intersectionSlack && b.minY < a.maxY - L.intersectionSlack) {
          const row = Boolean(a.tag.shelfRow && a.tag.shelfRow === b.tag.shelfRow)
          const paired = Boolean(a.tag.pairedGroup && a.tag.pairedGroup === b.tag.pairedGroup)
          const needFull = (row ? L.gapFullHullShelfRow : paired ? L.gapFullHullPaired : L.gapFullHullIndependent) * s
          const dxBox = Math.max(0, a.minX - b.maxX, b.minX - a.maxX)
          const dzBox = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ)
          if (dxBox * dxBox + dzBox * dzBox <= (needFull + 1e-4) * (needFull + 1e-4)) {
            const fg = convexGap(a.fullHull, b.fullHull)
            if (fg < -L.fullHullOverlapTol) {
              add('PROP_FULL_HULL_OVERLAP', {
                ids: [a.id, b.id],
                measured: round(fg),
                required: 0,
                message: `${a.id} and ${b.id} upper/full 3D hulls overlap by ${round(-fg * 1000, 1)} mm`,
                suggestedFix: separationFix(a.com, a.id, b.com, b.id, -fg + needFull),
              })
            } else if (fg < needFull - 1e-6) {
              add('PROP_FULL_HULL_OVERLAP', {
                ids: [a.id, b.id],
                measured: round(fg),
                required: round(needFull),
                message: `${a.id} and ${b.id} full hulls stand ${round(fg * 1000, 1)} mm apart; ${round(needFull * 1000, 1)} mm required`,
                suggestedFix: separationFix(a.com, a.id, b.com, b.id, needFull - fg + 0.005 * s),
              })
            }
          }
        }
        continue
      }

      // Cross-support proximity (PROP_CROSS_SUPPORT_PROXIMITY) — 3D AABB broadphase guarded
      const needCross = L.gapCrossSupport * s
      if (
        a.maxX + needCross < b.minX || b.maxX + needCross < a.minX ||
        a.maxZ + needCross < b.minZ || b.maxZ + needCross < a.minZ ||
        a.maxY + needCross < b.minY || b.maxY + needCross < a.minY
      ) continue

      const signedOv = satOBBSigned(_colPropObbBuf, a.obbOffset, _colPropObbBuf, b.obbOffset)
      const sep = -signedOv
      if (sep >= 0 && sep < needCross - 1e-6) {
        add('PROP_CROSS_SUPPORT_PROXIMITY', {
          ids: [a.id, b.id],
          measured: round(sep),
          required: round(needCross),
          message: `cross-support props ${a.id} and ${b.id} come within ${round(sep * 1000, 1)} mm; ${round(needCross * 1000, 1)} mm required`,
          suggestedFix: separationFix(a.com, a.id, b.com, b.id, needCross - sep + 0.005 * s),
        })
      }
    }
  }

  // Non-parent furniture OBB center enclosed inside a non-held prop (PROP_CONTAINED_IN_SOLID)
  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (p.tag.held) continue
    const nCand = _colFurnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
    if (nCand === 0) continue
    if (nCand > 1) insertionSortSlice(_colCandBuf, nCand)
    for (let ci = 0; ci < nCand; ci++) {
      const sol = solidEntries[_colCandBuf[ci]]
      if (sol.role === 'enclosure') continue
      if (p.minY > sol.maxY || p.maxY < sol.minY) continue
      const f = furniture[sol.furnIdx]
      if (isAncestor(f.obj, p.obj) || (p.rootSurf && isAncestor(f.obj, p.rootSurf.obj))) continue
      if (isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet)) continue

      const depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colFurnObbBuf, sol.obbOffset)
      if (depth <= L.containmentSlack) continue
      const sOff = sol.obbOffset
      if (
        !trisInsideBoxThinSafe(worldTris(p), _colFurnObbBuf, sOff, L.intersectionSlack) &&
        pointInsidePropSolid(_colFurnObbBuf[sOff], _colFurnObbBuf[sOff + 1], _colFurnObbBuf[sOff + 2], p)
      ) {
        add('PROP_CONTAINED_IN_SOLID', {
          ids: [p.id, f.id],
          solid: sol.name,
          measured: round(depth),
          required: 0,
          message: `furniture solid ${f.id} (${sol.name}) is completely enclosed inside ${p.id}`,
          suggestedFix: separationFix(p.com, p.id, polygonCentroid(sol.hull), f.id, depth + 0.02 * p.s, true),
        })
      }
    }
  }

  // ── GATE 5: Held / Dynamic Prop Solid Collision (`HELD_PROP_INTERSECTION`) ─
  const reportedHeldFurn = new Set()
  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (!p.tag.held) continue

    // 5a. Held prop vs ALL furniture solids
    const nFurn = _colFurnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
    if (nFurn > 1) insertionSortSlice(_colCandBuf, nFurn)
    reportedHeldFurn.clear()
    for (let ci = 0; ci < nFurn; ci++) {
      const sol = solidEntries[_colCandBuf[ci]]
      if (sol.role === 'enclosure' || reportedHeldFurn.has(sol.furnIdx)) continue
      if (p.minY > sol.maxY || p.maxY < sol.minY) continue
      const f = furniture[sol.furnIdx]
      if (isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet)) continue

      const minSolHalf = Math.min(sol.h0, sol.h1, sol.h2)
      const effSlack = minSolHalf > 0 ? Math.min(L.heldIntersectionSlack, minSolHalf * 0.5) : 0
      const depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colFurnObbBuf, sol.obbOffset)
      if (depth <= effSlack) continue

      const tris = worldTris(p)
      let hit = trisInsideBoxThinSafe(tris, _colFurnObbBuf, sol.obbOffset, L.heldIntersectionSlack)
      if (!hit) {
        const sOff = sol.obbOffset
        hit = pointInsidePropSolid(_colFurnObbBuf[sOff], _colFurnObbBuf[sOff + 1], _colFurnObbBuf[sOff + 2], p)
      }
      if (!hit) continue

      reportedHeldFurn.add(sol.furnIdx)
      add('HELD_PROP_INTERSECTION', {
        ids: [p.id, f.id],
        solid: sol.name,
        measured: round(depth),
        required: 0,
        message: `held prop ${p.id} intersects ${f.id} (${sol.name}) by ${round(depth * 1000, 1)} mm`,
        suggestedFix: separationFix(p.com, p.id, polygonCentroid(sol.hull), f.id, depth + 0.01 * p.s, true),
      })
    }

    // 5b. Held prop vs ALL non-exempt props (resting or other held)
    const nProps = _colAllPropGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
    if (nProps > 1) insertionSortSlice(_colCandBuf, nProps)
    for (let ci = 0; ci < nProps; ci++) {
      const qi = _colCandBuf[ci]
      if (qi === pi) continue
      const q = props[qi]
      if (q.tag.held && qi < pi) continue
      if (p.minY > q.maxY || p.maxY < q.minY) continue
      if (isContactExempt(p.id, q.id, p.tag.allowContactWith, q.tag.allowContactWith, contactExemptSet)) continue

      const depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colPropObbBuf, q.obbOffset)
      if (p.stackParent === q || q.stackParent === p) {
        if (depth <= L.heldContactSlack) continue
      }
      if (depth <= L.heldIntersectionSlack) continue

      const hit =
        countTriangleIntersections(worldTris(p), worldTris(q), 1) > 0 ||
        propContainedInProp(p, q) ||
        propContainedInProp(q, p)
      if (!hit) continue

      add('HELD_PROP_INTERSECTION', {
        ids: [p.id, q.id],
        measured: round(depth),
        required: 0,
        message: `held prop ${p.id} intersects ${q.id} by ${round(depth * 1000, 1)} mm`,
        suggestedFix: separationFix(p.com, p.id, q.com, q.id, depth + 0.01 * p.s, true),
      })
    }
  }

  // ── Extract 15 Skeletal Capsules Per Figure (Shared by Gates 6, 7, 8) ─────
  const nFigs = figures.length
  _colFigCapBuf = ensureFloat64(_colFigCapBuf, Math.max(1, nFigs) * FIG_CAP_COUNT * FIG_CAP_STRIDE)
  const figRecs = new Array(nFigs)
  for (let fi = 0; fi < nFigs; fi++) {
    const rec = extractFigureCapsules(figures[fi], _colFigCapBuf, fi * FIG_CAP_COUNT * FIG_CAP_STRIDE)
    rec.seatChair = resolveSeatChair(rec, furniture, opts)
    rec.graspIds = [collectActiveGraspIds(rec.fig, 0), collectActiveGraspIds(rec.fig, 1)]
    figRecs[fi] = rec
  }

  // ── GATE 6: Figure-to-Solid Collision (`FIGURE_SOLID_COLLISION`) ──────────
  for (let fi = 0; fi < nFigs; fi++) {
    const fRec = figRecs[fi]
    const s = fRec.s
    const base = fRec.baseOffset
    const reportedPair = new Set()

    for (let ci = 0; ci < FIG_CAP_COUNT; ci++) {
      const o = base + ci * FIG_CAP_STRIDE
      const r = _colFigCapBuf[o + 6]
      if (r <= 0) continue
      const ax = _colFigCapBuf[o], ay = _colFigCapBuf[o + 1], az = _colFigCapBuf[o + 2]
      const bx = _colFigCapBuf[o + 3], by = _colFigCapBuf[o + 4], bz = _colFigCapBuf[o + 5]
      const cMinX = (ax < bx ? ax : bx) - r, cMaxX = (ax > bx ? ax : bx) + r
      const cMinY = (ay < by ? ay : by) - r, cMaxY = (ay > by ? ay : by) + r
      const cMinZ = (az < bz ? az : bz) - r, cMaxZ = (az > bz ? az : bz) + r

      const nCand = _colFurnGrid.queryInto(cMinX, cMinZ, cMaxX, cMaxZ, _colCandBuf)
      if (nCand === 0) continue
      if (nCand > 1) insertionSortSlice(_colCandBuf, nCand)

      const isUpperArm = ci === 3 || ci === 4
      const isForearm = ci === 5 || ci === 6
      const isHand = ci === 7 || ci === 8
      const isFoot = ci === 13 || ci === 14
      const handIdx = isUpperArm ? ci - 3 : isForearm ? ci - 5 : isHand ? ci - 7 : -1
      const thresh = r - L.figureSolidSlack * s

      for (let si = 0; si < nCand; si++) {
        const sol = solidEntries[_colCandBuf[si]]
        if (sol.role === 'enclosure') continue
        if (cMinY > sol.maxY || cMaxY < sol.minY) continue
        const f = furniture[sol.furnIdx]

        // Exemption 1: Occupied seat chair
        if (fRec.seatChair && fRec.seatChair.idx === f.idx && isChairExemptCapsule(ci)) continue
        // Exemption 2: Active grasp for this specific hand
        if (isHand && fRec.graspIds[handIdx].has(f.id)) continue
        // Exemption 3: Optional floor furniture plinths/steps for feet
        if (isFoot && floorFurnSet && floorFurnSet.has(f.id)) continue
        // Exemption 4: Explicit contact exemptions
        if (contactExemptSet && contactExemptSet.has(`${fRec.name}|${f.id}`)) continue

        const dSq = distSegmentOBBSq(ax, ay, az, bx, by, bz, _colFurnObbBuf, sol.obbOffset)
        if (thresh <= 0 || dSq >= thresh * thresh) continue

        const dist = Math.sqrt(dSq)
        const pen = r - dist

        // Exemption 5: Paired desk/table top slab for arm/elbow/hand sleeve rest band ONLY
        // Core bone MUST stay >= sol.maxY - figureCoreBoneSlack * s; sleeve compression allowed <= figureSleeveRestBand * s
        if ((isUpperArm || isForearm || isHand) && isPairedDeskTopForHand(fRec, handIdx, f, sol, fRec.seatChair, surfById, surfaces)) {
          const minBoneY = ay < by ? ay : by
          if (minBoneY >= sol.maxY - L.figureCoreBoneSlack * s && pen <= L.figureSleeveRestBand * s) {
            continue
          }
        }

        if (opts.figureMeshNarrowphase && !isMeshNarrowphaseHit(fRec.fig, ci, f, sol, L.figureSolidSlack * s)) {
          continue
        }

        const pairKey = `${f.idx}:${ci}:${sol.name}`
        if (reportedPair.has(pairKey)) continue
        reportedPair.add(pairKey)
        add('FIGURE_SOLID_COLLISION', {
          ids: [fRec.name, f.id],
          part: FIG_CAP_NAMES[ci],
          solid: sol.name,
          measured: round(pen),
          required: round(L.figureSolidSlack * s),
          message: `${fRec.name}.${FIG_CAP_NAMES[ci]} penetrates ${f.id} (${sol.name}) by ${round(pen * 1000, 1)} mm`,
          suggestedFix: separationFix(
            [(ax + bx) * 0.5, (az + bz) * 0.5],
            fRec.name,
            polygonCentroid(sol.hull),
            f.id,
            pen + 0.02 * s,
            true,
          ),
        })
      }
    }
  }

  // ── GATE 7: Figure-to-Figure Collision (`FIGURE_FIGURE_COLLISION`) ────────
  if (nFigs >= 2) {
    _colFigGrid.clear(Math.max(0.8, 1.0 * refScale))
    for (let fi = 0; fi < nFigs; fi++) {
      const f = figRecs[fi]
      if (!Number.isFinite(f.minX)) continue
      _colFigGrid.insert(fi, f.minX, f.minZ, f.maxX, f.maxZ)
    }

    for (let fi = 0; fi < nFigs; fi++) {
      const a = figRecs[fi]
      if (!Number.isFinite(a.minX)) continue
      const pad = L.figureFigureMinGap * a.s + 0.05
      const nCand = _colFigGrid.queryInto(a.minX - pad, a.minZ - pad, a.maxX + pad, a.maxZ + pad, _colCandBuf, fi)
      if (nCand > 1) insertionSortSlice(_colCandBuf, nCand)

      for (let k = 0; k < nCand; k++) {
        const fj = _colCandBuf[k]
        const b = figRecs[fj]
        if (!Number.isFinite(b.minX)) continue
        const minS = Math.min(a.s, b.s)
        const baseGap = L.figureFigureMinGap * minS
        if (a.minY - baseGap > b.maxY || a.maxY + baseGap < b.minY) continue

        const interRule = interactionMap ? interactionMap.get(`${a.name}|${b.name}`) : null
        let worstDeficit = 0
        let worstInfo = null

        for (let ci = 0; ci < FIG_CAP_COUNT; ci++) {
          const oa = a.baseOffset + ci * FIG_CAP_STRIDE
          const rA = _colFigCapBuf[oa + 6]
          if (rA <= 0) continue
          const ax1 = _colFigCapBuf[oa], ay1 = _colFigCapBuf[oa + 1], az1 = _colFigCapBuf[oa + 2]
          const bx1 = _colFigCapBuf[oa + 3], by1 = _colFigCapBuf[oa + 4], bz1 = _colFigCapBuf[oa + 5]
          const aMinX = ax1 < bx1 ? ax1 : bx1, aMaxX = ax1 > bx1 ? ax1 : bx1
          const aMinY = ay1 < by1 ? ay1 : by1, aMaxY = ay1 > by1 ? ay1 : by1
          const aMinZ = az1 < bz1 ? az1 : bz1, aMaxZ = az1 > bz1 ? az1 : bz1
          const aIsHand = ci === 7 || ci === 8
          const nameA = FIG_CAP_NAMES[ci]

          for (let cj = 0; cj < FIG_CAP_COUNT; cj++) {
            const ob = b.baseOffset + cj * FIG_CAP_STRIDE
            const rB = _colFigCapBuf[ob + 6]
            if (rB <= 0) continue
            let gapReq = baseGap
            if (interRule) {
              if (interRule.allow.size > 0 && interRule.allow.has(`${nameA}|${FIG_CAP_NAMES[cj]}`)) {
                gapReq = -interRule.maxPenetration * minS
              } else if (interRule.handToHand && aIsHand && (cj === 7 || cj === 8)) {
                gapReq = 0
              }
            }
            const need = Math.max(0, rA + rB + gapReq)

            const ax2 = _colFigCapBuf[ob], ay2 = _colFigCapBuf[ob + 1], az2 = _colFigCapBuf[ob + 2]
            const bx2 = _colFigCapBuf[ob + 3], by2 = _colFigCapBuf[ob + 4], bz2 = _colFigCapBuf[ob + 5]
            if (aMinX - need > (ax2 > bx2 ? ax2 : bx2) || aMaxX + need < (ax2 < bx2 ? ax2 : bx2)) continue
            if (aMinY - need > (ay2 > by2 ? ay2 : by2) || aMaxY + need < (ay2 < by2 ? ay2 : by2)) continue
            if (aMinZ - need > (az2 > bz2 ? az2 : bz2) || aMaxZ + need < (az2 < bz2 ? az2 : bz2)) continue

            const dSq = distSegmentSegmentSq(ax1, ay1, az1, bx1, by1, bz1, ax2, ay2, az2, bx2, by2, bz2)
            if (dSq < need * need - 1e-12) {
              const actualGap = Math.sqrt(dSq) - rA - rB
              const deficit = gapReq - actualGap
              if (deficit > worstDeficit) {
                worstDeficit = deficit
                worstInfo = { ci, cj, actualGap, gapReq }
              }
            }
          }
        }

        if (worstInfo) {
          add('FIGURE_FIGURE_COLLISION', {
            ids: [a.name, b.name],
            parts: [FIG_CAP_NAMES[worstInfo.ci], FIG_CAP_NAMES[worstInfo.cj]],
            measured: round(worstInfo.actualGap),
            required: round(worstInfo.gapReq),
            message: `${a.name}.${FIG_CAP_NAMES[worstInfo.ci]} and ${b.name}.${FIG_CAP_NAMES[worstInfo.cj]} clearance is ${round(worstInfo.actualGap * 1000, 1)} mm (${round(worstInfo.gapReq * 1000, 1)} mm required)`,
            suggestedFix: separationFix([a.hipsX, a.hipsZ], a.name, [b.hipsX, b.hipsZ], b.name, worstDeficit + 0.03 * minS),
          })
        }
      }
    }
  }

  // ── GATE 8: Swept Frame-to-Frame Tunneling CCD (`SWEPT_TUNNELING_COLLISION`) ─
  const prev = opts.previous
  if (prev && prev.props && prev.figures) {
    const bisectSteps = Math.max(1, L.sweptBisectSteps | 0)

    // 8a. Held / dynamic props swept against furniture solids
    for (let pi = 0; pi < props.length; pi++) {
      const p = props[pi]
      if (!p.tag.held && !p.tag.dynamic) continue
      const prevObb = prev.props.get(p.id)
      if (!prevObb) continue

      fillCenterAndCorners(prevObb, 0, _prevCorners)
      fillCenterAndCorners(_colPropObbBuf, p.obbOffset, _curCorners)

      let maxDisp = 0
      let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity
      let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity
      for (let k = 0; k < 9; k++) {
        const o = k * 3
        const px = _prevCorners[o], py = _prevCorners[o + 1], pz = _prevCorners[o + 2]
        const qx = _curCorners[o], qy = _curCorners[o + 1], qz = _curCorners[o + 2]
        const d = Math.hypot(qx - px, qy - py, qz - pz)
        if (d > maxDisp) maxDisp = d
        if (px < sMinX) sMinX = px; if (px > sMaxX) sMaxX = px
        if (py < sMinY) sMinY = py; if (py > sMaxY) sMaxY = py
        if (pz < sMinZ) sMinZ = pz; if (pz > sMaxZ) sMaxZ = pz
        if (qx < sMinX) sMinX = qx; if (qx > sMaxX) sMaxX = qx
        if (qy < sMinY) sMinY = qy; if (qy > sMaxY) sMaxY = qy
        if (qz < sMinZ) sMinZ = qz; if (qz > sMaxZ) sMaxZ = qz
      }
      if (maxDisp <= L.sweptMinDisplacement) continue

      const margin = L.sweptMargin
      const nCand = _colFurnGrid.queryInto(sMinX - margin, sMinZ - margin, sMaxX + margin, sMaxZ + margin, _colCandBuf)
      if (nCand === 0) continue
      if (nCand > 1) insertionSortSlice(_colCandBuf, nCand)

      const reportedFurn = new Set()
      for (let ci = 0; ci < nCand; ci++) {
        const sol = solidEntries[_colCandBuf[ci]]
        if (sol.role === 'enclosure' || reportedFurn.has(sol.furnIdx)) continue
        if (sMinY - margin > sol.maxY || sMaxY + margin < sol.minY) continue
        const f = furniture[sol.furnIdx]
        if (isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet)) continue

        let earliestEnter = Infinity
        let bestMid = -1
        for (let k = 0; k < 9; k++) {
          const o = k * 3
          const ox = _prevCorners[o], oy = _prevCorners[o + 1], oz = _prevCorners[o + 2]
          const dx = _curCorners[o] - ox, dy = _curCorners[o + 1] - oy, dz = _curCorners[o + 2] - oz
          if (raycastOBBInterval(ox, oy, oz, dx, dy, dz, _colFurnObbBuf, sol.obbOffset, 0, 0, 1)) {
            const tEn = _rayIntervalOut[0]
            const tEx = _rayIntervalOut[1]
            if (tEn < earliestEnter) {
              earliestEnter = tEn
              bestMid = 0.5 * (tEn + tEx)
            }
          }
        }
        if (bestMid < 0) continue

        // Confirm via Gram-Schmidt interpolated OBB SAT at slab midpoint and bisect to refine TOI
        interpolateOBB(prevObb, 0, _colPropObbBuf, p.obbOffset, bestMid, _interpObb)
        const midDepth = satOBBScalar(_interpObb, 0, _colFurnObbBuf, sol.obbOffset)
        if (midDepth <= 0) continue

        let lo = 0
        let hi = bestMid
        for (let step = 0; step < bisectSteps; step++) {
          const mid = 0.5 * (lo + hi)
          interpolateOBB(prevObb, 0, _colPropObbBuf, p.obbOffset, mid, _interpObb)
          if (satOBBScalar(_interpObb, 0, _colFurnObbBuf, sol.obbOffset) > 0) hi = mid
          else lo = mid
        }

        reportedFurn.add(sol.furnIdx)
        add('SWEPT_TUNNELING_COLLISION', {
          ids: [p.id, f.id],
          solid: sol.name,
          toi: round(hi, 4),
          measured: round(maxDisp),
          required: round(L.sweptMinDisplacement),
          message: `prop ${p.id} tunneled through ${f.id} (${sol.name}) at toi=${round(hi, 3)} (disp ${round(maxDisp * 1000, 1)} mm)`,
          suggestedFix: { action: 'rerouteTrajectory', id: p.id, avoid: f.id, toi: round(hi, 4) },
        })
      }
    }

    // 8b. Figure limbs swept against furniture solids (2-triangle swept ribbon + distSegmentOBBSq bisection)
    for (let fi = 0; fi < nFigs; fi++) {
      const fRec = figRecs[fi]
      const prevFig = prev.figures.get(fRec.name)
      if (!prevFig) continue
      const s = fRec.s
      const curBase = fRec.baseOffset
      const prevCaps = prevFig.caps
      const reportedSwept = new Set()

      for (let ci = 0; ci < FIG_CAP_COUNT; ci++) {
        const oc = curBase + ci * FIG_CAP_STRIDE
        const op = ci * FIG_CAP_STRIDE
        const rC = _colFigCapBuf[oc + 6]
        const rP = prevCaps[op + 6]
        if (rC <= 0 || rP <= 0) continue

        const p0x = prevCaps[op], p0y = prevCaps[op + 1], p0z = prevCaps[op + 2]
        const q0x = prevCaps[op + 3], q0y = prevCaps[op + 4], q0z = prevCaps[op + 5]
        const p1x = _colFigCapBuf[oc], p1y = _colFigCapBuf[oc + 1], p1z = _colFigCapBuf[oc + 2]
        const q1x = _colFigCapBuf[oc + 3], q1y = _colFigCapBuf[oc + 4], q1z = _colFigCapBuf[oc + 5]

        const dP = Math.hypot(p1x - p0x, p1y - p0y, p1z - p0z)
        const dQ = Math.hypot(q1x - q0x, q1y - q0y, q1z - q0z)
        const maxDisp = dP > dQ ? dP : dQ
        if (maxDisp <= L.sweptMinDisplacement) continue

        const r = rC < rP ? rC : rP
        const infl = Math.max(0, r - L.figureSolidSlack * s)
        const threshSq = infl * infl

        const pad = r + L.sweptMargin
        const sMinX = Math.min(p0x, q0x, p1x, q1x) - pad
        const sMaxX = Math.max(p0x, q0x, p1x, q1x) + pad
        const sMinY = Math.min(p0y, q0y, p1y, q1y) - pad
        const sMaxY = Math.max(p0y, q0y, p1y, q1y) + pad
        const sMinZ = Math.min(p0z, q0z, p1z, q1z) - pad
        const sMaxZ = Math.max(p0z, q0z, p1z, q1z) + pad

        const nCand = _colFurnGrid.queryInto(sMinX, sMinZ, sMaxX, sMaxZ, _colCandBuf)
        if (nCand === 0) continue
        if (nCand > 1) insertionSortSlice(_colCandBuf, nCand)

        const isUpperArm = ci === 3 || ci === 4
        const isForearm = ci === 5 || ci === 6
        const isHand = ci === 7 || ci === 8
        const isFoot = ci === 13 || ci === 14
        const handIdx = isUpperArm ? ci - 3 : isForearm ? ci - 5 : isHand ? ci - 7 : -1

        for (let si = 0; si < nCand; si++) {
          const sol = solidEntries[_colCandBuf[si]]
          if (sol.role === 'enclosure') continue
          if (sMinY > sol.maxY || sMaxY < sol.minY) continue
          const f = furniture[sol.furnIdx]

          if (fRec.seatChair && fRec.seatChair.idx === f.idx && isChairExemptCapsule(ci)) continue
          if (isHand && fRec.graspIds[handIdx].has(f.id)) continue
          if (isFoot && floorFurnSet && floorFurnSet.has(f.id)) continue
          if (contactExemptSet && contactExemptSet.has(`${fRec.name}|${f.id}`)) continue

          if ((isUpperArm || isForearm || isHand) && isPairedDeskTopForHand(fRec, handIdx, f, sol, fRec.seatChair, surfById, surfaces)) {
            const minBoneY = Math.min(p0y, q0y, p1y, q1y)
            if (minBoneY >= sol.maxY - L.figureCoreBoneSlack * s) continue
          }

          // Transform ribbon quad vertices into solid OBB local frame and run 2-triangle triBoxOverlap
          const sOff = sol.obbOffset
          const cx = _colFurnObbBuf[sOff], cy = _colFurnObbBuf[sOff + 1], cz = _colFurnObbBuf[sOff + 2]
          const u0x = _colFurnObbBuf[sOff + 3], u0y = _colFurnObbBuf[sOff + 4], u0z = _colFurnObbBuf[sOff + 5]
          const u1x = _colFurnObbBuf[sOff + 6], u1y = _colFurnObbBuf[sOff + 7], u1z = _colFurnObbBuf[sOff + 8]
          const u2x = _colFurnObbBuf[sOff + 9], u2y = _colFurnObbBuf[sOff + 10], u2z = _colFurnObbBuf[sOff + 11]
          const hx = _colFurnObbBuf[sOff + 12] + infl
          const hy = _colFurnObbBuf[sOff + 13] + infl
          const hz = _colFurnObbBuf[sOff + 14] + infl

          const lp0x = (p0x - cx) * u0x + (p0y - cy) * u0y + (p0z - cz) * u0z
          const lp0y = (p0x - cx) * u1x + (p0y - cy) * u1y + (p0z - cz) * u1z
          const lp0z = (p0x - cx) * u2x + (p0y - cy) * u2y + (p0z - cz) * u2z

          const lq0x = (q0x - cx) * u0x + (q0y - cy) * u0y + (q0z - cz) * u0z
          const lq0y = (q0x - cx) * u1x + (q0y - cy) * u1y + (q0z - cz) * u1z
          const lq0z = (q0x - cx) * u2x + (q0y - cy) * u2y + (q0z - cz) * u2z

          const lp1x = (p1x - cx) * u0x + (p1y - cy) * u0y + (p1z - cz) * u0z
          const lp1y = (p1x - cx) * u1x + (p1y - cy) * u1y + (p1z - cz) * u1z
          const lp1z = (p1x - cx) * u2x + (p1y - cy) * u2y + (p1z - cz) * u2z

          const lq1x = (q1x - cx) * u0x + (q1y - cy) * u0y + (q1z - cz) * u0z
          const lq1y = (q1x - cx) * u1x + (q1y - cy) * u1y + (q1z - cz) * u1z
          const lq1z = (q1x - cx) * u2x + (q1y - cy) * u2y + (q1z - cz) * u2z

          const ribbonHit =
            triBoxOverlap(0, 0, 0, hx, hy, hz, lp0x, lp0y, lp0z, lq0x, lq0y, lq0z, lq1x, lq1y, lq1z) ||
            triBoxOverlap(0, 0, 0, hx, hy, hz, lp0x, lp0y, lp0z, lq1x, lq1y, lq1z, lp1x, lp1y, lp1z)
          if (!ribbonHit) continue

          // Find exact hit parameter in [0, 1] using endpoint/midpoint slab rays + midplane crossings, then bisect
          const testAt = (t) => {
            const omt = 1 - t
            return distSegmentOBBSq(
              p0x * omt + p1x * t, p0y * omt + p1y * t, p0z * omt + p1z * t,
              q0x * omt + q1x * t, q0y * omt + q1y * t, q0z * omt + q1z * t,
              _colFurnObbBuf,
              sOff,
            ) < threshSq
          }

          let tHit = -1
          // Check slab midpoints of p0->p1, q0->q1, and midpoint trajectory
          const m0x = 0.5 * (p0x + q0x), m0y = 0.5 * (p0y + q0y), m0z = 0.5 * (p0z + q0z)
          const m1x = 0.5 * (p1x + q1x), m1y = 0.5 * (p1y + q1y), m1z = 0.5 * (p1z + q1z)
          if (raycastOBBInterval(m0x, m0y, m0z, m1x - m0x, m1y - m0y, m1z - m0z, _colFurnObbBuf, sOff, infl, 0, 1)) {
            const tm = 0.5 * (_rayIntervalOut[0] + _rayIntervalOut[1])
            if (testAt(tm)) tHit = tm
          }
          if (tHit < 0 && raycastOBBInterval(p0x, p0y, p0z, p1x - p0x, p1y - p0y, p1z - p0z, _colFurnObbBuf, sOff, infl, 0, 1)) {
            const tm = 0.5 * (_rayIntervalOut[0] + _rayIntervalOut[1])
            if (testAt(tm)) tHit = tm
          }
          if (tHit < 0 && raycastOBBInterval(q0x, q0y, q0z, q1x - q0x, q1y - q0y, q1z - q0z, _colFurnObbBuf, sOff, infl, 0, 1)) {
            const tm = 0.5 * (_rayIntervalOut[0] + _rayIntervalOut[1])
            if (testAt(tm)) tHit = tm
          }
          if (tHit < 0) {
            // Check thin-axis midplane crossings of midpoint + uniform grid fallback
            const dm0 = 0.5 * (lp1x + lq1x) - 0.5 * (lp0x + lq0x)
            const dm1 = 0.5 * (lp1y + lq1y) - 0.5 * (lp0y + lq0y)
            const dm2 = 0.5 * (lp1z + lq1z) - 0.5 * (lp0z + lq0z)
            if (Math.abs(dm0) > 1e-12) {
              const tc = -0.5 * (lp0x + lq0x) / dm0
              if (tc >= 0 && tc <= 1 && testAt(tc)) tHit = tc
            }
            if (tHit < 0 && Math.abs(dm1) > 1e-12) {
              const tc = -0.5 * (lp0y + lq0y) / dm1
              if (tc >= 0 && tc <= 1 && testAt(tc)) tHit = tc
            }
            if (tHit < 0 && Math.abs(dm2) > 1e-12) {
              const tc = -0.5 * (lp0z + lq0z) / dm2
              if (tc >= 0 && tc <= 1 && testAt(tc)) tHit = tc
            }
            if (tHit < 0) {
              const steps = 1 << Math.min(4, bisectSteps)
              for (let k = 1; k <= steps; k++) {
                const tc = k / steps
                if (testAt(tc)) { tHit = tc; break }
              }
            }
          }
          if (tHit < 0) continue

          let lo = 0
          let hi = tHit
          for (let step = 0; step < bisectSteps; step++) {
            const mid = 0.5 * (lo + hi)
            if (testAt(mid)) hi = mid
            else lo = mid
          }

          const key = `${f.idx}:${ci}:${sol.name}`
          if (reportedSwept.has(key)) continue
          reportedSwept.add(key)
          add('SWEPT_TUNNELING_COLLISION', {
            ids: [fRec.name, f.id],
            part: FIG_CAP_NAMES[ci],
            solid: sol.name,
            toi: round(hi, 4),
            measured: round(maxDisp),
            required: round(L.sweptMinDisplacement),
            message: `${fRec.name}.${FIG_CAP_NAMES[ci]} swept through ${f.id} (${sol.name}) at toi=${round(hi, 3)} (disp ${round(maxDisp * 1000, 1)} mm)`,
            suggestedFix: { action: 'rerouteLimb', id: fRec.name, part: FIG_CAP_NAMES[ci], avoid: f.id, toi: round(hi, 4) },
          })
        }
      }
    }
  }

  const counts = {}
  for (let i = 0; i < violations.length; i++) {
    const c = violations[i].code
    counts[c] = (counts[c] || 0) + 1
  }

  return {
    ok: violations.length === 0,
    violations,
    counts,
    stats: {
      props: props.length,
      furniture: furniture.length,
      solids: solidEntries.length,
      figures: nFigs,
      ms: round(now() - started, 2),
    },
  }
}

/**
 * Stateful multi-frame collision probe with halo window support (`coreStart` / `coreEnd`)
 * for single-threaded and P-core parallel chunked timelines (`parallel_worker.mjs`).
 *
 * Halo frames strictly update the previous-frame snapshot without emitting violations
 * so chunk-boundary swept tunneling CCD matches single-threaded evaluation identically.
 */
export function createCollisionProbe(opts = {}) {
  const coreStart = opts.coreStart ?? -Infinity
  const coreEnd = opts.coreEnd ?? Infinity
  const auditOpts = { ...opts }
  delete auditOpts.coreStart
  delete auditOpts.coreEnd
  delete auditOpts.previous

  // Validate profile upfront so misconfigured probes fail immediately
  resolveCollisionLimits(auditOpts)

  const violations = []
  const counts = {}
  let prevSnap = null
  let hasPrev = false
  let framesSampled = 0
  let haloFramesSampled = 0

  function sample(root, figures = null, frame = null) {
    const inCore = frame == null ? true : (frame >= coreStart && frame < coreEnd)
    if (inCore) {
      framesSampled++
      const res = auditCollisions(root, {
        ...auditOpts,
        figures: figures ?? auditOpts.figures,
        previous: hasPrev ? prevSnap : null,
      })
      for (let i = 0; i < res.violations.length; i++) {
        const v = frame == null ? res.violations[i] : { ...res.violations[i], frame }
        violations.push(v)
        counts[v.code] = (counts[v.code] || 0) + 1
      }
    } else {
      haloFramesSampled++
    }
    prevSnap = snapshotCollisionState(root, figures ?? auditOpts.figures, prevSnap)
    hasPrev = true
  }

  function resetPrevious() {
    hasPrev = false
  }

  function report() {
    return {
      ok: violations.length === 0,
      violations,
      counts: { ...counts },
      framesSampled,
      haloFramesSampled,
    }
  }

  return { sample, resetPrevious, report }
}
