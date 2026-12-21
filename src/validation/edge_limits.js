/**
 * NEngine Object Edge Limits & Safe Surface Placement Engine (Pure CPU, Zero-GC)
 *
 * Single source of truth for:
 *   - Edge/corner clearance constants, presets (`standard` / `strict` / `hard`), and canonical subcodes
 *   - Zero-GC flat typed-array surface edge cache & angle-aware corner extraction (with macro-fillet recovery)
 *   - Non-suppressing prop edge/overhang/CoM/self-tipping auditing across all 5 edge classes
 *   - Multi-tier stack ancestor overhang, CoM, composite tipping, and cycle auditing
 *   - Furniture-vs-floor/dais edge, overhang, and CoM auditing
 *   - Unified `resolveSurface`, `placePropSafely` (preset + sibling-aware), and `stackProp` (ancestor-aware)
 *
 * Zero circular imports: depends ONLY on `./geometry.js`, `./spatial_tags.js`, and `../core/three.js`.
 */

import { THREE } from '../core/three.js'
import {
  convexHull2D,
  polygonArea,
  polygonCentroid,
  pointInConvex,
  distPointPolygon,
  convexGap,
  inwardDistance,
} from './geometry.js'
import { collectTags } from './spatial_tags.js'

const DEG = Math.PI / 180
const HALF_PI = Math.PI * 0.5
const EPS = 1e-6

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

const _invMat = new THREE.Matrix4()
const _relMat = new THREE.Matrix4()

// ── Constants, Presets & Canonical Subcodes ─────────────────────────────────

export const EDGE_LIMIT_DEFAULTS = Object.freeze({
  // Existing spatial_audit.js defaults preserved verbatim
  edgeFreeBase: 0.080,
  edgeFreeFull: 0.050,
  edgeUserBase: 0.060,
  edgeUserFull: 0.040,
  cornerL2: 0.140,
  cornerL1: 0.200,
  ledgeDepthMin: 0.20,
  ledgeDepthMax: 0.45,
  ledgeLipMin: 0.040,
  ledgeLipFrac: 0.15,
  ledgeLipFull: 0.025,
  openSide: 0.080,
  wallBackedProp: 0.015,
  comFreeEdge: 0.140,
  comCorner: 0.200,
  gapIndependent: 0.050,
  gapPaired: 0.015,
  gapShelfRow: 0.003,
  stackInsetNested: 0.006,
  stackInsetBook: 0.015,
  stackCantilever: 0.025,
  grounding: 0.002,
  stackContact: 0.002,
  // Hardened edge/corner/CoM/stack/floor limits
  edgeWallFull: 0.002,
  edgeBoundedBase: 0.004,
  edgeBoundedFull: 0.002,
  ledgeComMin: 0.055,
  ledgeComFrac: 0.28,
  ledgeCornerL2Min: 0.060,
  cornerFullL2: 0.100,
  cornerMinTurnDeg: 50,
  comUserEdge: 0.065,
  comMinInside: 0.005,
  stackComBaseMargin: 0.004,
  furnitureFloorFreeBase: 0.015,
  furnitureFloorFreeFull: 0.005,
  furnitureFloorWallBase: 0.002,
  furnitureFloorWallFull: 0.000,
  furnitureFloorCom: 0.050,
  minTipAngleDeg: 0,
})

export const EDGE_TARGETS = Object.freeze({
  edgeFreeBase: 0.11,
  edgeUserBase: 0.07,
  cornerL2: 0.16,
  cornerL1: 0.22,
  gapIndependent: 0.07,
})

export const EDGE_PRESETS = Object.freeze({
  standard: EDGE_LIMIT_DEFAULTS,
  strict: Object.freeze({
    ...EDGE_LIMIT_DEFAULTS,
    edgeFreeBase: 0.100,
    edgeFreeFull: 0.065,
    edgeUserBase: 0.075,
    edgeUserFull: 0.055,
    openSide: 0.100,
    wallBackedProp: 0.020,
    edgeWallFull: 0.005,
    edgeBoundedBase: 0.010,
    edgeBoundedFull: 0.005,
    ledgeLipMin: 0.050,
    ledgeLipFrac: 0.18,
    ledgeLipFull: 0.035,
    ledgeComMin: 0.065,
    ledgeComFrac: 0.32,
    ledgeCornerL2Min: 0.075,
    cornerL2: 0.165,
    cornerL1: 0.230,
    cornerFullL2: 0.120,
    cornerMinTurnDeg: 50,
    comFreeEdge: 0.165,
    comCorner: 0.230,
    comUserEdge: 0.085,
    comMinInside: 0.010,
    stackComBaseMargin: 0.010,
    furnitureFloorFreeBase: 0.040,
    furnitureFloorFreeFull: 0.020,
    furnitureFloorWallBase: 0.003,
    furnitureFloorWallFull: 0.002,
    furnitureFloorCom: 0.080,
    minTipAngleDeg: 12,
  }),
  hard: Object.freeze({
    ...EDGE_LIMIT_DEFAULTS,
    edgeFreeBase: 0.120,
    edgeFreeFull: 0.080,
    edgeUserBase: 0.090,
    edgeUserFull: 0.070,
    openSide: 0.120,
    wallBackedProp: 0.025,
    edgeWallFull: 0.010,
    edgeBoundedBase: 0.015,
    edgeBoundedFull: 0.010,
    ledgeLipMin: 0.060,
    ledgeLipFrac: 0.20,
    ledgeLipFull: 0.045,
    ledgeComMin: 0.075,
    ledgeComFrac: 0.35,
    ledgeCornerL2Min: 0.090,
    cornerL2: 0.190,
    cornerL1: 0.260,
    cornerFullL2: 0.140,
    cornerMinTurnDeg: 45,
    comFreeEdge: 0.190,
    comCorner: 0.260,
    comUserEdge: 0.105,
    comMinInside: 0.015,
    stackComBaseMargin: 0.018,
    furnitureFloorFreeBase: 0.070,
    furnitureFloorFreeFull: 0.040,
    furnitureFloorWallBase: 0.005,
    furnitureFloorWallFull: 0.003,
    furnitureFloorCom: 0.120,
    minTipAngleDeg: 18,
  }),
})

export const EDGE_SUBCODES = Object.freeze({
  edge_base: 'edge_base',
  bounded_base: 'bounded_base',
  ledge_lip: 'ledge_lip',
  furniture_floor_edge: 'furniture_floor_edge',
  edge_overhang: 'edge_overhang',
  bounded_overhang: 'bounded_overhang',
  wall_overhang: 'wall_overhang',
  corner_overhang: 'corner_overhang',
  stack_ancestor_overhang: 'stack_ancestor_overhang',
  stack_ancestor_corner: 'stack_ancestor_corner',
  furniture_floor_overhang: 'furniture_floor_overhang',
  corner_l2: 'corner_l2',
  ledge_corner_l2: 'ledge_corner_l2',
  corner_l1: 'corner_l1',
  ledge_corner_l1: 'ledge_corner_l1',
  edge_com: 'edge_com',
  ledge_com: 'ledge_com',
  user_edge_com: 'user_edge_com',
  corner_com: 'corner_com',
  self_tipping: 'self_tipping',
  stack_ancestor_com: 'stack_ancestor_com',
  stack_ancestor_corner_com: 'stack_ancestor_corner_com',
  stack_composite_base_tip: 'stack_composite_base_tip',
  stack_composite_edge_com: 'stack_composite_edge_com',
  furniture_floor_com: 'furniture_floor_com',
  stack_cycle: 'stack_cycle',
})

/**
 * Resolves `{ edgePreset / preset, limits }` (or a bare preset string) into a complete
 * merged limits record. Throws `RangeError` for unknown preset names.
 */
export function resolveEdgeLimits(opts = {}) {
  if (opts == null) return EDGE_LIMIT_DEFAULTS
  const presetName =
    typeof opts === 'string'
      ? opts
      : (opts.edgePreset ?? opts.preset ?? 'standard')
  if (typeof presetName !== 'string' || !Object.prototype.hasOwnProperty.call(EDGE_PRESETS, presetName)) {
    throw new RangeError(
      `resolveEdgeLimits: unknown edge preset "${presetName}" (expected one of: ${Object.keys(EDGE_PRESETS).join(', ')})`,
    )
  }
  const base = EDGE_PRESETS[presetName]
  if (typeof opts === 'object' && opts.limits && typeof opts.limits === 'object') {
    return { ...base, ...opts.limits }
  }
  return base
}

// ── Internal Scalar Math Helpers ────────────────────────────────────────────

const round = (x, d = 4) => {
  const f = 10 ** d
  return Math.round(x * f) / f
}

const clampUnit = (x) => (x < -1 ? -1 : x > 1 ? 1 : x)

function uniformScale(e) {
  const det =
    e[0] * (e[5] * e[10] - e[6] * e[9]) -
    e[4] * (e[1] * e[10] - e[2] * e[9]) +
    e[8] * (e[1] * e[6] - e[2] * e[5])
  return Math.cbrt(Math.abs(det)) || 1
}

/**
 * Scale-invariant upright test: checks whether the normalized local +Y column of
 * column-major 4x4 matrix `e` aligns with world +Y (immune to non-uniform scaling).
 */
export function isMatrixUpright(e) {
  const colY = Math.hypot(e[4], e[5], e[6])
  if (colY < 1e-12) return true
  return e[5] / colY > 1 - 1e-3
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

function hullInsetEdge(hull, ax, az, nx, nz) {
  let best = Infinity
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i]
    const d = (p[0] - ax) * nx + (p[1] - az) * nz
    if (d < best) best = d
  }
  return best
}

function pointInsetConvex(px, pz, hull) {
  const n = hull.length
  if (n === 0) return -Infinity
  if (n === 1) return -Math.hypot(px - hull[0][0], pz - hull[0][1])
  if (n === 2) {
    const a = hull[0]
    const b = hull[1]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const len2 = dx * dx + dz * dz
    const t = len2 > 1e-18 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / len2)) : 0
    return -Math.hypot(px - a[0] - t * dx, pz - a[1] - t * dz)
  }
  const ccw = polygonArea(hull) >= 0 ? 1 : -1
  let best = Infinity
  for (let i = 0; i < n; i++) {
    const a = hull[i]
    const b = hull[(i + 1) % n]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const len = Math.hypot(dx, dz)
    if (len < 1e-12) continue
    const d = ((dx * (pz - a[1]) - dz * (px - a[0])) / len) * ccw
    if (d < best) best = d
  }
  return best
}

function makeTranslateFix(id, dirX, dirZ, dist) {
  return {
    action: 'translate',
    id,
    world: [round(dirX * dist), 0, round(dirZ * dist)],
  }
}

const isOpenEdge = (c) => c === 'free' || c === 'user_edge' || c === 'open_side'
const isOpenCornerPair = (prev, next) =>
  isOpenEdge(prev) && isOpenEdge(next) && (prev === 'free' || next === 'free' || prev === 'open_side' || next === 'open_side')

// ── Edge Requirement Rules & Surface Cache ──────────────────────────────────

