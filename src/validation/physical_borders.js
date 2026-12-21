/**
 * NEngine Physical Borders, Enclosures & Spatial Containment Auditor (Pure CPU)
 *
 * Enforces 5 deterministic hard containment codes with exact world-space
 * `suggestedFix` vectors under arbitrary scale, yaw, offset, and reflections:
 *   - WALL_PENETRATION         (hard `tagWall` halfspaces & interior slabs with openings)
 *   - BORDER_BREACH            (explicit `tagBorder` planes, slabs & 2D segments)
 *   - ENCLOSURE_BREACH         (room & compartment `tagEnclosure` polygons, pockets & arches)
 *   - CEILING_CLEARANCE_BREACH (room `tagEnclosure` maxY ceiling clearance)
 *   - EXCLUSION_ZONE_BREACH    (box, extruded polygon & cylinder `tagExclusionZone`)
 *
 * Zero circular imports: depends ONLY on `../core/three.js`, `./geometry.js`,
 * and `./spatial_tags.js`. Designed for zero steady-state GC via module-scoped
 * typed-array scratch buffers.
 */

import { THREE } from '../core/three.js'
import {
  convexHull2D,
  polygonArea,
  polygonCentroid,
  pointInConvex,
  distPointSegment,
  distPointPolygon,
  OBB_STRIDE,
  packOBB,
  obbWorldAABB,
  obbFromBox,
  obbCorners,
  satOBBScalar,
  triBoxOverlap,
} from './geometry.js'
import { collectTags } from './spatial_tags.js'

export const BORDER_VIOLATION_CODES = Object.freeze([
  'WALL_PENETRATION',
  'BORDER_BREACH',
  'ENCLOSURE_BREACH',
  'CEILING_CLEARANCE_BREACH',
  'EXCLUSION_ZONE_BREACH',
])

export const BORDER_LIMITS = Object.freeze({
  wallPenetration: 0.002,
  mountPenetration: 0.002,
  openingJambSlack: 0.002,
  enclosureSlack: 0.002,
  ceilingClearance: 0.002,
  exclusionSlack: 0.002,
  corridorWallClearance: 0.390,
  corridorPortalJambClearance: 0.250,
  corridorOpenEdgeClearance: 0.200,
  openEdgeLimbOverhang: 0.150,
  fixMargin: 0.010,
})

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

const round = (x, d = 4) => {
  const f = 10 ** d
  return Math.round(x * f) / f
}

const isAncestor = (a, o) => {
  for (let p = o; p; p = p.parent) if (p === a) return true
  return false
}

// Module-scoped zero-GC scratch buffers
const _sdOut = new Float64Array(6)
const _sdAux = new Float64Array(6)
const _figBuf = new Float64Array(11 * 5)
const _obbCornersBuf = new Float64Array(8 * 3)
const _zoneObbScratch = new Float64Array(OBB_STRIDE)
const _zoneAabbScratch = new Float64Array(6)
const _tmpVec = new THREE.Vector3()
const _invMatScratch = new THREE.Matrix4()
const _identityElements = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

let _standalonePropObb = new Float64Array(128 * OBB_STRIDE)
let _standalonePropAabb = new Float64Array(128 * 6)
let _standaloneFurnObb = new Float64Array(128 * OBB_STRIDE)
let _standaloneFurnAabb = new Float64Array(128 * 6)

const FIGURE_PART_NAMES = Object.freeze([
  'head',
  'torso',
  'pelvis',
  'rightFoot',
  'leftFoot',
  'rightShoulder',
  'leftShoulder',
  'rightElbow',
  'leftElbow',
  'rightHand',
  'leftHand',
])

const FALLBACK_PART_NAMES = Object.freeze(['feet', 'torso', 'head'])

function ensureFloat64(buf, minLen) {
  if (buf.length >= minLen) return buf
  let cap = buf.length
  while (cap < minLen) cap <<= 1
  return new Float64Array(cap)
}

function uniformScale(e) {
  const det =
    e[0] * (e[5] * e[10] - e[6] * e[9]) -
    e[4] * (e[1] * e[10] - e[2] * e[9]) +
    e[8] * (e[1] * e[6] - e[2] * e[5])
  return Math.cbrt(Math.abs(det)) || 1
}

function applyXYZ(e, x, y, z) {
  return [
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[1] * x + e[5] * y + e[9] * z + e[13],
    e[2] * x + e[6] * y + e[10] * z + e[14],
  ]
}

function applyXZ(e, x, y, z) {
  return [
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[2] * x + e[6] * y + e[10] * z + e[14],
  ]
}

function edgePriority(cls) {
  if (cls === 'solid') return 2
  if (cls === 'open') return 1
  return 0
}

// ── Low-Level Pure-CPU Zero-GC Math Helpers ─────────────────────────────────

/**
 * Even-odd ray-cast 2D point-in-polygon test with `<= 1e-9` boundary inclusion.
 * Handles BOTH convex and concave/non-convex polygons with zero allocations.
 * `polyFlat` is `[x0, z0, x1, z1, ...]` with `n` vertices.
 */
export function pointInPolygon2D(px, pz, polyFlat, n = (polyFlat.length / 2) | 0) {
  if (n < 3) return false
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = polyFlat[j * 2]
    const az = polyFlat[j * 2 + 1]
    const bx = polyFlat[i * 2]
    const bz = polyFlat[i * 2 + 1]

    // Exact boundary inclusion (<= 1e-9)
    const dx = bx - ax
    const dz = bz - az
    const len2 = dx * dx + dz * dz
    let t = 0
    if (len2 > 1e-18) {
      t = ((px - ax) * dx + (pz - az) * dz) / len2
      if (t < 0) t = 0
      else if (t > 1) t = 1
    }
    const cx = ax + t * dx - px
    const cz = az + t * dz - pz
    if (cx * cx + cz * cz <= 1e-18) return true

    // Even-odd horizontal ray cast (+X)
    if ((az > pz) !== (bz > pz)) {
      const xInt = ax + ((pz - az) * (bx - ax)) / (bz - az)
      if (px < xInt) inside = !inside
    }
  }
  return inside
}

/**
 * Signed distance from `(px, pz)` to a simple 2D polygon (convex OR concave).
 * Positive inside, negative outside, 0 on boundary.
 * Writes `[signedDist, pushX, pushZ, edgeIdx, closestX, closestZ]` into `out`
 * where `(pushX, pushZ)` is a unit vector pointing INWARD into the polygon.
 */
export function polygonSignedDistance2D(
  px,
  pz,
  polyFlat,
  edgeClasses = null,
  n = (polyFlat.length / 2) | 0,
  out = new Float64Array(6),
) {
  if (n < 3) {
    out[0] = -Infinity
    out[1] = 0
    out[2] = 0
    out[3] = -1
    out[4] = px
    out[5] = pz
    return out
  }

  let area2 = 0
  let bestDist2 = Infinity
  let bestEdge = 0
  let bestCx = polyFlat[0]
  let bestCz = polyFlat[1]
  let bestPrio = -1

  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0
    const ax = polyFlat[i * 2]
    const az = polyFlat[i * 2 + 1]
    const bx = polyFlat[j * 2]
    const bz = polyFlat[j * 2 + 1]
    area2 += ax * bz - bx * az

    const dx = bx - ax
    const dz = bz - az
    const len2 = dx * dx + dz * dz
    let t = 0
    if (len2 > 1e-18) {
      t = ((px - ax) * dx + (pz - az) * dz) / len2
      if (t < 0) t = 0
      else if (t > 1) t = 1
    }
    const cx = ax + t * dx
    const cz = az + t * dz
    const vx = px - cx
    const vz = pz - cz
    const dist2 = vx * vx + vz * vz
    const prio = edgeClasses ? edgePriority(edgeClasses[i]) : 0

    if (dist2 < bestDist2 - 1e-12 || (Math.abs(dist2 - bestDist2) <= 1e-12 && prio > bestPrio)) {
      bestDist2 = dist2
      bestEdge = i
      bestCx = cx
      bestCz = cz
      bestPrio = prio
    }
  }

  const dist = Math.sqrt(bestDist2)
  const inside = pointInPolygon2D(px, pz, polyFlat, n)
  const signedDist = inside ? dist : -dist

  let pushX = 0
  let pushZ = 0
  if (dist > 1e-12) {
    const inv = 1 / dist
    if (inside) {
      pushX = (px - bestCx) * inv
      pushZ = (pz - bestCz) * inv
    } else {
      pushX = (bestCx - px) * inv
      pushZ = (bestCz - pz) * inv
    }
  } else {
    const j = bestEdge + 1 < n ? bestEdge + 1 : 0
    const dx = polyFlat[j * 2] - polyFlat[bestEdge * 2]
    const dz = polyFlat[j * 2 + 1] - polyFlat[bestEdge * 2 + 1]
    const len = Math.hypot(dx, dz) || 1
    const orient = area2 >= 0 ? 1 : -1
    pushX = (-orient * dz) / len
    pushZ = (orient * dx) / len
  }

  out[0] = signedDist
  out[1] = pushX
  out[2] = pushZ
  out[3] = bestEdge
  out[4] = bestCx
  out[5] = bestCz
  return out
}

/**
 * Tests whether a wall-frame point `(u, v, d)` is exempted by wall opening `op`.
 * Supports rectangular and semicircular arched openings, plus opening-kind depth rules:
 *   - `'doorway' | 'portal'`: full pass-through (any `d`)
 *   - `'niche' | 'alcove'`:   exempt iff `d >= -recessDepth - wallTol`
 *   - `'window'`:             exempt iff `recessDepth > 0 && d >= -recessDepth - wallTol`
 */
export function pointInWallOpening(
  u,
  v,
  d,
  op,
  slack = BORDER_LIMITS.openingJambSlack,
  wallTol = BORDER_LIMITS.wallPenetration,
) {
  if (!op) return false
  const eps = slack ?? BORDER_LIMITS.openingJambSlack
  const wTol = wallTol ?? BORDER_LIMITS.wallPenetration
  const kind = op.kind || (op.recessDepth > 0 ? 'niche' : 'doorway')
  const recessDepth = Number.isFinite(op.recessDepth) ? op.recessDepth : 0

  if (kind === 'doorway' || kind === 'portal') {
    // Full pass-through
  } else if (kind === 'niche' || kind === 'alcove') {
    if (d < -recessDepth - wTol) return false
  } else if (kind === 'window') {
    if (!(recessDepth > 0 && d >= -recessDepth - wTol)) return false
  } else {
    return false
  }

  const u0 = Number.isFinite(op.u)
    ? op.u
    : (Number.isFinite(op.u0) && Number.isFinite(op.u1)
        ? (op.u0 + op.u1) * 0.5
        : (Number.isFinite(op.x) ? op.x : 0))
  const vMin = Number.isFinite(op.v)
    ? op.v
    : (Number.isFinite(op.v0) ? op.v0 : (Number.isFinite(op.y) ? op.y : (Number.isFinite(op.sill) ? op.sill : 0)))
  const w = Number.isFinite(op.w)
    ? op.w
    : (Number.isFinite(op.width)
        ? op.width
        : (Number.isFinite(op.u0) && Number.isFinite(op.u1) ? Math.abs(op.u1 - op.u0) : 0))
  const h = Number.isFinite(op.h)
    ? op.h
    : (Number.isFinite(op.height)
        ? op.height
        : (Number.isFinite(op.v0) && Number.isFinite(op.v1) ? Math.abs(op.v1 - op.v0) : 0))

  if (w <= 0 || h <= 0) return false
  const hw = w * 0.5
  const vMax = vMin + h

  if (u < u0 - hw - eps || u > u0 + hw + eps) return false
  if (v < vMin - eps || v > vMax + eps) return false

  if (op.arch) {
    const r = Number.isFinite(op.archRadius) ? op.archRadius : hw
    const springY = Number.isFinite(op.springY) ? op.springY : (vMax - r)
    if (v > springY) {
      const du = u - u0
      const dv = v - springY
      const rLim = r + eps
      if (du * du + dv * dv > rLim * rLim) return false
    }
  }
  return true
}

/**
 * Extracts world-space body collision spheres for a human figure into caller-supplied
 * `outBuf` (stride 5: `[x, y, z, radius, roleFlag]`).
 *   - `roleFlag = 0`: core/stance (head, torso, pelvis, feet)
 *   - `roleFlag = 1`: limb/extremity (shoulders, elbows, wrists/hands)
 * Returns the number of spheres written (up to 11 for articulated figures, 3 fallback
 * for synthetic test figures without `fig.state`, 0 if `obj` is not a figure).
 */
export function extractFigureVolumes(obj, outBuf = new Float64Array(11 * 5)) {
  if (!obj || !obj.userData) return 0
  const fig = obj.userData.figure || null
  const isFig = Boolean(fig || obj.userData.nxFigure || obj.userData.isHumanFigure)
  if (!isFig) return 0

  const rootE = obj.matrixWorld.elements
  const worldS = uniformScale(rootE)
  const figScale = fig?.scale ?? obj.userData.figureMetrics?.s ?? 1
  const build = fig?.build ?? 1
  const S = worldS * figScale

  let count = 0
  const pushSphere = (x, y, z, r, role) => {
    const o = count * 5
    if (o + 5 > outBuf.length) return
    outBuf[o] = x
    outBuf[o + 1] = y
    outBuf[o + 2] = z
    outBuf[o + 3] = r
    outBuf[o + 4] = role
    count++
  }

  const state = fig?.state || null
  if (state && (Array.isArray(state.feet) || Array.isArray(state.hands))) {
    const pe =
      fig.stateSpace === 'world'
        ? _identityElements
        : fig.stateSpace === 'local'
          ? rootE
          : (obj.parent ? obj.parent.matrixWorld.elements : _identityElements)

    // 0: Head (role 0)
    if (fig.head?.matrixWorld) {
      const he = fig.head.matrixWorld.elements
      const headTagR = fig.head.userData?.nx?.head?.radius
      const headR = Number.isFinite(headTagR) ? headTagR * S : 0.125 * S
      pushSphere(he[12], he[13], he[14], headR, 0)
    } else {
      const hx = rootE[0] * 0 + rootE[4] * (1.62 * figScale) + rootE[8] * 0 + rootE[12]
      const hy = rootE[1] * 0 + rootE[5] * (1.62 * figScale) + rootE[9] * 0 + rootE[13]
      const hz = rootE[2] * 0 + rootE[6] * (1.62 * figScale) + rootE[10] * 0 + rootE[14]
      pushSphere(hx, hy, hz, 0.125 * S, 0)
    }

    // 1: Torso / chest (role 0)
    if (fig.thoracic?.matrixWorld) {
      const te = fig.thoracic.matrixWorld.elements
      const tx = te[4] * 0.16 + te[12]
      const ty = te[5] * 0.16 + te[13]
      const tz = te[6] * 0.16 + te[14]
      pushSphere(tx, ty, tz, 0.15 * Math.min(1.15, build) * S, 0)
    } else {
      const tx = rootE[4] * (1.28 * figScale) + rootE[12]
      const ty = rootE[5] * (1.28 * figScale) + rootE[13]
      const tz = rootE[6] * (1.28 * figScale) + rootE[14]
      pushSphere(tx, ty, tz, 0.15 * S, 0)
    }

    // 2: Pelvis / hips (role 0)
    if (fig.hips?.matrixWorld) {
      const peH = fig.hips.matrixWorld.elements
      pushSphere(peH[12], peH[13], peH[14], 0.14 * Math.min(1.15, build) * S, 0)
    } else {
      const px = rootE[4] * (0.94 * figScale) + rootE[12]
      const py = rootE[5] * (0.94 * figScale) + rootE[13]
      const pz = rootE[6] * (0.94 * figScale) + rootE[14]
      pushSphere(px, py, pz, 0.14 * S, 0)
    }

    // 3..4: Feet (role 0)
    for (let i = 0; i < 2; i++) {
      const f = state.feet?.[i]
      if (f && f.contact) {
        const cx = f.contact.x, cy = f.contact.y, cz = f.contact.z
        const wx = pe[0] * cx + pe[4] * cy + pe[8] * cz + pe[12]
        const wy = pe[1] * cx + pe[5] * cy + pe[9] * cz + pe[13] + 0.045 * S
        const wz = pe[2] * cx + pe[6] * cy + pe[10] * cz + pe[14]
        pushSphere(wx, wy, wz, 0.07 * S, 0)
      }
    }

    // 5..10: Shoulders, elbows, wrists/hands (role 1)
    for (let i = 0; i < 2; i++) {
      const h = state.hands?.[i]
      if (h && h.shoulder) {
        const sx = h.shoulder.x, sy = h.shoulder.y, sz = h.shoulder.z
        pushSphere(
          pe[0] * sx + pe[4] * sy + pe[8] * sz + pe[12],
          pe[1] * sx + pe[5] * sy + pe[9] * sz + pe[13],
          pe[2] * sx + pe[6] * sy + pe[10] * sz + pe[14],
          0.065 * S,
          1,
        )
      }
    }
    for (let i = 0; i < 2; i++) {
      const h = state.hands?.[i]
      if (h && h.elbow) {
        const ex = h.elbow.x, ey = h.elbow.y, ez = h.elbow.z
        pushSphere(
          pe[0] * ex + pe[4] * ey + pe[8] * ez + pe[12],
          pe[1] * ex + pe[5] * ey + pe[9] * ez + pe[13],
          pe[2] * ex + pe[6] * ey + pe[10] * ez + pe[14],
          0.055 * S,
          1,
        )
      }
    }
    for (let i = 0; i < 2; i++) {
      const h = state.hands?.[i]
      const pt = h?.grasp || h?.wrist
      if (pt) {
        const gx = pt.x, gy = pt.y, gz = pt.z
        pushSphere(
          pe[0] * gx + pe[4] * gy + pe[8] * gz + pe[12],
          pe[1] * gx + pe[5] * gy + pe[9] * gz + pe[13],
          pe[2] * gx + pe[6] * gy + pe[10] * gz + pe[14],
          0.055 * S,
          1,
        )
      }
    }
    return count
  }

  // Clean 3-sphere fallback for synthetic test figures without `fig.state`
  const figHeight = obj.userData.figureMetrics?.height ?? (figScale * 1.72)
  const fs = figHeight / 1.72
  const rScale = worldS * fs

  // 0: Feet/stance
  pushSphere(
    rootE[4] * (0.08 * fs) + rootE[12],
    rootE[5] * (0.08 * fs) + rootE[13],
    rootE[6] * (0.08 * fs) + rootE[14],
    0.12 * rScale,
    0,
  )
  // 1: Pelvis/torso
  pushSphere(
    rootE[4] * (0.96 * fs) + rootE[12],
    rootE[5] * (0.96 * fs) + rootE[13],
    rootE[6] * (0.96 * fs) + rootE[14],
    0.16 * rScale,
    0,
  )
  // 2: Head
  pushSphere(
    rootE[4] * (1.60 * fs) + rootE[12],
    rootE[5] * (1.60 * fs) + rootE[13],
    rootE[6] * (1.60 * fs) + rootE[14],
    0.125 * rScale,
    0,
  )
  return count
}

// ── World-Frame Transform Helpers (Exact Cofactor Normal + Directional Scales) ─

/**
 * Builds an orthonormal world-space wall/border frame `(u_w, v_w, n_w)` with
 * exact cofactor normal transform `n_w = normalize(sign(det M) * cof(M) * n_l)`
 * and exact directional scales `(s_u, s_v, s_n)`.
 */
function buildWorldPlaneFrame(e, ptLocal, nlLocal, tangentLocal = null) {
  const px = ptLocal[0]
  const py = ptLocal.length === 2 ? 0 : ptLocal[1]
  const pz = ptLocal.length === 2 ? ptLocal[1] : ptLocal[2]

  let nlx = nlLocal[0]
  let nly = nlLocal.length === 2 ? 0 : nlLocal[1]
  let nlz = nlLocal.length === 2 ? nlLocal[1] : nlLocal[2]
  const nLenL = Math.hypot(nlx, nly, nlz) || 1
  nlx /= nLenL; nly /= nLenL; nlz /= nLenL

  // Local vertical v_l and right-handed tangent u_l = v_l x n_l
  let vlx, vly, vlz
  if (Math.abs(nly) > 0.999) {
    vlx = 0; vly = 0; vlz = 1
  } else {
    vlx = 0; vly = 1; vlz = 0
  }
  let ulx, uly, ulz
  if (tangentLocal) {
    ulx = tangentLocal[0]
    uly = tangentLocal.length === 2 ? 0 : tangentLocal[1]
    ulz = tangentLocal.length === 2 ? tangentLocal[1] : tangentLocal[2]
    const dotUN = ulx * nlx + uly * nly + ulz * nlz
    ulx -= dotUN * nlx; uly -= dotUN * nly; ulz -= dotUN * nlz
    const uLen = Math.hypot(ulx, uly, ulz) || 1
    ulx /= uLen; uly /= uLen; ulz /= uLen
  } else {
    // v_l x n_l
    ulx = vly * nlz - vlz * nly
    uly = vlz * nlx - vlx * nlz
    ulz = vlx * nly - vly * nlx
    const uLen = Math.hypot(ulx, uly, ulz) || 1
    ulx /= uLen; uly /= uLen; ulz /= uLen
  }
  // Re-orthogonalize v_l = n_l x u_l
  vlx = nly * ulz - nlz * uly
  vly = nlz * ulx - nlx * ulz
  vlz = nlx * uly - nly * ulx
  const vLenL = Math.hypot(vlx, vly, vlz) || 1
  vlx /= vLenL; vly /= vLenL; vlz /= vLenL

  // Exact cofactor matrix of upper-left 3x3 M
  const c00 = e[5] * e[10] - e[6] * e[9]
  const c10 = e[6] * e[8] - e[4] * e[10]
  const c20 = e[4] * e[9] - e[5] * e[8]

  const c01 = e[9] * e[2] - e[10] * e[1]
  const c11 = e[10] * e[0] - e[8] * e[2]
  const c21 = e[8] * e[1] - e[9] * e[0]

  const c02 = e[1] * e[6] - e[2] * e[5]
  const c12 = e[2] * e[4] - e[0] * e[6]
  const c22 = e[0] * e[5] - e[1] * e[4]

  const det = e[0] * c00 + e[1] * c10 + e[2] * c20
  const absDet = Math.abs(det)
  const sgn = det < 0 ? -1 : 1

  // n_w = normalize(sign(det M) * cof(M) * n_l)
  const cnx = sgn * (c00 * nlx + c01 * nly + c02 * nlz)
  const cny = sgn * (c10 * nlx + c11 * nly + c12 * nlz)
  const cnz = sgn * (c20 * nlx + c21 * nly + c22 * nlz)
  const cnLen = Math.hypot(cnx, cny, cnz) || 1
  const nwx = cnx / cnLen
  const nwy = cny / cnLen
  const nwz = cnz / cnLen
  const sn = absDet > 1e-18 ? absDet / cnLen : 1

  // Transform u_l and v_l via M and orthonormalize against n_w
  let uwx = e[0] * ulx + e[4] * uly + e[8] * ulz
  let uwy = e[1] * ulx + e[5] * uly + e[9] * ulz
  let uwz = e[2] * ulx + e[6] * uly + e[10] * ulz
  const su = Math.hypot(uwx, uwy, uwz) || 1
  const uDotN = uwx * nwx + uwy * nwy + uwz * nwz
  uwx -= uDotN * nwx; uwy -= uDotN * nwy; uwz -= uDotN * nwz
  const uwLen = Math.hypot(uwx, uwy, uwz) || 1
  uwx /= uwLen; uwy /= uwLen; uwz /= uwLen

  let vwx = e[0] * vlx + e[4] * vly + e[8] * vlz
  let vwy = e[1] * vlx + e[5] * vly + e[9] * vlz
  let vwz = e[2] * vlx + e[6] * vly + e[10] * vlz
  const sv = Math.hypot(vwx, vwy, vwz) || 1
  const vDotN = vwx * nwx + vwy * nwy + vwz * nwz
  const vDotU = vwx * uwx + vwy * uwy + vwz * uwz
  vwx -= vDotN * nwx + vDotU * uwx
  vwy -= vDotN * nwy + vDotU * uwy
  vwz -= vDotN * nwz + vDotU * uwz
  const vwLen = Math.hypot(vwx, vwy, vwz) || 1
  vwx /= vwLen; vwy /= vwLen; vwz /= vwLen

  const ox = e[0] * px + e[4] * py + e[8] * pz + e[12]
  const oy = e[1] * px + e[5] * py + e[9] * pz + e[13]
  const oz = e[2] * px + e[6] * py + e[10] * pz + e[14]

  return {
    ox, oy, oz,
    uwx, uwy, uwz,
    vwx, vwy, vwz,
    nwx, nwy, nwz,
    su, sv, sn,
    s: Math.cbrt(absDet) || 1,
  }
}

function scaleOpenings(openings, su, sv, sn) {
  if (!Array.isArray(openings) || openings.length === 0) return null
  const out = new Array(openings.length)
  for (let i = 0; i < openings.length; i++) {
    const op = openings[i]
    const uLocal = Number.isFinite(op.u)
      ? op.u
      : (Number.isFinite(op.u0) && Number.isFinite(op.u1)
          ? (op.u0 + op.u1) * 0.5
          : (Number.isFinite(op.x) ? op.x : 0))
    const vLocal = Number.isFinite(op.v)
      ? op.v
      : (Number.isFinite(op.v0) ? op.v0 : (Number.isFinite(op.y) ? op.y : (Number.isFinite(op.sill) ? op.sill : 0)))
    const wLocal = Number.isFinite(op.w)
      ? op.w
      : (Number.isFinite(op.width)
          ? op.width
          : (Number.isFinite(op.u0) && Number.isFinite(op.u1) ? Math.abs(op.u1 - op.u0) : 0))
    const hLocal = Number.isFinite(op.h)
      ? op.h
      : (Number.isFinite(op.height)
          ? op.height
          : (Number.isFinite(op.v0) && Number.isFinite(op.v1) ? Math.abs(op.v1 - op.v0) : 0))
    const rdLocal = Number.isFinite(op.recessDepth) ? op.recessDepth : 0
    const archR = Number.isFinite(op.archRadius) ? op.archRadius * su : (wLocal * 0.5 * su)
    const springY = Number.isFinite(op.springY) ? op.springY * sv : (vLocal * sv + hLocal * sv - archR)
    out[i] = {
      id: op.id || `opening.${i}`,
      kind: op.kind || (rdLocal > 0 ? 'niche' : 'doorway'),
      u: uLocal * su,
      v: vLocal * sv,
      w: wLocal * su,
      h: hLocal * sv,
      arch: Boolean(op.arch),
      archRadius: archR,
      springY,
      recessDepth: rdLocal * sn,
    }
  }
  return out
}

function resolvePlaneBorder(obj, tag, isWall) {
  const e = obj.matrixWorld.elements
  let point = tag.point
  let normal = tag.normal
  let tangent = tag.tangent || null
  let mode = isWall ? (tag.mode || 'halfspace') : (tag.kind === 'slab' ? 'slab' : 'halfspace')
  let thickness = Number.isFinite(tag.thickness) ? Math.max(0, tag.thickness) : 0
  let uMin = Number.isFinite(tag.uMin) ? tag.uMin : -Infinity
  let uMax = Number.isFinite(tag.uMax) ? tag.uMax : Infinity
  let yMin = Number.isFinite(tag.yMin) ? tag.yMin : -Infinity
  let yMax = Number.isFinite(tag.yMax) ? tag.yMax : Infinity
  let borderKind = isWall ? (mode === 'slab' ? 'wall_slab' : 'wall') : `border_${tag.kind || 'plane'}`

  if (!isWall && tag.kind === 'segment') {
    const a = tag.a
    const b = tag.b
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const segLen = Math.hypot(dx, dz) || 1
    const tx = dx / segLen
    const tz = dz / segLen
    // Left normal of a->b in XZ (matches CCW inward normal [-dz/L, 0, dx/L])
    const lnx = -tz
    const lnz = tx
    const side = tag.side || (thickness > 0 ? 'both' : 'left')

    uMin = 0
    uMax = segLen
    if (side === 'right') {
      point = [b[0], 0, b[1]]
      normal = [-lnx, 0, -lnz]
      tangent = [-tx, 0, -tz]
      mode = thickness > 0 ? 'slab' : 'halfspace'
    } else if (side === 'both') {
      // Center slab on segment centerline by shifting reference plane by +thickness/2 along left normal
      const halfT = thickness * 0.5
      point = [a[0] + lnx * halfT, 0, a[1] + lnz * halfT]
      normal = [lnx, 0, lnz]
      tangent = [tx, 0, tz]
      mode = 'slab'
    } else {
      // side === 'left'
      point = [a[0], 0, a[1]]
      normal = [lnx, 0, lnz]
      tangent = [tx, 0, tz]
      mode = thickness > 0 ? 'slab' : 'halfspace'
    }
    borderKind = 'border_segment'
  }

  const frame = buildWorldPlaneFrame(e, point, normal, tangent)
  const appliesTo = Array.isArray(tag.appliesTo) ? tag.appliesTo : null
  const appliesFurniture = !appliesTo || appliesTo.includes('furniture')
  const appliesProps = !appliesTo || appliesTo.includes('props')
  const appliesCorridors = !appliesTo || appliesTo.includes('corridors')
  const appliesFigures = !appliesTo || appliesTo.includes('figures')

  return {
    id: tag.id,
    obj,
    tag,
    isWall,
    code: isWall ? 'WALL_PENETRATION' : 'BORDER_BREACH',
    borderKind,
    mode,
    thicknessW: thickness * frame.sn,
    isZeroSlab: mode === 'slab' && thickness * frame.sn <= 1e-6,
    uMinW: Number.isFinite(uMin) ? uMin * frame.su : -Infinity,
    uMaxW: Number.isFinite(uMax) ? uMax * frame.su : Infinity,
    yMinW: Number.isFinite(yMin) ? yMin * frame.sv : -Infinity,
    yMaxW: Number.isFinite(yMax) ? yMax * frame.sv : Infinity,
    openingsW: scaleOpenings(tag.openings, frame.su, frame.sv, frame.sn),
    ignore: Array.isArray(tag.ignore) ? tag.ignore : [],
    appliesFurniture,
    appliesProps,
    appliesCorridors,
    appliesFigures,
    ...frame,
  }
}

// ── Standalone Context Resolution Helpers (when called with context === null) ─

function getPropWorldTris(rec) {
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

function resolveSurfacesLocal(tags) {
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
      minX, maxX, minZ, maxZ,
      topY: applyXYZ(e, cx, tag.topY, cz)[1],
      area: Math.abs(polygonArea(poly)),
    }
  }
  return out
}

function resolvePropsLocal(tags) {
  const list = tags.props
  const n = list.length
  _standalonePropObb = ensureFloat64(_standalonePropObb, n * OBB_STRIDE)
  _standalonePropAabb = ensureFloat64(_standalonePropAabb, n * 6)
  const out = new Array(n)

  for (let idx = 0; idx < n; idx++) {
    const { obj, tag } = list[idx]
    const e = obj.matrixWorld.elements
    const s = uniformScale(e)
    const baseHull = convexHull2D(tag.localBaseHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z)))
    const fullHull = convexHull2D(tag.localFullHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z)))
    const [lx, lz] = tag.com || polygonCentroid(tag.localBaseHull)
    const upright = Math.abs(e[5] / s - 1) < 1e-3

    let minX = tag.localMinX, maxX = tag.localMaxX, minZ = tag.localMinZ, maxZ = tag.localMaxZ
    if (minX === undefined) {
      minX = Infinity; maxX = -Infinity; minZ = Infinity; maxZ = -Infinity
      for (const [x, z] of tag.localFullHull) {
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
      }
    }

    const obbOffset = idx * OBB_STRIDE
    const aabbOffset = idx * 6
    packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, e, _standalonePropObb, obbOffset)
    obbWorldAABB(_standalonePropObb, obbOffset, _standalonePropAabb, aabbOffset)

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
      minX: _standalonePropAabb[aabbOffset],
      minY: _standalonePropAabb[aabbOffset + 1],
      minZ: _standalonePropAabb[aabbOffset + 2],
      maxX: _standalonePropAabb[aabbOffset + 3],
      maxY: _standalonePropAabb[aabbOffset + 4],
      maxZ: _standalonePropAabb[aabbOffset + 5],
      support: null,
      stackParent: null,
      _tris: null,
    }
    if (!upright) {
      const tris = getPropWorldTris(rec)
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
  return out
}

function resolveFurnitureLocal(tags) {
  const list = tags.furniture
  let totalSolids = 0
  for (let i = 0; i < list.length; i++) totalSolids += list[i].tag.solids.length
  _standaloneFurnObb = ensureFloat64(_standaloneFurnObb, totalSolids * OBB_STRIDE)
  _standaloneFurnAabb = ensureFloat64(_standaloneFurnAabb, totalSolids * 6)

  const solidEntries = new Array(totalSolids)
  let sCursor = 0
  const furniture = list.map(({ obj, tag }, furnIdx) => {
    const e = obj.matrixWorld.elements
    let fy0 = Infinity, fy1 = -Infinity
    const allHullPts = []
    const solids = tag.solids.map((sol) => {
      const solidIdx = sCursor++
      const obbOffset = solidIdx * OBB_STRIDE
      const aabbOffset = solidIdx * 6
      packOBB(sol.min[0], sol.min[1], sol.min[2], sol.max[0], sol.max[1], sol.max[2], e, _standaloneFurnObb, obbOffset)
      obbWorldAABB(_standaloneFurnObb, obbOffset, _standaloneFurnAabb, aabbOffset)
      const obb = obbFromBox(sol.min, sol.max, e)
      const corners = obbCorners(obb)
      const y0 = _standaloneFurnAabb[aabbOffset + 1]
      const y1 = _standaloneFurnAabb[aabbOffset + 4]
      if (y0 < fy0) fy0 = y0
      if (y1 > fy1) fy1 = y1
      const hull = convexHull2D(corners.map((c) => [c[0], c[2]]))
      for (let k = 0; k < hull.length; k++) allHullPts.push(hull[k])
      const sRec = {
        solidIdx,
        furnIdx,
        name: sol.name,
        obb,
        obbOffset,
        aabbOffset,
        minX: _standaloneFurnAabb[aabbOffset],
        minY: y0,
        minZ: _standaloneFurnAabb[aabbOffset + 2],
        maxX: _standaloneFurnAabb[aabbOffset + 3],
        maxY: y1,
        maxZ: _standaloneFurnAabb[aabbOffset + 5],
        corners,
        hull,
        y0,
        y1,
      }
      solidEntries[solidIdx] = sRec
      return sRec
    })
    return {
      idx: furnIdx,
      id: tag.id,
      obj,
      tag,
      e,
      s: uniformScale(e),
      solids,
      hull: convexHull2D(allHullPts),
      y0: fy0,
      y1: fy1,
    }
  })
  return { furniture, solidEntries }
}