/**
 * Computes normalized (s = 1) base, full-overhang, and CoM inset requirements
 * for one edge class on a surface or ledge.
 */
export function edgeRequirements(cls, ledge, depthNorm, L = EDGE_LIMIT_DEFAULTS, insetEdgeOverride = null) {
  const ledgeDepthMax = L.ledgeDepthMax ?? EDGE_LIMIT_DEFAULTS.ledgeDepthMax
  const ledgeComMin = L.ledgeComMin ?? EDGE_LIMIT_DEFAULTS.ledgeComMin
  const ledgeComFrac = L.ledgeComFrac ?? EDGE_LIMIT_DEFAULTS.ledgeComFrac
  const comMinInside = L.comMinInside ?? EDGE_LIMIT_DEFAULTS.comMinInside

  let base = L.edgeBoundedBase ?? EDGE_LIMIT_DEFAULTS.edgeBoundedBase
  let full = L.edgeBoundedFull ?? EDGE_LIMIT_DEFAULTS.edgeBoundedFull
  let com = comMinInside

  if (cls === 'free') {
    if (ledge && depthNorm < ledgeDepthMax) {
      base = Math.max(L.ledgeLipMin, L.ledgeLipFrac * depthNorm)
      full = L.ledgeLipFull
      com = Math.max(ledgeComMin, ledgeComFrac * depthNorm)
    } else {
      base = L.edgeFreeBase
      full = L.edgeFreeFull
      com = ledge ? Math.min(L.comFreeEdge, Math.max(ledgeComMin, ledgeComFrac * depthNorm)) : L.comFreeEdge
    }
    if (insetEdgeOverride != null) base = Math.max(base, insetEdgeOverride)
  } else if (cls === 'user_edge') {
    base = L.edgeUserBase
    full = L.edgeUserFull
    com = L.comUserEdge ?? EDGE_LIMIT_DEFAULTS.comUserEdge
    if (insetEdgeOverride != null) base = Math.max(base, insetEdgeOverride)
  } else if (cls === 'open_side') {
    base = L.openSide
    full = L.edgeFreeFull
    com = ledge ? Math.min(L.comFreeEdge, Math.max(ledgeComMin, ledgeComFrac * depthNorm)) : L.comFreeEdge
    if (insetEdgeOverride != null) base = Math.max(base, insetEdgeOverride)
  } else if (cls === 'wall_backed') {
    base = L.wallBackedProp
    full = L.edgeWallFull ?? EDGE_LIMIT_DEFAULTS.edgeWallFull
    com = comMinInside
  }

  return { base, full, com }
}

function buildCornerRecord(index, px, pz, naX, naZ, nbX, nbZ, turnAngle, dMin, s, L, ledge, virtual) {
  const bisX = naX + nbX
  const bisZ = naZ + nbZ
  const bisLen = Math.hypot(bisX, bisZ) || 1
  const awayX = bisX / bisLen
  const awayZ = bisZ / bisLen

  const kAngle =
    turnAngle > HALF_PI
      ? 1 / (Math.SQRT2 * Math.max(0.1, Math.cos(turnAngle * 0.5)))
      : 1

  const cornerL2 = L.cornerL2 ?? EDGE_LIMIT_DEFAULTS.cornerL2
  const cornerL1 = L.cornerL1 ?? EDGE_LIMIT_DEFAULTS.cornerL1
  const cornerFullL2 = L.cornerFullL2 ?? EDGE_LIMIT_DEFAULTS.cornerFullL2
  const comCorner = L.comCorner ?? EDGE_LIMIT_DEFAULTS.comCorner

  let needL2, needL1, needFullL2, needCom
  if (ledge) {
    const ledgeCornerL2Min = L.ledgeCornerL2Min ?? EDGE_LIMIT_DEFAULTS.ledgeCornerL2Min
    const rL = Math.min(cornerL2, Math.max(ledgeCornerL2Min, 0.35 * dMin))
    const ratio = cornerL2 > 1e-9 ? rL / cornerL2 : 1
    needL2 = rL * kAngle * s
    needL1 = cornerL1 * ratio * kAngle * s
    needFullL2 = Math.min(rL, cornerFullL2 * ratio) * kAngle * s
    needCom = Math.max(rL, comCorner * ratio) * kAngle * s
  } else {
    needL2 = cornerL2 * kAngle * s
    needL1 = cornerL1 * kAngle * s
    needFullL2 = cornerFullL2 * kAngle * s
    needCom = comCorner * kAngle * s
  }

  return {
    index,
    virtual,
    px,
    pz,
    point: [px, pz],
    naX,
    naZ,
    nbX,
    nbZ,
    awayX,
    awayZ,
    turnAngle,
    kAngle,
    dMin,
    needL2,
    needL1,
    needFullL2,
    needCom,
  }
}

/**
 * Angle-aware open-corner extraction with macro-fillet recovery.
 * - Vertices with exterior turn < `L.cornerMinTurnDeg` are NOT treated as sharp corners
 *   (so 8/12/16/24-gon circular/oval tables emit zero spurious corner violations).
 * - Contiguous runs of short open chords (`len < 0.12 * s`, `turn < minTurn`) flanked by
 *   straight open edges (`len >= 0.18 * s`) whose cumulative turn `>= minTurn` within arc
 *   length `<= 0.22 * s` recover one virtual sharp corner at the straight-line intersection.
 */
export function extractSurfaceCorners(poly, classes, s = 1, L = EDGE_LIMIT_DEFAULTS, ledge = false) {
  const n = poly.length
  if (n < 3) return []

  const nx = new Float64Array(n)
  const nz = new Float64Array(n)
  const len = new Float64Array(n)
  const depthNorm = new Float64Array(n)
  const turnAt = new Float64Array(n)

  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const l = Math.hypot(dx, dz) || 1
    const inx = -dz / l
    const inz = dx / l
    nx[i] = inx
    nz[i] = inz
    len[i] = l

    let maxD = 0
    for (let k = 0; k < n; k++) {
      const d = (poly[k][0] - a[0]) * inx + (poly[k][1] - a[1]) * inz
      if (d > maxD) maxD = d
    }
    depthNorm[i] = maxD / (s || 1)
  }

  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n
    turnAt[i] = Math.acos(clampUnit(nx[prev] * nx[i] + nz[prev] * nz[i]))
  }

  const minTurnRad = (L.cornerMinTurnDeg ?? EDGE_LIMIT_DEFAULTS.cornerMinTurnDeg) * DEG
  const corners = []

  // 1. Real sharp open vertices
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n
    if (!isOpenCornerPair(classes[prev], classes[i])) continue
    const turn = turnAt[i]
    if (turn < minTurnRad - EPS) continue
    const cross = nx[prev] * nz[i] - nz[prev] * nx[i]
    if (cross <= 1e-6) continue
    const dMin = Math.min(depthNorm[prev], depthNorm[i])
    corners.push(
      buildCornerRecord(i, poly[i][0], poly[i][1], nx[prev], nz[prev], nx[i], nz[i], turn, dMin, s, L, ledge, false),
    )
  }

  // 2. Macro-fillet recovery (filleted/beveled corners flanked by straight open edges)
  const shortMax = 0.12 * s
  const straightMin = 0.18 * s
  const arcMax = 0.22 * s + 1e-9

  for (let eStart = 0; eStart < n; eStart++) {
    if (len[eStart] < straightMin || !isOpenEdge(classes[eStart])) continue
    let cur = (eStart + 1) % n
    if (turnAt[cur] >= minTurnRad - EPS) continue
    let shortCount = 0
    let arcLen = 0
    let smooth = true
    while (cur !== eStart && len[cur] < shortMax && isOpenEdge(classes[cur])) {
      shortCount++
      arcLen += len[cur]
      const next = (cur + 1) % n
      if (turnAt[next] >= minTurnRad - EPS) {
        smooth = false
        break
      }
      cur = next
    }
    if (!smooth || shortCount === 0 || cur === eStart) continue
    const eEnd = cur
    if (len[eEnd] < straightMin || arcLen > arcMax) continue
    if (!isOpenCornerPair(classes[eStart], classes[eEnd])) continue

    const cross = nx[eStart] * nz[eEnd] - nz[eStart] * nx[eEnd]
    if (cross <= 1e-6) continue
    const turnTotal = Math.acos(clampUnit(nx[eStart] * nx[eEnd] + nz[eStart] * nz[eEnd]))
    if (turnTotal < minTurnRad - EPS) continue

    const pA0 = poly[eStart]
    const pA1 = poly[(eStart + 1) % n]
    const pB0 = poly[eEnd]
    const pB1 = poly[(eEnd + 1) % n]
    const dxA = pA1[0] - pA0[0]
    const dzA = pA1[1] - pA0[1]
    const dxB = pB1[0] - pB0[0]
    const dzB = pB1[1] - pB0[1]
    const denom = dxA * dzB - dzA * dxB
    if (Math.abs(denom) < 1e-12) continue

    const t = ((pB0[0] - pA1[0]) * dzB - (pB0[1] - pA1[1]) * dxB) / denom
    const vx = pA1[0] + t * dxA
    const vz = pA1[1] + t * dzA
    if (!Number.isFinite(vx) || !Number.isFinite(vz)) continue

    const dMin = Math.min(depthNorm[eStart], depthNorm[eEnd])
    corners.push(
      buildCornerRecord(
        eEnd,
        vx,
        vz,
        nx[eStart],
        nz[eStart],
        nx[eEnd],
        nz[eEnd],
        turnTotal,
        dMin,
        s,
        L,
        ledge,
        true,
      ),
    )
  }

  return corners
}

/**
 * Precomputes flat Float64Array edge geometry & angle-aware corner records for one surface.
 */
export function prepareSurfaceEdges(surf, L = EDGE_LIMIT_DEFAULTS) {
  const poly = surf.poly
  const classes = surf.classes
  const s = surf.s || 1
  const n = poly.length
  const ledge = surf.type === 'shelf' || surf.type === 'ledge'

  const ax = new Float64Array(n)
  const az = new Float64Array(n)
  const bx = new Float64Array(n)
  const bz = new Float64Array(n)
  const nx = new Float64Array(n)
  const nz = new Float64Array(n)
  const len = new Float64Array(n)
  const depthNorm = new Float64Array(n)
  const needBase = new Float64Array(n)
  const needFull = new Float64Array(n)
  const needCom = new Float64Array(n)

  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const l = Math.hypot(dx, dz) || 1
    const inx = -dz / l
    const inz = dx / l

    ax[i] = a[0]
    az[i] = a[1]
    bx[i] = b[0]
    bz[i] = b[1]
    nx[i] = inx
    nz[i] = inz
    len[i] = l

    let maxD = 0
    for (let k = 0; k < n; k++) {
      const d = (poly[k][0] - a[0]) * inx + (poly[k][1] - a[1]) * inz
      if (d > maxD) maxD = d
    }
    const dn = maxD / s
    depthNorm[i] = dn

    const req = edgeRequirements(classes[i], ledge, dn, L)
    needBase[i] = req.base * s
    needFull[i] = req.full * s
    needCom[i] = req.com * s
  }

  const corners = extractSurfaceCorners(poly, classes, s, L, ledge)

  return {
    id: surf.id,
    type: surf.type,
    s,
    topY: surf.topY,
    ledge,
    n,
    poly,
    classes,
    ax,
    az,
    bx,
    bz,
    nx,
    nz,
    len,
    depthNorm,
    needBase,
    needFull,
    needCom,
    corners,
  }
}