function makeStandaloneReport(started) {
  const violations = []
  return {
    violations,
    add(code, data) {
      violations.push({ code, severity: 'hard', ...data })
      return this
    },
    finish(stats = {}) {
      const counts = {}
      for (let i = 0; i < violations.length; i++) {
        const c = violations[i].code
        counts[c] = (counts[c] || 0) + 1
      }
      return {
        ok: violations.length === 0,
        violations,
        counts,
        stats: { ...stats, ms: round(now() - started, 2) },
      }
    },
  }
}

// ── OBB & Triangle Narrowphase Helpers (Zero-GC) ────────────────────────────

function obbPlaneSignedRange(obbBuf, off, W) {
  const dx = obbBuf[off] - W.ox
  const dy = obbBuf[off + 1] - W.oy
  const dz = obbBuf[off + 2] - W.oz
  const dc = dx * W.nwx + dy * W.nwy + dz * W.nwz
  const r =
    Math.abs(obbBuf[off + 3] * W.nwx + obbBuf[off + 4] * W.nwy + obbBuf[off + 5] * W.nwz) * obbBuf[off + 12] +
    Math.abs(obbBuf[off + 6] * W.nwx + obbBuf[off + 7] * W.nwy + obbBuf[off + 8] * W.nwz) * obbBuf[off + 13] +
    Math.abs(obbBuf[off + 9] * W.nwx + obbBuf[off + 10] * W.nwy + obbBuf[off + 11] * W.nwz) * obbBuf[off + 14]
  return [dc - r, dc + r]
}

function writeObbCornersFlat(obbBuf, off, out) {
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
  for (let i = 0; i < 8; i++) {
    const s0 = (i & 1) ? 1 : -1
    const s1 = (i & 2) ? 1 : -1
    const s2 = (i & 4) ? 1 : -1
    const k = i * 3
    out[k] = cx + s0 * u0x + s1 * u1x + s2 * u2x
    out[k + 1] = cy + s0 * u0y + s1 * u1y + s2 * u2y
    out[k + 2] = cz + s0 * u0z + s1 * u1z + s2 * u2z
  }
}

function trisInsideBox(tris, obbBuf, off, slack) {
  const cx = obbBuf[off], cy = obbBuf[off + 1], cz = obbBuf[off + 2]
  const u0x = obbBuf[off + 3], u0y = obbBuf[off + 4], u0z = obbBuf[off + 5]
  const u1x = obbBuf[off + 6], u1y = obbBuf[off + 7], u1z = obbBuf[off + 8]
  const u2x = obbBuf[off + 9], u2y = obbBuf[off + 10], u2z = obbBuf[off + 11]
  const hx = obbBuf[off + 12] - slack
  const hy = obbBuf[off + 13] - slack
  const hz = obbBuf[off + 14] - slack
  if (hx <= 0 || hy <= 0 || hz <= 0) return false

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

function pointExemptByOpenings(u, v, d, openingsW, slack, wallTol) {
  if (!openingsW) return false
  for (let i = 0; i < openingsW.length; i++) {
    if (pointInWallOpening(u, v, d, openingsW[i], slack, wallTol)) return true
  }
  return false
}

function sphereExemptByOpenings(u, v, d, r, openingsW, slack, wallTol) {
  if (!openingsW) return false
  const diag = r * 0.7071067811865476
  for (let i = 0; i < openingsW.length; i++) {
    const op = openingsW[i]
    if (
      pointInWallOpening(u, v, d, op, slack, wallTol) &&
      pointInWallOpening(u - r, v, d, op, slack, wallTol) &&
      pointInWallOpening(u + r, v, d, op, slack, wallTol) &&
      pointInWallOpening(u, v - r, d, op, slack, wallTol) &&
      pointInWallOpening(u, v + r, d, op, slack, wallTol) &&
      pointInWallOpening(u - diag, v + diag, d, op, slack, wallTol) &&
      pointInWallOpening(u + diag, v + diag, d, op, slack, wallTol)
    ) {
      return true
    }
  }
  return false
}

// ── Wall & Plane/Slab Border Evaluation ─────────────────────────────────────

function evaluateCornersAgainstPlane(corners, count, isFlat, W, tol, jambSlack) {
  let minU = Infinity, maxU = -Infinity
  let minV = Infinity, maxV = -Infinity
  let minD = Infinity, maxD = -Infinity

  for (let i = 0; i < count; i++) {
    const px = isFlat ? corners[i * 3] : corners[i][0]
    const py = isFlat ? corners[i * 3 + 1] : corners[i][1]
    const pz = isFlat ? corners[i * 3 + 2] : corners[i][2]
    const dx = px - W.ox, dy = py - W.oy, dz = pz - W.oz
    const u = dx * W.uwx + dy * W.uwy + dz * W.uwz
    const v = dx * W.vwx + dy * W.vwy + dz * W.vwz
    const d = dx * W.nwx + dy * W.nwy + dz * W.nwz
    if (u < minU) minU = u; if (u > maxU) maxU = u
    if (v < minV) minV = v; if (v > maxV) maxV = v
    if (d < minD) minD = d; if (d > maxD) maxD = d
  }

  // Span rejection
  if (maxU < W.uMinW - 1e-6 || minU > W.uMaxW + 1e-6) return null
  if (maxV < W.yMinW - 1e-6 || minV > W.yMaxW + 1e-6) return null

  if (W.mode === 'halfspace') {
    if (minD >= -tol) return null
    let worstD = Infinity
    let atX = 0, atY = 0, atZ = 0
    let anyInSpan = false

    for (let i = 0; i < count; i++) {
      const px = isFlat ? corners[i * 3] : corners[i][0]
      const py = isFlat ? corners[i * 3 + 1] : corners[i][1]
      const pz = isFlat ? corners[i * 3 + 2] : corners[i][2]
      const dx = px - W.ox, dy = py - W.oy, dz = pz - W.oz
      const d = dx * W.nwx + dy * W.nwy + dz * W.nwz
      if (d >= -tol) continue
      const u = dx * W.uwx + dy * W.uwy + dz * W.uwz
      const v = dx * W.vwx + dy * W.vwy + dz * W.vwz
      if (u < W.uMinW - 1e-6 || u > W.uMaxW + 1e-6 || v < W.yMinW - 1e-6 || v > W.yMaxW + 1e-6) continue
      anyInSpan = true
      if (pointExemptByOpenings(u, v, d, W.openingsW, jambSlack, tol)) continue
      if (d < worstD) {
        worstD = d
        atX = px; atY = py; atZ = pz
      }
    }

    // Fallback: wide solid spanning across a finite wall segment where all corners lie outside [uMin, uMax]
    if (!anyInSpan && worstD === Infinity) {
      const cu = Math.max(Math.max(minU, W.uMinW), Math.min(Math.min(maxU, W.uMaxW), (minU + maxU) * 0.5))
      const cv = Math.max(Math.max(minV, W.yMinW), Math.min(Math.min(maxV, W.yMaxW), (minV + maxV) * 0.5))
      if (!pointExemptByOpenings(cu, cv, minD, W.openingsW, jambSlack, tol)) {
        worstD = minD
        atX = W.ox + cu * W.uwx + cv * W.vwx + minD * W.nwx
        atY = W.oy + cu * W.uwy + cv * W.vwy + minD * W.nwy
        atZ = W.oz + cu * W.uwz + cv * W.vwz + minD * W.nwz
      }
    }

    if (worstD === Infinity) return null
    return {
      pen: -worstD,
      sign: 1, // push along +n_w
      at: [atX, atY, atZ],
    }
  }

  // mode === 'slab' (thicknessW >= 0)
  const T = W.thicknessW
  if (W.isZeroSlab) {
    if (minD >= -tol || maxD <= tol) return null
  } else {
    if (minD >= -tol || maxD <= -T + tol) return null
  }

  const probeD = -T * 0.5
  let breached = false
  let atX = 0, atY = 0, atZ = 0
  let anyInSpan = false

  for (let i = 0; i < count; i++) {
    const px = isFlat ? corners[i * 3] : corners[i][0]
    const py = isFlat ? corners[i * 3 + 1] : corners[i][1]
    const pz = isFlat ? corners[i * 3 + 2] : corners[i][2]
    const dx = px - W.ox, dy = py - W.oy, dz = pz - W.oz
    const u = dx * W.uwx + dy * W.uwy + dz * W.uwz
    const v = dx * W.vwx + dy * W.vwy + dz * W.vwz
    const d = dx * W.nwx + dy * W.nwy + dz * W.nwz
    if (u < W.uMinW - 1e-6 || u > W.uMaxW + 1e-6 || v < W.yMinW - 1e-6 || v > W.yMaxW + 1e-6) continue
    anyInSpan = true
    const inSlabDepth = W.isZeroSlab ? true : (d < -tol && d > -T + tol)
    const testD = inSlabDepth ? d : probeD
    if (pointExemptByOpenings(u, v, testD, W.openingsW, jambSlack, tol)) continue
    if (inSlabDepth || (minD <= -T + tol && maxD >= -tol)) {
      breached = true
      atX = px; atY = py; atZ = pz
      break
    }
  }

  if (!breached && !anyInSpan) {
    const cu = Math.max(Math.max(minU, W.uMinW), Math.min(Math.min(maxU, W.uMaxW), (minU + maxU) * 0.5))
    const cv = Math.max(Math.max(minV, W.yMinW), Math.min(Math.min(maxV, W.yMaxW), (minV + maxV) * 0.5))
    if (!pointExemptByOpenings(cu, cv, probeD, W.openingsW, jambSlack, tol)) {
      breached = true
      atX = W.ox + cu * W.uwx + cv * W.vwx + probeD * W.nwx
      atY = W.oy + cu * W.uwy + cv * W.vwy + probeD * W.nwy
      atZ = W.oz + cu * W.uwz + cv * W.vwz + probeD * W.nwz
    }
  }

  if (!breached) return null
  const shiftFront = -minD
  const shiftBack = maxD + T
  if (shiftFront <= shiftBack) {
    return { pen: shiftFront, sign: 1, at: [atX, atY, atZ] }
  }
  return { pen: shiftBack, sign: -1, at: [atX, atY, atZ] }
}

function evaluatePropTrisAgainstPlane(prop, propObbBuf, W, tol, jambSlack) {
  // Fast 12-flop OBB projection check
  const [obbMinD, obbMaxD] = obbPlaneSignedRange(propObbBuf, prop.obbOffset, W)
  const T = W.thicknessW
  if (W.mode === 'halfspace') {
    if (obbMinD >= -tol) return null
  } else if (W.isZeroSlab) {
    if (obbMinD >= -tol || obbMaxD <= tol) return null
  } else {
    if (obbMinD >= -tol || obbMaxD <= -T + tol) return null
  }

  // Exact world-space triangle vertices eliminate rotated-OBB false positives on round/tapered props
  const tris = getPropWorldTris(prop)
  let minU = Infinity, maxU = -Infinity
  let minV = Infinity, maxV = -Infinity
  let minD = Infinity, maxD = -Infinity
  let worstD = Infinity
  let slabBreach = false
  let atX = 0, atY = 0, atZ = 0
  let anyInSpan = false

  for (let i = 0; i < tris.length; i += 3) {
    const px = tris[i], py = tris[i + 1], pz = tris[i + 2]
    const dx = px - W.ox, dy = py - W.oy, dz = pz - W.oz
    const d = dx * W.nwx + dy * W.nwy + dz * W.nwz
    if (d < minD) minD = d
    if (d > maxD) maxD = d
    const u = dx * W.uwx + dy * W.uwy + dz * W.uwz
    const v = dx * W.vwx + dy * W.vwy + dz * W.vwz
    if (u < minU) minU = u; if (u > maxU) maxU = u
    if (v < minV) minV = v; if (v > maxV) maxV = v

    if (u < W.uMinW - 1e-6 || u > W.uMaxW + 1e-6 || v < W.yMinW - 1e-6 || v > W.yMaxW + 1e-6) continue
    anyInSpan = true

    if (W.mode === 'halfspace') {
      if (d >= -tol) continue
      if (pointExemptByOpenings(u, v, d, W.openingsW, jambSlack, tol)) continue
      if (d < worstD) {
        worstD = d
        atX = px; atY = py; atZ = pz
      }
    } else if (!W.isZeroSlab) {
      if (d < -tol && d > -T + tol) {
        if (!pointExemptByOpenings(u, v, d, W.openingsW, jambSlack, tol)) {
          slabBreach = true
          atX = px; atY = py; atZ = pz
        }
      }
    }
  }

  if (maxU < W.uMinW - 1e-6 || minU > W.uMaxW + 1e-6) return null
  if (maxV < W.yMinW - 1e-6 || minV > W.yMaxW + 1e-6) return null

  if (W.mode === 'halfspace') {
    if (minD >= -tol) return null
    if (worstD === Infinity && !anyInSpan) {
      const cu = Math.max(Math.max(minU, W.uMinW), Math.min(Math.min(maxU, W.uMaxW), (minU + maxU) * 0.5))
      const cv = Math.max(Math.max(minV, W.yMinW), Math.min(Math.min(maxV, W.yMaxW), (minV + maxV) * 0.5))
      if (!pointExemptByOpenings(cu, cv, minD, W.openingsW, jambSlack, tol)) {
        worstD = minD
        atX = W.ox + cu * W.uwx + cv * W.vwx + minD * W.nwx
        atY = W.oy + cu * W.uwy + cv * W.vwy + minD * W.nwy
        atZ = W.oz + cu * W.uwz + cv * W.vwz + minD * W.nwz
      }
    }
    if (worstD === Infinity) return null
    return { pen: -worstD, sign: 1, at: [atX, atY, atZ] }
  }

  // mode === 'slab'
  if (W.isZeroSlab) {
    if (minD >= -tol || maxD <= tol) return null
  } else {
    if (minD >= -tol || maxD <= -T + tol) return null
  }

  if (!slabBreach) {
    // Check if triangles span across the slab from front to back outside openings
    const probeD = -T * 0.5
    if (minD <= -T + tol && maxD >= -tol) {
      if (anyInSpan) {
        for (let i = 0; i < tris.length; i += 3) {
          const px = tris[i], py = tris[i + 1], pz = tris[i + 2]
          const dx = px - W.ox, dy = py - W.oy, dz = pz - W.oz
          const u = dx * W.uwx + dy * W.uwy + dz * W.uwz
          const v = dx * W.vwx + dy * W.vwy + dz * W.vwz
          if (u < W.uMinW - 1e-6 || u > W.uMaxW + 1e-6 || v < W.yMinW - 1e-6 || v > W.yMaxW + 1e-6) continue
          if (!pointExemptByOpenings(u, v, probeD, W.openingsW, jambSlack, tol)) {
            slabBreach = true
            atX = px; atY = py; atZ = pz
            break
          }
        }
      } else {
        const cu = Math.max(Math.max(minU, W.uMinW), Math.min(Math.min(maxU, W.uMaxW), (minU + maxU) * 0.5))
        const cv = Math.max(Math.max(minV, W.yMinW), Math.min(Math.min(maxV, W.yMaxW), (minV + maxV) * 0.5))
        if (!pointExemptByOpenings(cu, cv, probeD, W.openingsW, jambSlack, tol)) {
          slabBreach = true
          atX = W.ox + cu * W.uwx + cv * W.vwx + probeD * W.nwx
          atY = W.oy + cu * W.uwy + cv * W.vwy + probeD * W.nwy
          atZ = W.oz + cu * W.uwz + cv * W.vwz + probeD * W.nwz
        }
      }
    }
  }

  if (!slabBreach) return null
  const shiftFront = -minD
  const shiftBack = maxD + T
  if (shiftFront <= shiftBack) {
    return { pen: shiftFront, sign: 1, at: [atX, atY, atZ] }
  }
  return { pen: shiftBack, sign: -1, at: [atX, atY, atZ] }
}

function auditPlaneBorder(report, W, furniture, props, propObbBuf, corridors, figures, L) {
  const fixMarginW = Math.max(0.004, L.fixMargin * W.s)

  // 1. Furniture solids
  if (W.appliesFurniture) {
    for (let fi = 0; fi < furniture.length; fi++) {
      const f = furniture[fi]
      if (f.obj === W.obj || W.ignore.includes(f.id)) continue
      // Skip exact wallBacked pair on tagWall (audited by WALL_CLIP_OR_GAP in spatial_audit.js)
      if (W.isWall && f.tag.wallBacked && f.tag.wallBacked.wallId === W.id) continue

      let worst = null
      let worstPart = null
      for (let si = 0; si < f.solids.length; si++) {
        const sol = f.solids[si]
        const hit = evaluateCornersAgainstPlane(sol.corners, sol.corners.length, false, W, L.wallPenetration, L.openingJambSlack)
        if (hit && (!worst || hit.pen > worst.pen)) {
          worst = hit
          worstPart = sol.name
        }
      }
      if (worst) {
        const shift = worst.pen + Math.max(0.004, L.fixMargin * f.s)
        const dir = worst.sign
        report.add(W.code, {
          severity: 'hard',
          ids: [f.id, W.id],
          part: worstPart,
          borderKind: W.borderKind,
          measured: round(worst.pen),
          required: round(L.wallPenetration),
          at: [round(worst.at[0]), round(worst.at[1]), round(worst.at[2])],
          message: `${f.id} (${worstPart}) penetrates ${W.id} by ${round(worst.pen * 1000, 1)} mm`,
          suggestedFix: {
            action: 'translate',
            id: f.id,
            world: [round(W.nwx * dir * shift), round(W.nwy * dir * shift), round(W.nwz * dir * shift)],
          },
        })
      }
    }
  }

  // 2. Props (including mounted, held, dynamic, stacked!)
  if (W.appliesProps) {
    for (let pi = 0; pi < props.length; pi++) {
      const p = props[pi]
      if (p.obj === W.obj || W.ignore.includes(p.id)) continue
      const tol = p.tag.mounted ? L.mountPenetration : L.wallPenetration
      const hit = evaluatePropTrisAgainstPlane(p, propObbBuf, W, tol, L.openingJambSlack)
      if (hit) {
        const shift = hit.pen + Math.max(0.004, L.fixMargin * p.s)
        const dir = hit.sign
        report.add(W.code, {
          severity: 'hard',
          ids: [p.id, W.id],
          part: p.tag.mounted ? 'mounted' : (p.tag.held ? 'held' : 'mesh'),
          borderKind: W.borderKind,
          measured: round(hit.pen),
          required: round(tol),
          at: [round(hit.at[0]), round(hit.at[1]), round(hit.at[2])],
          message: `${p.id} penetrates ${W.id} by ${round(hit.pen * 1000, 1)} mm`,
          suggestedFix: {
            action: 'translate',
            id: p.id,
            world: [round(W.nwx * dir * shift), round(W.nwy * dir * shift), round(W.nwz * dir * shift)],
          },
        })
      }
    }
  }

  // 3. Walk corridors
  if (W.appliesCorridors) {
    for (let ci = 0; ci < corridors.length; ci++) {
      const cor = corridors[ci]
      if (W.ignore.includes(cor.id) || cor.ignore.includes(W.id)) continue
      const s = cor.s
      const bodyBot = cor.floorY + 0.02 * s
      const bodyTop = cor.floorY + 1.80 * s
      const vBot = (bodyBot - W.oy) * W.vwy
      const vTop = (bodyTop - W.oy) * W.vwy
      if (Math.max(vBot, vTop) < W.yMinW || Math.min(vBot, vTop) > W.yMaxW) continue

      const needWall = L.corridorWallClearance * s
      const needJamb = L.corridorPortalJambClearance * s
      const stepLen = Math.max(0.005, 0.01 * s)
      const T = W.thicknessW

      let worstClear = Infinity
      let worstNeed = needWall
      let worstAt = null
      let worstSign = 1

      for (let k = 0; k < cor.path.length - 1; k++) {
        const ax = cor.path[k][0], az = cor.path[k][1]
        const bx = cor.path[k + 1][0], bz = cor.path[k + 1][1]
        const segLen = Math.hypot(bx - ax, bz - az)
        const steps = Math.max(1, Math.ceil(segLen / stepLen))
        const py = cor.floorY + 0.90 * s

        for (let q = 0; q <= steps; q++) {
          const t = q / steps
          const px = ax + (bx - ax) * t
          const pz = az + (bz - az) * t
          const dx = px - W.ox, dy = py - W.oy, dz = pz - W.oz
          const u = dx * W.uwx + dy * W.uwy + dz * W.uwz
          const d = dx * W.nwx + dy * W.nwy + dz * W.nwz

          if (u < W.uMinW - needWall || u > W.uMaxW + needWall) continue

          // Distance from wall surface along normal
          let distN
          let sign = 1
          if (W.mode === 'halfspace') {
            distN = d
            sign = 1
          } else {
            if (d >= 0) { distN = d; sign = 1 }
            else if (d <= -T) { distN = -T - d; sign = -1 }
            else {
              const df = -d
              const db = d + T
              if (df <= db) { distN = -df; sign = 1 }
              else { distN = -db; sign = -1 }
            }
          }

          // Adjust for finite u-ends if outside [uMinW, uMaxW]
          let effDist = distN
          if (u < W.uMinW) {
            effDist = distN > 0 ? Math.hypot(W.uMinW - u, distN) : (W.uMinW - u)
          } else if (u > W.uMaxW) {
            effDist = distN > 0 ? Math.hypot(u - W.uMaxW, distN) : (u - W.uMaxW)
          }

          if (effDist >= needWall - 1e-6) continue

          // Check doorway/portal opening pass-through
          let inPortal = false
          let bestJambClear = -Infinity
          let bestOpCenterU = 0
          if (W.openingsW) {
            for (let oi = 0; oi < W.openingsW.length; oi++) {
              const op = W.openingsW[oi]
              if (op.kind !== 'doorway' && op.kind !== 'portal') continue
              // Opening must clear full human height
              if (op.v > vBot + 0.05 * s || op.v + op.h < vTop - 0.05 * s) continue
              const hw = op.w * 0.5
              const leftClear = u - (op.u - hw)
              const rightClear = (op.u + hw) - u
              const jClear = Math.min(leftClear, rightClear)
              if (jClear > bestJambClear) {
                bestJambClear = jClear
                bestOpCenterU = op.u
              }
              if (jClear >= needJamb - 1e-6) {
                inPortal = true
                break
              }
            }
          }
          if (inPortal) continue

          // If inside doorway opening width but too close to jamb
          if (bestJambClear >= 0) {
            const jambDist = distN > 0 ? Math.hypot(distN, bestJambClear) : bestJambClear
            if (jambDist < needJamb - 1e-6 && (needJamb - jambDist > (worstAt ? worstNeed - worstClear : -1))) {
              worstClear = jambDist
              worstNeed = needJamb
              worstAt = [px, cor.floorY, pz]
              worstSign = u <= bestOpCenterU ? 2 : -2 // push along +/-u_w toward doorway center
            }
          } else if (effDist < needWall - 1e-6 && (needWall - effDist > (worstAt ? worstNeed - worstClear : -1))) {
            worstClear = effDist
            worstNeed = needWall
            worstAt = [px, cor.floorY, pz]
            worstSign = sign
          }
        }
      }

      if (worstAt) {
        const deficit = worstNeed - worstClear + fixMarginW
        const fx = Math.abs(worstSign) === 2 ? W.uwx * (worstSign > 0 ? 1 : -1) * deficit : W.nwx * worstSign * deficit
        const fz = Math.abs(worstSign) === 2 ? W.uwz * (worstSign > 0 ? 1 : -1) * deficit : W.nwz * worstSign * deficit
        report.add(W.code, {
          severity: 'hard',
          ids: [cor.id, W.id],
          part: 'corridor',
          borderKind: W.borderKind,
          measured: round(worstClear),
          required: round(worstNeed),
          at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
          message: `corridor ${cor.id} comes within ${round(worstClear * 1000, 1)} mm of ${W.id}; ${round(worstNeed * 1000, 1)} mm required`,
          suggestedFix: {
            action: 'clearBorder',
            id: cor.id,
            borderId: W.id,
            world: [round(fx), 0, round(fz)],
          },
        })
      }
    }
  }

  // 4. Human figures (all 11 body spheres or 3 fallback spheres)
  if (W.appliesFigures) {
    const T = W.thicknessW
    for (let fi = 0; fi < figures.length; fi++) {
      const fig = figures[fi]
      if (W.ignore.includes(fig.id)) continue
      const nSpheres = extractFigureVolumes(fig.obj, _figBuf)
      const partNames = nSpheres <= 3 ? FALLBACK_PART_NAMES : FIGURE_PART_NAMES

      let worstPen = 0
      let worstPart = null
      let worstAt = null
      let worstSign = 1

      for (let k = 0; k < nSpheres; k++) {
        const o = k * 5
        const sx = _figBuf[o], sy = _figBuf[o + 1], sz = _figBuf[o + 2], sr = _figBuf[o + 3]
        const dx = sx - W.ox, dy = sy - W.oy, dz = sz - W.oz
        const u = dx * W.uwx + dy * W.uwy + dz * W.uwz
        const v = dx * W.vwx + dy * W.vwy + dz * W.vwz
        const d = dx * W.nwx + dy * W.nwy + dz * W.nwz

        if (u + sr < W.uMinW || u - sr > W.uMaxW || v + sr < W.yMinW || v - sr > W.yMaxW) continue

        if (W.mode === 'halfspace') {
          const pen = sr - d
          if (pen <= L.wallPenetration) continue
          if (sphereExemptByOpenings(u, v, d - sr, sr, W.openingsW, L.openingJambSlack, L.wallPenetration)) continue
          if (pen > worstPen) {
            worstPen = pen
            worstPart = partNames[k] || `sphere.${k}`
            worstAt = [sx, sy, sz]
            worstSign = 1
          }
        } else {
          // Slab: sphere intersects [-T, 0] iff d - sr < -tol && d + sr > -T + tol
          if (d - sr >= -L.wallPenetration || d + sr <= -T + L.wallPenetration) continue
          const probeD = Math.max(-T * 0.5, d - sr)
          if (sphereExemptByOpenings(u, v, probeD, sr, W.openingsW, L.openingJambSlack, L.wallPenetration)) continue
          const shiftFront = sr - d
          const shiftBack = d + sr + T
          const pen = shiftFront <= shiftBack ? shiftFront : shiftBack
          const sign = shiftFront <= shiftBack ? 1 : -1
          if (pen > worstPen) {
            worstPen = pen
            worstPart = partNames[k] || `sphere.${k}`
            worstAt = [sx, sy, sz]
            worstSign = sign
          }
        }
      }

      if (worstPen > 0) {
        const shift = worstPen + Math.max(0.004, L.fixMargin * fig.s)
        report.add(W.code, {
          severity: 'hard',
          ids: [fig.id, W.id],
          part: worstPart,
          borderKind: W.borderKind,
          measured: round(worstPen),
          required: round(L.wallPenetration),
          at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
          message: `figure ${fig.id} (${worstPart}) penetrates ${W.id} by ${round(worstPen * 1000, 1)} mm`,
          suggestedFix: {
            action: 'translate',
            id: fig.id,
            world: [round(W.nwx * worstSign * shift), 0, round(W.nwz * worstSign * shift)],
          },
        })
      }
    }
  }
}

// ── Enclosure Resolution & Evaluation ───────────────────────────────────────

function resolvePolyToFlatCCW(polyLocal, classesLocal, e, refY = 0) {
  const n = polyLocal.length
  let pts = new Array(n)
  for (let i = 0; i < n; i++) pts[i] = applyXZ(e, polyLocal[i][0], refY, polyLocal[i][1])
  let classes = classesLocal ? classesLocal.slice() : new Array(n).fill('solid')
  if (polygonArea(pts) < 0) {
    pts = pts.slice().reverse()
    classes = classes.map((_, j) => (classesLocal ? classesLocal[(2 * n - 2 - j) % n] : 'solid'))
  }
  const polyFlat = new Float64Array(n * 2)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let i = 0; i < n; i++) {
    const x = pts[i][0], z = pts[i][1]
    polyFlat[i * 2] = x
    polyFlat[i * 2 + 1] = z
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  return { polyFlat, n, classes, minX, maxX, minZ, maxZ }
}

function resolveEnclosure(obj, tag) {
  const e = obj.matrixWorld.elements
  const s = uniformScale(e)
  const refY = Number.isFinite(tag.minY) ? tag.minY : 0
  const polyLocal = tag.polygon
  let cxL = 0, czL = 0
  for (let i = 0; i < polyLocal.length; i++) {
    cxL += polyLocal[i][0]
    czL += polyLocal[i][1]
  }
  cxL /= polyLocal.length || 1
  czL /= polyLocal.length || 1

  const { polyFlat, n, classes, minX, maxX, minZ, maxZ } = resolvePolyToFlatCCW(polyLocal, tag.edges, e, refY)
  const minY = tag.minY == null ? null : applyXYZ(e, cxL, tag.minY, czL)[1]
  const maxY = tag.maxY == null ? null : applyXYZ(e, cxL, tag.maxY, czL)[1]

  let needsInv = Boolean(tag.arch)
  const pockets = []
  if (Array.isArray(tag.pockets) && tag.pockets.length > 0) {
    for (let i = 0; i < tag.pockets.length; i++) {
      const pk = tag.pockets[i]
      const pkPoly = pk.polygon
        ? pk.polygon
        : [
            [pk.rect.minX, pk.rect.minZ],
            [pk.rect.maxX, pk.rect.minZ],
            [pk.rect.maxX, pk.rect.maxZ],
            [pk.rect.minX, pk.rect.maxZ],
          ]
      let pcx = 0, pcz = 0
      for (let k = 0; k < pkPoly.length; k++) { pcx += pkPoly[k][0]; pcz += pkPoly[k][1] }
      pcx /= pkPoly.length || 1
      pcz /= pkPoly.length || 1
      const pkRefY = Number.isFinite(pk.minY) ? pk.minY : refY
      const resolved = resolvePolyToFlatCCW(pkPoly, null, e, pkRefY)
      if (pk.arch) needsInv = true
      pockets.push({
        id: pk.id || `pocket.${i}`,
        polyFlat: resolved.polyFlat,
        n: resolved.n,
        minY: pk.minY == null ? null : applyXYZ(e, pcx, pk.minY, pcz)[1],
        maxY: pk.maxY == null ? null : applyXYZ(e, pcx, pk.maxY, pcz)[1],
        arch: pk.arch || null,
      })
    }
  }

  let invMat = null
  if (needsInv) {
    invMat = new THREE.Matrix4().copy(obj.matrixWorld).invert()
  }

  return {
    id: tag.id,
    scope: tag.scope || 'room',
    obj,
    tag,
    e,
    s,
    polyFlat,
    n,
    edgeClasses: classes,
    minX, maxX, minZ, maxZ,
    minY,
    maxY,
    arch: tag.arch || null,
    invMat,
    pockets,
    surfaceIds: Array.isArray(tag.surfaceIds) && tag.surfaceIds.length > 0 ? new Set(tag.surfaceIds) : null,
    ignore: Array.isArray(tag.ignore) ? tag.ignore : [],
  }
}

function pointInsideArchLocal(wx, wy, wz, invMat, arch, tolWorld, encScale) {
  _tmpVec.set(wx, wy, wz).applyMatrix4(invMat)
  const lx = _tmpVec.x, ly = _tmpVec.y, lz = _tmpVec.z
  if (ly <= arch.springY) return true
  const coord = arch.axis === 'z' ? lz : lx
  const du = coord - arch.center
  const dv = ly - arch.springY
  const rLim = arch.radius + tolWorld / (encScale || 1)
  return du * du + dv * dv <= rLim * rLim
}

function pointInAnyPocket(wx, wy, wz, E, tol) {
  for (let i = 0; i < E.pockets.length; i++) {
    const pk = E.pockets[i]
    if (pk.minY != null && wy < pk.minY - tol) continue
    if (pk.maxY != null && wy > pk.maxY + tol) continue
    polygonSignedDistance2D(wx, wz, pk.polyFlat, null, pk.n, _sdAux)
    if (_sdAux[0] < -tol) continue
    if (pk.arch && !pointInsideArchLocal(wx, wy, wz, E.invMat, pk.arch, tol, E.s)) continue
    return true
  }
  return false
}

function rootSupportSurfaceId(prop) {
  let cur = prop
  while (cur.stackParent) cur = cur.stackParent
  return cur.support?.surf?.id || cur.tag.restOn || null
}

function accumulatePush2D(corr, pushX, pushZ, reqMag) {
  const proj = corr[0] * pushX + corr[1] * pushZ
  if (proj < reqMag) {
    const add = reqMag - proj
    corr[0] += pushX * add
    corr[1] += pushZ * add
  }
}

function auditRoomEnclosure(report, E, furniture, props, corridors, figures, L) {
  const tol = L.enclosureSlack
  const ceilTol = L.ceilingClearance
  const corr = [0, 0]

  // 1. Furniture solids
  for (let fi = 0; fi < furniture.length; fi++) {
    const f = furniture[fi]
    if (f.obj === E.obj || E.ignore.includes(f.id)) continue
    if (E.minY != null && f.y1 < E.minY - 0.5) continue

    corr[0] = 0; corr[1] = 0
    let worstOut = 0
    let worstPart = null
    let worstAt = null
    let worstCeil = 0
    let ceilPart = null
    let ceilAt = null

    const fixM = Math.max(0.004, L.fixMargin * f.s)
    for (let si = 0; si < f.solids.length; si++) {
      const sol = f.solids[si]
      if (E.maxY != null && sol.maxY > E.maxY + ceilTol) {
        const over = sol.maxY - E.maxY
        if (over > worstCeil) {
          worstCeil = over
          ceilPart = sol.name
          ceilAt = [(sol.minX + sol.maxX) * 0.5, sol.maxY, (sol.minZ + sol.maxZ) * 0.5]
        }
      }
      for (let ci = 0; ci < sol.corners.length; ci++) {
        const c = sol.corners[ci]
        polygonSignedDistance2D(c[0], c[2], E.polyFlat, E.edgeClasses, E.n, _sdOut)
        const sd = _sdOut[0]
        if (sd >= -tol) continue
        const edgeIdx = _sdOut[3] | 0
        if (E.edgeClasses[edgeIdx] === 'portal') continue
        if (pointInAnyPocket(c[0], c[1], c[2], E, tol)) continue
        const out = -sd
        accumulatePush2D(corr, _sdOut[1], _sdOut[2], out + fixM)
        if (out > worstOut) {
          worstOut = out
          worstPart = sol.name
          worstAt = c
        }
      }
    }

    if (worstOut > 0) {
      report.add('ENCLOSURE_BREACH', {
        severity: 'hard',
        ids: [f.id, E.id],
        part: worstPart,
        borderKind: 'room',
        measured: round(worstOut),
        required: round(tol),
        at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
        message: `${f.id} (${worstPart}) extends ${round(worstOut * 1000, 1)} mm outside room enclosure ${E.id}`,
        suggestedFix: {
          action: 'translate',
          id: f.id,
          world: [round(corr[0]), 0, round(corr[1])],
        },
      })
    }
    if (worstCeil > 0) {
      report.add('CEILING_CLEARANCE_BREACH', {
        severity: 'hard',
        ids: [f.id, E.id],
        part: ceilPart,
        borderKind: 'room_ceiling',
        measured: round(worstCeil),
        required: round(ceilTol),
        at: [round(ceilAt[0]), round(ceilAt[1]), round(ceilAt[2])],
        message: `${f.id} (${ceilPart}) exceeds ceiling of ${E.id} by ${round(worstCeil * 1000, 1)} mm`,
        suggestedFix: {
          action: 'translate',
          id: f.id,
          world: [0, round(-(worstCeil + fixM)), 0],
        },
      })
    }
  }

  // 2. Props (all fullHull vertices, incl. held/mounted/stacked)
  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (p.obj === E.obj || E.ignore.includes(p.id)) continue
    if (E.minY != null && p.maxY < E.minY - 0.5) continue

    const fixM = Math.max(0.004, L.fixMargin * p.s)

    if (E.maxY != null && p.maxY > E.maxY + ceilTol) {
      const over = p.maxY - E.maxY
      report.add('CEILING_CLEARANCE_BREACH', {
        severity: 'hard',
        ids: [p.id, E.id],
        part: 'top',
        borderKind: 'room_ceiling',
        measured: round(over),
        required: round(ceilTol),
        at: [round(p.com[0]), round(p.maxY), round(p.com[1])],
        message: `${p.id} exceeds ceiling of ${E.id} by ${round(over * 1000, 1)} mm`,
        suggestedFix: {
          action: 'translate',
          id: p.id,
          world: [0, round(-(over + fixM)), 0],
        },
      })
    }

    corr[0] = 0; corr[1] = 0
    let worstOut = 0
    let worstAt = null

    for (let vi = 0; vi < p.fullHull.length; vi++) {
      const vx = p.fullHull[vi][0]
      const vz = p.fullHull[vi][1]
      polygonSignedDistance2D(vx, vz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
      const sd = _sdOut[0]
      if (sd >= -tol) continue
      const edgeIdx = _sdOut[3] | 0
      if (E.edgeClasses[edgeIdx] === 'portal') continue
      if (
        pointInAnyPocket(vx, p.minY, vz, E, tol) &&
        pointInAnyPocket(vx, p.maxY, vz, E, tol)
      ) {
        continue
      }
      const out = -sd
      accumulatePush2D(corr, _sdOut[1], _sdOut[2], out + fixM)
      if (out > worstOut) {
        worstOut = out
        worstAt = [vx, (p.minY + p.maxY) * 0.5, vz]
      }
    }

    if (worstOut > 0) {
      report.add('ENCLOSURE_BREACH', {
        severity: 'hard',
        ids: [p.id, E.id],
        part: p.tag.held ? 'held' : 'footprint',
        borderKind: 'room',
        measured: round(worstOut),
        required: round(tol),
        at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
        message: `${p.id} extends ${round(worstOut * 1000, 1)} mm outside room enclosure ${E.id}`,
        suggestedFix: {
          action: 'translate',
          id: p.id,
          world: [round(corr[0]), 0, round(corr[1])],
        },
      })
    }
  }

  // 3. Walk corridors against room perimeter
  for (let ci = 0; ci < corridors.length; ci++) {
    const cor = corridors[ci]
    if (E.ignore.includes(cor.id) || cor.ignore.includes(E.id)) continue
    const s = cor.s
    const needOpen = L.corridorOpenEdgeClearance * s
    const stepLen = Math.max(0.005, 0.01 * s)
    let worstDef = 0
    let worstClear = Infinity
    let worstNeed = needOpen
    let worstAt = null
    let pushX = 0, pushZ = 0

    for (let k = 0; k < cor.path.length - 1; k++) {
      const ax = cor.path[k][0], az = cor.path[k][1]
      const bx = cor.path[k + 1][0], bz = cor.path[k + 1][1]
      const segLen = Math.hypot(bx - ax, bz - az)
      const steps = Math.max(1, Math.ceil(segLen / stepLen))
      for (let q = 0; q <= steps; q++) {
        const t = q / steps
        const px = ax + (bx - ax) * t
        const pz = az + (bz - az) * t
        polygonSignedDistance2D(px, pz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
        const sd = _sdOut[0]
        const edgeIdx = _sdOut[3] | 0
        const cls = E.edgeClasses[edgeIdx]
        if (cls === 'portal') continue
        if (sd < 0 && pointInAnyPocket(px, cor.floorY + 0.5 * s, pz, E, tol)) continue
        const need = cls === 'open' ? needOpen : L.corridorWallClearance * s
        if (sd < need - 1e-6) {
          // If crossing a solid edge near a pocket (doorway), allow pocket clearance
          if (cls === 'solid' && E.pockets.length > 0 && pointInAnyPocket(px, cor.floorY + 0.5 * s, pz, E, need)) {
            continue
          }
          const def = need - sd
          if (def > worstDef) {
            worstDef = def
            worstClear = sd
            worstNeed = need
            worstAt = [px, cor.floorY, pz]
            pushX = _sdOut[1]
            pushZ = _sdOut[2]
          }
        }
      }
    }

    if (worstAt) {
      const shift = worstDef + Math.max(0.004, L.fixMargin * s)
      report.add('ENCLOSURE_BREACH', {
        severity: 'hard',
        ids: [cor.id, E.id],
        part: 'corridor',
        borderKind: 'room',
        measured: round(worstClear),
        required: round(worstNeed),
        at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
        message: `corridor ${cor.id} breaches room enclosure ${E.id} (${round(worstClear * 1000, 1)} mm vs ${round(worstNeed * 1000, 1)} mm required)`,
        suggestedFix: {
          action: 'clearBorder',
          id: cor.id,
          borderId: E.id,
          world: [round(pushX * shift), 0, round(pushZ * shift)],
        },
      })
    }
  }

  // 4. Human figures (role 0 core/stance vs role 1 extremities on solid vs open edges + ceiling)
  for (let fi = 0; fi < figures.length; fi++) {
    const fig = figures[fi]
    if (E.ignore.includes(fig.id)) continue
    const nSpheres = extractFigureVolumes(fig.obj, _figBuf)
    const partNames = nSpheres <= 3 ? FALLBACK_PART_NAMES : FIGURE_PART_NAMES
    const fixM = Math.max(0.004, L.fixMargin * fig.s)
    const limbOverhang = L.openEdgeLimbOverhang * fig.s

    corr[0] = 0; corr[1] = 0
    let worstOut = 0
    let worstPart = null
    let worstAt = null
    let worstCeil = 0
    let ceilAt = null

    for (let k = 0; k < nSpheres; k++) {
      const o = k * 5
      const sx = _figBuf[o], sy = _figBuf[o + 1], sz = _figBuf[o + 2]
      const sr = _figBuf[o + 3], role = _figBuf[o + 4]

      // Ceiling check
      if (E.maxY != null && sy + sr > E.maxY + ceilTol) {
        const over = sy + sr - E.maxY
        if (over > worstCeil) {
          worstCeil = over
          ceilAt = [sx, sy + sr, sz]
        }
      }

      polygonSignedDistance2D(sx, sz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
      const sd = _sdOut[0]
      const edgeIdx = _sdOut[3] | 0
      const cls = E.edgeClasses[edgeIdx]

      if (sd < 0) {
        if (cls === 'portal') continue
        if (pointInAnyPocket(sx, sy, sz, E, tol)) continue
        let def = 0
        if (cls === 'open') {
          if (role === 0) {
            if (sd < -tol) def = -sd
          } else {
            if (sd < -limbOverhang - tol) def = -sd - limbOverhang
          }
        } else {
          // solid edge
          def = sr - sd
        }
        if (def > 0) {
          accumulatePush2D(corr, _sdOut[1], _sdOut[2], def + fixM)
          if (def > worstOut) {
            worstOut = def
            worstPart = partNames[k] || `sphere.${k}`
            worstAt = [sx, sy, sz]
          }
        }
      } else {
        // Inside polygon: check every solid edge against sphere radius sr
        for (let ei = 0; ei < E.n; ei++) {
          if (E.edgeClasses[ei] !== 'solid') continue
          const ej = ei + 1 < E.n ? ei + 1 : 0
          const ax = E.polyFlat[ei * 2], az = E.polyFlat[ei * 2 + 1]
          const bx = E.polyFlat[ej * 2], bz = E.polyFlat[ej * 2 + 1]
          const dx = bx - ax, dz = bz - az
          const len2 = dx * dx + dz * dz
          let t = 0
          if (len2 > 1e-18) {
            t = ((sx - ax) * dx + (sz - az) * dz) / len2
            if (t < 0) t = 0
            else if (t > 1) t = 1
          }
          const cx = ax + t * dx, cz = az + t * dz
          const distEdge = Math.hypot(sx - cx, sz - cz)
          if (distEdge >= sr - tol) continue
          const elen = Math.sqrt(len2) || 1
          const inNx = -dz / elen
          const inNz = dx / elen
          if (pointInAnyPocket(sx - inNx * sr, sy, sz - inNz * sr, E, tol)) continue
          const def = sr - distEdge
          accumulatePush2D(corr, inNx, inNz, def + fixM)
          if (def > worstOut) {
            worstOut = def
            worstPart = partNames[k] || `sphere.${k}`
            worstAt = [sx, sy, sz]
          }
        }
      }
    }

    if (worstOut > 0) {
      report.add('ENCLOSURE_BREACH', {
        severity: 'hard',
        ids: [fig.id, E.id],
        part: worstPart,
        borderKind: 'room',
        measured: round(worstOut),
        required: round(tol),
        at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
        message: `figure ${fig.id} (${worstPart}) breaches room enclosure ${E.id} by ${round(worstOut * 1000, 1)} mm`,
        suggestedFix: {
          action: 'translate',
          id: fig.id,
          world: [round(corr[0]), 0, round(corr[1])],
        },
      })
    }
    if (worstCeil > 0) {
      report.add('CEILING_CLEARANCE_BREACH', {
        severity: 'hard',
        ids: [fig.id, E.id],
        part: 'head',
        borderKind: 'room_ceiling',
        measured: round(worstCeil),
        required: round(ceilTol),
        at: [round(ceilAt[0]), round(ceilAt[1]), round(ceilAt[2])],
        message: `figure ${fig.id} head exceeds ceiling of ${E.id} by ${round(worstCeil * 1000, 1)} mm`,
        suggestedFix: {
          action: 'translate',
          id: fig.id,
          world: [0, round(-(worstCeil + fixM)), 0],
        },
      })
    }
  }
}

function auditCompartmentEnclosure(report, E, props, L) {
  const tol = L.enclosureSlack
  const corr = [0, 0]

  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (p.obj === E.obj || E.ignore.includes(p.id)) continue
    if (E.surfaceIds) {
      const surfId = rootSupportSurfaceId(p)
      if (!surfId || !E.surfaceIds.has(surfId)) continue
    } else if (!isAncestor(E.obj, p.obj)) {
      continue
    }

    const fixM = Math.max(0.004, L.fixMargin * p.s)
    corr[0] = 0; corr[1] = 0
    let pushY = 0
    let worstOut = 0
    let worstPart = null
    let worstAt = null

    // 1. 2D polygon bounds
    for (let vi = 0; vi < p.fullHull.length; vi++) {
      const vx = p.fullHull[vi][0]
      const vz = p.fullHull[vi][1]
      polygonSignedDistance2D(vx, vz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
      const sd = _sdOut[0]
      if (sd >= -tol) continue
      const edgeIdx = _sdOut[3] | 0
      if (E.edgeClasses[edgeIdx] === 'portal') continue
      const out = -sd
      accumulatePush2D(corr, _sdOut[1], _sdOut[2], out + fixM)
      if (out > worstOut) {
        worstOut = out
        worstPart = 'side'
        worstAt = [vx, (p.minY + p.maxY) * 0.5, vz]
      }
    }

    // 2. Vertical [minY, maxY] bounds
    if (E.maxY != null && p.maxY > E.maxY + tol) {
      const over = p.maxY - E.maxY
      pushY = -(over + fixM)
      if (over > worstOut) {
        worstOut = over
        worstPart = 'top'
        worstAt = [p.com[0], p.maxY, p.com[1]]
      }
    }
    if (E.minY != null && p.minY < E.minY - tol) {
      const under = E.minY - p.minY
      pushY = under + fixM
      if (under > worstOut) {
        worstOut = under
        worstPart = 'bottom'
        worstAt = [p.com[0], p.minY, p.com[1]]
      }
    }

    // 3. Optional semicircular arch at upper corners
    if (E.arch && E.invMat) {
      const arch = E.arch
      for (let vi = 0; vi < p.fullHull.length; vi++) {
        const vx = p.fullHull[vi][0]
        const vz = p.fullHull[vi][1]
        _tmpVec.set(vx, p.maxY, vz).applyMatrix4(E.invMat)
        const lx = _tmpVec.x, ly = _tmpVec.y, lz = _tmpVec.z
        if (ly <= arch.springY) continue
        const coord = arch.axis === 'z' ? lz : lx
        const du = coord - arch.center
        const dv = ly - arch.springY
        const dist = Math.hypot(du, dv)
        const rLim = arch.radius + tol / (E.s || 1)
        if (dist > rLim) {
          const overWorld = (dist - arch.radius) * E.s
          if (overWorld > worstOut) {
            worstOut = overWorld
            worstPart = 'arch'
            worstAt = [vx, p.maxY, vz]
            // Push inward horizontally toward arch center if near sides, else downward
            const invD = 1 / (dist || 1)
            const localPushC = -du * invD * (dist - arch.radius + fixM / (E.s || 1))
            const localPushY = -dv * invD * (dist - arch.radius + fixM / (E.s || 1))
            const e = E.e
            const lpx = arch.axis === 'z' ? 0 : localPushC
            const lpz = arch.axis === 'z' ? localPushC : 0
            corr[0] = e[0] * lpx + e[8] * lpz
            corr[1] = e[2] * lpx + e[10] * lpz
            pushY = e[5] * localPushY
          }
        }
      }
    }

    if (worstOut > 0) {
      report.add('ENCLOSURE_BREACH', {
        severity: 'hard',
        ids: [p.id, E.id],
        part: worstPart,
        borderKind: 'compartment',
        measured: round(worstOut),
        required: round(tol),
        at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
        message: `${p.id} (${worstPart}) breaches compartment ${E.id} by ${round(worstOut * 1000, 1)} mm`,
        suggestedFix: {
          action: 'translate',
          id: p.id,
          world: [round(corr[0]), round(pushY), round(corr[1])],
        },
      })
    }
  }
}

// ── Exclusion Zone Evaluation (Box, Polygon Prism, Cylinder) ────────────────

function segsIntersect2D(ax, az, bx, bz, cx, cz, dx, dz) {
  const d1 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx)
  const d2 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx)
  const d3 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax)
  const d4 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

function shortestHorizontalExitBoxOBB(entObbBuf, entOff, zoneObb, fixMargin) {
  const dx = entObbBuf[entOff] - zoneObb[0]
  const dy = entObbBuf[entOff + 1] - zoneObb[1]
  const dz = entObbBuf[entOff + 2] - zoneObb[2]

  const a0x = entObbBuf[entOff + 3], a0y = entObbBuf[entOff + 4], a0z = entObbBuf[entOff + 5]
  const a1x = entObbBuf[entOff + 6], a1y = entObbBuf[entOff + 7], a1z = entObbBuf[entOff + 8]
  const a2x = entObbBuf[entOff + 9], a2y = entObbBuf[entOff + 10], a2z = entObbBuf[entOff + 11]
  const ah0 = entObbBuf[entOff + 12], ah1 = entObbBuf[entOff + 13], ah2 = entObbBuf[entOff + 14]

  let bestMag = Infinity
  let bestX = 1, bestY = 0, bestZ = 0

  for (let axis = 0; axis < 3; axis++) {
    const ux = zoneObb[3 + axis * 3]
    const uy = zoneObb[4 + axis * 3]
    const uz = zoneObb[5 + axis * 3]
    // Prefer horizontal exit axes (skip nearly-vertical axis unless nothing else exists)
    if (Math.abs(uy) > 0.7) continue
    const zh = zoneObb[12 + axis]
    const rEnt =
      Math.abs(ux * a0x + uy * a0y + uz * a0z) * ah0 +
      Math.abs(ux * a1x + uy * a1y + uz * a1z) * ah1 +
      Math.abs(ux * a2x + uy * a2y + uz * a2z) * ah2
    const proj = dx * ux + dy * uy + dz * uz
    const pushPos = zh + rEnt - proj
    const pushNeg = zh + rEnt + proj
    if (pushPos >= 0 && pushPos < bestMag) {
      bestMag = pushPos
      bestX = ux; bestY = 0; bestZ = uz
    }
    if (pushNeg >= 0 && pushNeg < bestMag) {
      bestMag = pushNeg
      bestX = -ux; bestY = 0; bestZ = -uz
    }
  }

  const hLen = Math.hypot(bestX, bestZ) || 1
  const total = (Number.isFinite(bestMag) ? bestMag : 0.05) + fixMargin
  return [(bestX / hLen) * total, bestY, (bestZ / hLen) * total]
}

function hullPolygonOverlapAndExit(hull, polyFlat, n, tol, fixMargin) {
  let maxPen = 0
  let bestAtX = hull[0][0], bestAtZ = hull[0][1]
  let bestOutX = 0, bestOutZ = 0
  let overlapped = false

  // 1. Any hull vertex inside zone polygon?
  for (let i = 0; i < hull.length; i++) {
    const vx = hull[i][0], vz = hull[i][1]
    polygonSignedDistance2D(vx, vz, polyFlat, null, n, _sdOut)
    if (_sdOut[0] > tol) {
      overlapped = true
      if (_sdOut[0] > maxPen) {
        maxPen = _sdOut[0]
        bestAtX = vx; bestAtZ = vz
        bestOutX = -_sdOut[1]
        bestOutZ = -_sdOut[2]
      }
    }
  }

  // 2. Any zone polygon vertex inside hull?
  for (let i = 0; i < n; i++) {
    const px = polyFlat[i * 2], pz = polyFlat[i * 2 + 1]
    if (pointInConvex([px, pz], hull, -tol)) {
      overlapped = true
      const c = polygonCentroid(hull)
      const dx = c[0] - px, dz = c[1] - pz
      const len = Math.hypot(dx, dz) || 1
      if (maxPen < tol + 0.005) {
        maxPen = Math.max(maxPen, 0.005)
        bestAtX = px; bestAtZ = pz
        bestOutX = dx / len
        bestOutZ = dz / len
      }
    }
  }

  // 3. Any edge-edge crossing?
  if (!overlapped) {
    outer: for (let i = 0; i < hull.length; i++) {
      const a = hull[i]
      const b = hull[(i + 1) % hull.length]
      for (let j = 0; j < n; j++) {
        const j2 = j + 1 < n ? j + 1 : 0
        if (segsIntersect2D(a[0], a[1], b[0], b[1], polyFlat[j * 2], polyFlat[j * 2 + 1], polyFlat[j2 * 2], polyFlat[j2 * 2 + 1])) {
          overlapped = true
          maxPen = Math.max(maxPen, tol + 0.005)
          bestAtX = (a[0] + b[0]) * 0.5
          bestAtZ = (a[1] + b[1]) * 0.5
          const c = polygonCentroid(hull)
          polygonSignedDistance2D(c[0], c[1], polyFlat, null, n, _sdOut)
          bestOutX = _sdOut[0] >= 0 ? -_sdOut[1] : _sdOut[1]
          bestOutZ = _sdOut[0] >= 0 ? -_sdOut[2] : _sdOut[2]
          break outer
        }
      }
    }
  }

  if (!overlapped) return null

  // Compute shortest outward shift along candidate directions (edge outward normals + vertex exit)
  // that clears ALL hull vertices outside the zone polygon + fixMargin.
  const candDirs = []
  if (Math.hypot(bestOutX, bestOutZ) > 1e-6) candDirs.push([bestOutX, bestOutZ])
  for (let j = 0; j < n; j++) {
    const j2 = j + 1 < n ? j + 1 : 0
    const dx = polyFlat[j2 * 2] - polyFlat[j * 2]
    const dz = polyFlat[j2 * 2 + 1] - polyFlat[j * 2 + 1]
    const len = Math.hypot(dx, dz) || 1
    // Outward normal of CCW polygon edge is [dz/len, -dx/len]
    candDirs.push([dz / len, -dx / len])
  }

  let bestShiftMag = Infinity
  let fixX = bestOutX * (maxPen + fixMargin)
  let fixZ = bestOutZ * (maxPen + fixMargin)

  for (let di = 0; di < candDirs.length; di++) {
    const ux = candDirs[di][0], uz = candDirs[di][1]
    // Find minimal t >= 0 such that shifted hull does not overlap zone polygon
    let maxZoneProj = -Infinity
    for (let j = 0; j < n; j++) {
      const pr = polyFlat[j * 2] * ux + polyFlat[j * 2 + 1] * uz
      if (pr > maxZoneProj) maxZoneProj = pr
    }
    let minHullProj = Infinity
    for (let i = 0; i < hull.length; i++) {
      const pr = hull[i][0] * ux + hull[i][1] * uz
      if (pr < minHullProj) minHullProj = pr
    }
    // Upper bound guaranteeing complete separation along (ux, uz)
    const fullSep = Math.max(0, maxZoneProj - minHullProj) + fixMargin
    // Also check if a smaller shift along (ux, uz) already clears the concave polygon
    let t = Math.min(maxPen + fixMargin, fullSep)
    for (let step = 0; step < 8; step++) {
      let stillIn = false
      let rem = 0
      for (let i = 0; i < hull.length; i++) {
        polygonSignedDistance2D(hull[i][0] + ux * t, hull[i][1] + uz * t, polyFlat, null, n, _sdAux)
        if (_sdAux[0] > -fixMargin * 0.5) {
          stillIn = true
          if (_sdAux[0] + fixMargin > rem) rem = _sdAux[0] + fixMargin
        }
      }
      if (!stillIn) {
        // Verify no zone vertex inside shifted hull
        for (let j = 0; j < n; j++) {
          if (pointInConvex([polyFlat[j * 2] - ux * t, polyFlat[j * 2 + 1] - uz * t], hull, 0)) {
            stillIn = true
            rem = Math.max(rem, fixMargin)
            break
          }
        }
      }
      if (!stillIn) break
      t += Math.max(rem * 0.75, 0.01)
      if (t > fullSep) { t = fullSep; break }
    }
    if (t < bestShiftMag) {
      bestShiftMag = t
      fixX = ux * t
      fixZ = uz * t
    }
  }

  return { pen: maxPen, atX: bestAtX, atZ: bestAtZ, fixX, fixZ }
}

function closestPointOnConvexHull(px, pz, hull) {
  let bestD2 = Infinity
  let bestX = hull[0][0], bestZ = hull[0][1]
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]
    const b = hull[(i + 1) % hull.length]
    const dx = b[0] - a[0], dz = b[1] - a[1]
    const len2 = dx * dx + dz * dz
    let t = 0
    if (len2 > 1e-18) {
      t = ((px - a[0]) * dx + (pz - a[1]) * dz) / len2
      if (t < 0) t = 0
      else if (t > 1) t = 1
    }
    const cx = a[0] + t * dx, cz = a[1] + t * dz
    const d2 = (px - cx) * (px - cx) + (pz - cz) * (pz - cz)
    if (d2 < bestD2) {
      bestD2 = d2
      bestX = cx; bestZ = cz
    }
  }
  return [bestX, bestZ, Math.sqrt(bestD2)]
}