// ── Core Auditors (Zero Heap Allocations on Passing Edges & Corners) ────────

/**
 * Audits one resting prop against all edges and open corners of `surfCache`,
 * plus static self-tipping equilibrium and height-aware CoM tipping setback.
 * Never suppresses `OVERHANG_BREACH` or `COM_UNSTABLE` behind `EDGE_PERCHED` or `CORNER_EXCLUDED`.
 */
export function auditPropEdges(report, prop, surfCache, L = EDGE_LIMIT_DEFAULTS) {
  const s = surfCache.s
  const n = surfCache.n
  const ax = surfCache.ax
  const az = surfCache.az
  const nx = surfCache.nx
  const nz = surfCache.nz
  const depthNorm = surfCache.depthNorm
  const needBaseArr = surfCache.needBase
  const needFullArr = surfCache.needFull
  const needComArr = surfCache.needCom
  const classes = surfCache.classes
  const ledge = surfCache.ledge
  const ledgeDepthMax = L.ledgeDepthMax ?? EDGE_LIMIT_DEFAULTS.ledgeDepthMax

  const baseHull = prop.baseHull
  const fullHull = prop.fullHull
  const comX = prop.com[0]
  const comZ = prop.com[1]
  const minTipDeg = L.minTipAngleDeg ?? 0
  const tipTan = minTipDeg > 0 ? Math.tan(minTipDeg * DEG) : 0
  const hCom =
    tipTan > 0
      ? Math.max(0, (prop.comY ?? (prop.bottomY + prop.topY) * 0.5) - surfCache.topY)
      : 0
  const tipSetback = tipTan > 0 ? hCom * tipTan : 0

  for (let i = 0; i < n; i++) {
    const axi = ax[i]
    const azi = az[i]
    const nxi = nx[i]
    const nzi = nz[i]
    const cls = classes[i]

    const base = hullInsetEdge(baseHull, axi, azi, nxi, nzi)
    const needBase = needBaseArr[i]
    if (base < needBase - EPS) {
      const subcode =
        cls === 'bounded'
          ? EDGE_SUBCODES.bounded_base
          : (ledge && cls === 'free' && depthNorm[i] < ledgeDepthMax
              ? EDGE_SUBCODES.ledge_lip
              : EDGE_SUBCODES.edge_base)
      report.add('EDGE_PERCHED', {
        subcode,
        ids: [prop.id],
        surfaceId: surfCache.id,
        edge: i,
        edgeClass: cls,
        measured: round(base),
        required: round(needBase),
        message: `${prop.id} base sits ${round(base * 1000, 1)} mm from the ${cls} edge of ${surfCache.id}; ${round(needBase * 1000, 1)} mm required`,
        suggestedFix: makeTranslateFix(prop.id, nxi, nzi, needBase - base + 0.02 * s),
      })
    }

    const full = hullInsetEdge(fullHull, axi, azi, nxi, nzi)
    const needFull = needFullArr[i]
    if (full < needFull - EPS) {
      const subcode =
        cls === 'bounded'
          ? EDGE_SUBCODES.bounded_overhang
          : (cls === 'wall_backed' ? EDGE_SUBCODES.wall_overhang : EDGE_SUBCODES.edge_overhang)
      report.add('OVERHANG_BREACH', {
        subcode,
        ids: [prop.id],
        surfaceId: surfCache.id,
        edge: i,
        edgeClass: cls,
        measured: round(full),
        required: round(needFull),
        message: `${prop.id} overhang reaches ${round(full * 1000, 1)} mm from the ${cls} edge of ${surfCache.id}; ${round(needFull * 1000, 1)} mm required`,
        suggestedFix: makeTranslateFix(prop.id, nxi, nzi, needFull - full + 0.02 * s),
      })
    }

    const comDist = (comX - axi) * nxi + (comZ - azi) * nzi
    let needCom = needComArr[i]
    if (tipSetback > 0 && (cls === 'free' || cls === 'open_side') && tipSetback > needCom) {
      needCom = tipSetback
    }
    if (comDist < needCom - EPS) {
      const subcode =
        cls === 'user_edge'
          ? EDGE_SUBCODES.user_edge_com
          : (ledge && (cls === 'free' || cls === 'open_side') ? EDGE_SUBCODES.ledge_com : EDGE_SUBCODES.edge_com)
      report.add('COM_UNSTABLE', {
        subcode,
        ids: [prop.id],
        surfaceId: surfCache.id,
        edge: i,
        edgeClass: cls,
        measured: round(comDist),
        required: round(needCom),
        message: `${prop.id} centre of mass is ${round(comDist * 1000, 1)} mm from the ${cls} edge of ${surfCache.id}; ${round(needCom * 1000, 1)} mm required`,
        suggestedFix: makeTranslateFix(prop.id, nxi, nzi, needCom - comDist + 0.02 * s),
      })
    }
  }

  // Static self-tipping equilibrium: projected 3D CoM must lie inside the contact base polygon
  const selfInset = pointInsetConvex(comX, comZ, baseHull)
  if (selfInset < -EPS) {
    const bc = polygonCentroid(baseHull)
    report.add('COM_UNSTABLE', {
      subcode: EDGE_SUBCODES.self_tipping,
      ids: [prop.id],
      surfaceId: surfCache.id,
      measured: round(selfInset),
      required: 0,
      message: `${prop.id} centre of mass projects ${round(-selfInset * 1000, 1)} mm outside its own base footprint (self-tipping)`,
      suggestedFix: {
        action: 'recenterCom',
        id: prop.id,
        world: [round(bc[0] - comX), 0, round(bc[1] - comZ)],
      },
    })
  }

  // Angle-aware open corners (real + recovered macro-fillet virtual corners)
  const corners = surfCache.corners
  const cCount = corners.length
  for (let ci = 0; ci < cCount; ci++) {
    const cn = corners[ci]
    const l2 = distPointPolygon(cn.point, baseHull)
    if (l2 < cn.needL2 - EPS) {
      report.add('CORNER_EXCLUDED', {
        subcode: ledge ? EDGE_SUBCODES.ledge_corner_l2 : EDGE_SUBCODES.corner_l2,
        ids: [prop.id],
        surfaceId: surfCache.id,
        corner: cn.index,
        virtualCorner: cn.virtual,
        measured: round(l2),
        required: round(cn.needL2),
        message: `${prop.id} is ${round(l2 * 1000, 1)} mm from an open corner of ${surfCache.id}; ${round(cn.needL2 * 1000, 1)} mm required`,
        suggestedFix: makeTranslateFix(prop.id, cn.awayX, cn.awayZ, cn.needL2 - l2 + 0.02 * s),
      })
    } else {
      let l1 = Infinity
      for (let k = 0; k < baseHull.length; k++) {
        const v = baseHull[k]
        const dx = v[0] - cn.px
        const dz = v[1] - cn.pz
        const dA = dx * cn.naX + dz * cn.naZ
        const dB = dx * cn.nbX + dz * cn.nbZ
        const val = (dA > 0 ? dA : 0) + (dB > 0 ? dB : 0)
        if (val < l1) l1 = val
      }
      if (l1 < cn.needL1 - EPS) {
        report.add('CORNER_CHAMFER_BREACH', {
          subcode: ledge ? EDGE_SUBCODES.ledge_corner_l1 : EDGE_SUBCODES.corner_l1,
          ids: [prop.id],
          surfaceId: surfCache.id,
          corner: cn.index,
          virtualCorner: cn.virtual,
          measured: round(l1),
          required: round(cn.needL1),
          message: `${prop.id} hugs an open corner of ${surfCache.id}: edge distances sum to ${round(l1 * 1000, 1)} mm; ${round(cn.needL1 * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(prop.id, cn.awayX, cn.awayZ, (cn.needL1 - l1) * 0.71 + 0.02 * s),
        })
      }
    }

    const fullL2 = distPointPolygon(cn.point, fullHull)
    if (fullL2 < cn.needFullL2 - EPS) {
      report.add('OVERHANG_BREACH', {
        subcode: EDGE_SUBCODES.corner_overhang,
        ids: [prop.id],
        surfaceId: surfCache.id,
        corner: cn.index,
        virtualCorner: cn.virtual,
        measured: round(fullL2),
        required: round(cn.needFullL2),
        message: `${prop.id} overhang reaches ${round(fullL2 * 1000, 1)} mm from an open corner of ${surfCache.id}; ${round(cn.needFullL2 * 1000, 1)} mm required`,
        suggestedFix: makeTranslateFix(prop.id, cn.awayX, cn.awayZ, cn.needFullL2 - fullL2 + 0.02 * s),
      })
    }

    const comCorner = Math.hypot(comX - cn.px, comZ - cn.pz)
    if (comCorner < cn.needCom - EPS) {
      report.add('COM_UNSTABLE', {
        subcode: EDGE_SUBCODES.corner_com,
        ids: [prop.id],
        surfaceId: surfCache.id,
        corner: cn.index,
        virtualCorner: cn.virtual,
        measured: round(comCorner),
        required: round(cn.needCom),
        message: `${prop.id} centre of mass is ${round(comCorner * 1000, 1)} mm from an open corner of ${surfCache.id}; ${round(cn.needCom * 1000, 1)} mm required`,
        suggestedFix: makeTranslateFix(prop.id, cn.awayX, cn.awayZ, cn.needCom - comCorner + 0.02 * s),
      })
    }
  }
}

function estimatePropMass(prop) {
  if (Number.isFinite(prop.tag?.mass) && prop.tag.mass > 0) return prop.tag.mass
  const area = Math.abs(polygonArea(prop.fullHull))
  const height = Math.max(0.005 * (prop.s || 1), (prop.topY ?? 0) - (prop.bottomY ?? 0))
  return Math.max(1e-6, area * height)
}

/**
 * Walks stacked prop chains to detect cycles and enforce root ancestor surface overhang,
 * CoM, open-corner, and composite stack static equilibrium limits.
 */
export function auditStackAncestorEdges(report, props, surfCacheById, L = EDGE_LIMIT_DEFAULTS) {
  const nProps = props.length
  if (nProps === 0) return

  let propById = null
  const stackGroups = new Map()
  const cyclicReported = new Set()
  const minTipDeg = L.minTipAngleDeg ?? 0
  const tipTan = minTipDeg > 0 ? Math.tan(minTipDeg * DEG) : 0

  for (let pi = 0; pi < nProps; pi++) {
    const p = props[pi]
    if (p.tag.held || p.tag.mounted) continue
    let parent = p.stackParent
    if (!parent && p.tag.stackParentId) {
      if (!propById) {
        propById = new Map()
        for (let k = 0; k < nProps; k++) propById.set(props[k].id, props[k])
      }
      parent = propById.get(p.tag.stackParentId) || null
    }
    if (!parent) continue

    // Walk up ancestor stack chain with cycle detection
    let cur = parent
    let steps = 0
    let cycle = false
    const visited = new Set([p])
    while (cur && steps <= nProps) {
      if (visited.has(cur)) {
        cycle = true
        break
      }
      visited.add(cur)
      steps++
      let next = cur.stackParent
      if (!next && cur.tag.stackParentId) {
        if (!propById) {
          propById = new Map()
          for (let k = 0; k < nProps; k++) propById.set(props[k].id, props[k])
        }
        next = propById.get(cur.tag.stackParentId) || null
      }
      if (!next) break
      cur = next
    }
    if (cycle || steps > nProps) {
      if (!cyclicReported.has(p.id)) {
        cyclicReported.add(p.id)
        report.add('UNSUPPORTED_LEVITATION', {
          subcode: EDGE_SUBCODES.stack_cycle,
          ids: [p.id, cur ? cur.id : p.id],
          measured: steps,
          required: 0,
          message: `${p.id} participates in a cyclic stackParentId chain`,
          suggestedFix: { action: 'breakStackCycle', id: p.id },
        })
      }
      continue
    }

    const rootProp = cur
    let group = stackGroups.get(rootProp.id)
    if (!group) {
      group = { root: rootProp, members: [rootProp] }
      stackGroups.set(rootProp.id, group)
    }
    group.members.push(p)

    const rootSurf = rootProp.support?.surf
    const surfCache = rootSurf ? surfCacheById.get(rootSurf.id) : null
    if (!surfCache) continue

    const s = surfCache.s
    const n = surfCache.n
    const ax = surfCache.ax
    const az = surfCache.az
    const nx = surfCache.nx
    const nz = surfCache.nz
    const classes = surfCache.classes
    const needFullArr = surfCache.needFull
    const needComArr = surfCache.needCom
    const fullHull = p.fullHull
    const comX = p.com[0]
    const comZ = p.com[1]
    const hCom =
      tipTan > 0
        ? Math.max(0, (p.comY ?? (p.bottomY + p.topY) * 0.5) - surfCache.topY)
        : 0
    const tipSetback = tipTan > 0 ? hCom * tipTan : 0

    for (let i = 0; i < n; i++) {
      const axi = ax[i]
      const azi = az[i]
      const nxi = nx[i]
      const nzi = nz[i]
      const cls = classes[i]

      const full = hullInsetEdge(fullHull, axi, azi, nxi, nzi)
      const needFull = needFullArr[i]
      if (full < needFull - EPS) {
        report.add('OVERHANG_BREACH', {
          subcode: EDGE_SUBCODES.stack_ancestor_overhang,
          ids: [p.id, rootProp.id],
          surfaceId: surfCache.id,
          edge: i,
          edgeClass: cls,
          measured: round(full),
          required: round(needFull),
          message: `stacked ${p.id} overhangs within ${round(full * 1000, 1)} mm of the ${cls} edge of ancestor surface ${surfCache.id}; ${round(needFull * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(p.id, nxi, nzi, needFull - full + 0.02 * s),
        })
      }

      const comDist = (comX - axi) * nxi + (comZ - azi) * nzi
      let needCom = needComArr[i]
      if (tipSetback > 0 && (cls === 'free' || cls === 'open_side') && tipSetback > needCom) {
        needCom = tipSetback
      }
      if (comDist < needCom - EPS) {
        report.add('COM_UNSTABLE', {
          subcode: EDGE_SUBCODES.stack_ancestor_com,
          ids: [p.id, rootProp.id],
          surfaceId: surfCache.id,
          edge: i,
          edgeClass: cls,
          measured: round(comDist),
          required: round(needCom),
          message: `stacked ${p.id} centre of mass sits ${round(comDist * 1000, 1)} mm from the ${cls} edge of ancestor surface ${surfCache.id}; ${round(needCom * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(p.id, nxi, nzi, needCom - comDist + 0.02 * s),
        })
      }
    }

    const corners = surfCache.corners
    for (let ci = 0; ci < corners.length; ci++) {
      const cn = corners[ci]
      const fullL2 = distPointPolygon(cn.point, fullHull)
      if (fullL2 < cn.needFullL2 - EPS) {
        report.add('OVERHANG_BREACH', {
          subcode: EDGE_SUBCODES.stack_ancestor_corner,
          ids: [p.id, rootProp.id],
          surfaceId: surfCache.id,
          corner: cn.index,
          virtualCorner: cn.virtual,
          measured: round(fullL2),
          required: round(cn.needFullL2),
          message: `stacked ${p.id} overhangs within ${round(fullL2 * 1000, 1)} mm of an open corner of ancestor surface ${surfCache.id}; ${round(cn.needFullL2 * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(p.id, cn.awayX, cn.awayZ, cn.needFullL2 - fullL2 + 0.02 * s),
        })
      }

      const comCorner = Math.hypot(comX - cn.px, comZ - cn.pz)
      if (comCorner < cn.needCom - EPS) {
        report.add('COM_UNSTABLE', {
          subcode: EDGE_SUBCODES.stack_ancestor_corner_com,
          ids: [p.id, rootProp.id],
          surfaceId: surfCache.id,
          corner: cn.index,
          virtualCorner: cn.virtual,
          measured: round(comCorner),
          required: round(cn.needCom),
          message: `stacked ${p.id} centre of mass sits ${round(comCorner * 1000, 1)} mm from an open corner of ancestor surface ${surfCache.id}; ${round(cn.needCom * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(p.id, cn.awayX, cn.awayZ, cn.needCom - comCorner + 0.02 * s),
        })
      }
    }
  }

  // Composite stack CoM checks per stack root
  const stackBaseMargin = L.stackComBaseMargin ?? EDGE_LIMIT_DEFAULTS.stackComBaseMargin
  for (const { root: rootProp, members } of stackGroups.values()) {
    if (members.length < 2) continue
    let totalMass = 0
    let sumX = 0
    let sumY = 0
    let sumZ = 0
    for (let i = 0; i < members.length; i++) {
      const m = members[i]
      const w = estimatePropMass(m)
      totalMass += w
      sumX += m.com[0] * w
      sumY += (m.comY ?? (m.bottomY + m.topY) * 0.5) * w
      sumZ += m.com[1] * w
    }
    if (totalMass <= 0) continue
    const compX = sumX / totalMass
    const compY = sumY / totalMass
    const compZ = sumZ / totalMass

    const rootSurf = rootProp.support?.surf
    const surfCache = rootSurf ? surfCacheById.get(rootSurf.id) : null
    const memberIds = members.map((m) => m.id)

    // 1. Composite CoM must sit inside root prop's contact base with safety margin
    const baseInset = pointInsetConvex(compX, compZ, rootProp.baseHull)
    const needBase = stackBaseMargin * rootProp.s
    if (baseInset < needBase - EPS) {
      const bc = polygonCentroid(rootProp.baseHull)
      report.add('COM_UNSTABLE', {
        subcode: EDGE_SUBCODES.stack_composite_base_tip,
        ids: memberIds,
        surfaceId: surfCache?.id ?? null,
        measured: round(baseInset),
        required: round(needBase),
        message: `composite stack on ${rootProp.id} places combined CoM ${round(baseInset * 1000, 1)} mm inside base footprint; ${round(needBase * 1000, 1)} mm required`,
        suggestedFix: {
          action: 'recenterStack',
          id: rootProp.id,
          world: [round(bc[0] - compX), 0, round(bc[1] - compZ)],
        },
      })
    }

    // 2. Composite CoM against ancestor surface edges
    if (surfCache) {
      const s = surfCache.s
      const n = surfCache.n
      const ax = surfCache.ax
      const az = surfCache.az
      const nx = surfCache.nx
      const nz = surfCache.nz
      const classes = surfCache.classes
      const needComArr = surfCache.needCom
      const tipSetback = tipTan > 0 ? Math.max(0, compY - surfCache.topY) * tipTan : 0

      for (let i = 0; i < n; i++) {
        const cls = classes[i]
        const comDist = (compX - ax[i]) * nx[i] + (compZ - az[i]) * nz[i]
        let needCom = needComArr[i]
        if (tipSetback > 0 && (cls === 'free' || cls === 'open_side') && tipSetback > needCom) {
          needCom = tipSetback
        }
        if (comDist < needCom - EPS) {
          report.add('COM_UNSTABLE', {
            subcode: EDGE_SUBCODES.stack_composite_edge_com,
            ids: memberIds,
            surfaceId: surfCache.id,
            edge: i,
            edgeClass: cls,
            measured: round(comDist),
            required: round(needCom),
            message: `composite stack on ${rootProp.id} places combined CoM ${round(comDist * 1000, 1)} mm from the ${cls} edge of ${surfCache.id}; ${round(needCom * 1000, 1)} mm required`,
            suggestedFix: makeTranslateFix(rootProp.id, nx[i], nz[i], needCom - comDist + 0.02 * s),
          })
        }
      }
    }
  }
}

/**
 * Audits grounded furniture footprints, ground-contact bases, and CoM against floor/dais edges.
 * Catches furniture perched on, overhanging, or pushed >50% off a floor or raised dais.
 */
export function auditFurnitureFloorEdges(report, furniture, floors, floorCacheById, L = EDGE_LIMIT_DEFAULTS, opts = {}) {
  if (!floors || floors.length === 0 || !furniture || furniture.length === 0) return

  const freeBase = L.furnitureFloorFreeBase ?? EDGE_LIMIT_DEFAULTS.furnitureFloorFreeBase
  const freeFull = L.furnitureFloorFreeFull ?? EDGE_LIMIT_DEFAULTS.furnitureFloorFreeFull
  const wallBase = L.furnitureFloorWallBase ?? EDGE_LIMIT_DEFAULTS.furnitureFloorWallBase
  const wallFull = L.furnitureFloorWallFull ?? EDGE_LIMIT_DEFAULTS.furnitureFloorWallFull
  const floorCom = L.furnitureFloorCom ?? EDGE_LIMIT_DEFAULTS.furnitureFloorCom
  const comMinInside = L.comMinInside ?? EDGE_LIMIT_DEFAULTS.comMinInside

  for (let fi = 0; fi < furniture.length; fi++) {
    const f = furniture[fi]
    if (!f.tag.grounded) continue

    const centroid = polygonCentroid(f.hull)
    let floor = null

    // Pass 1: closest floor containing furniture centroid
    for (let k = 0; k < floors.length; k++) {
      const s = floors[k]
      if (pointInConvex(centroid, s.poly, 1e-9)) {
        if (!floor || Math.abs(f.y0 - s.topY) < Math.abs(f.y0 - floor.topY)) {
          floor = s
        }
      }
    }

    // Pass 2: if centroid is outside all floors (e.g. pushed >50% off a raised dais),
    // match closest overlapping floor within vertical grounding band (skip door frames)
    if (!floor && f.tag.kind !== 'door') {
      const band = 0.05 * (f.s || 1)
      for (let k = 0; k < floors.length; k++) {
        const s = floors[k]
        if (Math.abs(f.y0 - s.topY) > band) continue
        if (convexGap(f.hull, s.poly) < 0) {
          if (!floor || Math.abs(f.y0 - s.topY) < Math.abs(f.y0 - floor.topY)) {
            floor = s
          }
        }
      }
    }

    if (!floor) continue

    let flCache = floorCacheById?.get(floor.id)
    if (!flCache) {
      flCache = prepareSurfaceEdges(floor, L)
      if (floorCacheById) floorCacheById.set(floor.id, flCache)
    }

    // Build ground-contact baseHull from solids touching the floor band
    const groundBand = f.y0 + 0.05 * (f.s || 1)
    const basePts = []
    for (let si = 0; si < f.solids.length; si++) {
      const sol = f.solids[si]
      if (sol.minY <= groundBand && sol.hull) {
        for (let k = 0; k < sol.hull.length; k++) basePts.push(sol.hull[k])
      }
    }
    const baseHull = basePts.length >= 3 ? convexHull2D(basePts) : f.hull
    const fullHull = f.hull
    const comX = centroid[0]
    const comZ = centroid[1]

    const s = flCache.s
    const n = flCache.n
    const ax = flCache.ax
    const az = flCache.az
    const nx = flCache.nx
    const nz = flCache.nz
    const classes = flCache.classes

    for (let i = 0; i < n; i++) {
      const axi = ax[i]
      const azi = az[i]
      const nxi = nx[i]
      const nzi = nz[i]
      const cls = classes[i]
      const bounded = cls === 'wall_backed' || cls === 'bounded'

      const needBase = (bounded ? wallBase : freeBase) * s
      const needFull = (bounded ? wallFull : freeFull) * s
      const needCom = (bounded ? comMinInside : floorCom) * s

      const base = hullInsetEdge(baseHull, axi, azi, nxi, nzi)
      if (base < needBase - EPS) {
        report.add('EDGE_PERCHED', {
          subcode: EDGE_SUBCODES.furniture_floor_edge,
          ids: [f.id],
          surfaceId: flCache.id,
          edge: i,
          edgeClass: cls,
          measured: round(base),
          required: round(needBase),
          message: `furniture ${f.id} base sits ${round(base * 1000, 1)} mm from the ${cls} edge of floor ${flCache.id}; ${round(needBase * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(f.id, nxi, nzi, needBase - base + 0.02 * s),
        })
      }

      const full = hullInsetEdge(fullHull, axi, azi, nxi, nzi)
      if (full < needFull - EPS) {
        report.add('OVERHANG_BREACH', {
          subcode: EDGE_SUBCODES.furniture_floor_overhang,
          ids: [f.id],
          surfaceId: flCache.id,
          edge: i,
          edgeClass: cls,
          measured: round(full),
          required: round(needFull),
          message: `furniture ${f.id} overhangs within ${round(full * 1000, 1)} mm of the ${cls} edge of floor ${flCache.id}; ${round(needFull * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(f.id, nxi, nzi, needFull - full + 0.02 * s),
        })
      }

      const comDist = (comX - axi) * nxi + (comZ - azi) * nzi
      if (comDist < needCom - EPS) {
        report.add('COM_UNSTABLE', {
          subcode: EDGE_SUBCODES.furniture_floor_com,
          ids: [f.id],
          surfaceId: flCache.id,
          edge: i,
          edgeClass: cls,
          measured: round(comDist),
          required: round(needCom),
          message: `furniture ${f.id} centre of mass sits ${round(comDist * 1000, 1)} mm from the ${cls} edge of floor ${flCache.id}; ${round(needCom * 1000, 1)} mm required`,
          suggestedFix: makeTranslateFix(f.id, nxi, nzi, needCom - comDist + 0.02 * s),
        })
      }
    }
  }
}

// ── Standalone Pure-CPU Edge-Only Audit Entrypoint ──────────────────────────

function resolveWorldTris(rec) {
  const src = rec.tag.tris
  const e = rec.e
  const out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]
    const y = src[i + 1]
    const z = src[i + 2]
    out[i] = e[0] * x + e[4] * y + e[8] * z + e[12]
    out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
    out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
  }
  return out
}

function resolveStandaloneSurfaces(tags) {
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
    let cx = 0
    let cz = 0
    for (let i = 0; i < tag.polygon.length; i++) {
      cx += tag.polygon[i][0]
      cz += tag.polygon[i][1]
    }
    cx /= tag.polygon.length
    cz /= tag.polygon.length
    out[idx] = {
      idx,
      id: tag.id,
      type: tag.type,
      obj,
      tag,
      poly,
      classes,
      s,
      topY: applyXYZ(e, cx, tag.topY, cz)[1],
    }
  }
  return out
}

function resolveStandaloneProps(tags) {
  const list = tags.props
  const out = new Array(list.length)
  for (let idx = 0; idx < list.length; idx++) {
    const { obj, tag } = list[idx]
    const e = obj.matrixWorld.elements
    const s = uniformScale(e)
    const upright = isMatrixUpright(e)

    let lx, ly, lz
    if (tag.com && tag.com.length === 3) {
      lx = tag.com[0]
      ly = tag.com[1]
      lz = tag.com[2]
    } else {
      const c2 = tag.com || polygonCentroid(tag.localBaseHull)
      lx = c2[0]
      lz = c2[1]
      ly = (tag.localMinY + tag.localMaxY) * 0.5
    }
    const com3 = applyXYZ(e, lx, ly, lz)

    const rec = {
      idx,
      id: tag.id,
      obj,
      tag,
      e,
      s,
      upright,
      com: [com3[0], com3[2]],
      comY: com3[1],
      baseHull: convexHull2D(tag.localBaseHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z))),
      fullHull: convexHull2D(tag.localFullHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z))),
      bottomY: applyXYZ(e, lx, tag.localMinY, lz)[1],
      topY: applyXYZ(e, lx, tag.localMaxY, lz)[1],
      support: null,
      stackParent: null,
    }

    if (!upright) {
      const tris = resolveWorldTris(rec)
      let lo = Infinity
      let hi = -Infinity
      for (let i = 1; i < tris.length; i += 3) {
        if (tris[i] < lo) lo = tris[i]
        if (tris[i] > hi) hi = tris[i]
      }
      const band = 0.006 * s
      const fullPts = []
      const basePts = []
      for (let i = 0; i < tris.length; i += 3) {
        const pt = [tris[i], tris[i + 2]]
        fullPts.push(pt)
        if (tris[i + 1] <= lo + band) basePts.push(pt)
      }
      rec.bottomY = lo
      rec.topY = hi
      rec.fullHull = convexHull2D(fullPts)
      rec.baseHull = basePts.length >= 3 ? convexHull2D(basePts) : (basePts.length > 0 ? convexHull2D(basePts) : rec.fullHull)
    }

    out[idx] = rec
  }
  return out
}

function resolveStandaloneFurniture(tags) {
  return tags.furniture.map(({ obj, tag }, idx) => {
    const e = obj.matrixWorld.elements
    let fy0 = Infinity
    let fy1 = -Infinity
    const allPts = []
    const solids = tag.solids.map((sol) => {
      const pts = []
      let sy0 = Infinity
      let sy1 = -Infinity
      for (let c = 0; c < 8; c++) {
        const x = c & 1 ? sol.max[0] : sol.min[0]
        const y = c & 2 ? sol.max[1] : sol.min[1]
        const z = c & 4 ? sol.max[2] : sol.min[2]
        const w = applyXYZ(e, x, y, z)
        if (w[1] < sy0) sy0 = w[1]
        if (w[1] > sy1) sy1 = w[1]
        pts.push([w[0], w[2]])
      }
      if (sy0 < fy0) fy0 = sy0
      if (sy1 > fy1) fy1 = sy1
      const hull = convexHull2D(pts)
      for (let k = 0; k < hull.length; k++) allPts.push(hull[k])
      return { name: sol.name, minY: sy0, maxY: sy1, hull }
    })
    return {
      idx,
      id: tag.id,
      obj,
      tag,
      e,
      s: uniformScale(e),
      solids,
      hull: convexHull2D(allPts),
      y0: fy0,
      y1: fy1,
    }
  })
}

/**
 * Standalone pure-CPU edge-only spatial audit entrypoint.
 * Evaluates prop edge/corner/CoM/self-tipping, multi-tier stack ancestor limits,
 * and furniture-vs-floor/dais edge limits under the chosen preset/limits.
 */
export function auditEdgeLimits(root, opts = {}) {
  const started = now()
  const L = resolveEdgeLimits(opts)
  root.updateMatrixWorld(true)
  const tags = collectTags(root)
  const surfaces = resolveStandaloneSurfaces(tags)
  const props = resolveStandaloneProps(tags)
  const furniture = resolveStandaloneFurniture(tags)

  const violations = []
  const report = {
    violations,
    add(code, data) {
      violations.push({ code, severity: 'hard', ...data })
      return this
    },
  }

  const surfById = new Map()
  const surfCacheById = new Map()
  const floorCacheById = new Map()
  const floors = []
  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i]
    surfById.set(s.id, s)
    const cache = prepareSurfaceEdges(s, L)
    surfCacheById.set(s.id, cache)
    if (s.type === 'floor') {
      floors.push(s)
      floorCacheById.set(s.id, cache)
    }
  }

  const propById = new Map()
  for (let i = 0; i < props.length; i++) propById.set(props[i].id, props[i])

  for (let i = 0; i < props.length; i++) {
    const p = props[i]
    if (p.tag.held || p.tag.mounted) continue
    if (p.tag.stackParentId) {
      const parent = propById.get(p.tag.stackParentId)
      if (parent) {
        p.stackParent = parent
        p.support = { kind: 'stack', key: 'stack:' + parent.id }
      }
      continue
    }

    let best = null
    if (p.tag.restOn) {
      const s = surfById.get(p.tag.restOn)
      if (s) {
        const inside = pointInConvex(p.com, s.poly, 1e-9)
        const d = p.bottomY - s.topY
        best = { surf: s, d, score: Math.abs(d) + (inside ? 0 : 0.02) }
      }
    } else {
      for (let si = 0; si < surfaces.length; si++) {
        const s = surfaces[si]
        const inside = pointInConvex(p.com, s.poly, 1e-9)
        if (!inside && !(convexGap(p.baseHull, s.poly) < 0)) continue
        const d = p.bottomY - s.topY
        if (d < -0.05) continue
        const score = Math.abs(d) + (inside ? 0 : 0.02)
        if (!best || score < best.score) best = { surf: s, d, score }
      }
    }

    if (!best || best.d > 0.25 * p.s) continue
    p.support = { kind: 'surface', key: 'surface:' + best.surf.id, surf: best.surf }
    auditPropEdges(report, p, surfCacheById.get(best.surf.id), L)
  }

  auditStackAncestorEdges(report, props, surfCacheById, L)
  auditFurnitureFloorEdges(report, furniture, floors, floorCacheById, L, opts)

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
      surfaces: surfaces.length,
      furniture: furniture.length,
      ms: round(now() - started, 2),
    },
  }
}

// ── Unified Zero-Duplication Safe Placement Helpers ─────────────────────────

function assertFinite(value, label, fnName) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${fnName}: ${label} must be a finite number (got ${value})`)
  }
}

function readPositiveScale(obj, fnName) {
  const sx = obj?.scale?.x ?? 1
  const sy = obj?.scale?.y ?? 1
  const sz = obj?.scale?.z ?? 1
  if (
    typeof sx !== 'number' || !Number.isFinite(sx) || sx <= 0 ||
    typeof sy !== 'number' || !Number.isFinite(sy) || sy <= 0 ||
    typeof sz !== 'number' || !Number.isFinite(sz) || sz <= 0
  ) {
    throw new RangeError(`${fnName}: prop.scale must have finite positive components (got [${sx}, ${sy}, ${sz}])`)
  }
  return [sx, sy, sz]
}

/**
 * Resolves either an Object3D that owns tagged surfaces or an explicit `{ obj, tag }` pair.
 */
export function resolveSurface(ref, surfaceId = null) {
  if (ref && ref.tag && ref.obj) return ref
  const surfaces = ref?.userData?.nx?.surfaces
  if (!surfaces || !surfaces.length) {
    throw new Error(`resolveSurface: ${ref?.name || 'object'} owns no tagged surface`)
  }
  const tag = surfaceId ? surfaces.find((s) => s.id === surfaceId) : surfaces[0]
  if (!tag) throw new Error(`resolveSurface: no surface ${surfaceId} on ${ref.name}`)
  return { obj: ref, tag }
}

function placementEdgeRequirement(cls, ledge, depthNorm, L, insetEdge, tipSetback) {
  const req = edgeRequirements(cls, ledge, depthNorm, L, insetEdge)
  let base = req.base
  let full = req.full
  let com = req.com

  if (cls === 'free') {
    if (ledge && depthNorm < (L.ledgeDepthMax ?? EDGE_LIMIT_DEFAULTS.ledgeDepthMax)) {
      base = Math.max(req.base + 0.004, insetEdge ?? 0)
      full = req.full + 0.003
      com = req.com + 0.003
    } else {
      const targetFree = Math.max(EDGE_TARGETS.edgeFreeBase, req.base + 0.005)
      base = Math.max(insetEdge ?? targetFree, req.base)
      full = req.full + 0.010
      com = req.com + 0.005
    }
    if (tipSetback > 0) com = Math.max(com, tipSetback + 0.004)
  } else if (cls === 'user_edge') {
    const targetUser = Math.max(EDGE_TARGETS.edgeUserBase, req.base + 0.005)
    base = Math.max(insetEdge ?? targetUser, req.base)
    full = req.full + 0.005
    com = req.com + 0.004
  } else if (cls === 'open_side') {
    base = Math.max(insetEdge ?? (req.base + 0.005), req.base)
    full = req.full + 0.005
    com = req.com + 0.005
    if (tipSetback > 0) com = Math.max(com, tipSetback + 0.004)
  } else if (cls === 'wall_backed') {
    base = req.base + 0.005
    full = req.full + 0.002
    com = req.com + 0.002
  } else {
    // bounded
    base = req.base
    full = req.full
    com = req.com
  }

  return { base, full, com }
}

function collectSurfaceSiblings(ownerObj, surfaceTag, prop, ptag, L, siblingGap) {
  ownerObj.updateWorldMatrix(true, true)
  _invMat.copy(ownerObj.matrixWorld).invert()
  const siblings = []

  const visit = (o) => {
    if (!o.visible || o === prop) return
    const stag = o.userData.nx?.prop
    if (stag && !stag.held && !stag.mounted && !stag.stackParentId) {
      const sameSurf =
        stag.restOn === surfaceTag.id ||
        (!stag.restOn && Math.abs(o.position.y + stag.localMinY * (o.scale?.y ?? 1) - surfaceTag.topY) < 0.02)
      if (sameSurf) {
        _relMat.multiplyMatrices(_invMat, o.matrixWorld)
        const e = _relMat.elements
        const baseHull = convexHull2D(stag.localBaseHull.map(([x, z]) => applyXZ(e, x, stag.localMinY, z)))
        const center = polygonCentroid(baseHull)
        let needGap
        if (siblingGap != null) {
          needGap = siblingGap
        } else if (ptag.shelfRow && ptag.shelfRow === stag.shelfRow) {
          needGap = L.gapShelfRow + 0.003
        } else if (ptag.pairedGroup && ptag.pairedGroup === stag.pairedGroup) {
          needGap = L.gapPaired + 0.004
        } else {
          needGap = L.gapIndependent + 0.006
        }
        siblings.push({ id: stag.id, baseHull, center, needGap })
      }
      return
    }
    for (let i = 0; i < o.children.length; i++) visit(o.children[i])
  }

  for (let i = 0; i < ownerObj.children.length; i++) visit(ownerObj.children[i])
  return siblings
}

/**
 * Parents `prop` to the surface owner and seats it at normalized `(u, v)` or explicit
 * surface-local `(x, z)` metres while enforcing all edge, angle-aware open-corner,
 * overhang, CoM, height-aware tipping, and optional sibling-clearance invariants.
 */
export function placePropSafely(prop, surfaceRef, opts = {}) {
  const {
    u = 0.5,
    v = 0.5,
    yaw = 0,
    insetEdge = null,
    insetCorner = null,
    strict = false,
    surfaceId = null,
    preset = 'standard',
    edgePreset = null,
    limits = null,
    avoidSiblings = false,
    siblingGap = null,
  } = opts

  assertFinite(u, 'u', 'placePropSafely')
  assertFinite(v, 'v', 'placePropSafely')
  assertFinite(yaw, 'yaw', 'placePropSafely')
  if (opts.x !== undefined) assertFinite(opts.x, 'x', 'placePropSafely')
  if (opts.z !== undefined) assertFinite(opts.z, 'z', 'placePropSafely')
  if (insetEdge !== null) assertFinite(insetEdge, 'insetEdge', 'placePropSafely')
  if (insetCorner !== null) assertFinite(insetCorner, 'insetCorner', 'placePropSafely')
  if (siblingGap !== null) assertFinite(siblingGap, 'siblingGap', 'placePropSafely')

  const L = resolveEdgeLimits({ edgePreset: edgePreset ?? preset, limits })
  const { obj, tag } = resolveSurface(surfaceRef, surfaceId)
  const ptag = prop.userData.nx?.prop
  if (!ptag) {
    throw new Error(`placePropSafely: ${prop.name || 'object'} is not a tagged prop`)
  }
  const [sx, sy, sz] = readPositiveScale(prop, 'placePropSafely')
  assertFinite(tag.topY, 'surface.topY', 'placePropSafely')
  assertFinite(ptag.localMinY, 'prop.localMinY', 'placePropSafely')

  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  const rot = ([x, z]) => {
    const xs = x * sx
    const zs = z * sz
    return [xs * c + zs * s, -xs * s + zs * c]
  }
  const base = ptag.localBaseHull.map(rot)
  const full = ptag.localFullHull.map(rot)

  let comLocalX, comLocalY, comLocalZ
  if (ptag.com && ptag.com.length === 3) {
    comLocalX = ptag.com[0]
    comLocalY = ptag.com[1]
    comLocalZ = ptag.com[2]
  } else {
    const c2 = ptag.com || polygonCentroid(ptag.localBaseHull)
    comLocalX = c2[0]
    comLocalZ = c2[1]
    comLocalY = (ptag.localMinY + ptag.localMaxY) * 0.5
  }
  const com = rot([comLocalX, comLocalZ])
  const hCom = Math.max(0, (comLocalY - ptag.localMinY) * sy)
  const tipSetback = (L.minTipAngleDeg ?? 0) > 0 ? hCom * Math.tan(L.minTipAngleDeg * DEG) : 0

  let poly = tag.polygon
  let classes = tag.classes
  if (polygonArea(poly) < 0) {
    const n = poly.length
    poly = poly.slice().reverse()
    classes = classes.map((_, j) => tag.classes[(2 * n - 2 - j) % n])
  }
  const n = poly.length
  const ledge = tag.type === 'shelf' || tag.type === 'ledge'

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 0; i < n; i++) {
    const x = poly[i][0]
    const z = poly[i][1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }

  const want = [opts.x ?? minX + (maxX - minX) * u, opts.z ?? minZ + (maxZ - minZ) * v]
  assertFinite(want[0], 'target x', 'placePropSafely')
  assertFinite(want[1], 'target z', 'placePropSafely')

  const edges = []
  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const len = Math.hypot(dx, dz) || 1
    const normal = [-dz / len, dx / len]
    let depth = 0
    for (let k = 0; k < n; k++) {
      const d = inwardDistance(poly[k], a, b)
      if (d > depth) depth = d
    }
    const need = placementEdgeRequirement(classes[i], ledge, depth, L, insetEdge, tipSetback)
    let reachBase = Infinity
    for (let k = 0; k < base.length; k++) {
      const proj = base[k][0] * normal[0] + base[k][1] * normal[1]
      if (proj < reachBase) reachBase = proj
    }
    let reachFull = Infinity
    for (let k = 0; k < full.length; k++) {
      const proj = full[k][0] * normal[0] + full[k][1] * normal[1]
      if (proj < reachFull) reachFull = proj
    }
    const reachCom = com[0] * normal[0] + com[1] * normal[1]
    edges.push({
      a,
      normal,
      need: Math.max(need.base - reachBase, need.full - reachFull, need.com - reachCom),
    })
  }

  // Exact same angle-aware & macro-fillet corner extraction as the auditor
  const rawCorners = extractSurfaceCorners(poly, classes, 1, L, ledge)
  const corners = rawCorners.map((cn) => {
    const targetL2 = ledge
      ? Math.max(insetCorner ?? (cn.needL2 + 0.004), cn.needL2 + 0.002)
      : Math.max(insetCorner ?? Math.max(EDGE_TARGETS.cornerL2 * cn.kAngle, cn.needL2 + 0.005), cn.needL2 + 0.002)
    return {
      ...cn,
      targetL2,
      targetL1: cn.needL1 + (ledge ? 0.006 : 0.010),
      targetFullL2: cn.needFullL2 + (ledge ? 0.004 : 0.005),
      targetCom: cn.needCom + (ledge ? 0.004 : 0.005),
    }
  })

  const siblings = avoidSiblings ? collectSurfaceSiblings(obj, tag, prop, ptag, L, siblingGap) : []

  const edgeDeficit = (edge, p) =>
    edge.need - ((p[0] - edge.a[0]) * edge.normal[0] + (p[1] - edge.a[1]) * edge.normal[1])

  const cornerDeficit = (cn, p) => {
    const bHull = base.map((q) => [q[0] + p[0], q[1] + p[1]])
    const l2 = distPointPolygon(cn.point, bHull)
    let l1 = Infinity
    for (let k = 0; k < bHull.length; k++) {
      const v = bHull[k]
      const dx = v[0] - cn.px
      const dz = v[1] - cn.pz
      const dA = dx * cn.naX + dz * cn.naZ
      const dB = dx * cn.nbX + dz * cn.nbZ
      const val = (dA > 0 ? dA : 0) + (dB > 0 ? dB : 0)
      if (val < l1) l1 = val
    }
    const fHull = full.map((q) => [q[0] + p[0], q[1] + p[1]])
    const fullL2 = distPointPolygon(cn.point, fHull)
    const comDist = Math.hypot(com[0] + p[0] - cn.px, com[1] + p[1] - cn.pz)
    return Math.max(
      cn.targetL2 - l2,
      (cn.targetL1 - l1) * 0.71,
      cn.targetFullL2 - fullL2,
      cn.targetCom - comDist,
    )
  }

  const siblingDeficit = (sib, p) => {
    const bHull = base.map((q) => [q[0] + p[0], q[1] + p[1]])
    return sib.needGap - convexGap(bHull, sib.baseHull)
  }

  const baseCenterLocal = polygonCentroid(base)

  const solveFrom = (start, tieDirX = 1, tieDirZ = 0) => {
    const p = [start[0], start[1]]
    const maxIters = siblings.length > 0 ? 180 : 120
    for (let iter = 0; iter < maxIters; iter++) {
      let moved = false
      for (let i = 0; i < edges.length; i++) {
        const edge = edges[i]
        const d = edgeDeficit(edge, p)
        if (d > 1e-9) {
          p[0] += edge.normal[0] * d
          p[1] += edge.normal[1] * d
          moved = true
        }
      }
      for (let i = 0; i < corners.length; i++) {
        const cn = corners[i]
        const d = cornerDeficit(cn, p)
        if (d > 1e-9) {
          p[0] += cn.awayX * (d + 1e-4)
          p[1] += cn.awayZ * (d + 1e-4)
          moved = true
        }
      }
      for (let i = 0; i < siblings.length; i++) {
        const sib = siblings[i]
        const d = siblingDeficit(sib, p)
        if (d > 1e-9) {
          let dx = p[0] + baseCenterLocal[0] - sib.center[0]
          let dz = p[1] + baseCenterLocal[1] - sib.center[1]
          const dist = Math.hypot(dx, dz)
          if (dist < 1e-6) {
            dx = tieDirX
            dz = tieDirZ
          } else {
            dx /= dist
            dz /= dist
          }
          p[0] += dx * (d + 5e-4)
          p[1] += dz * (d + 5e-4)
          moved = true
        }
      }
      if (!moved) break
    }
    let worst = 0
    for (let i = 0; i < edges.length; i++) {
      const d = edgeDeficit(edges[i], p)
      if (d > worst) worst = d
    }
    for (let i = 0; i < corners.length; i++) {
      const d = cornerDeficit(corners[i], p)
      if (d > worst) worst = d
    }
    for (let i = 0; i < siblings.length; i++) {
      const d = siblingDeficit(siblings[i], p)
      if (d > worst) worst = d
    }
    return { p, worst }
  }

  let bestSol = solveFrom(want, 1, 0)

  // Deterministic directional fallback if sibling repulsion hits a corner/edge dead-end
  if (bestSol.worst > EPS && siblings.length > 0) {
    const surfCenter = polygonCentroid(poly)
    const span = Math.max(maxX - minX, maxZ - minZ) * 0.25
    const dirs = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
    ]
    let bestFeasible = null
    let bestDist = Infinity
    for (let di = 0; di < dirs.length; di++) {
      const [dx, dz] = dirs[di]
      const seeds = [
        [want[0] + dx * 0.08, want[1] + dz * 0.08],
        [want[0] + dx * span, want[1] + dz * span],
        [surfCenter[0] + dx * span * 0.5, surfCenter[1] + dz * span * 0.5],
      ]
      for (let si = 0; si < seeds.length; si++) {
        const cand = solveFrom(seeds[si], dx, dz)
        if (cand.worst <= EPS) {
          const dist = Math.hypot(cand.p[0] - want[0], cand.p[1] - want[1])
          if (dist < bestDist) {
            bestDist = dist
            bestFeasible = cand
          }
        }
      }
    }
    if (bestFeasible) bestSol = bestFeasible
  }

  const { p, worst } = bestSol
  assertFinite(p[0], 'solved x', 'placePropSafely')
  assertFinite(p[1], 'solved z', 'placePropSafely')
  if (!Number.isFinite(worst)) {
    throw new RangeError(`placePropSafely: non-finite placement margin for ${ptag.id} on ${tag.id}`)
  }
  if (worst > EPS) {
    throw new Error(
      `placePropSafely: ${ptag.id} does not fit on ${tag.id} with the required margins (short by ${(worst * 1000).toFixed(1)} mm)`,
    )
  }

  const shift = [p[0] - want[0], p[1] - want[1]]
  const clamped = Math.hypot(shift[0], shift[1]) > EPS
  if (clamped && strict) {
    throw new Error(
      `placePropSafely: ${ptag.id} at (u ${u}, v ${v}) on ${tag.id} is too near an edge, corner, or sibling; move it ${(Math.hypot(shift[0], shift[1]) * 1000).toFixed(0)} mm inward`,
    )
  }

  obj.add(prop)
  prop.position.set(p[0], tag.topY - ptag.localMinY * sy, p[1])
  prop.rotation.set(0, yaw, 0)
  ptag.held = false
  ptag.restOn = tag.id
  ptag.stackParentId = null
  prop.userData.placement = { surfaceId: tag.id, clamped, shift }
  return prop
}

function findAncestorSurfaceForProp(parent) {
  let rootPropObj = parent
  let hops = 0
  for (let cur = parent; cur && hops < 32; cur = cur.parent, hops++) {
    if (cur.userData?.nx?.prop) rootPropObj = cur
    const surfaces = cur.userData?.nx?.surfaces
    if (surfaces && surfaces.length > 0 && cur !== parent) {
      const restId = rootPropObj.userData?.nx?.prop?.restOn
      const tag = restId ? (surfaces.find((s) => s.id === restId) || surfaces[0]) : surfaces[0]
      return { surfObj: cur, surfTag: tag }
    }
  }
  return null
}

/**
 * Rests `child` on `parent`'s declared stack plane and records the stack link.
 * When `checkAncestor`, `clamp`, or `strict` is enabled, resolves the parent's
 * ancestor surface and enforces BOTH parent `stackTop` and ancestor surface edge/corner limits.
 */
export function stackProp(child, parent, opts = {}) {
  const {
    x = 0,
    z = 0,
    yaw = 0,
    kind = null,
    checkAncestor = false,
    clamp = false,
    strict = false,
    preset = 'standard',
    edgePreset = null,
    limits = null,
  } = opts

  assertFinite(x, 'x', 'stackProp')
  assertFinite(z, 'z', 'stackProp')
  assertFinite(yaw, 'yaw', 'stackProp')

  const ctag = child.userData.nx?.prop
  const ptag = parent.userData.nx?.prop
  if (!ctag || !ptag) {
    throw new Error('stackProp: both objects must be tagged props')
  }
  const [csx, csy, csz] = readPositiveScale(child, 'stackProp')
  const topY = ptag.stackTop ? ptag.stackTop.y : ptag.localMaxY
  assertFinite(topY, 'parent.topY', 'stackProp')
  assertFinite(ctag.localMinY, 'child.localMinY', 'stackProp')

  const L = (checkAncestor || clamp || strict)
    ? resolveEdgeLimits({ edgePreset: edgePreset ?? preset, limits })
    : null

  const stackKind = kind || ctag.stackKind || ptag.stackTop?.kind || 'flush'
  const prevParent = child.parent
  const prevPosX = child.position.x
  const prevPosY = child.position.y
  const prevPosZ = child.position.z
  const prevRotX = child.rotation.x
  const prevRotY = child.rotation.y
  const prevRotZ = child.rotation.z
  const prevHeld = ctag.held
  const prevStackParentId = ctag.stackParentId
  const prevStackKind = ctag.stackKind
  const prevRestOn = ctag.restOn

  const rollback = () => {
    if (prevParent && prevParent !== parent) prevParent.add(child)
    else if (!prevParent && child.parent === parent) parent.remove(child)
    child.position.set(prevPosX, prevPosY, prevPosZ)
    child.rotation.set(prevRotX, prevRotY, prevRotZ)
    ctag.held = prevHeld
    ctag.stackParentId = prevStackParentId
    ctag.stackKind = prevStackKind
    ctag.restOn = prevRestOn
  }

  parent.add(child)
  child.position.set(x, topY - ctag.localMinY * csy, z)
  child.rotation.set(0, yaw, 0)
  ctag.held = false
  ctag.stackParentId = ptag.id
  ctag.stackKind = stackKind
  ctag.restOn = null

  if (!checkAncestor && !clamp && !strict) {
    return child
  }

  const want = [x, z]

  // Build parent-local stackTop polygon (CCW) and child local footprints rotated by yaw
  const cy = Math.cos(yaw)
  const syaw = Math.sin(yaw)
  const rotChild = ([lx, lz]) => {
    const xs = lx * csx
    const zs = lz * csz
    return [xs * cy + zs * syaw, -xs * syaw + zs * cy]
  }
  const cBase = ctag.localBaseHull.map(rotChild)
  const cFull = ctag.localFullHull.map(rotChild)
  let clx, cly, clz
  if (ctag.com && ctag.com.length === 3) {
    clx = ctag.com[0]
    cly = ctag.com[1]
    clz = ctag.com[2]
  } else {
    const c2 = ctag.com || polygonCentroid(ctag.localBaseHull)
    clx = c2[0]
    clz = c2[1]
    cly = (ctag.localMinY + ctag.localMaxY) * 0.5
  }
  const cCom = rotChild([clx, clz])

  let parentHull = ptag.stackTop ? ptag.stackTop.hull : ptag.localFullHull
  if (polygonArea(parentHull) < 0) parentHull = parentHull.slice().reverse()
  const pEdges = []
  for (let i = 0; i < parentHull.length; i++) {
    const a = parentHull[i]
    const b = parentHull[(i + 1) % parentHull.length]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const l = Math.hypot(dx, dz) || 1
    pEdges.push({ a, nx: -dz / l, nz: dx / l })
  }

  const needBaseOnParent = stackKind === 'nested' ? L.stackInsetNested : -L.stackCantilever
  const needComOnParent = stackKind === 'book' ? L.stackInsetBook : (stackKind === 'nested' ? 0 : 0)

  // Resolve ancestor surface (if parent rests on a surface)
  const anc = findAncestorSurfaceForProp(parent)
  let surfCache = null
  let pInS = null
  let invDet = 0
  let inv00 = 1, inv01 = 0, inv10 = 0, inv11 = 1
  let childComSurfY = 0

  if (anc) {
    const { surfObj, surfTag } = anc
    surfObj.updateWorldMatrix(true, true)
    _invMat.copy(surfObj.matrixWorld).invert()
    _relMat.multiplyMatrices(_invMat, parent.matrixWorld)
    pInS = _relMat.elements.slice()

    const a00 = pInS[0]
    const a01 = pInS[8]
    const a10 = pInS[2]
    const a11 = pInS[10]
    const det = a00 * a11 - a01 * a10
    if (Math.abs(det) > 1e-12) {
      invDet = 1 / det
      inv00 = a11 * invDet
      inv01 = -a01 * invDet
      inv10 = -a10 * invDet
      inv11 = a00 * invDet
    }

    let poly = surfTag.polygon
    let classes = surfTag.classes
    if (polygonArea(poly) < 0) {
      const n = poly.length
      poly = poly.slice().reverse()
      classes = classes.map((_, j) => surfTag.classes[(2 * n - 2 - j) % n])
    }
    surfCache = prepareSurfaceEdges({ id: surfTag.id, type: surfTag.type, topY: surfTag.topY, poly, classes, s: 1 }, L)
    const childLocalY = topY - ctag.localMinY * csy + cly * csy
    childComSurfY = pInS[1] * (x + cCom[0]) + pInS[5] * childLocalY + pInS[9] * (z + cCom[1]) + pInS[13]
  }

  const tipTan = (L.minTipAngleDeg ?? 0) > 0 ? Math.tan(L.minTipAngleDeg * DEG) : 0
  const tipSetback = surfCache && tipTan > 0 ? Math.max(0, childComSurfY - surfCache.topY) * tipTan : 0

  const toSurfXZ = (px, pz) => {
    const py = topY
    return [
      pInS[0] * px + pInS[4] * py + pInS[8] * pz + pInS[12],
      pInS[2] * px + pInS[6] * py + pInS[10] * pz + pInS[14],
    ]
  }

  const evaluateAt = (px, pz, pad = 0) => {
    const violations = []
    let maxDeficit = 0

    // 1. Parent stackTop constraints
    for (let i = 0; i < pEdges.length; i++) {
      const pe = pEdges[i]
      let minBase = Infinity
      for (let k = 0; k < cBase.length; k++) {
        const d = (px + cBase[k][0] - pe.a[0]) * pe.nx + (pz + cBase[k][1] - pe.a[1]) * pe.nz
        if (d < minBase) minBase = d
      }
      const dBase = needBaseOnParent + pad - minBase
      if (dBase > EPS) {
        if (dBase > maxDeficit) maxDeficit = dBase
        violations.push({
          code: 'STACK_CANTILEVER',
          subcode: 'stack_parent_base',
          deficit: dBase,
          pushParent: [pe.nx * dBase, pe.nz * dBase],
        })
      }
      if (needComOnParent > 0) {
        const comIn = (px + cCom[0] - pe.a[0]) * pe.nx + (pz + cCom[1] - pe.a[1]) * pe.nz
        const dCom = needComOnParent + pad - comIn
        if (dCom > EPS) {
          if (dCom > maxDeficit) maxDeficit = dCom
          violations.push({
            code: 'STACK_CANTILEVER',
            subcode: 'stack_parent_com',
            deficit: dCom,
            pushParent: [pe.nx * dCom, pe.nz * dCom],
          })
        }
      }
    }

    // 2. Ancestor surface overhang, CoM & open-corner constraints
    if (surfCache && pInS && invDet !== 0) {
      const sFull = cFull.map(([fx, fz]) => toSurfXZ(px + fx, pz + fz))
      const sCom = toSurfXZ(px + cCom[0], pz + cCom[1])

      for (let i = 0; i < surfCache.n; i++) {
        const axi = surfCache.ax[i]
        const azi = surfCache.az[i]
        const nxi = surfCache.nx[i]
        const nzi = surfCache.nz[i]
        const cls = surfCache.classes[i]

        const fullIn = hullInsetEdge(sFull, axi, azi, nxi, nzi)
        const dFull = surfCache.needFull[i] + pad - fullIn
        if (dFull > EPS) {
          if (dFull > maxDeficit) maxDeficit = dFull
          const sxPush = nxi * dFull
          const szPush = nzi * dFull
          violations.push({
            code: 'OVERHANG_BREACH',
            subcode: EDGE_SUBCODES.stack_ancestor_overhang,
            deficit: dFull,
            pushParent: [inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush],
          })
        }

        let needCom = surfCache.needCom[i]
        if (tipSetback > 0 && (cls === 'free' || cls === 'open_side') && tipSetback > needCom) {
          needCom = tipSetback
        }
        const comIn = (sCom[0] - axi) * nxi + (sCom[1] - azi) * nzi
        const dCom = needCom + pad - comIn
        if (dCom > EPS) {
          if (dCom > maxDeficit) maxDeficit = dCom
          const sxPush = nxi * dCom
          const szPush = nzi * dCom
          violations.push({
            code: 'COM_UNSTABLE',
            subcode: EDGE_SUBCODES.stack_ancestor_com,
            deficit: dCom,
            pushParent: [inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush],
          })
        }
      }

      for (let ci = 0; ci < surfCache.corners.length; ci++) {
        const cn = surfCache.corners[ci]
        const fullL2 = distPointPolygon(cn.point, sFull)
        const dFullC = cn.needFullL2 + pad - fullL2
        if (dFullC > EPS) {
          if (dFullC > maxDeficit) maxDeficit = dFullC
          const sxPush = cn.awayX * (dFullC + 1e-4)
          const szPush = cn.awayZ * (dFullC + 1e-4)
          violations.push({
            code: 'OVERHANG_BREACH',
            subcode: EDGE_SUBCODES.stack_ancestor_corner,
            deficit: dFullC,
            pushParent: [inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush],
          })
        }

        const comL2 = Math.hypot(sCom[0] - cn.px, sCom[1] - cn.pz)
        const dComC = cn.needCom + pad - comL2
        if (dComC > EPS) {
          if (dComC > maxDeficit) maxDeficit = dComC
          const sxPush = cn.awayX * (dComC + 1e-4)
          const szPush = cn.awayZ * (dComC + 1e-4)
          violations.push({
            code: 'COM_UNSTABLE',
            subcode: EDGE_SUBCODES.stack_ancestor_corner_com,
            deficit: dComC,
            pushParent: [inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush],
          })
        }
      }
    }

    return { violations, maxDeficit }
  }

  let px = x
  let pz = z

  if (clamp) {
    const pad = 0.002
    for (let iter = 0; iter < 120; iter++) {
      let moved = false
      // 1. Sequential projection against parent stackTop edges
      for (let i = 0; i < pEdges.length; i++) {
        const pe = pEdges[i]
        let minBase = Infinity
        for (let k = 0; k < cBase.length; k++) {
          const d = (px + cBase[k][0] - pe.a[0]) * pe.nx + (pz + cBase[k][1] - pe.a[1]) * pe.nz
          if (d < minBase) minBase = d
        }
        const dBase = needBaseOnParent + pad - minBase
        if (dBase > 1e-9) {
          px += pe.nx * dBase
          pz += pe.nz * dBase
          moved = true
        }
        if (needComOnParent > 0) {
          const comIn = (px + cCom[0] - pe.a[0]) * pe.nx + (pz + cCom[1] - pe.a[1]) * pe.nz
          const dCom = needComOnParent + pad - comIn
          if (dCom > 1e-9) {
            px += pe.nx * dCom
            pz += pe.nz * dCom
            moved = true
          }
        }
      }
      // 2. Sequential projection against ancestor surface edges & open corners
      if (surfCache && pInS && invDet !== 0) {
        for (let i = 0; i < surfCache.n; i++) {
          const axi = surfCache.ax[i]
          const azi = surfCache.az[i]
          const nxi = surfCache.nx[i]
          const nzi = surfCache.nz[i]
          const cls = surfCache.classes[i]
          const sFull = cFull.map(([fx, fz]) => toSurfXZ(px + fx, pz + fz))
          const fullIn = hullInsetEdge(sFull, axi, azi, nxi, nzi)
          const dFull = surfCache.needFull[i] + pad - fullIn
          if (dFull > 1e-9) {
            const sxPush = nxi * dFull
            const szPush = nzi * dFull
            px += inv00 * sxPush + inv01 * szPush
            pz += inv10 * sxPush + inv11 * szPush
            moved = true
          }
          let needCom = surfCache.needCom[i]
          if (tipSetback > 0 && (cls === 'free' || cls === 'open_side') && tipSetback > needCom) {
            needCom = tipSetback
          }
          const sCom = toSurfXZ(px + cCom[0], pz + cCom[1])
          const comIn = (sCom[0] - axi) * nxi + (sCom[1] - azi) * nzi
          const dCom = needCom + pad - comIn
          if (dCom > 1e-9) {
            const sxPush = nxi * dCom
            const szPush = nzi * dCom
            px += inv00 * sxPush + inv01 * szPush
            pz += inv10 * sxPush + inv11 * szPush
            moved = true
          }
        }
        for (let ci = 0; ci < surfCache.corners.length; ci++) {
          const cn = surfCache.corners[ci]
          const sFull = cFull.map(([fx, fz]) => toSurfXZ(px + fx, pz + fz))
          const fullL2 = distPointPolygon(cn.point, sFull)
          const dFullC = cn.needFullL2 + pad - fullL2
          const sCom = toSurfXZ(px + cCom[0], pz + cCom[1])
          const comL2 = Math.hypot(sCom[0] - cn.px, sCom[1] - cn.pz)
          const dComC = cn.needCom + pad - comL2
          const dMax = dFullC > dComC ? dFullC : dComC
          if (dMax > 1e-9) {
            const sxPush = cn.awayX * (dMax + 1e-4)
            const szPush = cn.awayZ * (dMax + 1e-4)
            px += inv00 * sxPush + inv01 * szPush
            pz += inv10 * sxPush + inv11 * szPush
            moved = true
          }
        }
      }
      if (!moved) break
    }
    assertFinite(px, 'clamped x', 'stackProp')
    assertFinite(pz, 'clamped z', 'stackProp')
  }

  const finalCheck = evaluateAt(px, pz, 0)
  const shift = [px - want[0], pz - want[1]]
  const clamped = Math.hypot(shift[0], shift[1]) > EPS

  if (clamp && finalCheck.maxDeficit > EPS) {
    rollback()
    throw new Error(
      `stackProp: ${ctag.id} cannot fit on ${ptag.id}${surfCache ? ` / ${surfCache.id}` : ''} within edge limits (short by ${(finalCheck.maxDeficit * 1000).toFixed(1)} mm)`,
    )
  }

  if (strict && (finalCheck.violations.length > 0 || clamped)) {
    rollback()
    const first = finalCheck.violations[0]
    const reason = first
      ? `${first.code} (${first.subcode}, short by ${(first.deficit * 1000).toFixed(1)} mm)`
      : `clamped by ${(Math.hypot(shift[0], shift[1]) * 1000).toFixed(1)} mm`
    throw new Error(`stackProp: ${ctag.id} on ${ptag.id} violates strict stack/ancestor edge limits: ${reason}`)
  }

  child.position.set(px, topY - ctag.localMinY * csy, pz)
  child.userData.placement = {
    stackParentId: ptag.id,
    surfaceId: surfCache?.id ?? null,
    clamped,
    shift,
    ok: finalCheck.violations.length === 0,
    violations: finalCheck.violations.map(({ code, subcode, deficit }) => ({
      code,
      subcode,
      deficit: round(deficit),
    })),
  }
  return child
}