function trisOverlapCylinder(tris, cx, cz, R, yMin, yMax, tol) {
  const rEff = R - tol
  if (rEff <= 0) return false
  const r2 = rEff * rEff
  const yLo = yMin + tol
  const yHi = yMax - tol

  for (let i = 0; i < tris.length; i += 9) {
    const y0 = tris[i + 1], y1 = tris[i + 4], y2 = tris[i + 7]
    if (Math.max(y0, y1, y2) < yLo || Math.min(y0, y1, y2) > yHi) continue
    // Check 3 vertices and 3 edges in XZ against circle (cx, cz, rEff)
    for (let v = 0; v < 3; v++) {
      const ax = tris[i + v * 3], az = tris[i + v * 3 + 2]
      const bx = tris[i + ((v + 1) % 3) * 3], bz = tris[i + ((v + 1) % 3) * 3 + 2]
      const dx = bx - ax, dz = bz - az
      const len2 = dx * dx + dz * dz
      let t = 0
      if (len2 > 1e-18) {
        t = ((cx - ax) * dx + (cz - az) * dz) / len2
        if (t < 0) t = 0
        else if (t > 1) t = 1
      }
      const ex = ax + t * dx - cx, ez = az + t * dz - cz
      if (ex * ex + ez * ez < r2) return true
    }
  }
  return false
}

function auditExclusionZone(report, obj, tag, furniture, solidEntries, furnObbBuf, props, propObbBuf, corridors, figures, L) {
  const e = obj.matrixWorld.elements
  const s = uniformScale(e)
  const tol = L.exclusionSlack
  const ignore = Array.isArray(tag.ignore) ? tag.ignore : []
  const appliesTo = Array.isArray(tag.appliesTo) ? tag.appliesTo : null
  const appliesFurn = !appliesTo || appliesTo.includes('furniture')
  const appliesProps = !appliesTo || appliesTo.includes('props')
  const appliesCorridors = !appliesTo || appliesTo.includes('corridors')
  const appliesFigures = !appliesTo || appliesTo.includes('figures')
  const shape = tag.shape || (tag.min && tag.max ? 'box' : (Number.isFinite(tag.radius) ? 'cylinder' : 'polygon'))

  // ── Shape 1: BOX (packed OBB + satOBBScalar + prop triangles) ──────────
  if (shape === 'box') {
    const min = tag.min
    const max = tag.max
    packOBB(min[0], min[1], min[2], max[0], max[1], max[2], e, _zoneObbScratch, 0)
    obbWorldAABB(_zoneObbScratch, 0, _zoneAabbScratch, 0)
    const zMinX = _zoneAabbScratch[0], zMinY = _zoneAabbScratch[1], zMinZ = _zoneAabbScratch[2]
    const zMaxX = _zoneAabbScratch[3], zMaxY = _zoneAabbScratch[4], zMaxZ = _zoneAabbScratch[5]

    if (appliesFurn) {
      for (let fi = 0; fi < furniture.length; fi++) {
        const f = furniture[fi]
        if (f.obj === obj || ignore.includes(f.id)) continue
        let worstDepth = 0
        let worstSol = null
        for (let si = 0; si < f.solids.length; si++) {
          const sol = f.solids[si]
          if (sol.maxX < zMinX || sol.minX > zMaxX || sol.maxY < zMinY || sol.minY > zMaxY || sol.maxZ < zMinZ || sol.minZ > zMaxZ) {
            continue
          }
          const depth = satOBBScalar(furnObbBuf, sol.obbOffset, _zoneObbScratch, 0)
          if (depth > tol && depth > worstDepth) {
            worstDepth = depth
            worstSol = sol
          }
        }
        if (worstSol) {
          const fix = shortestHorizontalExitBoxOBB(furnObbBuf, worstSol.obbOffset, _zoneObbScratch, Math.max(0.004, L.fixMargin * f.s))
          report.add('EXCLUSION_ZONE_BREACH', {
            severity: 'hard',
            ids: [f.id, tag.id],
            part: worstSol.name,
            borderKind: 'exclusion_box',
            measured: round(worstDepth),
            required: round(tol),
            at: [round(furnObbBuf[worstSol.obbOffset]), round(furnObbBuf[worstSol.obbOffset + 1]), round(furnObbBuf[worstSol.obbOffset + 2])],
            message: `${f.id} (${worstSol.name}) enters exclusion zone ${tag.id} by ${round(worstDepth * 1000, 1)} mm`,
            suggestedFix: {
              action: 'translate',
              id: f.id,
              world: [round(fix[0]), round(fix[1]), round(fix[2])],
            },
          })
        }
      }
    }

    if (appliesProps) {
      for (let pi = 0; pi < props.length; pi++) {
        const p = props[pi]
        if (p.obj === obj || ignore.includes(p.id)) continue
        if (p.maxX < zMinX || p.minX > zMaxX || p.maxY < zMinY || p.minY > zMaxY || p.maxZ < zMinZ || p.minZ > zMaxZ) {
          continue
        }
        const depth = satOBBScalar(propObbBuf, p.obbOffset, _zoneObbScratch, 0)
        if (depth <= tol) continue
        if (!trisInsideBox(getPropWorldTris(p), _zoneObbScratch, 0, tol)) continue
        const fix = shortestHorizontalExitBoxOBB(propObbBuf, p.obbOffset, _zoneObbScratch, Math.max(0.004, L.fixMargin * p.s))
        report.add('EXCLUSION_ZONE_BREACH', {
          severity: 'hard',
          ids: [p.id, tag.id],
          part: 'mesh',
          borderKind: 'exclusion_box',
          measured: round(depth),
          required: round(tol),
          at: [round(p.com[0]), round((p.minY + p.maxY) * 0.5), round(p.com[1])],
          message: `${p.id} enters exclusion zone ${tag.id} by ${round(depth * 1000, 1)} mm`,
          suggestedFix: {
            action: 'translate',
            id: p.id,
            world: [round(fix[0]), round(fix[1]), round(fix[2])],
          },
        })
      }
    }

    if (appliesCorridors) {
      const zcx = _zoneObbScratch[0], zcy = _zoneObbScratch[1], zcz = _zoneObbScratch[2]
      const u0x = _zoneObbScratch[3], u0y = _zoneObbScratch[4], u0z = _zoneObbScratch[5]
      const u1x = _zoneObbScratch[6], u1y = _zoneObbScratch[7], u1z = _zoneObbScratch[8]
      const u2x = _zoneObbScratch[9], u2y = _zoneObbScratch[10], u2z = _zoneObbScratch[11]
      const h0 = _zoneObbScratch[12], h1 = _zoneObbScratch[13], h2 = _zoneObbScratch[14]

      for (let ci = 0; ci < corridors.length; ci++) {
        const cor = corridors[ci]
        if (ignore.includes(cor.id) || cor.ignore.includes(tag.id)) continue
        if (cor.floorY + 1.80 * cor.s < zMinY || cor.floorY + 0.02 * cor.s > zMaxY) continue
        const stepLen = Math.max(0.005, 0.01 * cor.s)
        let worstPen = 0
        let worstAt = null
        let outX = 0, outZ = 0

        for (let k = 0; k < cor.path.length - 1; k++) {
          const ax = cor.path[k][0], az = cor.path[k][1]
          const bx = cor.path[k + 1][0], bz = cor.path[k + 1][1]
          const segLen = Math.hypot(bx - ax, bz - az)
          const steps = Math.max(1, Math.ceil(segLen / stepLen))
          const py = Math.max(zMinY, Math.min(zMaxY, cor.floorY + 0.5 * cor.s))
          for (let q = 0; q <= steps; q++) {
            const t = q / steps
            const px = ax + (bx - ax) * t
            const pz = az + (bz - az) * t
            const dx = px - zcx, dy = py - zcy, dz = pz - zcz
            const l0 = dx * u0x + dy * u0y + dz * u0z
            const l1 = dx * u1x + dy * u1y + dz * u1z
            const l2 = dx * u2x + dy * u2y + dz * u2z
            const p0 = h0 - Math.abs(l0)
            const p1 = h1 - Math.abs(l1)
            const p2 = h2 - Math.abs(l2)
            if (p0 > tol && p1 > tol && p2 > tol) {
              const pen = Math.min(p0, p2)
              if (pen > worstPen) {
                worstPen = pen
                worstAt = [px, cor.floorY, pz]
                if (p0 <= p2) {
                  const sg = l0 >= 0 ? 1 : -1
                  outX = u0x * sg; outZ = u0z * sg
                } else {
                  const sg = l2 >= 0 ? 1 : -1
                  outX = u2x * sg; outZ = u2z * sg
                }
              }
            }
          }
        }
        if (worstAt) {
          const oLen = Math.hypot(outX, outZ) || 1
          const shift = worstPen + Math.max(0.004, L.fixMargin * cor.s)
          report.add('EXCLUSION_ZONE_BREACH', {
            severity: 'hard',
            ids: [cor.id, tag.id],
            part: 'corridor',
            borderKind: 'exclusion_box',
            measured: round(worstPen),
            required: round(tol),
            at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
            message: `corridor ${cor.id} enters exclusion zone ${tag.id} by ${round(worstPen * 1000, 1)} mm`,
            suggestedFix: {
              action: 'clearBorder',
              id: cor.id,
              borderId: tag.id,
              world: [round((outX / oLen) * shift), 0, round((outZ / oLen) * shift)],
            },
          })
        }
      }
    }

    if (appliesFigures) {
      const zcx = _zoneObbScratch[0], zcy = _zoneObbScratch[1], zcz = _zoneObbScratch[2]
      const u0x = _zoneObbScratch[3], u0y = _zoneObbScratch[4], u0z = _zoneObbScratch[5]
      const u1x = _zoneObbScratch[6], u1y = _zoneObbScratch[7], u1z = _zoneObbScratch[8]
      const u2x = _zoneObbScratch[9], u2y = _zoneObbScratch[10], u2z = _zoneObbScratch[11]
      const h0 = _zoneObbScratch[12], h1 = _zoneObbScratch[13], h2 = _zoneObbScratch[14]

      for (let fi = 0; fi < figures.length; fi++) {
        const fig = figures[fi]
        if (ignore.includes(fig.id)) continue
        const nSpheres = extractFigureVolumes(fig.obj, _figBuf)
        const partNames = nSpheres <= 3 ? FALLBACK_PART_NAMES : FIGURE_PART_NAMES
        let worstPen = 0
        let worstPart = null
        let worstAt = null
        let bestOutX = 1, bestOutZ = 0

        for (let k = 0; k < nSpheres; k++) {
          const o = k * 5
          const sx = _figBuf[o], sy = _figBuf[o + 1], sz = _figBuf[o + 2], sr = _figBuf[o + 3]
          const dx = sx - zcx, dy = sy - zcy, dz = sz - zcz
          const l0 = dx * u0x + dy * u0y + dz * u0z
          const l1 = dx * u1x + dy * u1y + dz * u1z
          const l2 = dx * u2x + dy * u2y + dz * u2z
          const cx = Math.max(-h0, Math.min(h0, l0))
          const cy = Math.max(-h1, Math.min(h1, l1))
          const cz = Math.max(-h2, Math.min(h2, l2))
          const dist = Math.hypot(l0 - cx, l1 - cy, l2 - cz)
          let pen = 0
          let ox = 0, oz = 0
          if (dist > 1e-9) {
            pen = sr - dist
            if (pen > tol) {
              const dl0 = l0 - cx, dl2 = l2 - cz
              ox = dl0 * u0x + dl2 * u2x
              oz = dl0 * u0z + dl2 * u2z
            }
          } else {
            // Sphere center inside box
            const p0 = h0 - Math.abs(l0) + sr
            const p2 = h2 - Math.abs(l2) + sr
            pen = Math.min(p0, p2)
            if (p0 <= p2) {
              const sg = l0 >= 0 ? 1 : -1
              ox = u0x * sg; oz = u0z * sg
            } else {
              const sg = l2 >= 0 ? 1 : -1
              ox = u2x * sg; oz = u2z * sg
            }
          }
          if (pen > tol && pen > worstPen) {
            worstPen = pen
            worstPart = partNames[k] || `sphere.${k}`
            worstAt = [sx, sy, sz]
            const ol = Math.hypot(ox, oz) || 1
            bestOutX = ox / ol
            bestOutZ = oz / ol
          }
        }
        if (worstPen > 0) {
          const shift = worstPen + Math.max(0.004, L.fixMargin * fig.s)
          report.add('EXCLUSION_ZONE_BREACH', {
            severity: 'hard',
            ids: [fig.id, tag.id],
            part: worstPart,
            borderKind: 'exclusion_box',
            measured: round(worstPen),
            required: round(tol),
            at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
            message: `figure ${fig.id} (${worstPart}) enters exclusion zone ${tag.id} by ${round(worstPen * 1000, 1)} mm`,
            suggestedFix: {
              action: 'translate',
              id: fig.id,
              world: [round(bestOutX * shift), 0, round(bestOutZ * shift)],
            },
          })
        }
      }
    }
    return
  }

  // ── Shape 2: POLYGON (extruded convex or concave prism) ────────────────
  if (shape === 'polygon') {
    const polyLocal = tag.polygon
      ? tag.polygon
      : [
          [tag.rect.minX, tag.rect.minZ],
          [tag.rect.maxX, tag.rect.minZ],
          [tag.rect.maxX, tag.rect.maxZ],
          [tag.rect.minX, tag.rect.maxZ],
        ]
    let cxL = 0, czL = 0
    for (let i = 0; i < polyLocal.length; i++) { cxL += polyLocal[i][0]; czL += polyLocal[i][1] }
    cxL /= polyLocal.length || 1
    czL /= polyLocal.length || 1
    const refY = Number.isFinite(tag.yMin) ? tag.yMin : 0
    const { polyFlat, n, minX, maxX, minZ, maxZ } = resolvePolyToFlatCCW(polyLocal, null, e, refY)
    const yMinW = Number.isFinite(tag.yMin) ? applyXYZ(e, cxL, tag.yMin, czL)[1] : -Infinity
    const yMaxW = Number.isFinite(tag.yMax) ? applyXYZ(e, cxL, tag.yMax, czL)[1] : Infinity

    if (appliesFurn) {
      for (let fi = 0; fi < furniture.length; fi++) {
        const f = furniture[fi]
        if (f.obj === obj || ignore.includes(f.id)) continue
        if (f.y1 < yMinW + tol || f.y0 > yMaxW - tol) continue
        let worst = null
        let worstPart = null
        for (let si = 0; si < f.solids.length; si++) {
          const sol = f.solids[si]
          if (sol.maxX < minX || sol.minX > maxX || sol.maxZ < minZ || sol.minZ > maxZ) continue
          if (sol.maxY < yMinW + tol || sol.minY > yMaxW - tol) continue
          const hit = hullPolygonOverlapAndExit(sol.hull, polyFlat, n, tol, Math.max(0.004, L.fixMargin * f.s))
          if (hit && (!worst || hit.pen > worst.pen)) {
            worst = hit
            worstPart = sol.name
          }
        }
        if (worst) {
          report.add('EXCLUSION_ZONE_BREACH', {
            severity: 'hard',
            ids: [f.id, tag.id],
            part: worstPart,
            borderKind: 'exclusion_polygon',
            measured: round(worst.pen),
            required: round(tol),
            at: [round(worst.atX), round(f.y0), round(worst.atZ)],
            message: `${f.id} (${worstPart}) enters polygon exclusion zone ${tag.id} by ${round(worst.pen * 1000, 1)} mm`,
            suggestedFix: {
              action: 'translate',
              id: f.id,
              world: [round(worst.fixX), 0, round(worst.fixZ)],
            },
          })
        }
      }
    }

    if (appliesProps) {
      for (let pi = 0; pi < props.length; pi++) {
        const p = props[pi]
        if (p.obj === obj || ignore.includes(p.id)) continue
        if (p.maxX < minX || p.minX > maxX || p.maxZ < minZ || p.minZ > maxZ) continue
        if (p.maxY < yMinW + tol || p.minY > yMaxW - tol) continue
        const hit = hullPolygonOverlapAndExit(p.fullHull, polyFlat, n, tol, Math.max(0.004, L.fixMargin * p.s))
        if (hit) {
          report.add('EXCLUSION_ZONE_BREACH', {
            severity: 'hard',
            ids: [p.id, tag.id],
            part: 'footprint',
            borderKind: 'exclusion_polygon',
            measured: round(hit.pen),
            required: round(tol),
            at: [round(hit.atX), round((p.minY + p.maxY) * 0.5), round(hit.atZ)],
            message: `${p.id} enters polygon exclusion zone ${tag.id} by ${round(hit.pen * 1000, 1)} mm`,
            suggestedFix: {
              action: 'translate',
              id: p.id,
              world: [round(hit.fixX), 0, round(hit.fixZ)],
            },
          })
        }
      }
    }

    if (appliesCorridors) {
      for (let ci = 0; ci < corridors.length; ci++) {
        const cor = corridors[ci]
        if (ignore.includes(cor.id) || cor.ignore.includes(tag.id)) continue
        if (cor.floorY + 1.80 * cor.s < yMinW || cor.floorY + 0.02 * cor.s > yMaxW) continue
        const stepLen = Math.max(0.005, 0.01 * cor.s)
        let worstPen = 0
        let worstAt = null
        let outX = 0, outZ = 0

        for (let k = 0; k < cor.path.length - 1; k++) {
          const ax = cor.path[k][0], az = cor.path[k][1]
          const bx = cor.path[k + 1][0], bz = cor.path[k + 1][1]
          const segLen = Math.hypot(bx - ax, bz - az)
          const steps = Math.max(1, Math.ceil(segLen / stepLen))
          for (let q = 0; q <= steps; q++) {
            const t = q / steps
            const px = ax + (bx - ax) * t
            const pz = az + (bz - az) * t
            polygonSignedDistance2D(px, pz, polyFlat, null, n, _sdOut)
            if (_sdOut[0] > tol && _sdOut[0] > worstPen) {
              worstPen = _sdOut[0]
              worstAt = [px, cor.floorY, pz]
              outX = -_sdOut[1]
              outZ = -_sdOut[2]
            }
          }
        }
        if (worstAt) {
          const shift = worstPen + Math.max(0.004, L.fixMargin * cor.s)
          report.add('EXCLUSION_ZONE_BREACH', {
            severity: 'hard',
            ids: [cor.id, tag.id],
            part: 'corridor',
            borderKind: 'exclusion_polygon',
            measured: round(worstPen),
            required: round(tol),
            at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
            message: `corridor ${cor.id} enters polygon exclusion zone ${tag.id} by ${round(worstPen * 1000, 1)} mm`,
            suggestedFix: {
              action: 'clearBorder',
              id: cor.id,
              borderId: tag.id,
              world: [round(outX * shift), 0, round(outZ * shift)],
            },
          })
        }
      }
    }

    if (appliesFigures) {
      for (let fi = 0; fi < figures.length; fi++) {
        const fig = figures[fi]
        if (ignore.includes(fig.id)) continue
        const nSpheres = extractFigureVolumes(fig.obj, _figBuf)
        const partNames = nSpheres <= 3 ? FALLBACK_PART_NAMES : FIGURE_PART_NAMES
        let worstPen = 0
        let worstPart = null
        let worstAt = null
        let outX = 1, outZ = 0

        for (let k = 0; k < nSpheres; k++) {
          const o = k * 5
          const sx = _figBuf[o], sy = _figBuf[o + 1], sz = _figBuf[o + 2], sr = _figBuf[o + 3]
          if (sy + sr < yMinW + tol || sy - sr > yMaxW - tol) continue
          polygonSignedDistance2D(sx, sz, polyFlat, null, n, _sdOut)
          const pen = _sdOut[0] + sr
          if (pen > tol && pen > worstPen) {
            worstPen = pen
            worstPart = partNames[k] || `sphere.${k}`
            worstAt = [sx, sy, sz]
            outX = -_sdOut[1]
            outZ = -_sdOut[2]
          }
        }
        if (worstPen > 0) {
          const shift = worstPen + Math.max(0.004, L.fixMargin * fig.s)
          report.add('EXCLUSION_ZONE_BREACH', {
            severity: 'hard',
            ids: [fig.id, tag.id],
            part: worstPart,
            borderKind: 'exclusion_polygon',
            measured: round(worstPen),
            required: round(tol),
            at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
            message: `figure ${fig.id} (${worstPart}) enters polygon exclusion zone ${tag.id} by ${round(worstPen * 1000, 1)} mm`,
            suggestedFix: {
              action: 'translate',
              id: fig.id,
              world: [round(outX * shift), 0, round(outZ * shift)],
            },
          })
        }
      }
    }
    return
  }

  // ── Shape 3: CYLINDER ([center, radius, yMin, yMax]) ───────────────────
  const cLocal = tag.center || [0, 0]
  const clx = cLocal[0]
  const clz = cLocal.length === 3 ? cLocal[2] : cLocal[1]
  const [wcx, wcz] = applyXZ(e, clx, 0, clz)
  const R = (tag.radius || 0) * s
  const yMinW = Number.isFinite(tag.yMin) ? applyXYZ(e, clx, tag.yMin, clz)[1] : -Infinity
  const yMaxW = Number.isFinite(tag.yMax) ? applyXYZ(e, clx, tag.yMax, clz)[1] : Infinity

  if (appliesFurn) {
    for (let fi = 0; fi < furniture.length; fi++) {
      const f = furniture[fi]
      if (f.obj === obj || ignore.includes(f.id)) continue
      if (f.y1 < yMinW + tol || f.y0 > yMaxW - tol) continue
      let worstPen = 0
      let worstSol = null
      let bestFixX = 0, bestFixZ = 0
      let atX = wcx, atZ = wcz

      for (let si = 0; si < f.solids.length; si++) {
        const sol = f.solids[si]
        if (sol.maxX < wcx - R || sol.minX > wcx + R || sol.maxZ < wcz - R || sol.minZ > wcz + R) continue
        if (sol.maxY < yMinW + tol || sol.minY > yMaxW - tol) continue
        const d = distPointPolygon([wcx, wcz], sol.hull)
        const pen = R - d
        if (pen > tol && pen > worstPen) {
          worstPen = pen
          worstSol = sol
          const fixM = Math.max(0.004, L.fixMargin * f.s)
          if (d > 1e-6) {
            const [qx, qz] = closestPointOnConvexHull(wcx, wcz, sol.hull)
            const ux = (qx - wcx) / d
            const uz = (qz - wcz) / d
            bestFixX = ux * (pen + fixM)
            bestFixZ = uz * (pen + fixM)
            atX = qx; atZ = qz
          } else {
            const cen = polygonCentroid(sol.hull)
            let ux = cen[0] - wcx, uz = cen[1] - wcz
            const ul = Math.hypot(ux, uz)
            if (ul > 1e-9) { ux /= ul; uz /= ul } else { ux = 1; uz = 0 }
            let minPr = Infinity
            for (let vi = 0; vi < sol.hull.length; vi++) {
              const pr = (sol.hull[vi][0] - wcx) * ux + (sol.hull[vi][1] - wcz) * uz
              if (pr < minPr) minPr = pr
            }
            const shift = R - minPr + fixM
            bestFixX = ux * shift
            bestFixZ = uz * shift
            atX = cen[0]; atZ = cen[1]
          }
        }
      }
      if (worstSol) {
        report.add('EXCLUSION_ZONE_BREACH', {
          severity: 'hard',
          ids: [f.id, tag.id],
          part: worstSol.name,
          borderKind: 'exclusion_cylinder',
          measured: round(worstPen),
          required: round(tol),
          at: [round(atX), round(worstSol.y0), round(atZ)],
          message: `${f.id} (${worstSol.name}) enters cylindrical exclusion zone ${tag.id} by ${round(worstPen * 1000, 1)} mm`,
          suggestedFix: {
            action: 'translate',
            id: f.id,
            world: [round(bestFixX), 0, round(bestFixZ)],
          },
        })
      }
    }
  }

  if (appliesProps) {
    for (let pi = 0; pi < props.length; pi++) {
      const p = props[pi]
      if (p.obj === obj || ignore.includes(p.id)) continue
      if (p.maxX < wcx - R || p.minX > wcx + R || p.maxZ < wcz - R || p.minZ > wcz + R) continue
      if (p.maxY < yMinW + tol || p.minY > yMaxW - tol) continue
      const d = distPointPolygon([wcx, wcz], p.fullHull)
      const pen = R - d
      if (pen <= tol) continue
      if (!trisOverlapCylinder(getPropWorldTris(p), wcx, wcz, R, yMinW, yMaxW, tol)) continue
      const fixM = Math.max(0.004, L.fixMargin * p.s)
      let fixX, fixZ, atX, atZ
      if (d > 1e-6) {
        const [qx, qz] = closestPointOnConvexHull(wcx, wcz, p.fullHull)
        const ux = (qx - wcx) / d, uz = (qz - wcz) / d
        fixX = ux * (pen + fixM); fixZ = uz * (pen + fixM)
        atX = qx; atZ = qz
      } else {
        let ux = p.com[0] - wcx, uz = p.com[1] - wcz
        const ul = Math.hypot(ux, uz)
        if (ul > 1e-9) { ux /= ul; uz /= ul } else { ux = 1; uz = 0 }
        let minPr = Infinity
        for (let vi = 0; vi < p.fullHull.length; vi++) {
          const pr = (p.fullHull[vi][0] - wcx) * ux + (p.fullHull[vi][1] - wcz) * uz
          if (pr < minPr) minPr = pr
        }
        const shift = R - minPr + fixM
        fixX = ux * shift; fixZ = uz * shift
        atX = p.com[0]; atZ = p.com[1]
      }
      report.add('EXCLUSION_ZONE_BREACH', {
        severity: 'hard',
        ids: [p.id, tag.id],
        part: 'mesh',
        borderKind: 'exclusion_cylinder',
        measured: round(pen),
        required: round(tol),
        at: [round(atX), round((p.minY + p.maxY) * 0.5), round(atZ)],
        message: `${p.id} enters cylindrical exclusion zone ${tag.id} by ${round(pen * 1000, 1)} mm`,
        suggestedFix: {
          action: 'translate',
          id: p.id,
          world: [round(fixX), 0, round(fixZ)],
        },
      })
    }
  }

  if (appliesCorridors) {
    for (let ci = 0; ci < corridors.length; ci++) {
      const cor = corridors[ci]
      if (ignore.includes(cor.id) || cor.ignore.includes(tag.id)) continue
      if (cor.floorY + 1.80 * cor.s < yMinW || cor.floorY + 0.02 * cor.s > yMaxW) continue
      const stepLen = Math.max(0.005, 0.01 * cor.s)
      let worstPen = 0
      let worstAt = null
      let outX = 1, outZ = 0

      for (let k = 0; k < cor.path.length - 1; k++) {
        const ax = cor.path[k][0], az = cor.path[k][1]
        const bx = cor.path[k + 1][0], bz = cor.path[k + 1][1]
        const segLen = Math.hypot(bx - ax, bz - az)
        const steps = Math.max(1, Math.ceil(segLen / stepLen))
        for (let q = 0; q <= steps; q++) {
          const t = q / steps
          const px = ax + (bx - ax) * t
          const pz = az + (bz - az) * t
          const dist = Math.hypot(px - wcx, pz - wcz)
          const pen = R - dist
          if (pen > tol && pen > worstPen) {
            worstPen = pen
            worstAt = [px, cor.floorY, pz]
            if (dist > 1e-9) { outX = (px - wcx) / dist; outZ = (pz - wcz) / dist }
            else { outX = 1; outZ = 0 }
          }
        }
      }
      if (worstAt) {
        const shift = worstPen + Math.max(0.004, L.fixMargin * cor.s)
        report.add('EXCLUSION_ZONE_BREACH', {
          severity: 'hard',
          ids: [cor.id, tag.id],
          part: 'corridor',
          borderKind: 'exclusion_cylinder',
          measured: round(worstPen),
          required: round(tol),
          at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
          message: `corridor ${cor.id} enters cylindrical exclusion zone ${tag.id} by ${round(worstPen * 1000, 1)} mm`,
          suggestedFix: {
            action: 'clearBorder',
            id: cor.id,
            borderId: tag.id,
            world: [round(outX * shift), 0, round(outZ * shift)],
          },
        })
      }
    }
  }

  if (appliesFigures) {
    for (let fi = 0; fi < figures.length; fi++) {
      const fig = figures[fi]
      if (ignore.includes(fig.id)) continue
      const nSpheres = extractFigureVolumes(fig.obj, _figBuf)
      const partNames = nSpheres <= 3 ? FALLBACK_PART_NAMES : FIGURE_PART_NAMES
      let worstPen = 0
      let worstPart = null
      let worstAt = null
      let outX = 1, outZ = 0

      for (let k = 0; k < nSpheres; k++) {
        const o = k * 5
        const sx = _figBuf[o], sy = _figBuf[o + 1], sz = _figBuf[o + 2], sr = _figBuf[o + 3]
        if (sy + sr < yMinW + tol || sy - sr > yMaxW - tol) continue
        const dist = Math.hypot(sx - wcx, sz - wcz)
        const pen = R + sr - dist
        if (pen > tol && pen > worstPen) {
          worstPen = pen
          worstPart = partNames[k] || `sphere.${k}`
          worstAt = [sx, sy, sz]
          if (dist > 1e-9) { outX = (sx - wcx) / dist; outZ = (sz - wcz) / dist }
          else { outX = 1; outZ = 0 }
        }
      }
      if (worstPen > 0) {
        const shift = worstPen + Math.max(0.004, L.fixMargin * fig.s)
        report.add('EXCLUSION_ZONE_BREACH', {
          severity: 'hard',
          ids: [fig.id, tag.id],
          part: worstPart,
          borderKind: 'exclusion_cylinder',
          measured: round(worstPen),
          required: round(tol),
          at: [round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
          message: `figure ${fig.id} (${worstPart}) enters cylindrical exclusion zone ${tag.id} by ${round(worstPen * 1000, 1)} mm`,
          suggestedFix: {
            action: 'translate',
            id: fig.id,
            world: [round(outX * shift), 0, round(outZ * shift)],
          },
        })
      }
    }
  }
}

// ── Scene Traversal Helper (Figures + Fallback Tag Collection) ──────────────

function collectBorderExtras(root, tags) {
  const needBorders = !Array.isArray(tags.borders)
  const needEnclosures = !Array.isArray(tags.enclosures)
  const needExclusions = !Array.isArray(tags.exclusionZones)
  const needFigures = !Array.isArray(tags.figures)

  const borders = needBorders ? [] : tags.borders
  const enclosures = needEnclosures ? [] : tags.enclosures
  const exclusionZones = needExclusions ? [] : tags.exclusionZones
  const figureObjs = needFigures ? [] : tags.figures

  if (needBorders || needEnclosures || needExclusions || needFigures) {
    const visit = (o) => {
      if (!o.visible) return
      const u = o.userData
      if (u) {
        const nx = u.nx
        if (nx) {
          if (needBorders && nx.borders) {
            for (let i = 0; i < nx.borders.length; i++) borders.push({ obj: o, tag: nx.borders[i] })
          }
          if (needEnclosures && nx.enclosures) {
            for (let i = 0; i < nx.enclosures.length; i++) enclosures.push({ obj: o, tag: nx.enclosures[i] })
          }
          if (needExclusions && nx.exclusionZones) {
            for (let i = 0; i < nx.exclusionZones.length; i++) exclusionZones.push({ obj: o, tag: nx.exclusionZones[i] })
          }
        }
        if (needFigures && (u.figure || u.nxFigure || u.isHumanFigure)) {
          figureObjs.push(o)
        }
      }
      for (let i = 0; i < o.children.length; i++) visit(o.children[i])
    }
    visit(root)
  }

  return { borders, enclosures, exclusionZones, figureObjs }
}

// ── Public Entry Point: auditPhysicalBorders ────────────────────────────────

/**
 * Audits physical borders, hard walls, room/compartment enclosures, ceiling
 * clearance, and exclusion zones under `root`.
 *
 * Works BOTH:
 *   1. Embedded inside `auditSceneSpatial(root)` via shared `context = { tags,
 *      surfaces, props, furniture, solidEntries, propObbBuf, furnObbBuf, report }`
 *      (zero duplicate scene traversal or OBB packing!).
 *   2. Standalone (`context = null`), returning `{ ok, violations, counts, stats }`.
 */
export function auditPhysicalBorders(root, context = null, opts = {}) {
  const started = now()
  const L = opts.borderLimits ? { ...BORDER_LIMITS, ...opts.borderLimits } : BORDER_LIMITS
  const standalone = !context || !context.report

  let tags, surfaces, props, furniture, solidEntries, propObbBuf, furnObbBuf, report
  if (standalone) {
    root.updateMatrixWorld(true)
    tags = collectTags(root)
    surfaces = resolveSurfacesLocal(tags)
    props = resolvePropsLocal(tags)
    const resolvedF = resolveFurnitureLocal(tags)
    furniture = resolvedF.furniture
    solidEntries = resolvedF.solidEntries
    propObbBuf = _standalonePropObb
    furnObbBuf = _standaloneFurnObb
    report = makeStandaloneReport(started)

    // Resolve prop stack links and support surfaces for compartment matching in standalone mode
    const propById = new Map()
    for (let i = 0; i < props.length; i++) propById.set(props[i].id, props[i])
    const surfById = new Map()
    for (let i = 0; i < surfaces.length; i++) surfById.set(surfaces[i].id, surfaces[i])
    for (let i = 0; i < props.length; i++) {
      const p = props[i]
      if (p.tag.stackParentId) {
        p.stackParent = propById.get(p.tag.stackParentId) || null
        continue
      }
      if (p.tag.restOn && surfById.has(p.tag.restOn)) {
        p.support = { kind: 'surface', surf: surfById.get(p.tag.restOn) }
        continue
      }
      if (p.tag.held || p.tag.mounted) continue
      let bestSurf = null
      let bestScore = Infinity
      for (let si = 0; si < surfaces.length; si++) {
        const s = surfaces[si]
        if (p.maxX < s.minX - 1e-3 || p.minX > s.maxX + 1e-3 || p.maxZ < s.minZ - 1e-3 || p.minZ > s.maxZ + 1e-3) {
          continue
        }
        const inside = pointInConvex(p.com, s.poly, 1e-9)
        if (!inside) continue
        const d = p.bottomY - s.topY
        if (d < -0.05 || d > 0.25 * p.s) continue
        const score = Math.abs(d)
        if (score < bestScore) {
          bestScore = score
          bestSurf = s
        }
      }
      if (bestSurf) p.support = { kind: 'surface', surf: bestSurf }
    }
  } else {
    tags = context.tags
    surfaces = context.surfaces
    props = context.props
    furniture = context.furniture
    solidEntries = context.solidEntries
    propObbBuf = context.propObbBuf
    furnObbBuf = context.furnObbBuf
    report = context.report
  }

  const beforeViolations = report.violations.length
  const { borders: borderTags, enclosures: enclosureTags, exclusionZones: exclusionTags, figureObjs } =
    collectBorderExtras(root, tags)

  // Fast exit if nothing to audit
  const hardWalls = []
  for (let i = 0; i < tags.walls.length; i++) {
    const entry = tags.walls[i]
    if (entry.tag.hard !== false) hardWalls.push(entry)
  }
  const enforceFloorPerimeter = Boolean(opts.enforceFloorPerimeter)

  if (
    hardWalls.length === 0 &&
    borderTags.length === 0 &&
    enclosureTags.length === 0 &&
    exclusionTags.length === 0 &&
    !enforceFloorPerimeter
  ) {
    if (standalone) {
      return report.finish({
        walls: 0,
        borders: 0,
        enclosures: 0,
        exclusionZones: 0,
        figures: figureObjs.length,
      })
    }
    return {
      walls: 0,
      borders: 0,
      enclosures: 0,
      exclusionZones: 0,
      figures: figureObjs.length,
      violationsAdded: 0,
    }
  }

  // Resolve corridors & figures once
  const corridors = tags.corridors.map(({ obj, tag }) => {
    const e = obj.matrixWorld.elements
    const s = uniformScale(e)
    return {
      id: tag.id,
      obj,
      tag,
      s,
      floorY: applyXYZ(e, 0, tag.floorY || 0, 0)[1],
      path: tag.path.map(([x, z]) => applyXZ(e, x, tag.floorY || 0, z)),
      ignore: Array.isArray(tag.ignore) ? tag.ignore : [],
    }
  })

  const figures = figureObjs.map((obj, idx) => ({
    id: obj.userData?.figure?.name || obj.name || `figure.${idx}`,
    obj,
    s: uniformScale(obj.matrixWorld.elements) * (obj.userData?.figure?.scale ?? obj.userData?.figureMetrics?.s ?? 1),
  }))

  // Pre-resolve room enclosures so multi-room scenes scope both room walls and enclosures per shell
  const resolvedEnclosures = enclosureTags.map(({ obj, tag }) => resolveEnclosure(obj, tag))
  const roomEnclosures = []
  const compEnclosures = []
  for (let i = 0; i < resolvedEnclosures.length; i++) {
    if (resolvedEnclosures[i].scope === 'room') roomEnclosures.push(resolvedEnclosures[i])
    else compEnclosures.push(resolvedEnclosures[i])
  }
  const hasRoomEnclosure = roomEnclosures.length > 0

  let rFurn = null
  let rProps = null
  let rCors = null
  let rFigs = null
  if (roomEnclosures.length > 1) {
    const pickRoom = (obj, px, pz) => {
      for (let ri = 0; ri < roomEnclosures.length; ri++) {
        if (isAncestor(roomEnclosures[ri].obj, obj)) return ri
      }
      let bestIdx = 0
      let bestSd = -Infinity
      for (let ri = 0; ri < roomEnclosures.length; ri++) {
        const E = roomEnclosures[ri]
        polygonSignedDistance2D(px, pz, E.polyFlat, E.edgeClasses, E.n, _sdAux)
        if (_sdAux[0] > bestSd) {
          bestSd = _sdAux[0]
          bestIdx = ri
        }
      }
      return bestIdx
    }
    rFurn = roomEnclosures.map(() => [])
    rProps = roomEnclosures.map(() => [])
    rCors = roomEnclosures.map(() => [])
    rFigs = roomEnclosures.map(() => [])
    for (let i = 0; i < furniture.length; i++) {
      const f = furniture[i]
      const c = polygonCentroid(f.hull)
      rFurn[pickRoom(f.obj, c[0], c[1])].push(f)
    }
    for (let i = 0; i < props.length; i++) {
      const p = props[i]
      rProps[pickRoom(p.obj, p.com[0], p.com[1])].push(p)
    }
    for (let i = 0; i < corridors.length; i++) {
      const cor = corridors[i]
      const pt = cor.path[0] || [0, 0]
      rCors[pickRoom(cor.obj, pt[0], pt[1])].push(cor)
    }
    for (let i = 0; i < figures.length; i++) {
      const fig = figures[i]
      const fe = fig.obj.matrixWorld.elements
      rFigs[pickRoom(fig.obj, fe[12], fe[14])].push(fig)
    }
  }

  // 1. Hard walls (`WALL_PENETRATION`)
  for (let i = 0; i < hardWalls.length; i++) {
    const W = resolvePlaneBorder(hardWalls[i].obj, hardWalls[i].tag, true)
    let roomIdx = -1
    if (roomEnclosures.length > 1) {
      for (let ri = 0; ri < roomEnclosures.length; ri++) {
        if (W.obj === roomEnclosures[ri].obj || isAncestor(roomEnclosures[ri].obj, W.obj)) {
          roomIdx = ri
          break
        }
      }
    }
    if (roomIdx >= 0) {
      auditPlaneBorder(report, W, rFurn[roomIdx], rProps[roomIdx], propObbBuf, rCors[roomIdx], rFigs[roomIdx], L)
    } else {
      auditPlaneBorder(report, W, furniture, props, propObbBuf, corridors, figures, L)
    }
  }

  // 2. Explicit borders (`BORDER_BREACH`)
  for (let i = 0; i < borderTags.length; i++) {
    const B = resolvePlaneBorder(borderTags[i].obj, borderTags[i].tag, false)
    auditPlaneBorder(report, B, furniture, props, propObbBuf, corridors, figures, L)
  }

  // 3. Enclosures (`ENCLOSURE_BREACH` & `CEILING_CLEARANCE_BREACH`)
  if (roomEnclosures.length === 1) {
    auditRoomEnclosure(report, roomEnclosures[0], furniture, props, corridors, figures, L)
  } else if (roomEnclosures.length > 1) {
    for (let ri = 0; ri < roomEnclosures.length; ri++) {
      auditRoomEnclosure(report, roomEnclosures[ri], rFurn[ri], rProps[ri], rCors[ri], rFigs[ri], L)
    }
  }

  for (let i = 0; i < compEnclosures.length; i++) {
    auditCompartmentEnclosure(report, compEnclosures[i], props, L)
  }

  // Optional synthesized open-edge floor perimeter when no explicit room enclosure exists
  if (enforceFloorPerimeter && !hasRoomEnclosure) {
    let bestFloor = null
    for (let i = 0; i < surfaces.length; i++) {
      if (surfaces[i].type === 'floor' && (!bestFloor || surfaces[i].area > bestFloor.area)) {
        bestFloor = surfaces[i]
      }
    }
    if (bestFloor) {
      const n = bestFloor.poly.length
      const polyFlat = new Float64Array(n * 2)
      for (let i = 0; i < n; i++) {
        polyFlat[i * 2] = bestFloor.poly[i][0]
        polyFlat[i * 2 + 1] = bestFloor.poly[i][1]
      }
      const synth = {
        id: `${bestFloor.id}.perimeter`,
        scope: 'room',
        obj: bestFloor.obj,
        tag: null,
        e: bestFloor.obj.matrixWorld.elements,
        s: bestFloor.s,
        polyFlat,
        n,
        edgeClasses: new Array(n).fill('open'),
        minX: bestFloor.minX,
        maxX: bestFloor.maxX,
        minZ: bestFloor.minZ,
        maxZ: bestFloor.maxZ,
        minY: null,
        maxY: null,
        arch: null,
        invMat: null,
        pockets: [],
        surfaceIds: null,
        ignore: [],
      }
      auditRoomEnclosure(report, synth, furniture, props, corridors, figures, L)
    }
  }

  // 4. Exclusion zones (`EXCLUSION_ZONE_BREACH`)
  for (let i = 0; i < exclusionTags.length; i++) {
    auditExclusionZone(
      report,
      exclusionTags[i].obj,
      exclusionTags[i].tag,
      furniture,
      solidEntries,
      furnObbBuf,
      props,
      propObbBuf,
      corridors,
      figures,
      L,
    )
  }

  const stats = {
    walls: hardWalls.length,
    borders: borderTags.length,
    enclosures: resolvedEnclosures.length,
    exclusionZones: exclusionTags.length,
    figures: figures.length,
  }
  if (standalone) {
    return report.finish(stats)
  }
  return {
    ...stats,
    violationsAdded: report.violations.length - beforeViolations,
  }
}
